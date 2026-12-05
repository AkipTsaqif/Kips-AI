// Owner model readiness, passive health, and per-tier upstream settings.
// The upstream is a fake loopback server owned by this test (port 0); no real
// OmniRoute endpoint or key is contacted.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';
import { createModelHealth } from '../../apps/api/src/gateway/health.js';

const SECRET = 'readiness-test-upstream-secret-at-least-32-chars';
const UPSTREAM_KEY = 'sk-readiness-loopback-key-0001';
const origin = 'http://127.0.0.1:3000';
const UPSTREAM_MODEL = 'ready-model';
const MODEL = 'kips/reg/ready-model';

type RequestEntry = { path: string; method: string; body?: Record<string, unknown>; authorization?: string };
const seen: RequestEntry[] = [];

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

let upstream: Server;
let upstreamURL = '';
const f = await setup();
let app: ReturnType<typeof createApp>;
let root = '';
let owner = '';

before(async () => {
  upstream = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://fake-upstream').pathname;
    const entry: RequestEntry = { path, method: request.method ?? 'GET', authorization: request.headers.authorization };
    if (request.method === 'POST') {
      const raw = await readBody(request);
      entry.body = JSON.parse(raw) as Record<string, unknown>;
    }
    seen.push(entry);

    if (entry.authorization !== `Bearer ${UPSTREAM_KEY}`) {
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'bad test key' }));
      return;
    }
    if (path === '/v1/models' && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        object: 'list',
        data: [{
          id: UPSTREAM_MODEL,
          object: 'model',
          context_length: 8192,
          max_output_tokens: 1024,
          capabilities: { vision: true, tool_calling: true, reasoning: true, structured_output: true },
          type: 'chat',
          pricing: { input: 0.1, output: 0.2 },
        }],
      }));
      return;
    }
    if (path !== '/v1/chat/completions' || request.method !== 'POST' || !entry.body) {
      response.writeHead(404).end();
      return;
    }

    if (entry.body.stream === true) {
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 'ready' }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ' model' }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } })}\n\n`);
      response.end('data: [DONE]\n\n');
      return;
    }

    const tools = entry.body.tools;
    const toolProbe = Array.isArray(tools) && tools.length > 0;
    const message = toolProbe
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'call-get-time', type: 'function', function: { name: 'get_time', arguments: '{}' } }] }
      : { role: 'assistant', content: 'ready model' };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'readiness-completion',
      object: 'chat.completion',
      choices: [{ index: 0, message, finish_reason: toolProbe ? 'tool_calls' : 'stop' }],
      usage: toolProbe ? { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } : { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    }));
  });
  upstream.listen({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address for the fake upstream');
  upstreamURL = `http://127.0.0.1:${address.port}/v1`;

  // Use a temporary app for account creation, then recreate it with the owner
  // id and upstream secret, matching the owner-gateway test convention.
  app = f.createTestApp();
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  owner = await register('readiness-owner@example.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['readiness-owner@example.test'])).rows[0].id as string;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: SECRET });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
});

after(async () => {
  await app?.close();
  await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  await f.database.end();
});

function post(path: string, body: object, cookie = owner, requestOrigin: string | null = origin) {
  return fetch(root + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(requestOrigin ? { origin: requestOrigin } : {}), cookie },
    body: JSON.stringify(body),
  });
}

function put(path: string, body: object, cookie = owner, requestOrigin: string | null = origin) {
  return fetch(root + path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(requestOrigin ? { origin: requestOrigin } : {}), cookie },
    body: JSON.stringify(body),
  });
}

function get(path: string, cookie = owner) {
  return fetch(root + path, { headers: { cookie } });
}

