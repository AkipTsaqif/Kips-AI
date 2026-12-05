// Customer playground (session-billed) and owner model tests (free, logged).
// The upstream is a fake loopback OmniRoute owned by this test (port 0, closed
// through its handle). No real OmniRoute is contacted.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

const SECRET = 'playground-test-secret-at-least-32-chars';
const KEYS = { regular: 'sk-regular-playground-0001', premium: 'sk-premium-playground-0002' };
const origin = 'http://127.0.0.1:3000';

type Seen = { path: string; auth?: string; body?: Record<string, unknown> };
const seen: Seen[] = [];
let failChat = false;

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

let upstream: Server;
let upstreamURL = '';
const f = await setup();
let app: ReturnType<typeof createApp>;
let root = '';
let owner = '', customer = '', customerId = '', ownerId = '';

before(async () => {
  upstream = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://x').pathname;
    const entry: Seen = { path, auth: request.headers.authorization };
    if (request.method === 'POST') entry.body = JSON.parse(await readBody(request));
    seen.push(entry);
    const tier = request.headers.authorization === `Bearer ${KEYS.regular}` ? 'regular' : request.headers.authorization === `Bearer ${KEYS.premium}` ? 'premium' : null;
    if (!tier) { response.writeHead(401).end(); return; }
    if (path === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: tier === 'regular' ? [{ id: 'mini' }] : [{ id: 'big' }] }));
      return;
    }
    if (path === '/v1/chat/completions') {
      if (failChat) { response.writeHead(500).end('{"error":"upstream down"}'); return; }
      const messages = entry.body?.messages as { role: string; content: string }[];
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'up', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: `${entry.body?.model} saw ${messages.length} messages` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      }));
      return;
    }
    response.writeHead(404).end();
  });
  upstream.listen({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address for the fake upstream');
  upstreamURL = `http://127.0.0.1:${address.port}/v1`;

  app = f.createTestApp();
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  owner = await register('owner@play.test');
  customer = await register('customer@play.test');
  ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['owner@play.test'])).rows[0].id;
  customerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['customer@play.test'])).rows[0].id;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: SECRET });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  for (const tier of ['regular', 'premium'] as const) {
    const saved = await post(`/api/owner/upstreams/${tier}`, { baseURL: upstreamURL, apiKey: KEYS[tier], inputBound: 100, outputBound: 50 }, owner, 'PUT');
    assert.equal(saved.status, 200, `connect ${tier}`);
  }
});

after(async () => {
  await app?.close();
  await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  await f.database.end();
});

function post(path: string, body: object, cookie = '', method = 'POST', requestOrigin: string | null = origin) {
  return fetch(root + path, { method, headers: { 'content-type': 'application/json', ...(requestOrigin ? { origin: requestOrigin } : {}), cookie }, body: JSON.stringify(body) });
}
const get = (path: string, cookie = '') => fetch(root + path, { headers: { cookie } });

