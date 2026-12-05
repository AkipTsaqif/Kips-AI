// Hidden input overhead: OmniRoute (or the provider) can add instructions to every
// call. Owner model tests measure it per model (stream and non-stream), the owner can
// override it, holds include it, and customers see it. Billing is unchanged.
// The upstream is a fake loopback server owned by this test (port 0).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';
import { estimateChatHold } from '../../apps/api/src/gateway/estimate.js';

const SECRET = 'overhead-test-upstream-secret-at-least-32-chars';
const origin = 'http://127.0.0.1:3000';
const MODEL = 'kips/reg/overhead-model';
const UPSTREAM_MODEL = 'overhead-model';
const HIDDEN = 2000, STREAM_HIDDEN = 4000;

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}
// Rough count of the caller's own prompt, so the fake reports "own + hidden".
const ownTokens = (body: Record<string, unknown>) => Math.max(1, Math.ceil(JSON.stringify(body.messages ?? []).length / 4));

let upstream: Server;
let upstreamURL = '';
const f = await setup();
let app: ReturnType<typeof createApp>;
let root = '';
let owner = '', customer = '', customerId = '';

before(async () => {
  upstream = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://fake').pathname;
    if (path === '/v1/models') { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: UPSTREAM_MODEL }] })); return; }
    if (path !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    const body = JSON.parse(await readBody(request));
    if (body.stream === true) {
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: STREAM_HIDDEN + ownTokens(body), completion_tokens: 1, total_tokens: STREAM_HIDDEN + ownTokens(body) + 1 } })}\n\n`);
      response.end('data: [DONE]\n\n');
      return;
    }
    const prompt = HIDDEN + ownTokens(body);
    const toolProbe = Array.isArray(body.tools) && body.tools.length > 0;
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'x', object: 'chat.completion',
      choices: [{ index: 0, message: toolProbe ? { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'get_time', arguments: '{}' } }] } : { role: 'assistant', content: 'ok' }, finish_reason: toolProbe ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: prompt, completion_tokens: 1, total_tokens: prompt + 1 },
    }));
  });
  upstream.listen({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  upstreamURL = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;
  app = f.createTestApp();
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  owner = await register('overhead-owner@example.test');
  customer = await register('overhead-customer@example.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['overhead-owner@example.test'])).rows[0].id as string;
  customerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['overhead-customer@example.test'])).rows[0].id as string;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: SECRET });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await send('PUT', '/api/owner/upstreams/regular', { baseURL: upstreamURL, apiKey: 'sk-overhead-loopback-key-0001', inputBound: 100000, outputBound: 50 })).status, 200);
  assert.equal((await send('POST', '/api/owner/prices', { model: MODEL, multiplier: '1' })).status, 201);
});

after(async () => {
  await app?.close();
  await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  await f.database.end();
});

function send(method: string, path: string, body?: object, cookie = owner, requestOrigin: string | null = origin) {
  return fetch(root + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(requestOrigin ? { origin: requestOrigin } : {}), cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function register(email: string) {
  assert.equal((await send('POST', '/api/auth/sign-up/email', { name: email, email, password: 'password-12345' }, '')).status, 200);
  const verification = new URL(f.messages.at(-1)!.url);
  await fetch(root + verification.pathname + verification.search, { redirect: 'manual' });
  const login = await send('POST', '/api/auth/sign-in/email', { email, password: 'password-12345' }, '');
  return login.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
}
const overheadRows = async () => (await (await send('GET', '/api/owner/model-overhead')).json()).items as { model: string; inputOverheadTokens: number; streamInputOverheadTokens: number; source: string }[];

test('owner model test measures hidden input for normal and streamed calls', async () => {
  assert.equal((await send('POST', '/api/owner/model-tests', { model: MODEL, mode: 'all' })).status, 200);
  const [row] = await overheadRows();
  assert.equal(row.model, MODEL);
  assert.equal(row.source, 'measured');
  // Measured = reported input - the test prompt's own estimate, so it lands close to the hidden amount.
  assert.ok(Math.abs(row.inputOverheadTokens - HIDDEN) <= 50, `non-stream overhead ${row.inputOverheadTokens}`);
  assert.ok(Math.abs(row.streamInputOverheadTokens - STREAM_HIDDEN) <= 50, `stream overhead ${row.streamInputOverheadTokens}`);
});

test('manual override is kept across later tests; reset removes it', async () => {
  assert.equal((await send('PUT', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`, { inputOverheadTokens: 1234, streamInputOverheadTokens: 2345 })).status, 200);
  assert.equal((await send('POST', '/api/owner/model-tests', { model: MODEL, mode: 'all' })).status, 200);
  let [row] = await overheadRows();
  assert.deepEqual([row.inputOverheadTokens, row.streamInputOverheadTokens, row.source], [1234, 2345, 'manual']);
  assert.equal((await send('DELETE', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`)).status < 300, true);
  assert.equal((await overheadRows()).length, 0);
  // Measure again for the remaining tests.
  assert.equal((await send('POST', '/api/owner/model-tests', { model: MODEL, mode: 'all' })).status, 200);
  [row] = await overheadRows();
  assert.equal(row.source, 'measured');
});

test('owner and key settings only accept offered public names', async () => {
  const raw = encodeURIComponent(UPSTREAM_MODEL);
  const pub = encodeURIComponent(MODEL);
  const values = { inputOverheadTokens: 1, streamInputOverheadTokens: 1 };
  assert.equal((await send('PUT', `/api/owner/model-overhead/${raw}`, values)).status, 400);
  assert.equal((await send('DELETE', `/api/owner/model-overhead/${raw}`)).status, 400);
  assert.equal((await send('POST', `/api/owner/model-health/${raw}/clear`)).status, 400);
  assert.equal((await send('POST', `/api/owner/model-health/${pub}/clear`)).status, 200);
  assert.equal((await send('POST', '/api/keys', { name: 'invalid', allowedModels: [UPSTREAM_MODEL] }, customer)).status, 400);
  const created = await send('POST', '/api/keys', { name: 'public', allowedModels: [MODEL] }, customer);
  assert.equal(created.status, 201);
  const key = await created.json() as { id: string };
  assert.equal((await send('PATCH', `/api/keys/${key.id}`, { allowedModels: [UPSTREAM_MODEL] }, customer)).status, 400);
  assert.equal((await send('PATCH', `/api/keys/${key.id}`, { allowedModels: [MODEL] }, customer)).status, 204);
});

test('only the owner can change overhead, and only from the portal origin', async () => {
  assert.equal((await send('PUT', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`, { inputOverheadTokens: 1, streamInputOverheadTokens: 1 }, customer)).status, 403);
  assert.equal((await send('PUT', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`, { inputOverheadTokens: 1, streamInputOverheadTokens: 1 }, owner, null)).status, 403);
  for (const invalid of [-1, 1.5, 1000001]) {
    assert.equal((await send('PUT', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`, { inputOverheadTokens: invalid, streamInputOverheadTokens: 1 })).status, 400);
  }
  assert.equal((await send('DELETE', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`, undefined, customer)).status, 403);
  assert.equal((await send('DELETE', `/api/owner/model-overhead/${encodeURIComponent(MODEL)}`, undefined, owner, null)).status, 403);
});

test('customers see the overhead, holds include it, and charges are unchanged', async () => {
  const [measured] = await overheadRows();
  const account = await (await send('GET', '/api/account', undefined, customer)).json() as { models: { id: string; inputOverheadTokens: number; streamInputOverheadTokens: number }[] };
  const listed = account.models.find(item => item.id === MODEL)!;
  assert.deepEqual([listed.inputOverheadTokens, listed.streamInputOverheadTokens], [measured.inputOverheadTokens, measured.streamInputOverheadTokens]);

  await f.database.query("UPDATE customer_tier_balance SET credits = 100000000000 WHERE user_id = $1 AND tier = 'regular'", [customerId]);
  await f.database.query('UPDATE customer_balance SET credits = 100000000000 WHERE user_id = $1', [customerId]);
  const { key } = await f.keys.create(customerId);
  const models = await (await fetch(`${root}/v1/models`, { headers: { authorization: `Bearer ${key}` } })).json() as { data: { id: string; kips?: { input_overhead_tokens: number; stream_input_overhead_tokens: number } }[] };
  assert.deepEqual(models.data.find(item => item.id === MODEL)?.kips, {
    input_overhead_tokens: measured.inputOverheadTokens,
    stream_input_overhead_tokens: measured.streamInputOverheadTokens,
  });

  for (const stream of [false, true]) {
    const body = { model: MODEL, max_tokens: 10, stream, messages: [{ role: 'user', content: 'hi' }] };
    const baseHold = estimateChatHold(body, { inputBound: 100000, outputBound: 50, defaultOutputHold: 1024 });
    const response = await fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    await response.text();
    const row = (await f.database.query('SELECT hold_input, input_tokens, output_tokens, charge, status FROM billing_reservation WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [customerId])).rows[0];
    const overhead = stream ? measured.streamInputOverheadTokens : measured.inputOverheadTokens;
    assert.equal(row.status, 'settled');
    assert.equal(Number(row.hold_input), baseHold.promptTokens + overhead, `hold includes exactly one overhead allowance (stream=${stream})`);
    // Billing unchanged: everything the upstream reports is charged x multiplier 1.
    assert.equal(BigInt(row.charge), (BigInt(row.input_tokens) + BigInt(row.output_tokens)) * 1_000_000n);
    assert.ok(Number(row.input_tokens) >= (stream ? STREAM_HIDDEN : HIDDEN));
  }
});
