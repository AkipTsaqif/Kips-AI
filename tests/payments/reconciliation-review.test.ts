import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setup } from '../helpers/setup.js';
import { fakeSumoPod, signSumoPodWebhook } from '../helpers/fake-sumopod.js';
import { createApp } from '../../apps/api/src/app.js';
import { createSumoPodGateway } from '../../apps/api/src/payments/sumopod.js';

test('owner reconciliation review', async t => {
  const f = await setup(); const fake = await fakeSumoPod();
  const secret = `whsec_${randomBytes(32).toString('base64')}`; const origin = 'http://127.0.0.1:3000';
  let ownerId: string | undefined; let throwAlert = false; const alerts: unknown[][] = [];
  const app = createApp({ ownerAccountId: () => ownerId, alerts: { onNegativeBalance: async () => ({ created: false }), onOverageSpike: async () => ({ created: false }), onPaymentWaiting: async () => ({ created: false }), onPaymentFeeShortfall: async () => ({ created: false }), onPaymentNeedsReview: (...args) => { alerts.push(args); if (throwAlert) throw new Error('sink failure'); return Promise.resolve({ created: false }); } }, auth: f.auth, database: f.database, baseURL: origin, payments: { minIdr: 1000, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000n, gateway: createSumoPodGateway({ baseUrl: fake.baseUrl, apiKey: 'test', webhookSecret: secret, timeoutMs: 1000, returnBaseUrl: origin, feeBps: 130, leewayBps: 50, fixedIdr: 0 }) } });
  const root = await app.listen({ host: '127.0.0.1', port: 0 });
  const post = (path: string, body: object, cookie = '') => fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body) });
  const deliver = (payload: object) => { const body = JSON.stringify(payload), id = randomUUID(), timestamp = Math.floor(Date.now() / 1000); return fetch(root + '/api/payments/sumopod/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': signSumoPodWebhook(secret, id, timestamp, body) }, body }); };
  const base = '/api/owner/payments/reconciliation';
  try {
    const register = async (email: string) => {
      assert.equal((await post('/api/auth/sign-up/email', { name: 'Test', email, password: 'password-12345' })).status, 200);
      const url = new URL(f.messages.at(-1)!.url); await fetch(root + url.pathname + url.search, { redirect: 'manual' });
      const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
      return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    };
    const cookie = await register('owner-review@example.test');
    ownerId = (await f.database.query('SELECT id FROM "user" WHERE email=$1', ['owner-review@example.test'])).rows[0].id;
    const customer = await register('customer-review@example.test');
    const get = (query = '') => fetch(root + base + query, { headers: { cookie } });
    const resolve = (id: string, action: string, body: object = {}) => post(`${base}/${id}/${action}`, body, cookie);
    const createOrder = async () => {
      const q = await (await post('/api/payments/quote', { amountIdr: 10000, tier: 'premium' }, cookie)).json() as { quoteId: string };
      const order = await (await post('/api/payments/orders', { quoteId: q.quoteId }, cookie)).json() as { id: string };
      const row = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [order.id])).rows[0];
      return { row, event: { event_type: 'payment.completed', data: { order_id: row.id, payment_id: row.provider_payment_id, amount: Number(row.amount_idr), fee: 100, net_amount: Number(row.amount_idr) - 100, status: 'completed', paid_at: new Date().toISOString() } } };
    };
    const insertLate = async (row: any) => {
      const id = randomUUID(); await f.database.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ($1,'sumopod',$2,$3,'IDR','late')", [id, row.id, row.amount_idr]); return id;
    };
    const ledgerCount = async () => (await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding' AND user_id=$1", [ownerId])).rows[0].n as number;
    await t.test('auth and origin', async () => {
      assert.equal((await fetch(root + base)).status, 401);
      assert.equal((await fetch(root + base, { headers: { cookie: customer } })).status, 403);
      assert.equal((await fetch(root + base, { headers: { cookie, origin: 'https://wrong.test' } })).status, 403);
      for (const action of ['credit', 'dismiss']) for (const supplied of [undefined, 'https://wrong.test']) {
        const headers: Record<string, string> = { cookie, 'content-type': 'application/json' }; if (supplied) headers.origin = supplied;
        assert.equal((await fetch(`${root}${base}/missing/${action}`, { method: 'POST', headers, body: JSON.stringify({ note: 'ok' }) })).status, 403);
      }
    });
    let creditedId = ''; let dismissedId = '';
    await t.test('late payment can be credited', async () => {
      const { row, event } = await createOrder();
      assert.equal((await deliver({ ...event, event_type: 'payment.expired', data: { ...event.data, status: 'expired' } })).status, 200);
      assert.equal((await f.database.query('SELECT status FROM payment_order WHERE id=$1', [row.id])).rows[0].status, 'expired');
      assert.equal((await deliver({ ...event, data: { ...event.data, paid_at: new Date(row.expires_at.getTime() + 1000).toISOString() } })).status, 200);
      const rec = (await f.database.query('SELECT * FROM payment_reconciliation WHERE order_id=$1', [row.id])).rows[0];
      assert.equal(rec.reason, 'late'); creditedId = rec.id;
      const open = await (await get()).json() as any; const item = open.items.find((r: any) => r.id === rec.id);
      assert.equal(item.canCredit, true); assert.equal(item.order.email, 'owner-review@example.test');
      const balance = (await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits;
      const before = await ledgerCount(); const response = await resolve(rec.id, 'credit'); assert.equal(response.status, 200);
      const resolved = await response.json() as any; assert.equal(resolved.resolution.action, 'credited'); assert.ok(resolved.resolution.ledgerId);
      const paid = (await f.database.query('SELECT status,ledger_id FROM payment_order WHERE id=$1', [row.id])).rows[0];
      assert.equal(paid.status, 'paid'); assert.equal(paid.ledger_id, resolved.resolution.ledgerId);
      assert.equal(await ledgerCount(), before + 1);
      assert.equal((await f.database.query("SELECT amount FROM billing_ledger WHERE id=$1 AND kind='funding'", [paid.ledger_id])).rows[0].amount, row.credits);
      assert.equal((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits, (BigInt(balance) + BigInt(row.credits)).toString());
      const listed = await (await get('?state=resolved')).json() as any; assert.equal(listed.items.find((r: any) => r.id === rec.id).resolution.resolvedBy, 'owner-review@example.test');
      assert.equal((await (await get()).json() as any).items.some((r: any) => r.id === rec.id), false);
    });
    await t.test('mismatch is dismiss-only and validates note', async () => {
      const { row, event } = await createOrder(); assert.equal((await deliver({ ...event, data: { ...event.data, amount: 1 } })).status, 200);
      const rec = (await f.database.query('SELECT * FROM payment_reconciliation WHERE order_id=$1', [row.id])).rows[0]; dismissedId = rec.id;
      assert.equal(rec.reason, 'mismatch'); assert.equal((await (await get()).json() as any).items.find((r: any) => r.id === rec.id).canCredit, false);
      const credit = await resolve(rec.id, 'credit'); assert.equal(credit.status, 409); assert.equal((await credit.json() as any).error, 'not_creditable');
      assert.equal((await fetch(`${root}${base}/${rec.id}/dismiss`, { method: 'POST', headers: { cookie, origin } })).status, 400);
      for (const body of [{ note: '' }, { note: '   ' }, { note: 'x'.repeat(501) }, { note: 'ok', extra: 1 }]) assert.equal((await resolve(rec.id, 'dismiss', body)).status, 400);
      const response = await resolve(rec.id, 'dismiss', { note: 'refunded' }); assert.equal(response.status, 200);
      const result = await response.json() as any; assert.equal(result.resolution.action, 'dismissed'); assert.equal(result.resolution.note, 'refunded');
    });
    await t.test('resolved items reject further actions', async () => {
      for (const id of [creditedId, dismissedId]) for (const action of ['credit', 'dismiss']) {
        const response = await resolve(id, action, { note: 'ok' }); assert.equal(response.status, 409); assert.equal((await response.json() as any).error, 'already_resolved');
      }
    });
    await t.test('paid order stays open', async () => {
      const { row, event } = await createOrder(); const id = await insertLate(row); assert.equal((await deliver(event)).status, 200);
      const response = await resolve(id, 'credit'); assert.equal(response.status, 409); assert.equal((await response.json() as any).error, 'order_already_paid');
      assert.ok((await (await get()).json() as any).items.some((r: any) => r.id === id));
    });
    await t.test('concurrent credits resolve once', async () => {
      const { row } = await createOrder(); const id = await insertLate(row); const before = await ledgerCount();
      assert.deepEqual((await Promise.all([resolve(id, 'credit'), resolve(id, 'credit')])).map(r => r.status).sort(), [200, 409]);
      assert.equal(await ledgerCount(), before + 1); assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_reconciliation_resolution WHERE reconciliation_id=$1', [id])).rows[0].n, 1);
    });
    await t.test('different reconciliation rows cannot double-credit an expired order', async () => {
      const { row, event } = await createOrder();
      await deliver({ ...event, event_type: 'payment.expired', data: { ...event.data, status: 'expired' } });
      const first = await insertLate(row); const second = randomUUID();
      await f.database.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ($1,'sumopod',$2,$3,'IDR','balance_overflow')", [second, row.id, row.amount_idr]);
      const before = await ledgerCount(); const balance = BigInt((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits);
      const responses = await Promise.all([resolve(first, 'credit'), resolve(second, 'credit')]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
      const result = await responses.find(r => r.status === 200)!.json() as any;
      assert.equal(await ledgerCount(), before + 1);
      assert.equal(BigInt((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits), balance + BigInt(row.credits));
      assert.equal((await f.database.query('SELECT ledger_id FROM payment_order WHERE id=$1', [row.id])).rows[0].ledger_id, result.resolution.ledgerId);
    });
    await t.test('owner credit races webhook and replay cannot double-credit', async () => {
      const { row, event } = await createOrder(); const id = await insertLate(row);
      const before = await ledgerCount(); const balance = BigInt((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits);
      const [credit, webhook] = await Promise.all([resolve(id, 'credit'), deliver(event)]);
      assert.equal(webhook.status, 200); assert.ok([200, 409].includes(credit.status));
      if (credit.status === 409) assert.equal((await credit.json() as any).error, 'order_already_paid');
      assert.equal(await ledgerCount(), before + 1);
      const settled = (await f.database.query('SELECT status, ledger_id FROM payment_order WHERE id=$1', [row.id])).rows[0];
      assert.equal(settled.status, 'paid');
      // The order must point at the one new funding row for its own credits.
      const funding = (await f.database.query("SELECT id, amount FROM billing_ledger WHERE kind='funding' AND user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1", [ownerId])).rows[0];
      assert.equal(settled.ledger_id, funding.id); assert.equal(funding.amount, row.credits);
      assert.equal(BigInt((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits), balance + BigInt(row.credits));
      assert.equal((await deliver(event)).status, 200); assert.equal((await resolve(id, 'credit')).status, 409);
      assert.equal(await ledgerCount(), before + 1);
      assert.equal((await f.database.query('SELECT ledger_id FROM payment_order WHERE id=$1', [row.id])).rows[0].ledger_id, settled.ledger_id);
      assert.equal(BigInt((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [ownerId, row.tier])).rows[0].credits), balance + BigInt(row.credits));
    });
    await t.test('alerts fire only for new rows and failures are isolated', async () => {
      const { row, event } = await createOrder(); const mismatch = { ...event, data: { ...event.data, amount: 1 } }; const before = alerts.length;
      assert.equal((await deliver(mismatch)).status, 200); assert.equal(alerts.length, before + 1);
      assert.equal((await deliver(mismatch)).status, 200); assert.equal(alerts.length, before + 1);
      throwAlert = true; try { assert.equal((await deliver({ ...event, data: { ...event.data, amount: 2 } })).status, 200); } finally { throwAlert = false; }
      assert.equal(alerts.length, before + 2); assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_reconciliation WHERE order_id=$1 AND amount_idr=$2', [row.id, '2'])).rows[0].n, 1);
    });
    await t.test('overflow stays open without funding', async () => {
      const { row } = await createOrder(); const id = await insertLate(row);
      await f.database.query("UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id=$1 AND tier='premium'", [ownerId]);
      const before = await ledgerCount(); const response = await resolve(id, 'credit'); assert.equal(response.status, 409); assert.equal((await response.json() as any).error, 'balance_overflow');
      assert.equal(await ledgerCount(), before); assert.ok((await (await get()).json() as any).items.some((r: any) => r.id === id));
    });
    await t.test('pagination and invalid query', async () => {
      for (let i = 0; i < 51; i++) await f.database.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason,created_at) VALUES ($1,'sumopod',$2,1,'IDR','mismatch',clock_timestamp() + ($3 * interval '1 second'))", [randomUUID(), randomUUID(), i]);
      const first = await (await get()).json() as any; assert.equal(first.items.length, 50); assert.ok(first.nextCursor);
      const second = await (await get(`?cursor=${first.nextCursor}`)).json() as any; assert.equal(second.nextCursor, null);
      const expected = (await f.database.query('SELECT r.id FROM payment_reconciliation r LEFT JOIN payment_reconciliation_resolution s ON s.reconciliation_id=r.id WHERE r.repeat_identity_active AND s.reconciliation_id IS NULL ORDER BY r.created_at DESC,r.id DESC')).rows.map(r => r.id);
      assert.deepEqual([...first.items, ...second.items].map((r: any) => r.id), expected);
      assert.equal((await get('?cursor=bogus')).status, 400); assert.equal((await get('?state=nope')).status, 400);
    });
    await t.test('migration guards immutable resolutions and paid manual orders', async () => {
      await assert.rejects(f.database.query('UPDATE payment_reconciliation_resolution SET note=$1 WHERE reconciliation_id=$2', ['changed', dismissedId]), /append-only/);
      await assert.rejects(f.database.query('DELETE FROM payment_reconciliation_resolution WHERE reconciliation_id=$1', [dismissedId]), /append-only/);
      const id = randomUUID(); const quote = randomUUID();
      await f.database.query("INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at,tier) VALUES ($1,$2,1000,1000,now() + interval '1 hour','premium')", [quote, ownerId]);
      await f.database.query("INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,expires_at,tier,quote_id) VALUES ($1,$2,'shopeepay-manual',1000,1000,'IDR',now() + interval '1 hour','premium',$3)", [id, ownerId, quote]);
      const ledger = randomUUID(); await f.database.query("INSERT INTO billing_ledger (id,user_id,amount,kind,tier) VALUES ($1,$2,1000,'funding','premium')", [ledger, ownerId]);
      await f.database.query("UPDATE payment_order SET status='paid',ledger_id=$2 WHERE id=$1", [id, ledger]);
      for (const status of ['pending', 'expired']) await assert.rejects(f.database.query('UPDATE payment_order SET status=$1 WHERE id=$2', [status, id]), /invalid payment order transition/);
    });
  } finally { await app.close(); await fake.close(); await f.database.end(); }
});
