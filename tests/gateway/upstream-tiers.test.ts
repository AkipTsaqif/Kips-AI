// Owner-configured OmniRoute tier: key storage, /v1/models loading, and customer
// routing through the stored key. The upstream is a fake loopback server owned by
// this test (port 0, closed through its handle). No real OmniRoute is contacted.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';
import { openApiKey, sealApiKey } from '../../apps/api/src/gateway/upstream.js';

const SECRET = 'upstream-test-secret-at-least-32-characters';
const REGULAR_KEY = 'sk-regular-test-key-0001';
const origin = 'http://127.0.0.1:3000';

type Seen = { path: string; auth?: string; body?: Record<string, unknown> };
const seen: Seen[] = [];
let modelsResponse: { status: number; body: unknown } = { status: 200, body: { object: 'list', data: [{ id: 'gpt-mini', object: 'model', owned_by: 'openai' }, { id: 'combo/regular', object: 'model', owned_by: 'combo' }] } };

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

before(async () => {
  upstream = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://x').pathname;
    const entry: Seen = { path, auth: request.headers.authorization };
    if (request.method === 'POST') entry.body = JSON.parse(await readBody(request));
    seen.push(entry);
    if (request.headers.authorization !== `Bearer ${REGULAR_KEY}`) { response.writeHead(401).end('{"error":"bad key"}'); return; }
    if (path === '/v1/models') { response.writeHead(modelsResponse.status, { 'content-type': 'application/json' }).end(JSON.stringify(modelsResponse.body)); return; }
    if (path === '/v1/chat/completions') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'up', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: `hello from ${entry.body?.model}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }));
      return;
    }
    response.writeHead(404).end();
  });
  upstream.listen({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address for the fake upstream');
  upstreamURL = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await app?.close();
  await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  await f.database.end();
});

const post = (path: string, body: object, cookie = '', method = 'POST') => fetch(root + path, { method, headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body) });
const get = (path: string, cookie = '') => fetch(root + path, { headers: { cookie } });

async function register(email: string) {
  assert.equal((await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' })).status, 200);
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}

test('sealed keys round-trip, differ per seal, and fail with another secret', () => {
  const a = sealApiKey(SECRET, REGULAR_KEY), b = sealApiKey(SECRET, REGULAR_KEY);
  assert.notEqual(a, b);
  assert.ok(!a.includes(REGULAR_KEY));
  assert.equal(openApiKey(SECRET, a), REGULAR_KEY);
  assert.throws(() => openApiKey('another-secret-that-is-at-least-32-chars', a));
});

test('owner connects the regular tier; customers get its models and calls use the stored key', async () => {
  // Boot with a temporary owner-less app to create accounts, then the real app.
  app = f.createTestApp();
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  const owner = await register('owner@tiers.test');
  const customer = await register('customer@tiers.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['owner@tiers.test'])).rows[0].id as string;
  const customerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['customer@tiers.test'])).rows[0].id as string;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: SECRET });
  root = await app.listen({ host: '127.0.0.1', port: 0 });

  // Before setup: fixture models, empty tier list.
  assert.deepEqual((await (await get('/api/account', customer)).json() as { models: string[] }).models, ['fixture-enabled']);
  const empty = await (await get('/api/owner/upstreams', owner)).json() as { available: boolean; tiers: { tier: string; connection: unknown }[] };
  assert.equal(empty.available, true);
  assert.deepEqual(empty.tiers.map(t => [t.tier, t.connection]), [['regular', null], ['premium', null], ['unrestricted', null]]);

  // Access control.
  const settings = { baseURL: `${upstreamURL}/v1`, apiKey: REGULAR_KEY, inputBound: 100, outputBound: 50 };
  assert.equal((await get('/api/owner/upstreams', customer)).status, 403);
  assert.equal((await post('/api/owner/upstreams/regular', settings, customer, 'PUT')).status, 403);
  assert.equal((await fetch(root + '/api/owner/upstreams/regular', { method: 'PUT', headers: { 'content-type': 'application/json', cookie: owner }, body: JSON.stringify(settings) })).status, 403, 'missing origin');
  assert.equal((await post('/api/owner/upstreams/gold', settings, owner, 'PUT')).status, 400);

  // A wrong key is rejected and nothing is stored.
  const wrong = await post('/api/owner/upstreams/regular', { ...settings, apiKey: 'sk-wrong-key-123456' }, owner, 'PUT');
  assert.equal(wrong.status, 502);
  assert.match((await wrong.json() as { error: string }).error, /rejected the API key/);
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM upstream_tier')).rows[0].n, 0);

  // The right key loads models through GET /v1/models with that key.
  seen.length = 0;
  const saved = await post('/api/owner/upstreams/regular', { ...settings, baseURL: upstreamURL }, owner, 'PUT');
  assert.equal(saved.status, 200);
  const connection = await saved.json() as Record<string, unknown>;
  assert.deepEqual(connection.models, ['combo/regular', 'gpt-mini']);
  assert.equal(connection.apiKeyLast4, '0001');
  assert.equal(JSON.stringify(connection).includes(REGULAR_KEY), false, 'key never returned');
  assert.deepEqual(seen.map(s => [s.path, s.auth]), [['/v1/models', `Bearer ${REGULAR_KEY}`]]);
  const stored = (await f.database.query('SELECT api_key_ciphertext FROM upstream_tier')).rows[0].api_key_ciphertext as string;
  assert.ok(!stored.includes(REGULAR_KEY), 'key is encrypted at rest');
  const listed = JSON.stringify(await (await get('/api/owner/upstreams', owner)).json());
  assert.ok(!listed.includes(REGULAR_KEY) && !listed.includes(stored), 'status never leaks key or ciphertext');

  // Customers now see exactly the tier models, on the portal and on /v1/models.
  assert.deepEqual((await (await get('/api/account', customer)).json() as { models: string[] }).models, ['combo/regular', 'gpt-mini']);
  const { key } = await f.keys.create(customerId);
  const v1 = await (await fetch(`${root}/v1/models`, { headers: { authorization: `Bearer ${key}` } })).json() as { data: { id: string; owned_by: string }[] };
  assert.deepEqual(v1.data.map(m => m.id), ['combo/regular', 'gpt-mini']);
  assert.ok(v1.data.every(m => m.owned_by === 'kips'), 'upstream provider names are not exposed');

  // Unpriced models refuse calls; pricing accepts only tier models.
  const chat = (model: string) => fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal((await chat('fixture-enabled')).status, 404, 'fixture model is gone once a tier is connected');
  await f.database.query('UPDATE customer_balance SET credits = 1000000000 WHERE user_id = $1', [customerId]);
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE tier = 'regular' AND user_id = $1", [customerId]);
  assert.equal((await chat('gpt-mini')).status, 503, 'no price yet');
  assert.equal((await post('/api/owner/prices', { model: 'fixture-enabled', multiplier: '1' }, owner)).status, 400);
  assert.equal((await post('/api/owner/prices', { model: 'gpt-mini', multiplier: '1' }, owner)).status, 201);

  // A priced call goes to OmniRoute with the requested model, the tier key and the output bound.
  seen.length = 0;
  const response = await chat('gpt-mini');
  assert.equal(response.status, 200);
  const completion = await response.json() as { choices: { message: { content: string } }[]; usage: { total_tokens: number } };
  assert.equal(completion.choices[0].message.content, 'hello from gpt-mini');
  assert.equal(completion.usage.total_tokens, 5);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].path, '/v1/chat/completions');
  assert.equal(seen[0].auth, `Bearer ${REGULAR_KEY}`);
  assert.equal(seen[0].body?.model, 'gpt-mini');
  assert.equal(seen[0].body?.max_tokens, 50);
  const ledger = (await f.database.query("SELECT amount FROM billing_ledger WHERE kind = 'charge' ORDER BY created_at DESC LIMIT 1")).rows[0].amount;
  assert.equal(ledger, '-5000000', '5 tokens × 1.0');
  const reservation = (await f.database.query("SELECT input_bound, output_bound FROM billing_reservation ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.deepEqual([reservation.input_bound, reservation.output_bound], ['100', '50'], 'tier bounds used for the hold');

  // Refresh keeps the old list on failure and records the error; then recovers.
  modelsResponse = { status: 500, body: {} };
  const failed = await post('/api/owner/upstreams/regular/refresh', {}, owner);
  assert.equal(failed.status, 502);
  const afterFailure = await (await get('/api/owner/upstreams', owner)).json() as { tiers: { connection: { models: string[]; lastError: string | null } | null }[] };
  assert.deepEqual(afterFailure.tiers[0].connection?.models, ['combo/regular', 'gpt-mini']);
  assert.match(afterFailure.tiers[0].connection?.lastError ?? '', /HTTP 500/);
  modelsResponse = { status: 200, body: { object: 'list', data: [{ id: 'gpt-mini' }, { id: 'claude-lite' }, { id: 42 }, { nope: true }] } };
  const refreshed = await (await post('/api/owner/upstreams/regular/refresh', {}, owner)).json() as { models: string[]; lastError: string | null };
  assert.deepEqual(refreshed.models, ['claude-lite', 'gpt-mini'], 'invalid entries are dropped');
  assert.equal(refreshed.lastError, null);

  // Saving without a key keeps the stored key.
  seen.length = 0;
  const kept = await post('/api/owner/upstreams/regular', { baseURL: `${upstreamURL}/v1/`, inputBound: 200, outputBound: 60 }, owner, 'PUT');
  assert.equal(kept.status, 200);
  assert.equal(seen[0].auth, `Bearer ${REGULAR_KEY}`);
  assert.equal((await kept.json() as { inputBound: number }).inputBound, 200);

  // Disconnect returns customers to the fixture.
  assert.equal((await post('/api/owner/upstreams/regular', {}, owner, 'DELETE')).status, 204);
  assert.deepEqual((await (await get('/api/account', customer)).json() as { models: string[] }).models, ['fixture-enabled']);
});

test('plain HTTP to a non-loopback host needs explicit consent', async () => {
  const owner = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['owner@tiers.test'])).rows[0].id as string;
  const login = await post('/api/auth/sign-in/email', { email: 'owner@tiers.test', password: 'password-12345' });
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  assert.ok(owner);
  const denied = await post('/api/owner/upstreams/regular', { baseURL: 'http://omniroute-test.invalid:20128/v1', apiKey: REGULAR_KEY, inputBound: 10, outputBound: 10 }, cookie, 'PUT');
  assert.equal(denied.status, 400);
  assert.match((await denied.json() as { error: string }).error, /HTTPS/);
  // With consent the URL is accepted; .invalid never resolves, so the model fetch fails safely.
  const consented = await post('/api/owner/upstreams/regular', { baseURL: 'http://omniroute-test.invalid:20128/v1', apiKey: REGULAR_KEY, allowInsecureHttp: true, inputBound: 10, outputBound: 10 }, cookie, 'PUT');
  assert.equal(consented.status, 502);
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM upstream_tier')).rows[0].n, 0);
});

test('without a server secret the feature is reported unavailable', async () => {
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['owner@tiers.test'])).rows[0].id as string;
  const login = await post('/api/auth/sign-in/email', { email: 'owner@tiers.test', password: 'password-12345' });
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const plain = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId });
  await app.close(); // Only one app may own the gateway fence at a time.
  const url = await plain.listen({ host: '127.0.0.1', port: 0 });
  try {
    const overview = await (await fetch(`${url}/api/owner/upstreams`, { headers: { cookie } })).json() as { available: boolean };
    assert.equal(overview.available, false);
    const put = await fetch(`${url}/api/owner/upstreams/regular`, { method: 'PUT', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify({ baseURL: 'https://x.test/v1', apiKey: REGULAR_KEY, inputBound: 1, outputBound: 1 }) });
    assert.equal(put.status, 503);
  } finally { await plain.close(); }
});
