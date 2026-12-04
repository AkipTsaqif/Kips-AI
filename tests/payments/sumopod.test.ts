import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPayment, sumopodSurcharge } from '../../apps/api/src/payments/sumopod.js';
import { Webhook } from 'svix';
import { randomBytes } from 'node:crypto';
import { fakeSumoPod, signSumoPodWebhook } from '../helpers/fake-sumopod.js';

test('surcharge rounds up in integer rupiah', () => {
  for (const [base, expected] of [[1000, 100], [10000, 200], [50000, 900], [1000000, 18000], [1000000000, 18000000]]) assert.equal(sumopodSurcharge(base, { feeBps: 130, leewayBps: 50, fixedIdr: 0 }), expected);
  assert.equal(sumopodSurcharge(10000, { feeBps: 130, leewayBps: 50, fixedIdr: 21 }), 300);
  for (const base of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => sumopodSurcharge(base, { feeBps: 1, leewayBps: 0, fixedIdr: 0 }));
  assert.throws(() => sumopodSurcharge(Number.MAX_SAFE_INTEGER, { feeBps: Number.MAX_SAFE_INTEGER, leewayBps: 0, fixedIdr: 0 }));
});

test('create payment sends expected request and sanitizes failures', async () => {
  const fake = await fakeSumoPod();
  try {
    const config = { baseUrl: fake.baseUrl, apiKey: 'fixture-key', timeoutMs: 500, returnBaseUrl: 'https://kips.test', feeBps: 130, leewayBps: 50, fixedIdr: 0 };
    const order = { id: 'order-1', amountIdr: 10200 };
    assert.equal((await createPayment(config, order)).url, 'https://example.test/pay');
    assert.equal(fake.requests[0].headers['x-api-key'], config.apiKey);
    assert.deepEqual(fake.requests[0].body, { order_id: 'order-1', amount: 10200, currency: 'IDR', expires_in_hours: 1, success_return_url: 'https://kips.test/top-up?order=order-1', cancel_return_url: 'https://kips.test/top-up?order=order-1', payment_method_type_code: 'QRIS' });
    const valid = { payment_id: '11111111-1111-4111-8111-111111111111', order_id: order.id, amount: order.amountIdr, fee: 100, net_amount: 10100, payment_link_url: 'https://example.test/pay', status: 'pending', expires_at: new Date(Date.now() + 3600000).toISOString() };
    for (const field of [{ payment_link_url: 'http://example.test' }, { payment_link_url: 'invalid' }, { expires_at: 'tomorrow' }, { expires_at: '2020-01-01T00:00:00Z' }, { expires_at: '2030-02-30T00:00:00Z' }, { order_id: 'wrong' }, { amount: 1 }, { payment_id: 'bad' }, { fee: -1 }, { net_amount: -1 }, { status: 'paid' }]) { fake.configure({ response: { ...valid, ...field } }); await assert.rejects(createPayment(config, order), { message: 'payments_unavailable' }); }
    for (const options of [{ status: 500, response: 'fixture-key' }, { response: 'not json' }, { delay: 700 }]) {
      fake.configure(options);
      await assert.rejects(createPayment(config, order), { message: 'payments_unavailable' });
    }
  } finally { await fake.close(); }
});

