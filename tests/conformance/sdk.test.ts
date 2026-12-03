import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import OpenAI from 'openai';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

const model = 'fixture-model';
const multiplier = 1000000n;
let f: Awaited<ReturnType<typeof setup>>;
let app: ReturnType<typeof createApp>;
let server: ReturnType<typeof createServer>;
let client: OpenAI;
let user: string;
let key: string;
let root: string;
let fixture: Record<string, any>;

before(async () => {
  f = await setup();
  user = (await f.auth.api.signUpEmail({ body: { name: 'Conformance', email: 'conformance@example.test', password: 'test-password-123' } })).user.id;
  key = (await f.keys.create(user)).key;
  await f.database.query('INSERT INTO billing_price(model,multiplier,owner_id) VALUES ($1,$2,$3)', [model, multiplier.toString(), user]);
  await f.database.query('UPDATE customer_balance SET credits=100000000000 WHERE user_id=$1', [user]);
  await f.database.query("UPDATE customer_tier_balance SET credits=100000000000 WHERE user_id=$1 AND tier='regular'", [user]);
  fixture = {};
  for (const name of ['chat-basic','chat-stream-basic','chat-stream-tools','chat-json-schema','embeddings-basic','messages-stream','responses-stream','responses-basic']) fixture[name] = JSON.parse(await readFile(`tests/fixtures/upstream/${name}.json`, 'utf8'));
  server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const part of req) parts.push(Buffer.from(part));
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {};
    const name = req.url?.includes('/embeddings') ? 'embeddings-basic' : req.url?.includes('/messages') ? 'messages-stream' : req.url?.includes('/responses') ? (body.stream ? 'responses-stream' : 'responses-basic') : body.stream ? (body.tools ? 'chat-stream-tools' : 'chat-stream-basic') : body.response_format ? 'chat-json-schema' : 'chat-basic';
    const response = fixture[name].response;
    res.writeHead(response.status, response.headers);
    res.end(response.sse ? response.sse.join('\n\n') + '\n\n' : JSON.stringify(response.body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  app = createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', omniRoute: { model, baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fake', inputBound: 10000, outputBound: 100 } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  client = new OpenAI({ baseURL: `${root}/v1`, apiKey: key });
});
after(async () => { await app?.close(); if (server) await new Promise<void>(resolve => server.close(() => resolve())); await f?.database.end(); });

async function billed(run: () => Promise<void>) {
  const before = BigInt((await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='regular'", [user])).rows[0].credits);
  const count = Number((await f.database.query('SELECT count(*) FROM billing_reservation WHERE user_id=$1', [user])).rows[0].count);
  await run();
  const rows = (await f.database.query('SELECT status,input_tokens,output_tokens,charge FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC', [user])).rows;
  assert.equal(rows.length, count + 1);
  const row = rows[0]; assert.equal(row.status, 'settled');
  const charge = (BigInt(row.input_tokens) + BigInt(row.output_tokens)) * multiplier;
  assert.equal(BigInt(row.charge), charge);
  const balance = BigInt((await f.database.query("SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier='regular'", [user])).rows[0].credits);
  assert.equal(before - balance, charge);
}
const messages = [{ role: 'user' as const, content: 'Say hello.' }];

test('OpenAI chat completion', async () => billed(async () => { const result = await client.chat.completions.create({ model, messages }); assert.equal(result.choices[0].message.content, 'Hello.'); }));
test('OpenAI streaming includes final usage', async () => billed(async () => { const stream = await client.chat.completions.create({ model, messages, stream: true, stream_options: { include_usage: true } }); let text = ''; let usage = false; for await (const chunk of stream) { text += chunk.choices[0]?.delta.content ?? ''; usage ||= !!chunk.usage; } assert.ok(text); assert.ok(usage); }));
test('OpenAI streamed tool calls are assembled', async () => billed(async () => { const stream = client.chat.completions.stream({ model, messages, tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }] }); const completion = await stream.finalChatCompletion(); const call = completion.choices[0].message.tool_calls?.[0]; assert.ok(call && call.type === 'function'); assert.equal(call.function.name, 'lookup'); assert.deepEqual(JSON.parse(call.function.arguments), { q: 'x' }); }));
test('OpenAI JSON schema', async () => billed(async () => { const result = await client.chat.completions.create({ model, messages, response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: { type: 'object' } } } }); assert.ok(result.choices[0].message.content); }));
test('OpenAI vision content', async () => billed(async () => { const result = await client.chat.completions.create({ model, messages: [{ role: 'user', content: [{ type: 'text', text: 'Describe' }, { type: 'image_url', image_url: { url: 'https://example.test/image.png' } }] }] }); assert.ok(result.choices[0].message.content); }));
test('OpenAI embeddings', async () => billed(async () => { const result = await client.embeddings.create({ model, input: 'hello' }); assert.ok(result.data[0].embedding.length); }));
async function sse(path: string, body: object, headers: Record<string,string>) { const response = await fetch(`${root}/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); assert.equal(response.status, 200); const text = await response.text(); return text.split(/\r?\n\r?\n/).filter(Boolean).map(event => event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')).filter(Boolean); }
test('Anthropic messages SSE', async () => billed(async () => { const events = await sse('messages', { ...fixture['messages-stream'].request, model }, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }); assert.ok(events.some(event => event.includes('message_stop'))); }));
test('Responses SSE', async () => billed(async () => { const events = await sse('responses', { ...fixture['responses-stream'].request, model }, { authorization: `Bearer ${key}` }); assert.ok(events.some(event => event.includes('response.completed'))); }));
test('Responses previous_response_id', async () => { let id = ''; await billed(async () => { const r = await fetch(`${root}/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...fixture['responses-basic'].request, model }) }); assert.equal(r.status, 200); id = (await r.json() as { id: string }).id; }); await billed(async () => { const r = await fetch(`${root}/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...fixture['responses-basic'].request, model, previous_response_id: id }) }); assert.equal(r.status, 200); await r.text(); }); });

test.skip('owner-configured real OmniRoute chat conformance', () => {});
