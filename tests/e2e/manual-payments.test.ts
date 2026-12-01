import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';
import { createApp } from '../../apps/api/src/app.js';

test('ShopeePay manual orders: real sessions, no callback credit, only the reconciled account is funded', async () => {
  const f = await setup();
  const origin = 'http://127.0.0.1:3000';
  async function user(email: string) {
    const body = { name: email, email, password: 'local-fixture-password' };
    const { user } = await f.auth.api.signUpEmail({ body });
    const token = new URL(f.messages.find(m => m.to === email)!.url).searchParams.get('token')!;
    await f.auth.api.verifyEmail({ query: { token } });
    return { id: user.id, body };
  }
  const owner = await user('owner@example.test'), a = await user('a@example.test'), b = await user('b@example.test');
  const app = createApp({ database: f.database, auth: f.auth, baseURL: origin, ownerAccountId: owner.id, payments: { minIdr: 10000, maxIdr: 10000, presets: [10000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS } } });
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const post = (path: string, body: object, cookie = '') => fetch(root + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const get = (path: string, cookie: string) => fetch(root + path, { headers: { cookie } });
    async function login(account: typeof a) {
      const response = await post('/api/auth/sign-in/email', account.body);
      assert.equal(response.status, 200);
      return response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    }
    const oc = await login(owner), ac = await login(a), bc = await login(b);
    async function order(cookie: string) {
      const quote = await (await post('/api/payments/quote', { amountIdr: 10000 }, cookie)).json();
      const response = await post('/api/payments/orders', { quoteId: quote.quoteId }, cookie);
      assert.equal(response.status, 201);
      return response.json();
    }
    const x = await order(ac), y = await order(bc);
    assert.equal(x.manualReview, true); assert.ok(x.qrisPayload); assert.equal(x.qrisPayload, y.qrisPayload); assert.notEqual(x.id,y.id);
    const claim = `/api/payments/orders/${x.id}/claim`, queue = '/api/owner/payments/claims';
    const reference = 'SYNTHETIC-RECEIPT-12345';
    const approve = { transactionRef: reference, amountIdr: 10000 };
    assert.equal((await post('/api/payments/confirmations', { orderId: x.id, ...approve }, ac)).ok, false);
    assert.equal((await post(claim, { payerReference: reference }, bc)).ok, false);
    assert.ok((await post(claim, { payerReference: reference }, ac)).ok);
    const detail = await (await get(`/api/payments/orders/${x.id}`, ac)).json();
    assert.equal(detail.status, 'claimed'); assert.equal(detail.qrisPayload, null);
    assert.equal((await get(queue, ac)).status, 403);
    const path = `${queue}/${x.id}/approve`;
    assert.equal((await post(path, approve, ac)).status, 403);
    assert.equal((await (await get('/api/balance', ac)).json()).availableCredits, '0');
    assert.equal((await (await get(queue, oc)).json()).items[0].orderId, x.id);
    const approved = await Promise.all([post(path, approve, oc), post(path, approve, oc)]);
    assert.ok(approved.every(r => r.ok));
    assert.equal((await (await get('/api/balance', ac)).json()).availableCredits, '10');
    assert.equal((await (await get('/api/balance', bc)).json()).availableCredits, '0');
    assert.equal((await (await get(`/api/payments/orders/${x.id}`, ac)).json()).status, 'paid');
    assert.equal((await (await get(`/api/payments/orders/${y.id}`, bc)).json()).status, 'pending');
    assert.equal((await f.database.query("SELECT count(*) FROM billing_ledger WHERE kind='funding'")).rows[0].count, '1');
  } finally { await app.close(); await f.database.end(); }
});