test('orders persist provider details, retry safely and roll back failed creation', async () => {
  const { setup } = await import('../helpers/setup.js');
  const { createApp } = await import('../../apps/api/src/app.js');
  const { createSumoPodGateway } = await import('../../apps/api/src/payments/sumopod.js');
  const f = await setup();
  const fake = await fakeSumoPod();
  const origin = 'http://127.0.0.1:3000';
  const app = createApp({ auth: f.auth, database: f.database, baseURL: origin, payments: { minIdr: 1000, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000n, gateway: createSumoPodGateway({ baseUrl: fake.baseUrl, apiKey: 'fixture-key', timeoutMs: 100, returnBaseUrl: origin, feeBps: 130, leewayBps: 50, fixedIdr: 0 }) } });
  const root = await app.listen({ host: '127.0.0.1', port: 0 });
  const post = (path: string, body: object, cookie = '') => fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body) });
  try {
    await post('/api/auth/sign-up/email', { name: 'Customer', email: 'sumopod@example.test', password: 'password-12345' });
    const url = new URL(f.messages.at(-1)!.url);
    await fetch(root + url.pathname + url.search, { redirect: 'manual' });
    const login = await post('/api/auth/sign-in/email', { email: 'sumopod@example.test', password: 'password-12345' });
    const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const quote = await (await post('/api/payments/quote', { amountIdr: 10000 }, cookie)).json() as { quoteId: string; surchargeIdr: number; credits: string };
    assert.equal(quote.surchargeIdr, 200); assert.equal(quote.credits, '10');
    const options = await (await fetch(root + '/api/payments/options', { headers: { cookie } })).json() as any;
    assert.equal(options.provider, 'sumopod'); assert.equal(options.feeSettings.feeBps, 130);
    fake.configure({ delay: 30 });
    const created = await post('/api/payments/orders', { quoteId: quote.quoteId }, cookie);
    assert.equal(created.status, 201);
    const order = await created.json() as { id: string; amountIdr: number; baseAmountIdr: number; surchargeIdr: number; paymentUrl: string; expiresAt: string; credits: string };
    assert.equal(order.amountIdr, 10200); assert.equal(order.baseAmountIdr, 10000); assert.equal(order.surchargeIdr, 200); assert.equal(order.paymentUrl, 'https://example.test/pay');
    assert.equal(order.credits, quote.credits);
    assert.ok(Date.parse(order.expiresAt) - Date.now() > 3500000);
    const row = (await f.database.query('SELECT * FROM payment_order WHERE id=$1', [order.id])).rows[0];
    assert.equal(order.expiresAt, (fake.responses[0] as { expires_at: string }).expires_at); assert.equal(row.expires_at.toISOString(), order.expiresAt); assert.match(row.provider_payment_id, /^[0-9a-f-]{36}$/); assert.equal(row.provider_fee_idr, '100'); assert.equal(row.provider_net_idr, '10100');
    assert.equal((await post('/api/payments/orders', { quoteId: quote.quoteId }, cookie)).status, 200);
    assert.equal(fake.requests.length, 1);
    for (const column of ['base_amount_idr', 'surcharge_idr', 'provider_payment_id', 'provider_link_url']) await assert.rejects(f.database.query(`UPDATE payment_order SET status='paid', ${column}=${column === 'provider_payment_id' || column === 'provider_link_url' ? "'changed'" : '1'} WHERE id=$1`, [order.id]), /invalid payment order transition/);
    await f.database.query("INSERT INTO billing_ledger (id,user_id,amount,kind) SELECT 'sumo-ledger',user_id,100,'funding' FROM payment_order WHERE id=$1", [order.id]);
    await f.database.query("UPDATE payment_order SET status='paid', ledger_id='sumo-ledger', provider_fee_idr=123, provider_net_idr=10077, provider_status='completed', paid_at=now() WHERE id=$1", [order.id]);
    for (const options of [{ status: 500, response: 'fixture-key' }, { response: 'invalid json' }, { delay: 250 }]) {
      fake.configure(options);
      const q = await (await post('/api/payments/quote', { amountIdr: 10000 }, cookie)).json() as { quoteId: string };
      const failed = await post('/api/payments/orders', { quoteId: q.quoteId }, cookie);
      assert.equal(failed.status, 503); assert.deepEqual(await failed.json(), { error: 'payments_unavailable' });
      assert.equal((await f.database.query('SELECT id FROM payment_order WHERE quote_id=$1', [q.quoteId])).rowCount, 0);
      const failedId = fake.requests.at(-1)!.body.order_id;
      fake.configure({ delay: 20 });
      const replies = await Promise.all([post('/api/payments/orders', { quoteId: q.quoteId }, cookie), post('/api/payments/orders', { quoteId: q.quoteId }, cookie)]);
      assert.deepEqual(replies.map(r => r.status).sort(), [200, 201]);
      const orders = await Promise.all(replies.map(r => r.json())) as { id: string }[];
      assert.equal(orders[0].id, orders[1].id); assert.notEqual(orders[0].id, failedId);
      assert.equal((await f.database.query('SELECT id FROM payment_order WHERE quote_id=$1', [q.quoteId])).rowCount, 1);
    }
  } finally { await app.close(); await f.database.end(); await fake.close(); }
});

test('fake webhook signatures verify with official svix', () => {
  const secret = 'whsec_' + randomBytes(32).toString('base64'), id = 'msg_fixture', timestamp = Math.floor(Date.now() / 1000), body = JSON.stringify({ event_type: 'payment.test' });
  assert.doesNotThrow(() => new Webhook(secret).verify(body, { 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': signSumoPodWebhook(secret, id, timestamp, body) }));
});
