import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setup } from '../helpers/setup.js';
import { fakeSumoPod, signSumoPodWebhook } from '../helpers/fake-sumopod.js';
import { createApp } from '../../apps/api/src/app.js';
import { createSumoPodGateway } from '../../apps/api/src/payments/sumopod.js';

test('SumoPod webhook integration', async t => {
  const f = await setup(); const fake = await fakeSumoPod();
  const secret = `whsec_${randomBytes(32).toString('base64')}`;
  const origin = 'http://127.0.0.1:3000';
  let ownerId: string | undefined;
  const alerts: unknown[][] = [];
  const app = createApp({ ownerAccountId: () => ownerId, alerts: { onNegativeBalance: async () => ({ created: false }), onOverageSpike: async () => ({ created: false }), onPaymentWaiting: async () => ({ created: false }), onPaymentNeedsReview: async () => ({ created: false }), onPaymentFeeShortfall: async (...args) => { alerts.push(args); throw new Error('sink failure'); } }, auth: f.auth, database: f.database, baseURL: origin, payments: { minIdr: 1000, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000n, gateway: createSumoPodGateway({ baseUrl: fake.baseUrl, apiKey: 'test', webhookSecret: secret, timeoutMs: 1000, returnBaseUrl: origin, feeBps: 130, leewayBps: 50, fixedIdr: 0 }) } });
  const root = await app.listen({ host: '127.0.0.1', port: 0 });
  const post = (path: string, body: object, cookie = '') => fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body) });
  const deliver = (payload: object, id = randomUUID(), key = secret, timestamp = Math.floor(Date.now() / 1000)) => { const body = JSON.stringify(payload); return fetch(root + '/api/payments/sumopod/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': signSumoPodWebhook(key, id, timestamp, body) }, body }); };
  try {
    await post('/api/auth/sign-up/email', { name: 'Customer', email: 'webhook@example.test', password: 'password-12345' });
    const url = new URL(f.messages.at(-1)!.url); await fetch(root + url.pathname + url.search, { redirect: 'manual' });
    const login = await post('/api/auth/sign-in/email', { email: 'webhook@example.test', password: 'password-12345' });
    const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const quote = await (await post('/api/payments/quote', { amountIdr: 10000 }, cookie)).json() as { quoteId: string };
    const order = await (await post('/api/payments/orders', { quoteId: quote.quoteId }, cookie)).json() as { id: string };
    const row = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [order.id])).rows[0];
    ownerId = row.user_id;
    const payload = { event_type: 'payment.completed', data: { order_id: order.id, payment_id: row.provider_payment_id, amount: 10200, fee: 100, net_amount: 10100, status: 'completed', paid_at: new Date().toISOString() } };
    const snapshot = async () => Object.fromEntries(await Promise.all(['payment_webhook_event', 'payment_reconciliation', 'billing_ledger', 'payment_order', 'customer_balance', 'customer_tier_balance'].map(async table => [table, (await f.database.query(`SELECT * FROM ${table} ORDER BY 1`)).rows])));
    await t.test('rejects invalid signatures and authenticated malformed bodies without writes', async () => {
    const before = await snapshot();
    assert.equal((await deliver(payload, randomUUID(), `whsec_${randomBytes(32).toString('base64')}`)).status, 401);
    assert.equal((await deliver(payload, randomUUID(), secret, Math.floor(Date.now() / 1000) - 600)).status, 401);
    const raw = JSON.stringify(payload); const timestamp = Math.floor(Date.now() / 1000); const signatureId = randomUUID();
    const rawPost = (body: string, signature?: string) => fetch(root + '/api/payments/sumopod/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'svix-id': signatureId, 'svix-timestamp': String(timestamp), ...(signature ? { 'svix-signature': signature } : {}) }, body });
    assert.equal((await rawPost(raw)).status, 401);
    assert.equal((await rawPost(raw, 'v1,invalid')).status, 401);
    const malformed = '{';
    assert.equal((await rawPost(malformed, signSumoPodWebhook(secret, signatureId, timestamp, malformed))).status, 400);
    const invalidSchema = '{}';
    assert.equal((await rawPost(invalidSchema, signSumoPodWebhook(secret, signatureId, timestamp, invalidSchema))).status, 400);
    assert.deepEqual(await snapshot(), before);
    assert.notEqual((await post('/api/payments/quote', {}, cookie)).status, 500);
    });
    await t.test('rotated signatures verify exact raw body', async () => {
    const id = randomUUID(); const timestamp = Math.floor(Date.now() / 1000);
    const body = '{  "event_type": "payment.test", "data": {} }';
    const signature = signSumoPodWebhook(secret, id, timestamp, body);
    const response = await fetch(root + '/api/payments/sumopod/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': `v1,invalid ${signature}` }, body });
    assert.equal(response.status, 200);
    assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_webhook_event WHERE svix_id=$1', [id])).rows[0].n, 1);
    });
    await t.test('mismatched amount reconciles', async () => {
    assert.equal((await deliver({ ...payload, data: { ...payload.data, amount: 1 } })).status, 200);
    assert.deepEqual((await f.database.query('SELECT order_id, reason FROM payment_reconciliation')).rows, [{ order_id: order.id, reason: 'mismatch' }]);
    });
    await t.test('successful credit and replay', async () => {
    const id = randomUUID(); assert.equal((await deliver(payload, id)).status, 200);
    const paid = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [order.id])).rows[0];
    const ledger = (await f.database.query('SELECT * FROM billing_ledger WHERE id=$1', [paid.ledger_id])).rows[0];
    assert.equal(ledger.amount, row.credits); assert.equal(ledger.tier, 'regular');
    const balances = (await f.database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id=$1 ORDER BY tier', [row.user_id])).rows;
    assert.deepEqual(balances, [{ tier: 'premium', credits: '0' }, { tier: 'regular', credits: row.credits }, { tier: 'unrestricted', credits: '0' }]);
    assert.equal((await f.database.query('SELECT credits FROM customer_balance WHERE user_id=$1', [row.user_id])).rows[0].credits, row.credits);
    const credited = await snapshot();
    assert.equal((await deliver(payload, id)).status, 200);
    assert.deepEqual(await snapshot(), credited);
    assert.equal((await deliver(payload)).status, 200);
    assert.equal((await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'")).rows[0].n, 1);
    assert.equal((await f.database.query('SELECT status FROM payment_order WHERE id=$1', [order.id])).rows[0].status, 'paid');
    });
    await t.test('payment.test is accepted', async () => {
    const before = await snapshot();
    assert.equal((await deliver({ event_type: 'payment.test', data: {} })).status, 200);
    const after = await snapshot();
    assert.equal((after.payment_webhook_event as unknown[]).length, (before.payment_webhook_event as unknown[]).length + 1);
    delete after.payment_webhook_event; delete before.payment_webhook_event;
    assert.deepEqual(after, before);
    });
    const createOrder = async () => {
      const q = await (await post('/api/payments/quote', { amountIdr: 10000, tier: 'premium' }, cookie)).json() as { quoteId: string };
      const created = await (await post('/api/payments/orders', { quoteId: q.quoteId }, cookie)).json() as { id: string };
      const r = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [created.id])).rows[0];
      return { ...payload, data: { ...payload.data, order_id: created.id, payment_id: r.provider_payment_id } };
    };
    await t.test('distinct event concurrency credits once', async () => {
    const concurrent = await createOrder();
    assert.deepEqual((await Promise.all([deliver(concurrent), deliver(concurrent)])).map(r => r.status), [200, 200]);
    assert.equal((await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding' AND tier='premium'")).rows[0].n, 1);
    });
    await t.test('same event concurrency credits once', async () => {
    const same = await createOrder(); const id = randomUUID();
    const balanceBefore = (await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='premium'", [row.user_id])).rows[0].credits;
    const before = (await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'")).rows[0].n;
    assert.deepEqual((await Promise.all([deliver(same, id), deliver(same, id)])).map(r => r.status), [200, 200]);
    assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_webhook_event WHERE svix_id=$1', [id])).rows[0].n, 1);
    assert.equal((await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'")).rows[0].n, before + 1);
    const paid = (await f.database.query('SELECT credits, ledger_id FROM payment_order WHERE id=$1', [same.data.order_id])).rows[0];
    assert.equal((await f.database.query('SELECT amount FROM billing_ledger WHERE id=$1', [paid.ledger_id])).rows[0].amount, paid.credits);
    assert.equal((await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='premium'", [row.user_id])).rows[0].credits, (BigInt(balanceBefore) + BigInt(paid.credits)).toString());
    });
    await t.test('terminal state changes', async () => {
    const failed = await createOrder();
    assert.equal((await deliver({ ...failed, event_type: 'payment.failed', data: { ...failed.data, status: 'failed' } })).status, 200);
    assert.equal((await f.database.query('SELECT status FROM payment_order WHERE id=$1', [failed.data.order_id])).rows[0].status, 'failed');
    const expired = await createOrder();
    assert.equal((await deliver({ ...expired, event_type: 'payment.expired', data: { ...expired.data, status: 'expired' } })).status, 200);
    assert.equal((await f.database.query('SELECT status FROM payment_order WHERE id=$1', [expired.data.order_id])).rows[0].status, 'expired');
    const before = await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'");
    for (const terminal of [failed, expired]) {
      assert.equal((await deliver(terminal)).status, 200);
      assert.equal((await f.database.query('SELECT reason FROM payment_reconciliation WHERE order_id=$1', [terminal.data.order_id])).rows[0].reason, 'late');
    }
    assert.deepEqual(await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'").then(r => r.rows), before.rows);
    for (const status of ['failed', 'expired']) {
      assert.equal((await deliver({ ...payload, event_type: `payment.${status}`, data: { ...payload.data, status } })).status, 200);
      assert.equal((await f.database.query('SELECT status FROM payment_order WHERE id=$1', [order.id])).rows[0].status, 'paid');
    }
    });
    await t.test('wrong identities reconcile', async () => {
    const wrong = await createOrder();
    assert.equal((await deliver({ ...wrong, data: { ...wrong.data, payment_id: randomUUID() } })).status, 200);
    assert.equal((await deliver({ ...wrong, data: { ...wrong.data, order_id: randomUUID() } })).status, 200);
    assert.equal((await deliver({ ...wrong, data: { ...wrong.data, currency: 'USD' } })).status, 200);
    assert.equal((await f.database.query('SELECT status FROM payment_order WHERE id=$1', [wrong.data.order_id])).rows[0].status, 'pending');
    const reasons = (await f.database.query('SELECT reason, currency FROM payment_reconciliation WHERE order_id=$1 ORDER BY currency', [wrong.data.order_id])).rows;
    assert.deepEqual(reasons, [{ reason: 'mismatch', currency: 'IDR' }, { reason: 'mismatch', currency: 'USD' }]);
    });
    await t.test('fee shortfall settles despite a failing alert sink', async () => {
      const event = await createOrder(); const id = randomUUID();
      const before = (await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [row.user_id, 'premium'])).rows[0].credits;
      assert.equal((await deliver({ ...event, data: { ...event.data, fee: 300, net_amount: 9900 } }, id)).status, 200);
      const paid = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [event.data.order_id])).rows[0];
      assert.equal(paid.status, 'paid'); assert.equal(Number(paid.provider_fee_idr), 300); assert.equal(Number(paid.provider_net_idr), 9900);
      assert.equal((await f.database.query('SELECT amount FROM billing_ledger WHERE id=$1', [paid.ledger_id])).rows[0].amount, paid.credits);
      assert.equal((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [row.user_id, 'premium'])).rows[0].credits, (BigInt(before) + BigInt(paid.credits)).toString());
      assert.deepEqual(alerts.at(-1), [`KP-${paid.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`, 300, Number(paid.surcharge_idr)]);
      assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_webhook_event WHERE svix_id=$1', [id])).rows[0].n, 1);
    });
    await t.test('late payment reconciles without credit', async () => {
      fake.configure({ expiresAt: new Date(Date.now() + 1000).toISOString() });
      const event = await createOrder(); fake.configure({});
      await new Promise(resolve => setTimeout(resolve, 1100));
      const latePaidAt = new Date().toISOString();
      const before = await f.database.query('SELECT * FROM customer_tier_balance WHERE user_id=$1 ORDER BY tier', [row.user_id]);
      const id = randomUUID();
      assert.equal((await deliver({ ...event, data: { ...event.data, paid_at: latePaidAt } }, id)).status, 200);
      assert.deepEqual((await f.database.query('SELECT status, ledger_id FROM payment_order WHERE id=$1', [event.data.order_id])).rows[0], { status: 'pending', ledger_id: null });
      assert.equal((await f.database.query('SELECT reason FROM payment_reconciliation WHERE order_id=$1', [event.data.order_id])).rows[0].reason, 'late');
      assert.deepEqual((await f.database.query('SELECT * FROM customer_tier_balance WHERE user_id=$1 ORDER BY tier', [row.user_id])).rows, before.rows);
      assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_webhook_event WHERE svix_id=$1', [id])).rows[0].n, 1);
    });
    await t.test('on-time payment credits after expiry delivery', async () => {
      const expiresAt = new Date(Date.now() + 1000).toISOString();
      fake.configure({ expiresAt });
      const paidAt = new Date().toISOString();
      const event = await createOrder(); fake.configure({});
      const created = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [event.data.order_id])).rows[0];
      assert.ok(Date.parse(paidAt) <= created.expires_at.getTime());
      await new Promise(resolve => setTimeout(resolve, 1100));
      const before = (await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='premium'", [row.user_id])).rows[0].credits;
      const id = randomUUID();
      assert.equal((await deliver({ ...event, data: { ...event.data, paid_at: paidAt } }, id)).status, 200);
      const paid = (await f.database.query('SELECT status, ledger_id FROM payment_order WHERE id=$1', [event.data.order_id])).rows[0];
      assert.equal(paid.status, 'paid');
      const ledger = (await f.database.query("SELECT amount FROM billing_ledger WHERE id=$1 AND kind='funding'", [paid.ledger_id])).rows;
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].amount, created.credits);
      assert.equal((await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='premium'", [row.user_id])).rows[0].credits, (BigInt(before) + BigInt(created.credits)).toString());
      assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_reconciliation WHERE order_id=$1', [event.data.order_id])).rows[0].n, 0);
    });
    await t.test('same-tier held reservation causes balance overflow reconciliation', async () => {
      const event = await createOrder();
      const { createBillingStore } = await import('../../apps/api/src/billing/store.js');
      const store = createBillingStore(f.database);
      await f.database.query("UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id=$1 AND tier='premium'", [row.user_id]);
      await store.setPrice('webhook-overflow', 1000000n, row.user_id);
      await store.reserve({ id: randomUUID(), accountId: row.user_id, model: 'webhook-overflow', inputBound: 1n, outputBound: 0n, tier: 'premium' });
      const before = (await f.database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id=$1 ORDER BY tier', [row.user_id])).rows;
      const ledger = (await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'")).rows[0].n;
      const id = randomUUID(); assert.equal((await deliver(event, id)).status, 200);
      assert.deepEqual((await f.database.query('SELECT status, ledger_id FROM payment_order WHERE id=$1', [event.data.order_id])).rows[0], { status: 'pending', ledger_id: null });
      assert.equal((await f.database.query('SELECT reason FROM payment_reconciliation WHERE order_id=$1', [event.data.order_id])).rows[0].reason, 'balance_overflow');
      assert.deepEqual((await f.database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id=$1 ORDER BY tier', [row.user_id])).rows, before);
      assert.equal((await f.database.query("SELECT count(*)::int AS n FROM billing_ledger WHERE kind='funding'")).rows[0].n, ledger);
      assert.equal((await f.database.query('SELECT count(*)::int AS n FROM payment_webhook_event WHERE svix_id=$1', [id])).rows[0].n, 1);
    });
    await t.test('owner list paginates newest first with exact fields', async () => {
      for (let i = 0; i < 51; i++) await createOrder();
      const get = (query = '') => fetch(root + '/api/owner/payments/provider-orders' + query, { headers: { cookie } });
      assert.equal((await get('?cursor=invalid')).status, 400);
      const firstResponse = await get(); assert.equal(firstResponse.status, 200);
      const first = await firstResponse.json() as { orders: Record<string, unknown>[]; nextCursor: string | null };
      assert.equal(first.orders.length, 50); assert.ok(first.nextCursor);
      const second = await (await get('?cursor=' + first.nextCursor)).json() as typeof first;
      assert.equal(second.nextCursor, null);
      const all = [...first.orders, ...second.orders];
      const expected = (await f.database.query("SELECT id FROM payment_order WHERE provider='sumopod' ORDER BY created_at DESC,id DESC")).rows.map(r => r.id);
      assert.deepEqual(all.map(r => r.id), expected);
      assert.ok(all.some(r => r.feeShortfall === true)); assert.ok(all.some(r => r.feeShortfall === false));
      const fields = ['id','reference','userId','tier','provider','status','amountIdr','baseAmountIdr','surchargeIdr','credits','providerPaymentId','providerStatus','providerFeeIdr','providerNetIdr','feeShortfall','paidAt','createdAt','expiresAt'].sort();
      for (const item of all) {
        assert.deepEqual(Object.keys(item).sort(), fields);
        for (const key of ['id','reference','userId','tier','provider','status','credits','createdAt','expiresAt']) assert.equal(typeof item[key], 'string');
        for (const key of ['amountIdr','baseAmountIdr','surchargeIdr']) assert.equal(typeof item[key], 'number');
        for (const key of ['providerPaymentId','providerStatus','paidAt']) assert.ok(item[key] === null || typeof item[key] === 'string');
        for (const key of ['providerFeeIdr','providerNetIdr']) assert.ok(item[key] === null || typeof item[key] === 'number');
        assert.equal(typeof item.feeShortfall, 'boolean');
      }
    });
    await t.test('owner listing rejects unauthorized requests', async () => {
    assert.equal((await fetch(root + '/api/owner/payments/provider-orders')).status, 401);
    ownerId = undefined;
    assert.equal((await fetch(root + '/api/owner/payments/provider-orders', { headers: { cookie } })).status, 403);
    ownerId = row.user_id;
    assert.equal((await fetch(root + '/api/owner/payments/provider-orders', { headers: { origin: 'https://evil.test' } })).status, 403);
    });
  } finally { await app.close(); await fake.close(); await f.database.end(); }
});