async function register(email: string) {
  const signup = await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' }, '', origin);
  assert.equal(signup.status, 200);
  const verification = new URL(f.messages.at(-1)!.url);
  await fetch(root + verification.pathname + verification.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' }, '', origin);
  assert.equal(login.status, 200);
  return login.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
}

test('loads capabilities and settings, then becomes ready only after basic and stream tests pass', async () => {
  const settings = {
    baseURL: upstreamURL,
    apiKey: UPSTREAM_KEY,
    inputBound: 100,
    outputBound: 50,
    defaultOutputHold: 777,
    timeoutFirstTokenMs: 123_000,
    timeoutIdleMs: 234_000,
    timeoutTotalMs: 345_000,
    trustedPrivateHttp: true,
  };

  const saved = await put('/api/owner/upstreams/regular', settings);
  assert.equal(saved.status, 200);
  const connection = await saved.json() as Record<string, unknown>;
  assert.equal(connection.defaultOutputHold, 777);
  assert.equal(connection.timeoutFirstTokenMs, 123_000);
  assert.equal(connection.timeoutIdleMs, 234_000);
  assert.equal(connection.timeoutTotalMs, 345_000);
  assert.equal(connection.trustedPrivateHttp, true);
  assert.deepEqual((connection.capabilities as Record<string, unknown>)[UPSTREAM_MODEL], {
    contextLength: 8192,
    maxOutputTokens: 1024,
    vision: true,
    tools: true,
    reasoning: true,
    structuredOutput: true,
    kind: 'chat',
    pricingUsdPerMillion: { input: 0.1, output: 0.2 },
  });

  const stored = (await f.database.query(
    'SELECT default_output_hold, timeout_first_token_ms, timeout_idle_ms, timeout_total_ms, trusted_private_http, capabilities FROM upstream_tier WHERE tier = $1',
    ['regular'],
  )).rows[0];
  assert.deepEqual([stored.default_output_hold, stored.timeout_first_token_ms, stored.timeout_idle_ms, stored.timeout_total_ms, stored.trusted_private_http], [777, 123000, 234000, 345000, true]);
  assert.deepEqual(stored.capabilities[UPSTREAM_MODEL].pricingUsdPerMillion, { input: 0.1, output: 0.2 });

  let readiness = await (await get('/api/owner/readiness')).json() as { items: Record<string, unknown>[] };
  let item = readiness.items.find(candidate => candidate.model === MODEL)!;
  assert.equal(item.connected, true);
  assert.equal(item.duplicate, false);
  assert.equal(item.priced, false);
  assert.equal(item.lastBasic, null);
  assert.equal(item.lastStream, null);
  assert.equal(item.ready, false);
  assert.deepEqual(item.capabilities, connection.capabilities && (connection.capabilities as Record<string, unknown>)[UPSTREAM_MODEL]);
  assert.deepEqual(item.blockers, ['No price', 'Basic test not passed', 'Stream test not passed']);

  seen.length = 0;
  const testResponse = await post('/api/owner/model-tests', { model: MODEL, mode: 'all' });
  assert.equal(testResponse.status, 200);
  const testResult = await testResponse.json() as { ok: boolean; results: { mode: string; ok: boolean; ttftMs?: number | null }[] };
  assert.equal(testResult.ok, true);
  assert.deepEqual(testResult.results.map(result => result.mode), ['basic', 'stream', 'tools']);
  assert.ok(testResult.results.every(result => result.ok));
  assert.ok((testResult.results.find(result => result.mode === 'stream')?.ttftMs ?? -1) >= 0);

  const calls = seen.filter(entry => entry.path === '/v1/chat/completions');
  assert.equal(calls.length, 3);
  assert.notEqual(calls[0].body?.stream, true);
  assert.equal(calls[0].body?.max_tokens, 50);
  assert.equal(calls[1].body?.stream, true);
  assert.deepEqual(calls[1].body?.stream_options, { include_usage: true });
  assert.equal(Array.isArray(calls[2].body?.tools), true);
  assert.deepEqual(calls[2].body?.tool_choice, { type: 'function', function: { name: 'get_time' } });

  const rows = (await f.database.query('SELECT mode, ok, ttft_ms FROM owner_model_test ORDER BY created_at ASC, id ASC')).rows;
  assert.deepEqual(rows.map(row => row.mode), ['basic', 'stream', 'tools']);
  assert.ok(rows[1].ttft_ms >= 0);
  assert.ok(rows.every(row => row.ok === true));

  // Passing both probes is not enough while the owner has not priced the model.
  readiness = await (await get('/api/owner/readiness')).json() as { items: Record<string, unknown>[] };
  item = readiness.items.find(candidate => candidate.model === MODEL)!;
  assert.equal(item.ready, false);
  assert.deepEqual(item.blockers, ['No price']);

  assert.equal((await post('/api/owner/prices', { model: MODEL, multiplier: '1' })).status, 201);
  readiness = await (await get('/api/owner/readiness')).json() as { items: Record<string, unknown>[] };
  item = readiness.items.find(candidate => candidate.model === MODEL)!;
  assert.equal(item.priced, true);
  assert.equal(item.multiplier, '1');
  assert.equal((item.lastBasic as { ok: boolean }).ok, true);
  assert.equal((item.lastStream as { ok: boolean; ttftMs: number }).ok, true);
  assert.ok((item.lastStream as { ttftMs: number }).ttftMs >= 0);
  assert.equal((item.lastTools as { ok: boolean }).ok, true);
  assert.equal(item.ready, true);
  assert.deepEqual(item.blockers, []);
});

test('degraded health blocks readiness and owner can clear it', async () => {
  const health = createModelHealth(f.database, { failureThreshold: 1 });
  await health.recordFailure(MODEL, 'regular', 'timeout');

  const response = await get('/api/owner/readiness');
  assert.equal(response.status, 200);
  const item = ((await response.json()) as { items: Record<string, unknown>[] }).items.find(candidate => candidate.model === MODEL)!;
  assert.equal(item.ready, false);
  assert.deepEqual(item.degraded && { failures: (item.degraded as Record<string, unknown>).failures, lastError: (item.degraded as Record<string, unknown>).lastError }, { failures: 1, lastError: 'timeout' });
  assert.deepEqual(item.blockers, ['Degraded: 1 failures']);

  assert.equal((await post(`/api/owner/model-health/${encodeURIComponent(MODEL)}/clear`, {}, owner, null)).status, 403, 'clear requires the owner origin');
  const cleared = await post(`/api/owner/model-health/${encodeURIComponent(MODEL)}/clear`, {});
  assert.equal(cleared.status, 200);
  assert.deepEqual(await cleared.json(), { cleared: true, model: MODEL });

  const afterClear = ((await (await get('/api/owner/readiness')).json()) as { items: Record<string, unknown>[] }).items.find(candidate => candidate.model === MODEL)!;
  assert.equal(afterClear.degraded, null);
  assert.equal(afterClear.ready, true);
});

test('trusted private HTTP rejects public hosts before changing the saved connection', async () => {
  const denied = await put('/api/owner/upstreams/regular', {
    ...{
      baseURL: 'http://public-omniroute.example.test:20128/v1',
      apiKey: UPSTREAM_KEY,
      inputBound: 100,
      outputBound: 50,
    },
    trustedPrivateHttp: true,
  });
  assert.equal(denied.status, 400);
  assert.match((await denied.json() as { error: string }).error, /private HTTP|private-network|loopback|RFC1918/i);

  const connection = (await (await get('/api/owner/upstreams')).json() as { tiers: { tier: string; connection: Record<string, unknown> | null }[] }).tiers.find(tier => tier.tier === 'regular')!.connection!;
  assert.equal(connection.baseURL, upstreamURL);
  assert.equal(connection.trustedPrivateHttp, true);
});
