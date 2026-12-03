import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { prepareDatabase } from './prerequisite.js';
import Fastify from 'fastify';
import pg from 'pg';
import { paymentRoutes, type PaymentGateway } from '../../apps/api/src/payments/routes.js';

describe('payments database', () => {
let setup: pg.Pool;
before(async () => { setup = await prepareDatabase(process.env); });
after(async () => { if (setup) await setup.end(); });

test('quotes, ownership and verified concurrent confirmations', async () => {
  const db = setup;
  const app = Fastify();
  let time = new Date('2025-01-01T00:00:00Z');
  const gateway: PaymentGateway = { provider: 'fixture', instructions: async () => 'fixture:QR/unchanged', verify: async request => request.headers['x-fixture'] === 'verified' ? request.body as Awaited<ReturnType<PaymentGateway['verify']>> : null };
  try {
    await app.register(paymentRoutes, { database: db, gateway, sessionUser: async request => typeof request.headers['x-user'] === 'string' ? request.headers['x-user'] : null, baseURL: 'http://local', creditsPerIdr: 500000n, minIdr: 10, maxIdr: 100, presets: [10, 50], now: () => time });
    const post = (url: string, payload: object, user = 'a') => app.inject({ method: 'POST', url, headers: { origin: 'http://local', 'x-user': user }, payload });
    assert.deepEqual((await app.inject('/api/payments/options')).json().presetAmountsIdr, [10, 50]);
    assert.equal((await post('/api/payments/quote', { amountIdr: 10.5 })).statusCode, 400);
    const quote = (await post('/api/payments/quote', { amountIdr: 10 })).json();
    assert.equal(quote.credits, '5');
    assert.equal((await post('/api/payments/orders', { quoteId: quote.quoteId }, 'b')).statusCode, 404);
    const redeemed = await Promise.all(Array.from({ length: 6 }, () => post('/api/payments/orders', { quoteId: quote.quoteId })));
    const order = redeemed[0].json();
    assert.ok(redeemed.every(response => response.json().id === order.id));
    assert.equal(order.qrisPayload, 'fixture:QR/unchanged');
    assert.equal((await post('/api/payments/orders', { quoteId: quote.quoteId })).json().id, order.id);
    assert.equal((await app.inject({ url: `/api/payments/orders/${order.id}`, headers: { 'x-user': 'b' } })).statusCode, 404);
    const confirmation = { provider: 'fixture', orderId: order.id, amountIdr: '10', currency: 'IDR' };
    assert.equal((await post('/api/payments/confirmations', confirmation)).statusCode, 401);
    const confirm = (body: object) => app.inject({ method: 'POST', url: '/api/payments/confirmations', headers: { 'x-fixture': 'verified' }, payload: body });
    assert.equal((await confirm({ ...confirmation, amountIdr: '11' })).statusCode, 409);
    for (const bad of [{ provider: 'other' }, { currency: 'USD' }, { orderId: 'missing' }]) assert.equal((await confirm({ ...confirmation, ...bad })).statusCode, 409);
    assert.equal((await app.inject({ method: 'POST', url: '/api/payments/quote', headers: { origin: 'http://evil', 'x-user': 'a' }, payload: { amountIdr: 10 } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/payments/orders', headers: { origin: 'http://evil', 'x-user': 'a' }, payload: { quoteId: quote.quoteId } })).statusCode, 403);
    assert.equal((await app.inject({ url: `/api/payments/orders?cursor=${order.id}`, headers: { 'x-user': 'b' } })).statusCode, 400);
    assert.deepEqual((await app.inject({ url: '/api/payments/orders', headers: { 'x-user': 'b' } })).json().items, []);
    const results = await Promise.all(Array.from({ length: 8 }, () => confirm(confirmation)));
    assert.ok(results.every(x => x.statusCode === 200));
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id='a'")).rows[0].credits, '5000000');
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind='funding'")).rows[0].count, '1');
    assert.equal((await app.inject({ url: '/api/payments/orders?limit=1', headers: { 'x-user': 'a' } })).json().items[0].status, 'paid');
    const q2 = (await post('/api/payments/quote', { amountIdr: 50 })).json();
    const o2 = (await post('/api/payments/orders', { quoteId: q2.quoteId })).json();
    const page1 = (await app.inject({ url: '/api/payments/orders?limit=1', headers: { 'x-user': 'a' } })).json();
    assert.ok(page1.nextCursor);
    const page2 = (await app.inject({ url: `/api/payments/orders?limit=1&cursor=${page1.nextCursor}`, headers: { 'x-user': 'a' } })).json();
    assert.notEqual(page1.items[0].id, page2.items[0].id);
    assert.deepEqual(new Set([page1.items[0].id, page2.items[0].id]), new Set([order.id, o2.id]));
    assert.equal(page2.nextCursor, null);
    assert.equal((await app.inject({ url: `/api/payments/orders?limit=1&cursor=${page1.nextCursor}`, headers: { 'x-user': 'b' } })).statusCode, 400);
    const unused = (await post('/api/payments/quote', { amountIdr: 10 })).json();
    time = new Date('2025-01-01T00:16:00Z');
    assert.equal((await post('/api/payments/orders', { quoteId: unused.quoteId })).statusCode, 400);
    assert.equal((await post('/api/payments/orders', { quoteId: q2.quoteId })).json().status, 'expired');
    assert.equal((await post('/api/payments/orders', { quoteId: q2.quoteId })).json().qrisPayload, null);
    const detail = (await app.inject({ url: `/api/payments/orders/${o2.id}`, headers: { 'x-user': 'a' } })).json();
    assert.equal(detail.status, 'expired'); assert.equal(detail.qrisPayload, null);
    const listed = (await app.inject({ url: '/api/payments/orders', headers: { 'x-user': 'a' } })).json().items.find((item: { id: string }) => item.id === o2.id);
    assert.equal(listed.status, 'expired'); assert.equal(listed.qrisPayload, null);
    assert.equal((await confirm({ ...confirmation, orderId: o2.id, amountIdr: '50' })).statusCode, 409);
    assert.equal((await db.query('SELECT count(*) FROM payment_reconciliation')).rows[0].count, '5');
  } finally { await app.close(); }
});

test('automated premium confirmation credits only premium', async () => {
  const app = Fastify();
  const gateway: PaymentGateway = { provider: 'fixture', instructions: async () => 'qr', verify: async request => request.body as Awaited<ReturnType<PaymentGateway['verify']>> };
  try {
    await app.register(paymentRoutes, { database: setup, gateway, sessionUser: async () => 'b', baseURL: 'http://local', creditsPerIdr: 1000000n, minIdr: 1, maxIdr: 10, presets: [1] });
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: 'http://local' }, payload });
    const before = (await setup.query("SELECT tier, credits FROM customer_tier_balance WHERE user_id='b' ORDER BY tier")).rows;
    const legacyBefore = (await setup.query("SELECT credits FROM customer_balance WHERE user_id='b'")).rows[0].credits;
    const q = (await post('/api/payments/quote', { amountIdr: 1, tier: 'premium' })).json();
    const order = (await post('/api/payments/orders', { quoteId: q.quoteId })).json();
    assert.equal(order.tier, 'premium');
    assert.equal((await post('/api/payments/confirmations', { provider: 'fixture', orderId: order.id, amountIdr: '1', currency: 'IDR' })).statusCode, 200);
    const after = (await setup.query("SELECT tier, credits FROM customer_tier_balance WHERE user_id='b' ORDER BY tier")).rows;
    assert.equal(BigInt(after[0].credits), BigInt(before[0].credits) + 1000000n);
    assert.deepEqual(after.slice(1), before.slice(1));
    assert.equal((await setup.query("SELECT credits FROM customer_balance WHERE user_id='b'")).rows[0].credits, legacyBefore);
    assert.equal((await setup.query('SELECT l.tier FROM billing_ledger l JOIN payment_order o ON o.ledger_id=l.id WHERE o.id=$1', [order.id])).rows[0].tier, 'premium');
  } finally { await app.close(); }
});

test('confirmation overflow is isolated by tier', async () => {
  const app = Fastify();
  const gateway: PaymentGateway = { provider: 'fixture', instructions: async () => 'qr', verify: async request => request.body as Awaited<ReturnType<PaymentGateway['verify']>> };
  try {
    await setup.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('tier-overflow','tier-overflow','tier-overflow@test.invalid',true)`);
    await app.register(paymentRoutes, { database: setup, gateway, sessionUser: async () => 'tier-overflow', baseURL: 'http://local', creditsPerIdr: 1000000n, minIdr: 1, maxIdr: 10, presets: [1] });
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: 'http://local' }, payload });
    const fund = async (tier: string) => {
      const quote = (await post('/api/payments/quote', { amountIdr: 1, tier })).json();
      const order = (await post('/api/payments/orders', { quoteId: quote.quoteId })).json();
      return post('/api/payments/confirmations', { provider: 'fixture', orderId: order.id, amountIdr: '1', currency: 'IDR' });
    };
    await setup.query("UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id='tier-overflow' AND tier='premium'");
    assert.equal((await fund('regular')).statusCode, 200);
    assert.equal((await fund('premium')).statusCode, 409);
    await setup.query("UPDATE customer_tier_balance SET credits=0 WHERE user_id='tier-overflow' AND tier='premium'; UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id='tier-overflow' AND tier='regular'; UPDATE customer_balance SET credits=9223372036854775807 WHERE user_id='tier-overflow'");
    assert.equal((await fund('premium')).statusCode, 200);
    assert.equal((await fund('regular')).statusCode, 409);
  } finally { await app.close(); }
});

test('premium payment headroom excludes regular holds but includes premium holds', async () => {
  const db = setup;
  const app = Fastify();
  const { createBillingStore } = await import('../../apps/api/src/billing/store.js');
  const gateway: PaymentGateway = { provider: 'fixture', instructions: async () => 'qr', verify: async request => request.body as Awaited<ReturnType<PaymentGateway['verify']>> };
  try {
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('premium-headroom','Headroom','premium-headroom@test.invalid',true);
      UPDATE customer_balance SET credits=2000000 WHERE user_id='premium-headroom';
      UPDATE customer_tier_balance SET credits=CASE tier WHEN 'premium' THEN 9223372036853775807 ELSE 2000000 END WHERE user_id='premium-headroom'`);
    const store = createBillingStore(db);
    await store.setPrice('premium-headroom-model', 1000000n, 'premium-headroom');
    await store.reserve({ id: 'premium-headroom-premium', accountId: 'premium-headroom', model: 'premium-headroom-model', inputBound: 1n, outputBound: 0n, tier: 'premium' });
    await store.reserve({ id: 'premium-headroom-regular', accountId: 'premium-headroom', model: 'premium-headroom-model', inputBound: 2n, outputBound: 0n, tier: 'regular' });
    await app.register(paymentRoutes, { database: db, gateway, sessionUser: async () => 'premium-headroom', baseURL: 'http://local', creditsPerIdr: 1000000n, minIdr: 1, maxIdr: 10, presets: [1] });
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: 'http://local' }, payload });
    const createOrder = async () => {
      const quote = (await post('/api/payments/quote', { amountIdr: 1, tier: 'premium' })).json();
      return (await post('/api/payments/orders', { quoteId: quote.quoteId })).json();
    };
    const first = await createOrder();
    const overflow = await createOrder();
    const confirm = (orderId: string) => post('/api/payments/confirmations', { provider: 'fixture', orderId, amountIdr: '1', currency: 'IDR' });
    assert.equal((await confirm(first.id)).statusCode, 200);
    const fundingBefore = (await db.query("SELECT count(*) FROM billing_ledger WHERE user_id=$1 AND kind='funding'", ['premium-headroom'])).rows[0].count;
    assert.equal((await confirm(overflow.id)).statusCode, 409);
    const rejected = (await db.query('SELECT status, ledger_id FROM payment_order WHERE id=$1', [overflow.id])).rows[0];
    assert.equal(rejected.status, 'pending');
    assert.equal(rejected.ledger_id, null);
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE user_id=$1 AND kind='funding'", ['premium-headroom'])).rows[0].count, fundingBefore);
  } finally { await app.close(); }
});

