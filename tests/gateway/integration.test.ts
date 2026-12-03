import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { createBillingStore } from '../../apps/api/src/billing/store.js';

test('exclusive owner protects live holds; replacement recovers abandoned holds once', { timeout: 10000 }, async () => {
  const f = await setup();
  const user = await f.auth.api.signUpEmail({ body: { name: 'Gateway', email: 'gateway@example.test', password: 'test-password-123' } });
  const id = user.user.id;
  await f.database.query("INSERT INTO billing_price (model, multiplier, owner_id) VALUES ('fixture-enabled', 1000000, $1)", [id]);
  await f.database.query('UPDATE customer_balance SET credits = 10000000 WHERE user_id = $1', [id]);
  await f.database.query("UPDATE customer_tier_balance SET credits = 10000000 WHERE tier = 'regular' AND user_id = $1", [id]);
  const first = f.createTestApp();
  const second = f.createTestApp();
  const replacement = f.createTestApp();
  try {
    await first.ready();
    await createBillingStore(f.database).reserve({ id: 'abandoned', accountId: id, model: 'fixture-enabled', inputBound: 3n, outputBound: 2n });
    await assert.rejects(async () => { await second.ready(); }, /Gateway already owned/);
    assert.equal((await f.database.query("SELECT status FROM billing_reservation WHERE id='abandoned'")).rows[0].status, 'held');
    await first.close();
    await replacement.ready();
    assert.equal((await f.database.query("SELECT outcome FROM billing_reservation WHERE id='abandoned'")).rows[0].outcome, 'recovered');
    assert.equal((await f.database.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
    await replacement.close();
    const again = f.createTestApp();
    await again.ready(); await again.close();
    assert.equal((await f.database.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
  } finally { await second.close().catch(() => {}); await first.close(); await replacement.close(); await f.database.end(); }
});

test('disconnect aborts pending upstream, releases hold and counts the attempt', { timeout: 10000 }, async () => {
  // Each suite gets a fresh DB; this test shares the first test's schema.
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const id = (await db.query('SELECT id FROM "user" LIMIT 1')).rows[0].id;
  const { key } = await createKeyStore(db).create(id);
  let signalSeen!: () => void;
  const aborted = new Promise<void>(resolve => { signalSeen = resolve; });
  let iteratorFinished!: () => void;
  const finished = new Promise<void>(resolve => { iteratorFinished = resolve; });
  const app = createApp({ auth, database: db, baseURL: 'http://127.0.0.1:3000', limits: { requestsPerMinute: 1, concurrency: 1 }, streamSource: async function* (_cap, signal) {
    try {
      signal.addEventListener('abort', signalSeen, { once: true });
      yield 'Hello';
      await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
    } finally { iteratorFinished(); }
  } });
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const send = (signal?: AbortSignal) => fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream: true }), signal });
    const response = await send(controller.signal);
    await response.body!.getReader().read();
    controller.abort();
    await Promise.race([Promise.all([aborted, finished]), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('abort or iterator termination timeout')), 2000))]);
    for (let i = 0; i < 100; i++) {
      if ((await db.query("SELECT status FROM billing_reservation ORDER BY created_at DESC LIMIT 1")).rows[0].status === 'released') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const row = (await db.query("SELECT status, charge FROM billing_reservation ORDER BY created_at DESC LIMIT 1")).rows[0];
    assert.equal(row.status, 'released'); assert.equal(row.charge, null);
    const limited = await send(); assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0);
  } finally { await app.close(); await db.end(); }
});

