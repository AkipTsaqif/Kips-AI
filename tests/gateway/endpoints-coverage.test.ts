import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

let f: Awaited<ReturnType<typeof setup>>;
let app: ReturnType<typeof createApp>;
let server: ReturnType<typeof createServer>;
let id: string, key: string, other: string, otherKey: string;
let calls = 0;
const fixtures: Record<string, any> = {};
const model = 'fixture-embed';
const auth = () => ({ authorization: `Bearer ${key}` });
const payload = (name: string) => ({ ...fixtures[name].request, model });
async function row(endpoint: string) {
  return (await f.database.query('SELECT * FROM billing_reservation WHERE user_id=$1 AND endpoint=$2 ORDER BY created_at DESC LIMIT 1', [id, endpoint])).rows[0];
}
async function released(endpoint: string) {
  let b; for (let i = 0; i < 100; i++) { b = await row(endpoint); if (b?.status === 'released') return b; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Reservation not released: ${JSON.stringify(b)}`);
}
async function credits() { return BigInt((await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='regular'", [id])).rows[0].credits); }

before(async () => {
  for (const name of ['embeddings-basic', 'messages-basic', 'messages-count-tokens', 'messages-stream', 'messages-stream-error', 'responses-basic', 'responses-stream', 'responses-failed-stream']) {
    fixtures[name] = JSON.parse(await readFile(`tests/fixtures/upstream/${name}.json`, 'utf8'));
  }
  f = await setup();
  id = (await f.auth.api.signUpEmail({ body: { name: 'Coverage', email: 'coverage@example.test', password: 'test-password-123' } })).user.id;
  other = (await f.auth.api.signUpEmail({ body: { name: 'Other', email: 'coverage-other@example.test', password: 'test-password-123' } })).user.id;
  key = (await f.keys.create(id)).key; otherKey = (await f.keys.create(other)).key;
  await f.database.query("INSERT INTO billing_price(model,multiplier,owner_id) VALUES ($1,1000000,$2)", [model, id]);
  for (const user of [id, other]) {
    await f.database.query("UPDATE customer_tier_balance SET credits=10000000000 WHERE user_id=$1 AND tier='regular'", [user]);
    await f.database.query('UPDATE customer_balance SET credits=10000000000 WHERE user_id=$1', [user]);
  }
  server = createServer(async (req, res) => {
    calls++;
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    // The gateway rejects unknown fields, so tests pass the scenario in metadata.
    const name = body.metadata?.test_scenario ?? (body.input === 'kips-test-scenario:missing' ? 'missing' : undefined) ?? (req.url?.endsWith('count_tokens') ? 'messages-count-tokens' : req.url?.endsWith('messages') ? (body.stream ? 'messages-stream' : 'messages-basic') : req.url?.includes('responses') ? (body.stream ? 'responses-stream' : 'responses-basic') : 'embeddings-basic');
    if (name === 'disconnect') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: ping\ndata: {}\n\n'); return; }
    const fixture = fixtures[name === 'missing' ? 'embeddings-basic' : name].response;
    if (fixture.sse) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(fixture.sse.join('\n\n') + '\n\n'); }
    else { res.setHeader('content-type', 'application/json'); const result = { ...fixture.body }; if (name === 'missing') delete result.usage; res.end(JSON.stringify(result)); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  app = createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', omniRoute: { model, baseURL: `http://127.0.0.1:${(server.address() as any).port}/v1`, apiKey: 'fake', inputBound: 1000, outputBound: 100 } });
  await app.ready();
});
after(async () => { if (app) await app.close(); if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } if (f) await f.database.end(); });

