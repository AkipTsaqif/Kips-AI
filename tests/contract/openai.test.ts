import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import OpenAI from 'openai';
import { setup } from '../helpers/setup.js';
import { usage } from '../../apps/api/src/fixture.js';

const fixture = await setup();
const user = await fixture.auth.api.signUpEmail({ body: { name: 'Contract', email: 'contract@example.test', password: 'test-password-123' } });
const verification = new URL(fixture.messages[0].url);
await fixture.auth.api.verifyEmail({ query: { token: verification.searchParams.get('token')! } });
const { key } = await fixture.keys.create(user.user.id);
const app = fixture.createTestApp();
let baseURL: string;
let client: OpenAI;
const body = { model: 'fixture-enabled', messages: [{ role: 'user' as const, content: 'Hi' }] };

before(async () => {
  baseURL = `${await app.listen({ host: '127.0.0.1', port: 0 })}/v1`;
  client = new OpenAI({ apiKey: key, baseURL });
});
after(async () => { await app.close(); await fixture.database.end(); });

async function rawStream(url: string, includeUsage: boolean) {
  const response = await fetch(`${url}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ ...body, stream: true, ...(includeUsage ? { stream_options: { include_usage: true } } : {}) }),
  });
  assert.match(response.headers.get('content-type')!, /^text\/event-stream/);
  const events = (await response.text()).trim().split('\n\n');
  assert.equal(events.at(-1), 'data: [DONE]');
  return events.slice(0, -1).map((event) => {
    assert.match(event, /^data: /);
    return JSON.parse(event.slice(6));
  });
}

test('lists only enabled models', async () => {
  const list = await client.models.list();
  assert.deepEqual(list.data.map((model) => model.id), ['fixture-enabled']);
  await assert.rejects(client.chat.completions.create({ ...body, model: 'fixture-disabled' }), { status: 404 });
});

test('returns validated buffered JSON and usage', async () => {
  const { data, response } = await client.chat.completions.create(body).withResponse();
  assert.match(response.headers.get('content-type')!, /^application\/json/);
  assert.equal(data.choices[0].message.content, 'Hello from fixture.');
  assert.deepEqual(data.usage, usage);
  for (const invalid of [
    { ...body, messages: [] },
    { ...body, stream: 'true' },
    { ...body, extra: true },
    { ...body, stream_options: { include_usage: true } },
    { ...body, stream: true, stream_options: { include_usage: 'true' } },
  ]) {
    const response = await fetch(`${baseURL}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(invalid) });
    assert.equal(response.status, 400);
  }
});

test('SDK stream helper aggregates assistant role and content', async () => {
  const completion = await client.chat.completions.stream(body).finalChatCompletion();
  assert.equal(completion.choices[0].message.role, 'assistant');
  assert.equal(completion.choices[0].message.content, 'Hello from fixture.');
});

test('default fixture streams with and without usage and ends with the sentinel', async () => {
  for (const includeUsage of [false, true]) {
    const chunks = await rawStream(baseURL, includeUsage);
    assert.equal(chunks[0].choices[0].delta.role, 'assistant');
    assert.equal(chunks.flatMap((chunk) => chunk.choices).map((choice) => choice.delta.content ?? '').join(''), 'Hello from fixture.');
    const nonUsage = includeUsage ? chunks.slice(0, -1) : chunks;
    assert.equal(nonUsage.at(-1).choices[0].finish_reason, 'stop');
    if (includeUsage) {
      for (const chunk of nonUsage) assert.equal(chunk.usage, null);
      assert.deepEqual(chunks.at(-1).usage, usage);
      assert.deepEqual(chunks.at(-1).choices, []);
    } else {
      for (const chunk of chunks) assert.equal(chunk.usage, undefined);
    }
  }
});

test('empty stream identifies assistant before ending', async () => {
  const emptyApp = fixture.createTestApp(async function* () {});
  try {
    const url = `${await emptyApp.listen({ host: '127.0.0.1', port: 0 })}/v1`;
    const chunks = await rawStream(url, true);
    assert.equal(chunks[0].choices[0].delta.role, 'assistant');
    assert.equal(chunks[0].usage, null);
    assert.equal(chunks.at(-2).choices[0].finish_reason, 'stop');
    assert.deepEqual(chunks.at(-1).usage, usage);
  } finally { await emptyApp.close(); }
});

test('streams incrementally before the upstream finishes', { timeout: 5000 }, async () => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const gatedApp = fixture.createTestApp(async function* () {
    yield 'Hello';
    entered();
    await gate;
    yield ' from fixture.';
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => { controller.abort(); release(); }, 3000);
  try {
    const url = `${await gatedApp.listen({ host: '127.0.0.1', port: 0 })}/v1`;
    const gatedClient = new OpenAI({ apiKey: key, baseURL: url, maxRetries: 0 });
    const { data, response } = await gatedClient.chat.completions.create({ ...body, stream: true, stream_options: { include_usage: true } }, { signal: controller.signal }).withResponse();
    assert.match(response.headers.get('content-type')!, /^text\/event-stream/);
    const iterator = data[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.value?.choices[0].delta.role, 'assistant');
    assert.equal(first.value?.choices[0].delta.content, 'Hello');
    await Promise.race([waiting, new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('gate timed out')), { once: true }))]);
    assert.equal(controller.signal.aborted, false);
    release();
    const rest = [];
    for (;;) { const next = await iterator.next(); if (next.done) break; rest.push(next.value); }
    assert.equal(rest[0].choices[0].delta.content, ' from fixture.');
    assert.equal(rest[1].choices[0].finish_reason, 'stop');
    assert.deepEqual(rest[2].usage, usage);
    assert.deepEqual(rest[2].choices, []);
  } finally { clearTimeout(timeout); release(); controller.abort(); await gatedApp.close(); }
});

test('production CSS contains used Tailwind utility', async () => {
  execFileSync('npm', ['run', 'build'], { stdio: 'pipe' });
  const files = await readdir('dist/web/assets');
  const css = await Promise.all(files.filter((file) => file.endsWith('.css')).map((file) => readFile(`dist/web/assets/${file}`, 'utf8')));
  assert.ok(css.some((content) => content.includes('.p-8{')));
});
