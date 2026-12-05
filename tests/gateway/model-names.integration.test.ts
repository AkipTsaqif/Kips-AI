import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

const origin = 'http://127.0.0.1:3000';
const secret = 'upstream-test-secret-at-least-32-characters';
const f = await setup();
let upstream: Server;
let app: ReturnType<typeof createApp>;
let root: string, owner: string, key: string, customerId: string;
const seen: string[] = [];
const post = (path: string, body: object, cookie = '', method = 'POST') => fetch(root + path, { method, headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body) });
async function register(email: string) {
  assert.equal((await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' })).status, 200);
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}
before(async () => {
  upstream = createServer(async (req, res) => {
    if (req.url === '/v1/models') { const ids = req.headers.authorization === 'Bearer sk-premium-test-key-0002' ? ['gpt-mini'] : ['wz/alpha', 'wz/cx/beta', 'wz/dup', 'wz/cx/dup']; res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: ids.map(id => ({ id })) })); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const rawBody = Buffer.concat(chunks).toString();
    const body = (rawBody ? JSON.parse(rawBody) : {}) as { model: string; stream?: boolean; metadata?: { scenario?: string } };
    const model = body.model ?? 'wz/alpha';
    seen.push(model);
    const text = `served by ${model} now $& $1`;
    const usage = { input_tokens: 3, output_tokens: 2, total_tokens: 5 };
    const response = { id: req.url?.includes('failed') ? 'resp_failed' : 'resp_names', object: 'response', status: req.url?.includes('failed') || body.metadata?.scenario === 'failed' ? 'failed' : 'completed', model, output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], usage, ...(req.url?.includes('failed') || body.metadata?.scenario === 'failed' ? { error: { message: text } } : {}) };
    if (body.metadata?.scenario === 'error') { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: text } })); return; }
    if (req.url?.startsWith('/v1/responses/') && req.method === 'DELETE') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...response, deleted: true })); return; }
    if (req.url?.startsWith('/v1/responses/') && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response)); return; }
    if (req.url === '/v1/embeddings') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', model, data: [{ object: 'embedding', index: 0, embedding: [0.1] }], usage: { prompt_tokens: 3, total_tokens: 3 }, text })); return; }
    if (req.url === '/v1/messages' || req.url === '/v1/responses') {
      const messages = req.url === '/v1/messages';
      if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(messages ? { id: 'msg_names', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage } : { ...response, id: body.metadata?.scenario === 'failed' ? 'resp_failed' : 'resp_names' })); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const emit = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (messages) emit('message_start', { type: 'message_start', message: { id: 'msg_names', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 3, output_tokens: 0 } } });
      else emit('response.created', { type: 'response.created', response: { ...response, status: 'in_progress', output: [], usage: null } });
      if (body.metadata?.scenario === 'timeout' && messages) {
        emit('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'served by wz/al' } });
        const timer = setTimeout(() => res.end(), 1800); res.once('close', () => clearTimeout(timer)); return;
      }
      if (body.metadata?.scenario === 'interleaved') {
        if (messages) {
          for (const index of [0, 1]) emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: index ? 'input_json_delta' : 'thinking_delta', [index ? 'partial_json' : 'thinking']: 'wz/al' } });
          emit('content_block_stop', { type: 'content_block_stop', index: 0 });
          emit('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'pha' } });
        } else {
          for (const item_id of ['a', 'b']) emit('response.output_text.delta', { type: 'response.output_text.delta', item_id, output_index: item_id === 'a' ? 0 : 1, content_index: 0, delta: 'wz/al' });
          emit('response.output_text.done', { type: 'response.output_text.done', item_id: 'a', output_index: 0, content_index: 0 });
          emit('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'b', output_index: 1, content_index: 0, delta: 'pha' });
        }
        if (messages) { emit('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }); emit('message_stop', { type: 'message_stop' }); }
        else emit('response.completed', { type: 'response.completed', response });
        res.end(); return;
      }
      for (const delta of [`served by ${model.slice(0, -3)}`, `${model.slice(-3)} now $& $1`]) {
        if (messages) emit('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } });
        else emit('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta });
      }
      if (messages) { emit('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }); emit('message_stop', { type: 'message_stop' }); }
      else emit('response.completed', { type: 'response.completed', response });
      res.end(); return;
    }
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const scenario = body.metadata?.scenario;
      const emit = (choices: object[], usage?: object) => res.write(`data: ${JSON.stringify({ model, choices, ...(usage ? { usage } : {}) })}\n\n`);
      const choice = (index: number, delta: object, finish_reason: string | null = null) => ({ index, delta, finish_reason });
      if (scenario === 'timeout') {
        emit([choice(0, { content: 'served by wz/al' })]);
        const timer = setTimeout(() => res.end(), 1800); res.once('close', () => clearTimeout(timer)); return;
      }
      if (scenario === 'fields') {
        for (const part of ['wz/al', 'pha']) emit([choice(0, { refusal: part, reasoning_content: part, tool_calls: [{ index: 0, function: { arguments: part === 'wz/al' ? '{"m":"wz/al' : 'pha"}' } }] })]);
        emit([choice(0, {}, 'stop')], { prompt_tokens: 3, completion_tokens: 2 }); res.end('data: [DONE]\n\n'); return;
      }
      if (scenario === 'choices') {
        emit([choice(0, { content: 'wz/al' }), choice(1, { content: 'wz/al' })]);
        emit([choice(0, { content: 'pha' })]); emit([choice(0, {}, 'stop')]);
        emit([choice(1, { content: 'pha' })]); emit([choice(1, {}, 'stop')], { prompt_tokens: 3, completion_tokens: 2 }); res.end('data: [DONE]\n\n'); return;
      }
      if (scenario === 'usage-only') {
        emit([choice(0, { content: 'wz/al' })]); emit([choice(0, { content: 'pha' })]);
        emit([], { prompt_tokens: 3, completion_tokens: 2 }); emit([choice(0, {}, 'stop')]); res.end('data: [DONE]\n\n'); return;
      }
      if (scenario === 'premium') {
        emit([choice(0, { content: 'use gpt-mi' })]); emit([choice(0, { content: 'ni now' })]); emit([choice(0, {}, 'stop')], { prompt_tokens: 3, completion_tokens: 2 }); res.end('data: [DONE]\n\n'); return;
      }
      for (const content of [`served by ${body.model.slice(0, -3)}`, `${body.model.slice(-3)} now $& $1`]) res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: { content, reasoning: content }, finish_reason: null }] })}\n\n`);
      res.end(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'up', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: body.metadata?.scenario === 'premium' ? 'use gpt-mini now' : `served by ${body.model} $& $1` }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
  });
  upstream.listen({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('missing address');
  app = f.createTestApp();
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  owner = await register('owner@model-names.test');
  await register('customer@model-names.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['owner@model-names.test'])).rows[0].id as string;
  customerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['customer@model-names.test'])).rows[0].id as string;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: secret });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await post('/api/owner/upstreams/regular', { baseURL: `http://127.0.0.1:${address.port}`, apiKey: 'sk-regular-test-key-0001', inputBound: 100, outputBound: 50 }, owner, 'PUT')).status, 200);
  key = (await f.keys.create(customerId)).key;
  await f.database.query('UPDATE customer_balance SET credits = 1000000000 WHERE user_id = $1', [customerId]);
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE tier = 'regular' AND user_id = $1", [customerId]);
  for (const model of ['kips/reg/alpha', 'kips/reg/beta']) assert.equal((await post('/api/owner/prices', { model, multiplier: '1' }, owner)).status, 201);
});
after(async () => {
  await app?.close();
  if (upstream) await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  await f.database.end();
});
const chat = (model: string) => fetch(root + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }) });