test('stalled upstream cleanup is bounded without claiming the adapter stopped', { timeout: 10000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const id = (await db.query('SELECT id FROM "user" LIMIT 1')).rows[0].id;
  const { key } = await createKeyStore(db).create(id);
  let calls = 0;
  let returnCalled = false;
  let adapterStopped = false;
  const app = createApp({ auth, database: db, baseURL: 'http://127.0.0.1:3000', limits: { requestsPerMinute: 10, concurrency: 1 }, streamSource: () => {
    calls++;
    if (calls > 1) return (async function* () { yield 'Hello'; yield ' from fixture.'; })();
    let first = true;
    return {
      async next() {
        if (first) { first = false; return { done: false, value: 'Hello' }; }
        return new Promise<IteratorResult<string>>(() => {});
      },
      async return() {
        returnCalled = true;
        await new Promise<never>(() => {});
        adapterStopped = true;
        return { done: true, value: undefined };
      },
      async throw(error?: unknown): Promise<IteratorResult<string>> { throw error; },
      [Symbol.asyncIterator]() { return this; },
    } as unknown as AsyncGenerator<string>;
  } });
  const deadline = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('deadline exceeded')), 3000))]);
  const request = (signal?: AbortSignal) => fetch(`${root}/v1/chat/completions`, { method: 'POST', signal, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream: true }) });
  let root: string;
  try {
    root = await app.listen({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const response = await request(controller.signal);
    await response.body!.getReader().read();
    controller.abort();
    await deadline((async () => { while (!returnCalled) await new Promise(resolve => setTimeout(resolve, 5)); })());
    await new Promise(resolve => setTimeout(resolve, 350));
    const held = (await db.query('SELECT status, outcome, charge FROM billing_reservation ORDER BY created_at DESC LIMIT 1')).rows[0];
    assert.equal(held.status, 'released');
    assert.equal(held.outcome, 'interrupted');
    assert.equal(held.charge, null);
    assert.equal(adapterStopped, false);
    const next = await request();
    assert.equal(next.status, 200);
    await next.text();
  } finally { app.server.closeAllConnections(); await app.close().catch(() => {}); await db.end(); }
});

