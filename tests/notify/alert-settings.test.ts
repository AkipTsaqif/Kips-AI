import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { setup } from '../helpers/setup.js';
import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';
import { createApp } from '../../apps/api/src/app.js';
import { createAlertService } from '../../apps/api/src/notify/alerts.js';
import { createAlertTriggers } from '../../apps/api/src/notify/triggers.js';
import { DEFAULT_ALERT_SETTINGS } from '../../apps/api/src/notify/settings.js';

const f = await setup();
const origin = 'http://127.0.0.1:3000';
const credentials = { name: 'Owner', email: 'settings-owner@example.test', password: 'test-password-123' };
const customerCredentials = { name: 'Customer', email: 'settings-customer@example.test', password: 'test-password-123' };
async function signup(input: typeof credentials) {
  const user = (await f.auth.api.signUpEmail({ body: input })).user;
  const token = new URL(f.messages.find(m => m.to === input.email)!.url).searchParams.get('token')!;
  await f.auth.api.verifyEmail({ query: { token } });
  return user;
}
const owner = await signup(credentials);
const customer = await signup(customerCredentials);
const { key } = await f.keys.create(customer.id);
const service = createAlertService({ database: f.database });
const triggers = createAlertTriggers(service);
let app: ReturnType<typeof createApp>;
let server: Server;
let root: string;
let ownerCookie: string;
let customerCookie: string;

before(async () => {
  await f.database.query('INSERT INTO billing_price(model,multiplier,owner_id) VALUES ($1,1000000,$2)', ['fixture-model', owner.id]);
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const usage = { prompt_tokens: 103000, completion_tokens: 1, total_tokens: 103001 };
    res.end(JSON.stringify(req.url?.endsWith('/embeddings')
      ? { object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1] }], model: 'fixture-model', usage }
      : { id: 'upstream', object: 'chat.completion', model: 'fixture-model', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: owner.id, upstreamSecret: 'test-secret-at-least-32-characters-long', omniRoute: { model: 'fixture-model', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fake', inputBound: 1000, outputBound: 100 }, payments: { minIdr: 10000, maxIdr: 10000, presets: [10000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS } }, alerts: triggers });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  async function login(input: typeof credentials) {
    const response = await fetch(root + '/api/auth/sign-in/email', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    assert.equal(response.status, 200);
    return response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  }
  ownerCookie = await login(credentials);
  customerCookie = await login(customerCredentials);
});
after(async () => {
  await app?.close();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  service.stop();
  await f.database.end();
});
const settingsPath = '/api/owner/alert-settings';
function get(cookie = ownerCookie) { return fetch(root + settingsPath, { headers: { cookie } }); }
function post(body: unknown, cookie = ownerCookie, requestOrigin: string | undefined = origin) {
  return fetch(root + settingsPath, { method: 'POST', headers: { cookie, ...(requestOrigin ? { origin: requestOrigin } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('owner settings defaults, authorization, validation and append-only latest version', async () => {
  assert.deepEqual(await (await get()).json(), { current: null, defaults: DEFAULT_ALERT_SETTINGS });
  assert.equal((await get(customerCookie)).status, 403);
  assert.equal((await post(DEFAULT_ALERT_SETTINGS, customerCookie)).status, 403);
  assert.equal((await post(DEFAULT_ALERT_SETTINGS, ownerCookie, '')).status, 403);
  assert.equal((await post({ ...DEFAULT_ALERT_SETTINGS, overageSpikeTokens: -1 })).status, 400);
  const first = { ...DEFAULT_ALERT_SETTINGS, overageSpikeTokens: 500 };
  assert.equal((await post(first)).status, 201);
  const second = { ...first, overageSpikeTokens: 200, negativeBalanceAlertsEnabled: false };
  assert.equal((await post(second)).status, 201);
  const current = (await (await get()).json()).current;
  assert.deepEqual({ overageSpikeTokens: current.overageSpikeTokens, overageAlertsEnabled: current.overageAlertsEnabled, negativeBalanceAlertsEnabled: current.negativeBalanceAlertsEnabled }, second);
  assert.equal(current.ownerAccountId, owner.id);
  assert.equal(Number((await f.database.query('SELECT count(*) AS n FROM owner_alert_setting')).rows[0].n), 2);
  await assert.rejects(f.database.query('UPDATE owner_alert_setting SET overage_spike_tokens=1'), /append-only/);
  await assert.rejects(f.database.query('DELETE FROM owner_alert_setting'), /append-only/);
});

test('settings immediately govern settlement alerts for chat and embeddings', async () => {
  async function run(settings: typeof DEFAULT_ALERT_SETTINGS, expectedOverage: number, expectedNegative: number, embeddings = false) {
    assert.equal((await post(settings)).status, 201);
    await f.database.query('DELETE FROM owner_alert');
    await f.database.query("UPDATE customer_tier_balance SET credits=2000000000 WHERE user_id=$1 AND tier='regular'", [customer.id]);
    await f.database.query('UPDATE customer_balance SET credits=2000000000 WHERE user_id=$1', [customer.id]);
    const response = await fetch(root + (embeddings ? '/v1/embeddings' : '/v1/chat/completions'), { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(embeddings ? { model: 'fixture-model', input: 'hello' } : { model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }] }) });
    assert.equal(response.status, 200, await response.text());
    await new Promise(resolve => setTimeout(resolve, 200));
    const rows = (await f.database.query("SELECT kind FROM owner_alert WHERE kind IN ('overage_spike','negative_balance')")).rows;
    assert.equal(rows.filter(r => r.kind === 'overage_spike').length, expectedOverage);
    assert.equal(rows.filter(r => r.kind === 'negative_balance').length, expectedNegative);
  }
  const base = { ...DEFAULT_ALERT_SETTINGS, negativeBalanceAlertsEnabled: false };
  await run({ ...base, overageSpikeTokens: 200000 }, 0, 0);
  await run({ ...base, overageSpikeTokens: 1 }, 1, 0);
  await run({ ...base, overageSpikeTokens: 1, overageAlertsEnabled: false }, 0, 0);
  await run({ ...base, overageSpikeTokens: 0 }, 0, 0);
  await run({ ...base, overageSpikeTokens: 1 }, 1, 0, true);
});