test('embeddings charges input and returns generation ID', async () => {
  const before = await credits(); const r = await app.inject({ method: 'POST', url: '/v1/embeddings', headers: auth(), payload: payload('embeddings-basic') });
  assert.equal(r.statusCode, 200); const b = await row('embeddings'); assert.equal(r.headers['x-generation-id'], `gen-${b.id}`); assert.equal(b.input_tokens, '4'); assert.equal(b.charge, '4000000'); assert.equal(await credits(), before - 4000000n);
});
test('messages x-api-key bills cached input', async () => {
  const r = await app.inject({ method: 'POST', url: '/v1/messages', headers: { 'x-api-key': key }, payload: payload('messages-basic') }); assert.equal(r.statusCode, 200);
  const b = await row('messages'); assert.equal(b.status, 'settled'); assert.equal(b.input_tokens, '10'); assert.equal(b.cached_tokens, '2'); assert.equal(b.charge, '13000000');
});
test('messages stream combines start and delta usage', async () => {
  const r = await app.inject({ method: 'POST', url: '/v1/messages', headers: auth(), payload: payload('messages-stream') }); assert.equal(r.statusCode, 200); assert.match(r.body, /message_delta/);
  const b = await row('messages'); assert.equal(b.status, 'settled'); assert.equal(b.input_tokens, '8'); assert.equal(b.output_tokens, '3'); assert.equal(b.charge, '11000000');
});
test('messages stream error releases hold', async () => {
  const before = await credits(); const r = await app.inject({ method: 'POST', url: '/v1/messages', headers: auth(), payload: { ...payload('messages-stream'), metadata: { test_scenario: 'messages-stream-error' } } }); assert.equal(r.statusCode, 200); assert.match(r.body, /event: error/); assert.equal((await released('messages')).outcome, 'failed'); assert.equal(await credits(), before);
});
test('count tokens requires auth and never bills', async () => {
  const count = (await f.database.query('SELECT count(*) FROM billing_reservation')).rows[0].count;
  assert.equal((await app.inject({ method: 'POST', url: '/v1/messages/count_tokens', payload: payload('messages-count-tokens') })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/messages/count_tokens', headers: { 'x-api-key': key }, payload: payload('messages-count-tokens') })).statusCode, 200);
  assert.equal((await f.database.query('SELECT count(*) FROM billing_reservation')).rows[0].count, count);
});
test('responses nonstream bills usage and records owner', async () => {
  const r = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: payload('responses-basic') }); assert.equal(r.statusCode, 200);
  const b = await row('responses'); assert.equal(b.charge, '11000000'); assert.equal(b.cached_tokens, '2'); assert.equal(b.reasoning_tokens, '1'); assert.equal((await f.database.query('SELECT user_id FROM responses_owner WHERE response_id=$1', [r.json().id])).rows[0].user_id, id);
});
test('responses stream bills usage and records owner', async () => {
  const r = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: payload('responses-stream') }); assert.equal(r.statusCode, 200); assert.match(r.body, /response.completed/);
  const b = await row('responses'); assert.equal(b.status, 'settled'); assert.equal(b.charge, '11000000'); assert.equal(b.cached_tokens, '2'); assert.equal(b.reasoning_tokens, '1'); assert.equal((await f.database.query("SELECT user_id FROM responses_owner WHERE response_id='resp_1'")).rows[0].user_id, id);
});
test('response.failed releases hold', async () => {
  const before = await credits(); const r = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { ...payload('responses-stream'), metadata: { test_scenario: 'responses-failed-stream' } } }); assert.equal(r.statusCode, 200); assert.match(r.body, /response.failed/); assert.equal((await released('responses')).outcome, 'failed'); assert.equal(await credits(), before);
});
test('another user cannot access or continue a response', async () => {
  const n = calls; const headers = { authorization: `Bearer ${otherKey}` };
  for (const method of ['GET', 'DELETE'] as const) assert.equal((await app.inject({ method, url: '/v1/responses/resp_1', headers })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/responses', headers, payload: { ...payload('responses-basic'), previous_response_id: 'resp_1' } })).statusCode, 404); assert.equal(calls, n);
});
test('model allowlist blocks all metered endpoint families before upstream', async () => {
  await f.database.query('UPDATE api_key SET allowed_models=$1 WHERE user_id=$2', [JSON.stringify(['another-model']), id]);
  try {
    const n = calls;
    for (const [url, fixture] of [['/v1/embeddings', 'embeddings-basic'], ['/v1/messages', 'messages-basic'], ['/v1/messages/count_tokens', 'messages-count-tokens'], ['/v1/responses', 'responses-basic']]) {
      const r = await app.inject({ method: 'POST', url, headers: auth(), payload: payload(fixture) });
      assert.equal(r.statusCode, 403);
      assert.equal(r.json().error.code, 'model_not_allowed');
    }
    assert.equal(calls, n);
  } finally { await f.database.query('UPDATE api_key SET allowed_models=NULL WHERE user_id=$1', [id]); }
});
test('zero balance rejects before upstream', async () => {
  await f.database.query("UPDATE customer_tier_balance SET credits=0 WHERE user_id=$1 AND tier='regular'", [other]); await f.database.query('UPDATE customer_balance SET credits=0 WHERE user_id=$1', [other]);
  const n = calls; const r = await app.inject({ method: 'POST', url: '/v1/embeddings', headers: { authorization: `Bearer ${otherKey}` }, payload: payload('embeddings-basic') }); assert.equal(r.statusCode, 402); assert.equal(calls, n);
});
test('missing usage returns 502 and releases hold', async () => {
  const before = await credits(); const r = await app.inject({ method: 'POST', url: '/v1/embeddings', headers: auth(), payload: { ...payload('embeddings-basic'), input: 'kips-test-scenario:missing' } }); assert.equal(r.statusCode, 502); assert.equal((await released('embeddings')).outcome, 'failed'); assert.equal(await credits(), before);
});
test('client disconnect cancels stream and releases hold', async () => {
  const before = await credits(); const address = await app.listen({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve, reject) => {
    const req = httpRequest(`${address}/v1/messages`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' } }, res => { res.once('data', () => { res.destroy(); resolve(); }); });
    req.on('error', reject); req.end(JSON.stringify({ ...payload('messages-stream'), metadata: { test_scenario: 'disconnect' } }));
  });
  const b = await released('messages'); assert.equal(b.outcome, 'interrupted'); assert.equal(b.cancelled, true); assert.equal(await credits(), before);
});