test('disconnect during settlement lock rolls back instead of charging', { timeout: 15000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const account = await auth.api.signUpEmail({ body: { name: 'settlement abort', email: 'settlement-abort@example.test', password: 'password-12345' } });
  const id = account.user.id;
  const { key } = await createKeyStore(db).create(id);
  await db.query('UPDATE customer_balance SET credits=10000000 WHERE user_id=$1', [id]);
  await db.query("UPDATE customer_tier_balance SET credits=10000000 WHERE tier = 'regular' AND user_id=$1", [id]);
  let continueStream!: () => void;
  const streamContinued = new Promise<void>(resolve => { continueStream = resolve; });
  let firstChunk!: () => void;
  const firstChunkSent = new Promise<void>(resolve => { firstChunk = resolve; });
  const app = createApp({ auth, database: db, baseURL: 'http://127.0.0.1:3000', streamSource: async function* () {
    yield 'Hello';
    firstChunk();
    await streamContinued;
    yield ' from fixture.';
  } });
  const blocker = await db.connect();
  const deadline = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('deadline exceeded')), 3000))]);
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const response = await fetch(`${root}/v1/chat/completions`, { method: 'POST', signal: controller.signal, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream: true }) });
    const reader = response.body!.getReader();
    await reader.read();
    await deadline(firstChunkSent);
    await blocker.query('BEGIN');
    await blocker.query('SELECT credits FROM customer_balance WHERE user_id=$1 FOR UPDATE', [id]);
    continueStream();
    await deadline((async () => { while (true) {
      const waiting = await db.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT credits FROM customer_balance%FOR UPDATE%' AND pid <> pg_backend_pid()");
      if (waiting.rowCount) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    } })());
    controller.abort();
    await blocker.query('ROLLBACK');
    await deadline((async () => { while (true) {
      const row = (await db.query('SELECT status FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0];
      if (row?.status === 'released') return;
      await new Promise(resolve => setTimeout(resolve, 10));
    } })());
    const row = (await db.query('SELECT status, outcome, input_tokens, output_tokens, charge FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0];
    assert.equal(row.status, 'released');
    assert.equal(row.outcome, 'interrupted');
    assert.equal(row.input_tokens, null);
    assert.equal(row.output_tokens, null);
    assert.equal(row.charge, null);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM billing_ledger WHERE reservation_id=(SELECT id FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1)', [id])).rows[0].count, 0);
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
  } finally { await blocker.query('ROLLBACK').catch(() => {}); blocker.release(); app.server.closeAllConnections(); await app.close().catch(() => {}); await db.end(); }
});

test('authenticated history isolates accounts and links known charges while preserving unknown usage', { timeout: 15000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const app = createApp({ auth, database: db, baseURL: 'http://127.0.0.1:3000' });
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    async function register(email: string) {
      const signup = await auth.api.signUpEmail({ body: { name: email, email, password: 'password-12345' } });
      await db.query('UPDATE "user" SET "emailVerified" = true WHERE id = $1', [signup.user.id]);
      const login = await fetch(`${root}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000' }, body: JSON.stringify({ email, password: 'password-12345' }) });
      assert.equal(login.status, 200);
      return { id: signup.user.id, cookie: login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
    }
    const alice = await register('history-a@example.test');
    const bob = await register('history-b@example.test');
    await db.query('UPDATE customer_balance SET credits=10000000 WHERE user_id = ANY($1::text[])', [[alice.id, bob.id]]);
    await db.query("UPDATE customer_tier_balance SET credits=10000000 WHERE tier = 'regular' AND user_id = ANY($1::text[])", [[alice.id, bob.id]]);
    const store = createBillingStore(db);
    for (const [id, accountId] of [['a1', alice.id], ['a2', alice.id], ['b1', bob.id]]) {
      await store.reserve({ id, accountId, model: 'fixture-enabled', inputBound: 3n, outputBound: 2n });
      if (id === 'a2') await store.release(id, accountId); else await store.settle(id, accountId, 3n, 2n);
    }
    const get = (path: string, cookie?: string) => fetch(`${root}${path}`, { headers: { ...(cookie ? { cookie } : {}) } });
    assert.equal((await fetch(`${root}/api/balance`, { headers: { origin: 'https://evil.example', cookie: alice.cookie } })).status, 403);
    assert.equal((await get('/api/balance')).status, 401);
    const balanceA = await (await get('/api/balance', alice.cookie)).json();
    const balanceB = await (await get('/api/balance', bob.cookie)).json();
    assert.deepEqual(balanceA, balanceB);
    const page1 = await (await get('/api/history/calls?limit=1', alice.cookie)).json() as any;
    assert.equal(page1.items.length, 1); assert.ok(page1.nextCursor);
    const page2 = await (await get(`/api/history/calls?limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`, alice.cookie)).json() as any;
    assert.equal(page2.nextCursor, null);
    const items = [...page1.items, ...page2.items];
    assert.deepEqual(new Set(items.map(x => x.requestId)), new Set(['a1', 'a2']));
    const charged = items.find(x => x.requestId === 'a1');
    assert.equal(charged.model, 'fixture-enabled'); assert.equal(charged.status, 'completed');
    assert.equal(charged.inputTokens, 3); assert.equal(charged.outputTokens, 2);
    assert.equal(charged.multiplier, '1'); assert.ok(charged.createdAt); assert.ok(charged.ledgerEntryId);
    const ledger = await db.query('SELECT reservation_id, amount FROM billing_ledger WHERE id=$1', [charged.ledgerEntryId]);
    assert.equal(charged.tier, 'regular');
    assert.equal(ledger.rows[0].reservation_id, 'a1'); assert.notEqual(charged.creditsDeducted, '0');
    const released = items.find(x => x.requestId === 'a2');
    assert.equal(released.status, 'interrupted'); assert.equal(released.inputTokens, null); assert.equal(released.outputTokens, null);
    assert.equal(released.ledgerEntryId, null); assert.equal(released.creditsDeducted, '0');
    const bobHistory = await (await get('/api/history/calls', bob.cookie)).json() as any;
    assert.deepEqual(bobHistory.items.map((x: any) => x.requestId), ['b1']);
    const cross = await (await get(`/api/history/calls?cursor=${encodeURIComponent(page1.nextCursor)}`, bob.cookie)).json() as any;
    assert.ok(cross.items.every((x: any) => x.requestId === 'b1'));
  } finally { await app.close(); await db.end(); }
});

test('two keys share concurrent limits, 402 and 429 never reach upstream, and pre-token interruption costs zero', { timeout: 15000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const account = await auth.api.signUpEmail({ body: { name: 'limits', email: 'limits@example.test', password: 'password-12345' } });
  const id = account.user.id;
  const keys = createKeyStore(db);
  const one = (await keys.create(id)).key; const two = (await keys.create(id)).key;
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  let aborted!: () => void; const stopped = new Promise<void>(resolve => { aborted = resolve; });
  let calls = 0;
  const app = createApp({ auth, database: db, baseURL: 'http://127.0.0.1:3000', limits: { requestsPerMinute: 10, concurrency: 1 }, streamSource: async function* (_cap, signal) {
    calls++; entered();
    await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
    aborted();
  } });
  const deadline = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('deadline exceeded')), 3000))]);
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const send = (key: string, signal?: AbortSignal) => fetch(`${root}/v1/chat/completions`, { method: 'POST', signal, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream: true }) });
    assert.equal((await send(one)).status, 402); assert.equal(calls, 0);
    await db.query('UPDATE customer_balance SET credits=10000000 WHERE user_id=$1', [id]);
    await db.query("UPDATE customer_tier_balance SET credits=10000000 WHERE tier = 'regular' AND user_id=$1", [id]);
    const controller = new AbortController();
    const pending = send(one, controller.signal).catch(() => undefined);
    await deadline(started);
    const rejected = await deadline(send(two)); assert.equal(rejected.status, 429); assert.ok(Number(rejected.headers.get('retry-after')) > 0); assert.equal(calls, 1);
    controller.abort(); await deadline(stopped); await pending;
    const untilReleased = async () => { while (true) { const row = (await db.query('SELECT status, charge, input_tokens, output_tokens FROM billing_reservation WHERE user_id=$1', [id])).rows[0]; if (row?.status === 'released') return row; await new Promise(resolve => setTimeout(resolve, 10)); } };
    const row = await deadline(untilReleased()); assert.equal(row.charge, null); assert.equal(row.input_tokens, null); assert.equal(row.output_tokens, null);
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
  } finally { app.server.closeAllConnections(); await app.close(); await db.end(); }
});

test('lost ownership aborts live work and takeover recovers its hold exactly once', { timeout: 15000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const account = await auth.api.signUpEmail({ body: { name: 'fence', email: 'fence@example.test', password: 'password-12345' } });
  const id = account.user.id; const key = (await createKeyStore(db).create(id)).key;
  await db.query('UPDATE customer_balance SET credits=10000000 WHERE user_id=$1', [id]);
  await db.query("UPDATE customer_tier_balance SET credits=10000000 WHERE tier = 'regular' AND user_id=$1", [id]);
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  let aborted!: () => void; const stopped = new Promise<void>(resolve => { aborted = resolve; });
  const options = { auth, database: db, baseURL: 'http://127.0.0.1:3000' };
  const app = createApp({ ...options, streamSource: async function* (_cap, signal) {
    entered(); await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); }); aborted();
  } });
  const replacement = createApp(options);
  const deadline = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('deadline exceeded')), 3000))]);
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const pending = fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream: true }) }).catch(() => undefined);
    await deadline(started);
    const held = (await db.query('SELECT id, status FROM billing_reservation WHERE user_id=$1', [id])).rows[0]; assert.equal(held.status, 'held');
    const competing = createApp(options); await assert.rejects(async () => { await competing.ready(); }, /Gateway already owned/); await competing.close().catch(() => {});
    assert.equal((await db.query('SELECT status FROM billing_reservation WHERE id=$1', [held.id])).rows[0].status, 'held');
    const owner = await db.query("SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND pid <> pg_backend_pid()");
    assert.equal(owner.rowCount, 1); await db.query('SELECT pg_terminate_backend($1)', [owner.rows[0].pid]);
    await deadline(stopped); await deadline(pending);
    await replacement.ready();
    assert.equal((await db.query('SELECT status FROM billing_reservation WHERE id=$1', [held.id])).rows[0].status, 'released');
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
    await replacement.close();
    const again = createApp(options); await again.ready(); await again.close();
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM billing_ledger WHERE reservation_id=$1', [held.id])).rows[0].count, 0);
  } finally { app.server.closeAllConnections(); await app.close().catch(() => {}); await replacement.close().catch(() => {}); await db.end(); }
});

test('missing final usage fails without a debit', { timeout: 10000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const id = (await db.query('SELECT id FROM "user" LIMIT 1')).rows[0].id;
  const { key } = await createKeyStore(db).create(id);
  const app = createApp({ auth, database: db, baseURL: 'http://127.0.0.1:3000', finalUsage: () => null });
  try {
    const before = (await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits;
    const response = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${key}` }, payload: { model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }] } });
    assert.equal(response.statusCode, 502);
    const row = (await db.query('SELECT id, status, outcome, charge FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0];
    assert.equal(row.status, 'released'); assert.equal(row.outcome, 'failed'); assert.equal(row.charge, null);
    assert.equal((await db.query('SELECT count(*) FROM billing_ledger WHERE reservation_id=$1', [row.id])).rows[0].count, '0');
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, before);
  } finally { await app.close(); await db.end(); }
});

