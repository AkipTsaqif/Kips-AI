import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

const origin = 'http://127.0.0.1:3000';
const f = await setup();
let upstream: Server, app: ReturnType<typeof createApp>, root: string, owner: string, customer: string, customerId: string;
const seen: string[] = [];
const bodies: any[] = [];
let failModel = '';
let upstreamURL = '';
const post = (path: string, body: object, cookie = customer, method = 'POST', requestOrigin = origin) => fetch(root + path, { method, headers: { 'content-type': 'application/json', origin: requestOrigin, cookie }, body: JSON.stringify(body) });
async function register(email: string) {
  assert.equal((await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' }, '')).status, 200);
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' }, '');
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}
before(async () => {
  upstream = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') { res.end(JSON.stringify({ data: ['wz/alpha', 'wz/beta', 'wz/gamma'].map(id => ({ id })) })); return; }
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { model: string }; seen.push(body.model); bodies.push(body);
    if (body.model === failModel) { res.statusCode = 500; res.end(JSON.stringify({ error: `wz/alpha sk-regular-test-key-0001 ${upstreamURL}` })); return; }
    res.end(JSON.stringify({ id: 'up', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }));
  });
  upstream.listen({ host: '127.0.0.1', port: 0 }); await once(upstream, 'listening');
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  upstreamURL = `http://127.0.0.1:${address.port}`;
  app = f.createTestApp(); root = await app.listen({ host: '127.0.0.1', port: 0 });
  owner = await register('owner@customer-models.test'); customer = await register('customer@customer-models.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['owner@customer-models.test'])).rows[0].id as string;
  customerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['customer@customer-models.test'])).rows[0].id as string;
  await app.close(); app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, upstreamSecret: 'upstream-test-secret-at-least-32-characters' }); root = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await post('/api/owner/upstreams/regular', { baseURL: `http://127.0.0.1:${address.port}`, apiKey: 'sk-regular-test-key-0001', inputBound: 100, outputBound: 50 }, owner, 'PUT')).status, 200);
  for (const [model, multiplier] of [['alpha', '2'], ['beta', '1']]) assert.equal((await post('/api/owner/prices', { model: `kips/reg/${model}`, multiplier }, owner)).status, 201);
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE tier = 'regular' AND user_id = $1", [customerId]);
  await f.database.query("UPDATE customer_balance SET credits = 1000000000 WHERE user_id = $1", [customerId]);
  await f.database.query("INSERT INTO model_health (model, tier, consecutive_failures, degraded_since) VALUES ('kips/reg/beta', 'regular', 5, now())");
});
after(async () => { await app?.close(); if (upstream) await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve())); await f.database.end(); });

test('customer model catalogue, billing, rate limits and authorization', async () => {
  const list = await fetch(root + '/api/models', { headers: { cookie: customer, origin } }); const raw = await list.text(); assert.equal(list.status, 200); assert.ok(!raw.includes('wz/'));
  const items = JSON.parse(raw).items as { id: string; status: string; multiplier: string | null }[];
  for (const [id, status, multiplier] of [['alpha', 'available', '2'], ['beta', 'degraded', '1'], ['gamma', 'unavailable', null]]) { const item = items.find(i => i.id === `kips/reg/${id}`); assert.ok(item); assert.equal(item.status, status); assert.equal(item.multiplier, multiplier); }
  const first = await post('/api/models/test', { model: 'kips/reg/alpha' }); const result = await first.json() as any; assert.equal(first.status, 200, JSON.stringify(result)); assert.equal(result.ok, true); assert.equal(result.inputTokens, 7); assert.equal(result.outputTokens, 3); assert.equal(result.charged, '20'); assert.equal(seen.at(-1), 'wz/alpha'); assert.deepEqual(bodies.at(-1).messages, [{ role: 'user', content: 'Reply with the single word: OK' }]); assert.equal(bodies.at(-1).max_tokens, 16);
  const rows = await f.database.query("SELECT status, source, model FROM billing_reservation WHERE user_id = $1 AND status = 'settled'", [customerId]); assert.equal(rows.rows.length, 1); assert.deepEqual(rows.rows[0], { status: 'settled', source: 'playground', model: 'kips/reg/alpha' });
  const limited = await post('/api/models/test', { model: 'kips/reg/alpha' }); assert.equal(limited.status, 429); assert.ok(limited.headers.get('retry-after'));
  await f.database.query("UPDATE customer_tier_balance SET credits = 0 WHERE tier = 'regular' AND user_id = $1", [customerId]);
  for (let i = 0; i < 2; i++) assert.equal((await post('/api/models/test', { model: 'kips/reg/beta' })).status, 402);
  assert.equal(Number((await f.database.query("SELECT count(*) AS n FROM billing_reservation WHERE user_id = $1 AND status = 'settled'", [customerId])).rows[0].n), 1);
  for (const [model, status] of [['kips/reg/gamma', 400], ['kips/reg/nope', 404], ['wz/alpha', 404]] as const) assert.equal((await post('/api/models/test', { model })).status, status);
  assert.equal((await post('/api/models/test', { model: 'kips/reg/alpha' }, '')).status, 401);
  assert.equal((await post('/api/models/test', { model: 'kips/reg/alpha' }, customer, 'POST', 'http://evil.example')).status, 403);
});


test('parallel admission, upstream failure and separate users', async () => {
  const second = await register('second@customer-models.test');
  const secondId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['second@customer-models.test'])).rows[0].id;
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE tier = 'regular' AND user_id = $1", [secondId]);
  await f.database.query("UPDATE customer_balance SET credits = 1000000000 WHERE user_id = $1", [secondId]);
  const parallel = await Promise.all([post('/api/models/test', { model: 'kips/reg/alpha' }, second), post('/api/models/test', { model: 'kips/reg/alpha' }, second)]);
  assert.deepEqual(parallel.map(r => r.status).sort(), [200, 429]);
  await f.database.query("UPDATE customer_tier_balance SET credits = 1000000000 WHERE tier = 'regular' AND user_id = $1", [customerId]);
  failModel = 'wz/beta';
  try {
    const response = await post('/api/models/test', { model: 'kips/reg/beta' });
    const text = await response.text(); assert.ok(response.status >= 400);
    for (const secret of ['wz/', 'sk-regular-test-key-0001', '127.0.0.1']) assert.ok(!text.includes(secret));
    assert.equal(Number((await f.database.query("SELECT count(*) AS n FROM billing_reservation WHERE user_id = $1 AND model = 'kips/reg/beta' AND status = 'settled'", [customerId])).rows[0].n), 0);
    assert.equal((await post('/api/models/test', { model: 'kips/reg/beta' })).status, 429);
  } finally { failModel = ''; }
});