test('public model list excludes duplicate and upstream ids', async () => {
  const response = await fetch(root + '/v1/models', { headers: { authorization: `Bearer ${key}` } });
  const raw = await response.text();
  assert.equal(response.status, 200);
  const ids = (JSON.parse(raw) as { data: { id: string }[] }).data.map(m => m.id);
  assert.ok(ids.includes('kips/reg/alpha') && ids.includes('kips/reg/beta'));
  assert.ok(!ids.includes('kips/reg/dup') && !raw.includes('wz/'));
  const status = await (await fetch(root + '/api/owner/upstreams', { headers: { cookie: owner } })).json() as { duplicates: string[] };
  assert.ok(status.duplicates.includes('kips/reg/dup'));
});

test('chat routes public names without exposing upstream ids', async () => {
  for (const [publicName, upstreamName] of [['kips/reg/alpha', 'wz/alpha'], ['kips/reg/beta', 'wz/cx/beta']]) {
    const response = await chat(publicName);
    assert.equal(response.status, 200);
    const raw = await response.text();
    assert.equal(seen.at(-1), upstreamName);
    const result = JSON.parse(raw) as { model: string; choices: { message: { content: string } }[] };
    assert.equal(result.model, publicName);
    assert.ok(!raw.includes('wz/'));
    assert.ok(result.choices[0].message.content.includes('$& $1'));
  }
});