test('unconfigured gateway fails closed', async () => {
  const db = setup;
  const app = Fastify();
  try {
    await app.register(paymentRoutes, { database: db, sessionUser: async () => 'a', baseURL: 'http://local', creditsPerIdr: 1n, minIdr: 1, maxIdr: 10, presets: [1] });
    assert.equal((await app.inject({ method: 'POST', url: '/api/payments/orders', headers: { origin: 'http://local' }, payload: { quoteId: 'anything' } })).statusCode, 503);
    assert.equal((await app.inject({ method: 'POST', url: '/api/payments/confirmations', payload: {} })).statusCode, 503);
    assert.equal((await app.inject({ method: 'POST', url: '/api/payments/quote', payload: { amountIdr: 1 } })).statusCode, 403);
  } finally { await app.close(); }
});

test('overflow protects held funds; rollback allows exactly-once retry', async () => {
  const db = setup;
  const app = Fastify();
  const { createBillingStore } = await import('../../apps/api/src/billing/store.js');
  const gateway: PaymentGateway = { provider: 'fixture', instructions: async () => 'fixture-qr', verify: async request => { if (request.headers['x-throw']) throw new Error('fixture'); return request.body as Awaited<ReturnType<PaymentGateway['verify']>>; } };
  try {
    await app.register(paymentRoutes, { database: db, gateway, sessionUser: async () => 'a', baseURL: 'http://local', creditsPerIdr: 1000000n, minIdr: 1, maxIdr: 10, presets: [1] });
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: 'http://local' }, payload });
    const quote = (await post('/api/payments/quote', { amountIdr: 1 })).json();
    const order = (await post('/api/payments/orders', { quoteId: quote.quoteId })).json();
    const body = { provider: 'fixture', orderId: order.id, amountIdr: '1', currency: 'IDR' };
    assert.equal((await app.inject({ method: 'POST', url: '/api/payments/confirmations', headers: { 'x-throw': 'yes' }, payload: body })).statusCode, 401);
    await db.query("UPDATE customer_balance SET credits=9223372036854775807 WHERE user_id='a'; UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id='a' AND tier='regular'");
    const assertSynced = async () => assert.equal((await db.query("SELECT b.credits = t.credits AS equal FROM customer_balance b JOIN customer_tier_balance t ON t.user_id=b.user_id AND t.tier='regular' WHERE b.user_id='a'")).rows[0].equal, true);
    const store = createBillingStore(db);
    await store.setPrice('overflow-test', 1000000n, 'a');
    await store.reserve({ id: 'held-test', accountId: 'a', model: 'overflow-test', inputBound: 2n, outputBound: 0n });
    await assertSynced();
    assert.equal((await post('/api/payments/confirmations', body)).statusCode, 409);
    assert.equal((await db.query('SELECT reason FROM payment_reconciliation WHERE order_id=$1', [order.id])).rows[0].reason, 'balance_overflow');
    assert.equal((await db.query('SELECT status FROM payment_order WHERE id=$1', [order.id])).rows[0].status, 'pending');
    await store.release('held-test', 'a');
    await assertSynced();
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id='a'")).rows[0].credits, '9223372036854775807');
    await db.query("UPDATE customer_balance SET credits=0 WHERE user_id='a'; UPDATE customer_tier_balance SET credits=0 WHERE user_id='a' AND tier='regular'");
    await db.query("CREATE FUNCTION fail_fixture_funding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$; CREATE TRIGGER fail_fixture BEFORE UPDATE ON payment_order FOR EACH ROW EXECUTE FUNCTION fail_fixture_funding()");
    const ledgerBefore = (await db.query("SELECT count(*) FROM billing_ledger WHERE kind='funding'")).rows[0].count;
    assert.equal((await post('/api/payments/confirmations', body)).statusCode, 500);
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind='funding'")).rows[0].count, ledgerBefore);
    assert.equal((await db.query('SELECT status FROM payment_order WHERE id=$1', [order.id])).rows[0].status, 'pending');
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id='a'")).rows[0].credits, '0');
    await assertSynced();
    await db.query('DROP TRIGGER fail_fixture ON payment_order; DROP FUNCTION fail_fixture_funding()');
    assert.equal((await post('/api/payments/confirmations', body)).statusCode, 200);
    assert.equal((await post('/api/payments/confirmations', body)).statusCode, 200);
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id='a'")).rows[0].credits, '1000000');
    await assertSynced();
    assert.equal((await db.query('SELECT count(*) FROM billing_ledger WHERE id=(SELECT ledger_id FROM payment_order WHERE id=$1)', [order.id])).rows[0].count, '1');
  } finally { await app.close(); }
});

