import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

const f = await setup();
const id = (await f.auth.api.signUpEmail({ body: { name: 'Chat', email: 'chat-gateway@example.test', password: 'test-password-123' } })).user.id;
const { key } = await f.keys.create(id);
let server: Server;
let app: ReturnType<typeof createApp>;
let root: string;
let scenario = 'chat-tools';
let seen: { body: any; session: string | string[] | undefined }[] = [];
const model = 'fixture-model';
const fixtures = new Map<string, any>();

before(async () => {
  for (const name of ['chat-tools', 'chat-stream-basic', 'chat-stream-tools', 'chat-stream-midstream-error', 'chat-estimated-usage', 'chat-error-429', 'chat-stream-usage-on-choice']) {
    fixtures.set(name, JSON.parse(await readFile(`tests/fixtures/upstream/${name}.json`, 'utf8')));
  }
  await f.database.query("INSERT INTO billing_price(model,multiplier,owner_id) VALUES ($1,1000000,$2)", [model, id]);
  await f.database.query("UPDATE customer_tier_balance SET credits=100000000000 WHERE user_id=$1 AND tier='regular'", [id]);
  await f.database.query('UPDATE customer_balance SET credits=100000000000 WHERE user_id=$1', [id]);
  server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const body = JSON.parse(Buffer.concat(parts).toString());
    seen.push({ body, session: req.headers['x-omniroute-session-id'] });
    const result = fixtures.get(scenario).response;
    res.writeHead(result.status, result.headers);
    if (result.sse) res.end(result.sse.map((event: string) => `${event}\n\n`).join(''));
    else res.end(JSON.stringify(result.body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  app = createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', upstreamSecret: 'test-secret-at-least-32-characters-long', omniRoute: { model, baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fake', inputBound: 1000, outputBound: 100 } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
});
after(async () => {
  await app?.close();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  await f.database.end();
});
const request = (extra: Record<string, unknown> = {}, apiKey = key) => fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }], ...extra }) });
async function stream(extra: Record<string, unknown> = {}) {
  const response = await request({ stream: true, ...extra });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n\n');
  assert.equal(events.pop(), 'data: [DONE]');
  return events.map(event => JSON.parse(event.slice(6)));
}

test('usage on a choices chunk reaches the client only when requested and is billed either way', async () => {
  scenario = 'chat-stream-usage-on-choice';
  for (const include of [true, false]) {
    const chunks = await stream(include ? { stream_options: { include_usage: true } } : {});
    const withUsage = chunks.filter(c => c.usage);
    assert.equal(withUsage.length, include ? 1 : 0, );
    if (include) assert.equal(withUsage[0].usage.total_tokens, 9);
    assert.equal(chunks.map(c => c.choices[0]?.delta?.content ?? '').join(''), 'Hello');
    const row = (await f.database.query("SELECT status, input_tokens, output_tokens FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1", [id])).rows[0];
    assert.deepEqual([row.status, row.input_tokens, row.output_tokens], ['settled', '7', '2']);
  }
});
test('buffered tool calls pass through with a rewritten generation id', async () => {
  scenario = 'chat-tools';
  const response = await request();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, response.headers.get('x-generation-id'));
  assert.notEqual(body.id, fixtures.get(scenario).response.body.id);
  assert.deepEqual(body.choices[0].message.tool_calls, fixtures.get(scenario).response.body.choices[0].message.tool_calls);
});
test('stream filters heartbeat and emits usage only when requested', async () => {
  scenario = 'chat-stream-basic';
  for (const include of [false, true]) {
    const chunks = await stream(include ? { stream_options: { include_usage: true } } : {});
    assert.equal(chunks.filter(c => c.choices.length === 0).length, include ? 1 : 0);
    if (include) assert.equal(chunks.at(-1).usage.total_tokens, 11);
  }
});
test('stream preserves tool call deltas', async () => {
  scenario = 'chat-stream-tools';
  const chunks = await stream();
  const expected = fixtures.get(scenario).response.sse.filter((e: string) => e.includes('tool_calls')).map((e: string) => JSON.parse(e.slice(6)).choices[0].delta.tool_calls).filter(Boolean);
  assert.deepEqual(chunks.map(c => c.choices[0]?.delta?.tool_calls).filter(Boolean), expected);
});
test('upstream stream error releases the hold without charging', async () => {
  scenario = 'chat-stream-midstream-error';
  const before = (await f.database.query("SELECT count(*) FROM billing_ledger WHERE kind='charge'")).rows[0].count;
  const chunks = await stream();
  assert.equal(chunks.at(-1).choices[0].finish_reason, 'error');
  assert.ok(chunks.at(-1).error);
  assert.equal((await f.database.query("SELECT count(*) FROM billing_ledger WHERE kind='charge'")).rows[0].count, before);
  assert.equal((await f.database.query('SELECT status FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0].status, 'released');
});
test('estimated usage is recorded', async () => {
  scenario = 'chat-estimated-usage';
  assert.equal((await request()).status, 200);
  assert.equal((await f.database.query('SELECT usage_estimated FROM billing_reservation WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0].usage_estimated, true);
});
test('upstream rate limit returns 429 and Retry-After', async () => {
  scenario = 'chat-error-429';
  const response = await request();
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), new Headers(fixtures.get(scenario).response.headers).get('retry-after'));
});
test('unknown parameter is rejected before upstream', async () => {
  const before = seen.length;
  const response = await request({ made_up_parameter: 1 });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'unsupported_parameter');
  assert.equal(seen.length, before);
});
test('forwarding hashes user and forces usage and clamps output', async () => {
  scenario = 'chat-stream-basic';
  await stream({ user: id, max_tokens: 1000 });
  const forwarded = seen.at(-1)!;
  assert.notEqual(forwarded.body.user, id);
  assert.ok(forwarded.body.user);
  assert.equal(forwarded.session, `kips:${forwarded.body.user}`);
  assert.equal(forwarded.body.stream_options.include_usage, true);
  assert.equal(forwarded.body.max_tokens, 100);
});
