import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

let f: Awaited<ReturnType<typeof setup>>;
let app: ReturnType<typeof createApp>;
let key: string, user: string, stream = '';

before(async () => {
  f = await setup();
  user = (await f.auth.api.signUpEmail({ body: { name: 'Security', email: 'endpoint-security@example.test', password: 'test-password-123' } })).user.id;
  key = (await f.keys.create(user)).key;
  await f.database.query("INSERT INTO billing_price(model,multiplier,owner_id) VALUES ('security-model',1000000,$1)", [user]);
  await f.database.query("UPDATE customer_tier_balance SET credits=10000000000 WHERE user_id=$1 AND tier='regular'", [user]);
  await f.database.query('UPDATE customer_balance SET credits=10000000000 WHERE user_id=$1', [user]);
  app = createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', omniRoute: { model: 'security-model', baseURL: 'http://127.0.0.1:9999/v1', apiKey: 'fake', inputBound: 1000, outputBound: 100 }, upstreamFetch: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) });
  await app.ready();
});
after(async () => { if (app) await app.close(); if (f) await f.database.end(); });

for (const endpoint of ['messages', 'responses'] as const) {
  test(`${endpoint} streams charge only complete valid usage`, async () => {
    const start = 'event: message_start\ndata: {"message":{"usage":{"input_tokens":2}}}\n\nevent: message_delta\ndata: {"usage":{"output_tokens":3}}\n\n';
    const complete = endpoint === 'messages' ? start + 'event: message_stop\ndata: {}\n\n' : 'event: response.completed\ndata: {"response":{"usage":{"input_tokens":2,"output_tokens":3}}}\n\n';
    const cases = endpoint === 'messages' ? [start, complete + 'event: error\ndata: {"secret":"private"}\n\n', complete + 'event: message_delta\ndata: not-json\n\n', 'event: message_stop\ndata: {}\n\n'] : ['', complete + 'event: response.failed\ndata: {}\n\n', complete + 'event: error\ndata: {"secret":"private"}\n\n', 'event: response.completed\ndata: {}\n\n', 'event: response.completed\ndata: not-json\n\n'];
    for (const sample of [complete, ...cases]) {
      stream = sample;
      const result = await app.inject({ method: 'POST', url: `/v1/${endpoint}`, headers: { authorization: `Bearer ${key}` }, payload: endpoint === 'messages' ? { model: 'security-model', messages: [{ role: 'user', content: 'hello' }], max_tokens: 10, stream: true } : { model: 'security-model', input: 'hello', stream: true } });
      assert.equal(result.statusCode, 200);
      const row = (await f.database.query('SELECT status FROM billing_reservation WHERE user_id=$1 AND id=$2', [user, String(result.headers['x-generation-id']).slice(4)])).rows[0];
      assert.equal(row.status, sample === complete ? 'settled' : 'released');
      if (sample !== complete) {
        const expected = endpoint === 'messages' ? { type: 'error', error: { type: 'api_error', message: 'The upstream request failed.' } } : { type: 'error', code: 'upstream_error', message: 'The upstream request failed.' };
        assert.ok(result.body.includes(`event: error\ndata: ${JSON.stringify(expected)}\n\n`));
        assert.doesNotMatch(result.body, /private/);
      }
    }
  });
}

test('responses background mode and unknown fields are rejected before upstream', async () => {
  for (const [url, payload] of [
    ['/v1/responses', { model: 'security-model', input: 'hi', background: true }],
    ['/v1/embeddings', { model: 'security-model', input: 'hi', provider: { order: ['x'] } }],
    ['/v1/messages', { model: 'security-model', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }], plugins: [] }],
  ] as const) {
    const response = await app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${key}` }, payload });
    assert.equal(response.statusCode, 400, url);
    assert.equal(response.json().error.code, 'unsupported_parameter', url);
  }
});