test('regular payment headroom excludes premium holds but includes regular holds', async () => {
  const db = setup, app = Fastify();
  const { createBillingStore } = await import('../../apps/api/src/billing/store.js');
  const gateway: PaymentGateway = { provider: 'fixture', instructions: async () => 'qr', verify: async request => request.body as Awaited<ReturnType<PaymentGateway['verify']>> };
  try {
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('headroom','Headroom','headroom@test.invalid',true);
      UPDATE customer_balance SET credits=9223372036853775807 WHERE user_id='headroom';
      UPDATE customer_tier_balance SET credits=CASE tier WHEN 'regular' THEN 9223372036853775807 ELSE 2000000 END WHERE user_id='headroom'`);
    const store = createBillingStore(db);
    await store.setPrice('headroom-model', 1000000n, 'headroom');
    await store.reserve({ id:'headroom-premium', accountId:'headroom', model:'headroom-model', inputBound:1n, outputBound:0n, tier:'premium' });
    await app.register(paymentRoutes, { database:db, gateway, sessionUser:async () => 'headroom', baseURL:'http://local', creditsPerIdr:1000000n, minIdr:1, maxIdr:10, presets:[1] });
    const post = (url:string, payload:object) => app.inject({ method:'POST', url, headers:{ origin:'http://local' }, payload });
    const quote = (await post('/api/payments/quote', {amountIdr:1})).json();
    const order = (await post('/api/payments/orders', {quoteId:quote.quoteId})).json();
    await store.reserve({ id:'headroom-regular', accountId:'headroom', model:'headroom-model', inputBound:1n, outputBound:0n });
    const body = {provider:'fixture', orderId:order.id, amountIdr:'1', currency:'IDR'};
    // The held regular funds still count, but this payment fits exactly.
    assert.equal((await post('/api/payments/confirmations', body)).statusCode, 200);
    const quote2 = (await post('/api/payments/quote', {amountIdr:1})).json();
    const order2 = (await post('/api/payments/orders', {quoteId:quote2.quoteId})).json();
    assert.equal((await post('/api/payments/confirmations', {...body, orderId:order2.id})).statusCode, 409);
  } finally { await app.close(); }
});

test('instructions fail closed, expire during creation, and quotes snapshot the rate', async () => {
  const db = setup;
  const apps = [Fastify(), Fastify(), Fastify()];
  let time = new Date('2025-01-01T00:00:00Z');
  const common = { database: db, sessionUser: async () => 'a', baseURL: 'http://local', minIdr: 1, maxIdr: 10, presets: [1], now: () => time };
  const adapter = (instructions: PaymentGateway['instructions']): PaymentGateway => ({ provider: 'fixture', instructions, verify: async () => null });
  try {
    await apps[0].register(paymentRoutes, { ...common, creditsPerIdr: 1000000n, gateway: adapter(async () => null) });
    await apps[1].register(paymentRoutes, { ...common, creditsPerIdr: 2000000n, gateway: adapter(async () => 'unchanged:fixture') });
    await apps[2].register(paymentRoutes, { ...common, creditsPerIdr: 1000000n, gateway: adapter(async () => { time = new Date('2025-01-01T00:16:00Z'); return 'too-late'; }) });
    const post = (index: number, url: string, payload: object) => apps[index].inject({ method: 'POST', url, headers: { origin: 'http://local' }, payload });
    const quote = (await post(0, '/api/payments/quote', { amountIdr: 1 })).json();
    assert.equal((await post(0, '/api/payments/orders', { quoteId: quote.quoteId })).statusCode, 503);
    const order = (await post(1, '/api/payments/orders', { quoteId: quote.quoteId })).json();
    assert.equal(order.credits, '1'); assert.equal(order.qrisPayload, 'unchanged:fixture');
    const quote2 = (await post(1, '/api/payments/quote', { amountIdr: 1 })).json();
    assert.equal(quote2.credits, '2');
    assert.equal((await post(2, '/api/payments/orders', { quoteId: quote2.quoteId })).statusCode, 400);
    assert.equal((await db.query('SELECT count(*) FROM payment_order WHERE quote_id=$1', [quote2.quoteId])).rows[0].count, '0');
  } finally { await Promise.all(apps.map(app => app.close())); }
});

});