async function register(email: string) {
  assert.equal((await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' })).status, 200);
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}

const balances = async () => Object.fromEntries((await f.database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id = $1', [customerId])).rows.map(r => [r.tier, r.credits]));
const counts = async () => (await f.database.query("SELECT (SELECT count(*) FROM billing_reservation)::int AS reservations, (SELECT count(*) FROM billing_ledger WHERE kind = 'charge')::int AS charges")).rows[0];

test('owner tests a model for free; the test is logged and never touches balances or billing', async () => {
  const before = { balances: await balances(), counts: await counts() };
  seen.length = 0;
  const response = await post('/api/owner/model-tests', { model: 'kips/pre/big', mode: 'basic' }, owner);
  assert.equal(response.status, 200);
  const result = await response.json() as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.equal(result.tier, 'premium');
  assert.equal(result.reply, 'big saw 1 messages');
  assert.equal(result.inputTokens, 7);
  assert.equal(result.outputTokens, 3);
  assert.equal(typeof result.latencyMs, 'number');
  // Goes to the tier's own key, with the small owner-test cap.
  assert.equal(seen.length, 1);
  assert.equal(seen[0].auth, `Bearer ${KEYS.premium}`);
  assert.equal(seen[0].body?.model, 'big');
  assert.equal(seen[0].body?.max_tokens, 50, 'never above the tier output bound');
  assert.deepEqual(await balances(), before.balances);
  assert.deepEqual(await counts(), before.counts);

  // A failing upstream is reported and logged, not thrown.
  failChat = true;
  const failed = await (await post('/api/owner/model-tests', { model: 'kips/reg/mini', mode: 'basic' }, owner)).json() as Record<string, unknown>;
  failChat = false;
  assert.equal(failed.ok, false);
  assert.match(String(failed.error), /HTTP 500/);

  const log = await (await get('/api/owner/model-tests', owner)).json() as { items: Record<string, unknown>[] };
  assert.deepEqual(log.items.map(item => [item.model, item.tier, item.ok]), [['kips/reg/mini', 'regular', false], ['kips/pre/big', 'premium', true]]);
  assert.equal(log.items[1].replyPreview, null, 'replies are not persisted');
  assert.equal(JSON.stringify(log).includes(KEYS.premium), false);

  // Unknown model, customers, foreign origin, append-only log.
  assert.equal((await post('/api/owner/model-tests', { model: 'nope' }, owner)).status, 404);
  assert.equal((await post('/api/owner/model-tests', { model: 'kips/pre/big' }, customer)).status, 403);
  assert.equal((await get('/api/owner/model-tests', customer)).status, 403);
  assert.equal((await post('/api/owner/model-tests', { model: 'kips/pre/big' }, owner, 'POST', 'http://evil.test')).status, 403);
  await assert.rejects(f.database.query('DELETE FROM owner_model_test'), /append-only/);
});

test('customer playground is billed to the model tier like an API call and marked in history', async () => {
  const ask = (model: string, messages: object[]) => post('/api/playground/completions', { model, messages }, customer);
  // Needs a price and tokens in that tier.
  assert.equal((await ask('kips/reg/mini', [{ role: 'user', content: 'hi' }])).status, 503, 'no price yet');
  for (const model of ['kips/reg/mini', 'kips/pre/big']) assert.equal((await post('/api/owner/prices', { model, multiplier: '2' }, owner)).status, 201);
  assert.equal((await ask('kips/pre/big', [{ role: 'user', content: 'hi' }])).status, 402, 'no premium tokens');
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE user_id = $1 AND tier = 'premium'", [customerId]);

  seen.length = 0;
  const response = await ask('kips/pre/big', [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'again' }]);
  assert.equal(response.status, 200);
  const reply = await response.json() as { choices: { message: { content: string } }[]; usage: { total_tokens: number }; kips: { tier: string; latencyMs: number } };
  assert.equal(reply.choices[0].message.content, 'kips/pre/big saw 4 messages', 'whole conversation is sent');
  assert.equal(reply.usage.total_tokens, 10);
  assert.equal(reply.kips.tier, 'premium');
  assert.equal(seen[0].auth, `Bearer ${KEYS.premium}`);
  assert.equal(seen[0].body?.max_tokens, 50);
  // 10 tokens Ã— multiplier 2 = 20 tokens from Premium only.
  const after = await balances();
  assert.equal(after.premium, String(1000000000 - 20_000_000));
  assert.equal(after.regular, '0');
  const history = await (await get('/api/history/calls', customer)).json() as { items: { model: string; tier: string; source: string; creditsDeducted: string }[] };
  assert.deepEqual(history.items.map(item => [item.model, item.tier, item.source, item.creditsDeducted]), [['kips/pre/big', 'premium', 'playground', '20']]);

  // Session-only and same-origin; streaming is refused; reservation source is frozen.
  assert.equal((await post('/api/playground/completions', { model: 'kips/pre/big', messages: [{ role: 'user', content: 'x' }] })).status, 401);
  assert.equal((await post('/api/playground/completions', { model: 'kips/pre/big', messages: [{ role: 'user', content: 'x' }] }, customer, 'POST', null)).status, 403);
  assert.equal((await post('/api/playground/completions', { model: 'kips/pre/big', stream: true, messages: [{ role: 'user', content: 'x' }] }, customer)).status, 400);
  assert.equal((await ask('nope', [{ role: 'user', content: 'x' }])).status, 404);
  await assert.rejects(f.database.query("UPDATE billing_reservation SET source = 'api'"), /invalid billing reservation transition/);

  // API calls are still recorded as 'api'.
  const { key } = await f.keys.create(customerId);
  const api = await fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'kips/pre/big', messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(api.status, 200);
  const sources = (await (await get('/api/history/calls', customer)).json() as { items: { source: string }[] }).items.map(item => item.source);
  assert.deepEqual(sources, ['api', 'playground']);

  // Upstream failure releases the hold: no charge.
  const beforeFail = (await balances()).premium;
  failChat = true;
  assert.equal((await ask('kips/pre/big', [{ role: 'user', content: 'x' }])).status, 502);
  failChat = false;
  assert.equal((await balances()).premium, beforeFail);
});
