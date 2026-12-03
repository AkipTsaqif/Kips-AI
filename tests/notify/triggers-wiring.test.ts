import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { setup } from '../helpers/setup.js';
import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';
import { createApp } from '../../apps/api/src/app.js';
import { createAlertService } from '../../apps/api/src/notify/alerts.js';
import { createAlertTriggers } from '../../apps/api/src/notify/triggers.js';
import { DEFAULT_OVERAGE_SPIKE_TOKENS } from '../../apps/api/src/notify/settings.js';

const f = await setup();
const origin = 'http://127.0.0.1:3000';
const email = 'wiring@example.test';
const credentials = { name: 'Wiring', email, password: 'test-password-123' };
const user = (await f.auth.api.signUpEmail({ body: credentials })).user;
const token = new URL(f.messages.find(m => m.to === email)!.url).searchParams.get('token')!;
await f.auth.api.verifyEmail({ query: { token } });
const { key } = await f.keys.create(user.id);
const service = createAlertService({ database: f.database });
const triggers = createAlertTriggers(service);
let app: ReturnType<typeof createApp>;
let server: Server;
let root: string;
let throwAlerts = false;
const prompt = 'private prompt never put in owner alerts';

before(async () => {
  await f.database.query('INSERT INTO billing_price(model,multiplier,owner_id) VALUES ($1,1000000,$2)', ['fixture-model', user.id]);
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'upstream', object: 'chat.completion', model: 'fixture-model', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: DEFAULT_OVERAGE_SPIKE_TOKENS + 2000, completion_tokens: 1, total_tokens: DEFAULT_OVERAGE_SPIKE_TOKENS + 2001 } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const options = { auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: user.id, upstreamSecret: 'test-secret-at-least-32-characters-long', omniRoute: { model: 'fixture-model', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fake', inputBound: 1000, outputBound: 100 }, payments: { minIdr: 10000, maxIdr: 10000, presets: [10000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS } } };
  app = createApp({ ...options, alerts: { ...triggers, onNegativeBalance: (...args) => { if (throwAlerts) throw new Error('alert unavailable'); return triggers.onNegativeBalance(...args); }, onOverageSpike: (...args) => { if (throwAlerts) throw new Error('alert unavailable'); return triggers.onOverageSpike(...args); } } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
});
after(async () => {
  await app?.close();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  service.stop();
  await f.database.end();
});
async function fund() {
  await f.database.query("UPDATE customer_tier_balance SET credits=2000000000 WHERE user_id=$1 AND tier='regular'", [user.id]);
  await f.database.query('UPDATE customer_balance SET credits=2000000000 WHERE user_id=$1', [user.id]);
}
const chat = (base = root) => fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-model', messages: [{ role: 'user', content: prompt }] }) });
async function waitFor(kind: string) {
  for (let i = 0; i < 100; i++) {
    const rows = (await f.database.query('SELECT * FROM owner_alert WHERE kind=$1 AND acknowledged_at IS NULL', [kind])).rows;
    if (rows.length) return rows;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`No ${kind} alert`);
}

test('settlement creates deduplicated masked negative balance and overage alerts', async () => {
  await fund();
  assert.equal((await chat()).status, 200);
  const negative = await waitFor('negative_balance');
  assert.equal(negative.length, 1);
  assert.equal(negative[0].payload.customerEmailMasked, 'w***@e***.test');
  assert.ok(negative[0].payload.balance < 0);
  assert.ok(!JSON.stringify(negative[0]).includes(prompt));
  const overage = await waitFor('overage_spike');
  assert.equal(overage.length, 1);
  assert.ok(overage[0].payload.overageTokens >= DEFAULT_OVERAGE_SPIKE_TOKENS);
  await fund();
  assert.equal((await chat()).status, 200);
  // Wait for the second settlement's fire-and-forget callbacks to run.
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await waitFor('negative_balance')).length, 1);
  assert.equal((await waitFor('overage_spike')).length, 1);
});

test('manual payment claim creates payment waiting alert', async () => {
  const post = (path: string, body: object, cookie = '') => fetch(root + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const login = await post('/api/auth/sign-in/email', credentials);
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const quote = await (await post('/api/payments/quote', { amountIdr: 10000 }, cookie)).json();
  const orderResponse = await post('/api/payments/orders', { quoteId: quote.quoteId }, cookie);
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  assert.equal((await post(`/api/payments/orders/${order.id}/claim`, {}, cookie)).status, 201);
  const alerts = await waitFor('payment_waiting');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].payload.customerEmailMasked, 'w***@e***.test');
  assert.equal(alerts[0].payload.amountIdr, order.amountIdr);
});

test('throwing settlement hooks do not fail customer request', async () => {
  await fund();
  throwAlerts = true;
  assert.equal((await chat()).status, 200);
});