test('ownership loss during pending reserve cannot start upstream or strand credits', { timeout: 15000 }, async () => {
  const pg = await import('pg');
  const db = new pg.default.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const { createAuth } = await import('../../apps/api/src/auth/auth.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createKeyStore } = await import('../../apps/api/src/keys/keys.js');
  const auth = createAuth(db, 'http://127.0.0.1:3000', 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send() {} });
  const id = (await auth.api.signUpEmail({ body: { name: 'pending fence', email: 'pending-fence@example.test', password: 'password-12345' } })).user.id;
  const { key } = await createKeyStore(db).create(id);
  await db.query('UPDATE customer_balance SET credits=10000000 WHERE user_id=$1', [id]);
  await db.query("UPDATE customer_tier_balance SET credits=10000000 WHERE tier = 'regular' AND user_id=$1", [id]);
  let calls = 0;
  const options = { auth, database: db, baseURL: 'http://127.0.0.1:3000' };
  const app = createApp({ ...options, streamSource: async function* () { calls++; yield 'Hello'; } });
  const replacement = createApp(options);
  const blocker = await db.connect();
  const deadline = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('deadline exceeded')), 3000))]);
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    await blocker.query('BEGIN');
    await blocker.query('SELECT credits FROM customer_balance WHERE user_id=$1 FOR UPDATE', [id]);
    const pending = fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream: true }) }).catch(() => undefined);
    await deadline((async () => { while (true) {
      const waiting = await db.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT credits FROM customer_balance%FOR UPDATE%' AND pid <> pg_backend_pid()");
      if (waiting.rowCount) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    } })());
    const owner = await db.query("SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND pid <> pg_backend_pid()");
    assert.equal(owner.rowCount, 1);
    await db.query('SELECT pg_terminate_backend($1)', [owner.rows[0].pid]);
    // A replacement cannot advance its generation until the pending transaction releases its fence share lock.
    const takeover = Promise.resolve(replacement.ready());
    await blocker.query('ROLLBACK');
    await deadline(pending); await takeover;
    assert.equal(calls, 0);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM billing_reservation WHERE user_id=$1 AND status IN ('held', 'settled')", [id])).rows[0].count, 0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM billing_ledger WHERE user_id=$1', [id])).rows[0].count, 0);
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', [id])).rows[0].credits, '10000000');
  } finally { await blocker.query('ROLLBACK').catch(() => {}); blocker.release(); app.server.closeAllConnections(); await app.close().catch(() => {}); await replacement.close().catch(() => {}); await db.end(); }
});