test('chat rewrites split content and reasoning in streams', async () => {
  const response = await fetch(root + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'kips/reg/alpha', stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(response.status, 200);
  const raw = await response.text();
  assert.equal(seen.at(-1), 'wz/alpha');
  assert.ok(!raw.includes('wz/'));
  const chunks = raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.ok(chunks.every(chunk => chunk.model === 'kips/reg/alpha'));
  for (const field of ['content', 'reasoning']) assert.equal(chunks.map(chunk => chunk.choices[0]?.delta?.[field] ?? '').join(''), 'served by kips/reg/alpha now $& $1');
});

const chatScenario = (scenario: string, extra: object = {}) => gateway('/v1/chat/completions', { model: publicName, messages: [{ role: 'user', content: 'hi' }], stream: true, metadata: { scenario }, ...extra });
const streamEvents = (raw: string) => raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
const assertNoUpstream = (raw: string, upstreamId: string, publicId: string) => { assert.ok(!raw.includes('wz/'), raw); assert.ok(!raw.replaceAll(publicId, '').includes(upstreamId), raw); };

test('chat rewrites split tool arguments, refusal and reasoning content', async () => {
  const r = await chatScenario('fields'); const raw = await r.text(); assert.equal(r.status, 200, raw); assertNoUpstream(raw, 'wz/alpha', publicName);
  const events = streamEvents(raw); const deltas = events.flatMap(e => e.choices.map((c: any) => c.delta));
  for (const field of ['refusal', 'reasoning_content']) assert.equal(deltas.map((d: any) => d[field] ?? '').join(''), publicName);
  assert.equal(deltas.map((d: any) => d.tool_calls?.[0]?.function?.arguments ?? '').join(''), '{"m":"kips/reg/alpha"}');
});

// n is fixed to 1 by the chat schema (apps/api/src/gateway/schema/chat.ts), so interleaved
// choices cannot reach the gateway; the multi-choice carry logic is unit-tested in
// tests/gateway/model-names.test.ts.
test('usage-only chat chunk preserves split text and bills reported usage', async () => {
  const r = await chatScenario('usage-only'); const raw = await r.text(); assert.equal(r.status, 200, raw); assertNoUpstream(raw, 'wz/alpha', publicName);
  assert.equal(streamEvents(raw).flatMap(e => e.choices).map((c: any) => c.delta?.content ?? '').join(''), publicName);
  const row = (await f.database.query('SELECT id, input_tokens, output_tokens FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [customerId])).rows[0];
  assert.equal(Number(row.input_tokens), 3); assert.equal(Number(row.output_tokens), 2);
  const ledger = (await f.database.query("SELECT amount FROM billing_ledger WHERE reservation_id=$1 AND kind='charge' LIMIT 1", [row.id])).rows[0]; assert.equal(BigInt(ledger.amount), -5000000n); // Credits use one million internal units per token at multiplier 1.
});

test('premium bare model id is replaced exactly once in buffered and streamed text', async () => {
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const connected = await post('/api/owner/upstreams/premium', { baseURL: `http://127.0.0.1:${address.port}`, apiKey: 'sk-premium-test-key-0002', inputBound: 100, outputBound: 50 }, owner, 'PUT'); assert.equal(connected.status, 200, await connected.text());
  assert.equal((await post('/api/owner/prices', { model: 'kips/pre/gpt-mini', multiplier: '1' }, owner)).status, 201);
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE tier = 'premium' AND user_id = $1", [customerId]);
  for (const stream of [false, true]) {
    const r = await gateway('/v1/chat/completions', { model: 'kips/pre/gpt-mini', messages: [{ role: 'user', content: 'hi' }], stream, metadata: { scenario: 'premium' } }); const raw = await r.text();
    assert.equal(r.status, 200, raw); assert.equal(seen.at(-1), 'gpt-mini'); assertNoUpstream(raw, 'gpt-mini', 'kips/pre/gpt-mini');
    assert.equal(stream ? streamEvents(raw).flatMap(e => e.choices).map((c: any) => c.delta?.content ?? '').join('') : JSON.parse(raw).choices[0].message.content, 'use kips/pre/gpt-mini now');
  }
});

test('idle timeout drops held model fragments and releases reservations', async () => {
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const configured = await post('/api/owner/upstreams/regular', { baseURL: `http://127.0.0.1:${address.port}`, apiKey: 'sk-regular-test-key-0001', inputBound: 100, outputBound: 50, timeoutIdleMs: 1000 }, owner, 'PUT'); assert.equal(configured.status, 200, await configured.text());
  for (const path of ['/v1/chat/completions', '/v1/messages']) {
    const body = path.includes('chat') ? { model: publicName, messages: [{ role: 'user', content: 'hi' }] } : requestFor(path);
    const r = await gateway(path, { ...body, stream: true, metadata: { scenario: 'timeout' } }); const raw = await r.text();
    assert.equal(r.status, 200, raw); assertNoUpstream(raw, 'wz/alpha', publicName); assert.ok(raw.includes('served by '), raw); assert.match(raw, /error/i);
    let row = (await f.database.query('SELECT id, status FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [customerId])).rows[0];
    for (let i = 0; i < 100 && row.status === 'held'; i++) { await new Promise(resolve => setTimeout(resolve, 20)); row = (await f.database.query('SELECT id, status FROM billing_reservation WHERE id=$1 LIMIT 1', [row.id])).rows[0]; }
    assert.equal(row.status, 'released', path);
    assert.equal(Number((await f.database.query("SELECT count(*) AS count FROM billing_ledger WHERE reservation_id=$1 AND kind='charge'", [row.id])).rows[0].count), 0);
  }
});

test('priced chat records and charges the public model', async () => {
  assert.equal((await chat('kips/reg/alpha')).status, 200);
  assert.equal(seen.at(-1), 'wz/alpha');
  const reservation = (await f.database.query("SELECT model FROM billing_reservation WHERE model = 'kips/reg/alpha' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.equal(reservation.model, 'kips/reg/alpha');
  const charge = (await f.database.query("SELECT amount FROM billing_ledger WHERE kind = 'charge' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.ok(BigInt(charge.amount) < 0n);
});

test('raw upstream names are rejected like unknown names', async () => {
  const raw = await chat('wz/alpha');
  const unknown = await chat('unknown-model');
  assert.equal(raw.status, unknown.status);
  const rawBody = await raw.text();
  assert.ok(!rawBody.replaceAll('wz/alpha', '').includes('wz/'));
  assert.equal((JSON.parse(rawBody) as { error: { code: string } }).error.code, (await unknown.json() as { error: { code: string } }).error.code);
});

const publicName = 'kips/reg/alpha';
const expectedText = 'served by kips/reg/alpha now $& $1';
const gateway = (path: string, body?: object, method = 'POST') => fetch(root + path, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
const requestFor = (path: string, model = publicName) => path === '/v1/messages' ? { model, max_tokens: 20, messages: [{ role: 'user', content: 'hi' }] } : path === '/v1/responses' ? { model, input: 'hi' } : { model, input: 'hi' };
const noLeak = (raw: string) => assert.ok(!raw.includes('wz/'), raw);

test('messages and responses buffered responses rewrite model and text', async () => {
  for (const path of ['/v1/messages', '/v1/responses']) {
    const r = await gateway(path, requestFor(path)); const raw = await r.text();
    assert.equal(r.status, 200, raw); assert.equal(seen.at(-1), 'wz/alpha'); noLeak(raw);
    const result = JSON.parse(raw); assert.equal(result.model, publicName);
    assert.equal(path.endsWith('messages') ? result.content[0].text : result.output[0].content[0].text, expectedText);
  }
});

test('messages and responses streams rewrite split text and model fields', async () => {
  for (const path of ['/v1/messages', '/v1/responses']) {
    const r = await gateway(path, { ...requestFor(path), stream: true }); const raw = await r.text();
    assert.equal(r.status, 200, raw); assert.equal(seen.at(-1), 'wz/alpha'); noLeak(raw);
    const events = raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    const messages = path.endsWith('messages');
    const models = events.flatMap(e => [e.message?.model, e.response?.model].filter(Boolean));
    assert.ok(models.length); assert.ok(models.every(m => m === publicName));
    assert.equal(events.map(e => messages ? e.delta?.text ?? '' : e.type === 'response.output_text.delta' ? e.delta : '').join(''), expectedText);
  }
});

test('interleaved stream endings flush only their own block or item', async () => {
  for (const path of ['/v1/messages', '/v1/responses']) {
    const r = await gateway(path, { ...requestFor(path), stream: true, metadata: { scenario: 'interleaved' } });
    const raw = await r.text();
    assert.equal(r.status, 200);
    const events = raw.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    if (path.endsWith('messages')) {
      assert.equal(events.filter(e => e.index === 1).map(e => e.delta?.partial_json ?? '').join(''), publicName);
      // A block that ends while only the start of the upstream id is held drops that fragment.
      assert.equal(events.filter(e => e.index === 0).map(e => e.delta?.thinking ?? '').join(''), '');
      assert.ok(!raw.includes('wz/'));
    } else {
      assert.equal(events.filter(e => e.item_id === 'b' && e.type === 'response.output_text.delta').map(e => e.delta).join(''), publicName);
      assert.equal(events.filter(e => e.item_id === 'a' && e.type === 'response.output_text.delta').map(e => e.delta).join(''), '');
      assert.ok(!raw.includes('wz/'));
    }
  }
});

test('stored responses GET and DELETE do not expose upstream names', async () => {
  assert.equal((await gateway('/v1/responses', requestFor('/v1/responses'))).status, 200);
  for (const method of ['GET', 'DELETE']) {
    const r = await gateway('/v1/responses/resp_names', undefined, method); const raw = await r.text();
    assert.equal(r.status, 200, raw); noLeak(raw); const result = JSON.parse(raw);
    assert.equal(result.model, publicName); assert.equal(result.output[0].content[0].text, expectedText);
    assert.equal(seen.at(-1), 'wz/alpha');
  }
});

test('failed stored response GET rewrites its error', async () => {
  const created = await gateway('/v1/responses', { ...requestFor('/v1/responses'), metadata: { scenario: 'failed' } });
  const createdRaw = await created.text(); assert.equal(created.status, 200, createdRaw); noLeak(createdRaw);
  assert.equal(seen.at(-1), 'wz/alpha');
  const r = await gateway('/v1/responses/resp_failed', undefined, 'GET'); const raw = await r.text();
  assert.equal(r.status, 200, raw); noLeak(raw); const result = JSON.parse(raw);
  assert.equal(result.model, publicName); assert.equal(result.error.message, expectedText);
});

test('embeddings rewrite model and text', async () => {
  const r = await gateway('/v1/embeddings', requestFor('/v1/embeddings')); const raw = await r.text();
  assert.equal(r.status, 200, raw); assert.equal(seen.at(-1), 'wz/alpha'); noLeak(raw);
  const result = JSON.parse(raw); assert.equal(result.model, publicName); assert.equal(result.text, expectedText);
});

test('upstream 400 errors do not expose model names', async () => {
  for (const path of ['/v1/chat/completions', '/v1/messages']) {
    const body = path.includes('chat') ? { model: publicName, messages: [{ role: 'user', content: 'hi' }] } : requestFor(path);
    const r = await gateway(path, { ...body, metadata: { scenario: 'error' } }); const raw = await r.text();
    assert.equal(r.status, 400, raw); assert.equal(seen.at(-1), 'wz/alpha'); noLeak(raw);
  }
});

test('raw upstream names are rejected on other gateway endpoints', async () => {
  for (const path of ['/v1/messages', '/v1/responses', '/v1/embeddings']) {
    const count = seen.length; const r = await gateway(path, requestFor(path, 'wz/alpha'));
    assert.notEqual(r.status, 200, path); assert.equal(seen.length, count, path);
  }
});

test('owner and key settings accept public names and reject upstream names', async () => {
  for (const model of ['wz/alpha', publicName]) {
    const encoded = encodeURIComponent(model); const valid = model === publicName;
    const cases: [string, object, string, number][] = [
      [`/api/owner/model-overhead/${encoded}`, { inputOverheadTokens: 1, streamInputOverheadTokens: 1 }, 'PUT', 200],
      [`/api/owner/model-health/${encoded}/clear`, {}, 'POST', 200],
      ['/api/keys', { name: `model-${valid}`, allowedModels: [model] }, 'POST', 201],
      ['/api/owner/prices', { model, multiplier: '1' }, 'POST', 201],
    ];
    for (const [path, body, method, success] of cases) { const r = await post(path, body, owner, method); assert.equal(r.status, valid ? success : 400, `${path}: ${await r.text()}`); }
  }
});
