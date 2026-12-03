import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../apps/api/src/app.js';
import { setup } from '../helpers/setup.js';

test('two customers: verified funding once, completed debit, interrupted refund, private records', { timeout: 15000 }, async () => {
  const f = await setup();
  const origin = 'http://127.0.0.1:3000';
  let confirmed: { provider: string; orderId: string; amountIdr: string; currency: string } | null = null;
  const app = createApp({ auth: f.auth, database: f.database, baseURL: origin,
    payments: { minIdr: 10, maxIdr: 100, creditsPerIdr: 1000000n, presets: [10], gateway: {
      provider: 'test', instructions: async () => 'test-only:QR',
      // Only the test can queue a verified event. HTTP input cannot create one.
      verify: async () => confirmed,
    } },
    streamSource: async function* (_cap, signal) {
      yield 'Hello';
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    },
  });
  const stop = new AbortController();
  try {
    const root = await app.listen({ host: '127.0.0.1', port: 0 });
    const post = (path: string, body: object, cookie = '') => fetch(root + path, { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const get = (path: string, cookie: string) => fetch(root + path, { headers: { cookie } });
    async function register(email: string) {
      const creds = { email, password: 'fixture-password-123' };
      assert.ok((await post('/api/auth/sign-up/email', { ...creds, name: email })).ok);
      const mail = f.messages.find(m => m.to === email)!;
      const verify = new URL(mail.url);
      const checked = await fetch(root + verify.pathname + verify.search, { redirect: 'manual' });
      assert.ok(checked.ok || checked.status === 302);
      const login = await post('/api/auth/sign-in/email', creds);
      assert.equal(login.status, 200);
      return login.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
    }
    const a = await register('a@example.test'), b = await register('b@example.test');
    assert.equal((await post('/api/payments/quote', { amountIdr: 10 })).status, 401);
    const quote = await (await post('/api/payments/quote', { amountIdr: 10 }, a)).json();
    assert.equal(quote.credits, '10');
    assert.equal((await post('/api/payments/orders', { quoteId: quote.quoteId }, b)).status, 404);
    const order = await (await post('/api/payments/orders', { quoteId: quote.quoteId }, a)).json();
    assert.equal(order.status, 'pending');
    assert.equal((await post('/api/payments/confirmations', { orderId: order.id }, a)).status, 401);
    confirmed = { provider: 'test', orderId: order.id, amountIdr: '10', currency: 'IDR' };
    const confirmations = await Promise.all([post('/api/payments/confirmations', {}), post('/api/payments/confirmations', {})]);
    confirmed = null;
    assert.deepEqual(confirmations.map(r => r.status), [200, 200]);
    const balance = async (cookie: string) => (await (await get('/api/balance', cookie)).json()).availableCredits;
    assert.equal(await balance(a), '10');
    const id = (await f.database.query('SELECT id FROM "user" WHERE email=$1', ['a@example.test'])).rows[0].id;
    await f.database.query("INSERT INTO billing_price (model,multiplier,owner_id) VALUES ('fixture-enabled',1000000,$1)", [id]);
    const key = await (await post('/api/keys', {}, a)).json();
    const chat = (stream: boolean) => fetch(root + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }], stream }), signal: stream ? stop.signal : undefined });
    assert.equal((await chat(false)).status, 200);
    assert.equal(await balance(a), '5');
    const stream = await chat(true);
    assert.equal(stream.status, 200);
    assert.equal((await stream.body!.getReader().read()).done, false);
    stop.abort();
    for (let i = 0; i < 100 && await balance(a) !== '5'; i++) await delay(10);
    assert.equal(await balance(a), '5');
    const history = (await (await get('/api/history/calls', a)).json()).items;
    assert.deepEqual(history.map((r: {status: string; creditsDeducted: string}) => [r.status, r.creditsDeducted]), [['interrupted','0'], ['completed','5']]);
    const ledger = await f.database.query('SELECT id,kind,amount FROM billing_ledger WHERE user_id=$1 ORDER BY amount DESC', [id]);
    assert.deepEqual(ledger.rows.map(r => [r.kind,r.amount]), [['funding','10000000'],['charge','-5000000']]);
    assert.equal(history[1].ledgerEntryId, ledger.rows[1].id);
    assert.equal(await balance(b), '0');
    await f.database.query("UPDATE customer_tier_balance SET credits=-1234000000 WHERE user_id=$1 AND tier='premium'", [id]);
    const negative = await get('/api/balance', a);
    assert.equal(negative.status, 200);
    assert.equal((await negative.json()).balances.premium, '-1234');
    assert.deepEqual(await (await get('/api/keys', b)).json(), []);
    assert.deepEqual((await (await get('/api/history/calls', b)).json()).items, []);
    assert.deepEqual((await (await get('/api/payments/orders', b)).json()).items, []);
    assert.equal((await get('/api/payments/orders/' + order.id, b)).status, 404);
  } finally { stop.abort(); await app.close(); await f.database.end(); }
});
