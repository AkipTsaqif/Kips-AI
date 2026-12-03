import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import OpenAI from 'openai';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

const { KIPS_CONFORMANCE_URL: url, KIPS_CONFORMANCE_KEY: upstreamKey, KIPS_CONFORMANCE_MODEL: model } = process.env;
const tier = process.env.KIPS_CONFORMANCE_TIER || 'regular';
const missing = ['KIPS_CONFORMANCE_URL', 'KIPS_CONFORMANCE_KEY', 'KIPS_CONFORMANCE_MODEL'].filter(k => !process.env[k]);
const skip = missing.length ? `Missing ${missing.join(', ')}` : false;
const origin = 'http://127.0.0.1:3000';
let f: Awaited<ReturnType<typeof setup>>;
let app: ReturnType<typeof createApp>;
let root: string, owner: string, user: string, key: string;
let client: OpenAI;
const summary: object[] = [];
const messages = [{ role: 'user' as const, content: 'Say hello briefly.' }];

async function request(path: string, method = 'GET', body?: object, cookie = owner) {
  return fetch(root + path, { method, headers: { cookie, origin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function register(email: string) {
  const signup = await request('/api/auth/sign-up/email', 'POST', { name: email, email, password: 'password-12345' }, '');
  assert.equal(signup.status, 200);
  const verification = new URL(f.messages.at(-1)!.url);
  await fetch(root + verification.pathname + verification.search, { redirect: 'manual' });
  const login = await request('/api/auth/sign-in/email', 'POST', { email, password: 'password-12345' }, '');
  assert.equal(login.status, 200);
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}
before(async () => {
  if (skip) return;
  f = await setup();
  app = f.createTestApp(); root = await app.listen({ host: '127.0.0.1', port: 0 });
  owner = await register('real-owner@example.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email=$1', ['real-owner@example.test'])).rows[0].id;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: 'conformance-test-secret-at-least-32-characters' });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  const connected = await request(`/api/owner/upstreams/${tier}`, 'PUT', { baseURL: url, apiKey: upstreamKey, inputBound: 10000, outputBound: 32, trustedPrivateHttp: process.env.KIPS_CONFORMANCE_INSECURE_HTTP === '1' });
  assert.equal(connected.status, 200, await connected.clone().text());
  const loaded = ((await connected.json()) as { models: string[] }).models;
  assert.ok(loaded.includes(model!), `KIPS_CONFORMANCE_MODEL "${model}" is not in the model list OmniRoute returned for this key (${loaded.length} models): ${loaded.slice(0, 50).join(', ')}${loaded.length > 50 ? ', …' : ''}`);
  assert.equal((await request('/api/owner/prices', 'POST', { model, multiplier: '1' })).status, 201);
  if (process.env.KIPS_CONFORMANCE_EMBED_MODEL && process.env.KIPS_CONFORMANCE_EMBED_MODEL !== model) assert.equal((await request('/api/owner/prices', 'POST', { model: process.env.KIPS_CONFORMANCE_EMBED_MODEL, multiplier: '1' })).status, 201);
  await register('real-customer@example.test');
  user = (await f.database.query('SELECT id FROM "user" WHERE email=$1', ['real-customer@example.test'])).rows[0].id;
  key = (await f.keys.create(user)).key;
  await f.database.query('UPDATE customer_balance SET credits=100000000000 WHERE user_id=$1', [user]);
  await f.database.query('UPDATE customer_tier_balance SET credits=100000000000 WHERE user_id=$1 AND tier=$2', [user, tier]);
  client = new OpenAI({ baseURL: `${root}/v1`, apiKey: key });
});
after(async () => { await app?.close(); await f?.database.end(); if (!skip) console.log('Conformance summary:', JSON.stringify(summary)); });
async function billed(name: string, run: () => Promise<void>) {
  const balance = async () => BigInt((await f.database.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2', [user, tier])).rows[0].credits);
  const beforeBalance = await balance();
  const count = Number((await f.database.query('SELECT count(*) FROM billing_reservation WHERE user_id=$1', [user])).rows[0].count);
  const start = Date.now(); await run();
  const rows = (await f.database.query('SELECT status,input_tokens,output_tokens,charge,usage_estimated FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC', [user])).rows;
  assert.equal(rows.length, count + 1); const row = rows[0]; assert.equal(row.status, 'settled');
  assert.equal(BigInt(row.charge), (BigInt(row.input_tokens) + BigInt(row.output_tokens)) * 1000000n);
  assert.equal(beforeBalance - await balance(), BigInt(row.charge));
  summary.push({ name, latencyMs: Date.now() - start, input: row.input_tokens, output: row.output_tokens, usage_estimated: row.usage_estimated });
}
test('real chat', { skip }, async () => billed('chat', async () => {
  const { data, response } = await client.chat.completions.create({ model: model!, messages, max_tokens: 32 }).withResponse();
  assert.equal(response.status, 200); assert.ok(response.headers.get('x-generation-id')); assert.ok(data.choices[0].message.content); assert.ok(data.usage);
}));
for (const include of [true, false]) test(`real stream usage ${include}`, { skip }, async () => billed(`stream-${include}`, async () => {
  const stream = await client.chat.completions.create({ model: model!, messages, max_tokens: 32, stream: true, ...(include ? { stream_options: { include_usage: true } } : {}) });
  let text = '', usage = false, chunks = 0; for await (const chunk of stream) { chunks++; text += chunk.choices[0]?.delta.content ?? ''; usage ||= !!chunk.usage; }
  assert.ok(chunks && text); assert.equal(usage, include);
}));
test('real tools', { skip: skip || (process.env.KIPS_CONFORMANCE_TOOLS !== '1' && 'KIPS_CONFORMANCE_TOOLS is not 1') }, async () => billed('tools', async () => {
  const stream = client.chat.completions.stream({ model: model!, messages: [{ role: 'user', content: 'What time is it?' }], max_tokens: 32, tools: [{ type: 'function', function: { name: 'get_time', parameters: { type: 'object', properties: {} } } }], tool_choice: 'required' });
  const result = await stream.finalChatCompletion(); const call = result.choices[0].message.tool_calls?.[0]; assert.ok(call && call.type === 'function'); assert.equal(call.function.name, 'get_time');
}));
test('real embeddings', { skip: skip || (!process.env.KIPS_CONFORMANCE_EMBED_MODEL && 'KIPS_CONFORMANCE_EMBED_MODEL is not set') }, async () => billed('embeddings', async () => { const result = await client.embeddings.create({ model: process.env.KIPS_CONFORMANCE_EMBED_MODEL!, input: 'hello' }); assert.ok(result.data[0].embedding.length); }));
test('owner model tests and readiness', { skip }, async () => {
  const response = await request('/api/owner/model-tests', 'POST', { model, mode: 'all' }); assert.equal(response.status, 200);
  const result = await response.json() as { results: { mode: string; ok: boolean }[] };
  for (const mode of ['basic', 'stream']) assert.ok(result.results.find(r => r.mode === mode)?.ok, `${mode} probe failed`);
  const readiness = await (await request('/api/owner/readiness')).json() as { items: { model: string; ready: boolean }[] };
  assert.equal(readiness.items.find(i => i.model === model)?.ready, true);
});
