import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';

test('embeddings passes through and bills actual input', async () => {
  const f = await setup();
  const id = (await f.auth.api.signUpEmail({ body: { name: 'Endpoint', email: 'endpoint@example.test', password: 'test-password-123' } })).user.id;
  const { key } = await f.keys.create(id);
  await f.database.query("INSERT INTO billing_price(model,multiplier,owner_id) VALUES ('fixture-embed',1000000,$1)", [id]);
  await f.database.query("UPDATE customer_tier_balance SET credits=10000000000 WHERE user_id=$1 AND tier='regular'", [id]);
  await f.database.query('UPDATE customer_balance SET credits=10000000000 WHERE user_id=$1', [id]);
  const fixture = JSON.parse(await readFile('tests/fixtures/upstream/embeddings-basic.json', 'utf8'));
  const messages = JSON.parse(await readFile('tests/fixtures/upstream/messages-basic.json', 'utf8'));
  const count = JSON.parse(await readFile('tests/fixtures/upstream/messages-count-tokens.json', 'utf8'));
  const responses = JSON.parse(await readFile('tests/fixtures/upstream/responses-basic.json', 'utf8'));
  const server = createServer((request, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(request.url?.endsWith('/count_tokens') ? count.response.body : request.url?.endsWith('/messages') ? messages.response.body : request.url?.includes('/responses') ? responses.response.body : fixture.response.body)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const app = createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', omniRoute: { model: 'fixture-embed', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fake', inputBound: 1000, outputBound: 100 } });
  try {
    await app.ready();
    const response = await app.inject({ method: 'POST', url: '/v1/embeddings', headers: { authorization: `Bearer ${key}` }, payload: fixture.request });
    assert.equal(response.statusCode, 200); assert.equal(response.json().model, 'fixture-embed');
    const row = (await f.database.query('SELECT * FROM billing_reservation WHERE user_id=$1', [id])).rows[0];
    assert.equal(row.status, 'settled'); assert.equal(row.input_tokens, '4'); assert.equal(row.endpoint, 'embeddings');
    const message = await app.inject({ method: 'POST', url: '/v1/messages', headers: { 'x-api-key': key }, payload: { ...messages.request, model: 'fixture-embed' } });
    assert.equal(message.statusCode, 200);
    const mrow = (await f.database.query("SELECT * FROM billing_reservation WHERE endpoint='messages'")).rows[0];
    assert.equal(mrow.status, 'settled');
    const counted = await app.inject({ method: 'POST', url: '/v1/messages/count_tokens', headers: { 'x-api-key': key }, payload: { ...count.request, model: 'fixture-embed' } });
    assert.equal(counted.statusCode, 200);
    assert.equal((await f.database.query("SELECT count(*) FROM billing_reservation WHERE endpoint='messages'")).rows[0].count, '1');
    const created = await app.inject({ method: 'POST', url: '/v1/responses', headers: { authorization: `Bearer ${key}` }, payload: { ...responses.request, model: 'fixture-embed' } });
    assert.equal(created.statusCode, 200);
    const responseId = created.json().id;
    assert.equal((await f.database.query('SELECT user_id FROM responses_owner WHERE response_id=$1', [responseId])).rows[0].user_id, id);
    const fetched = await app.inject({ method: 'GET', url: `/v1/responses/${responseId}`, headers: { authorization: `Bearer ${key}` } });
    assert.equal(fetched.statusCode, 200);
  } finally { await app.close(); await new Promise<void>(resolve => server.close(() => resolve())); await f.database.end(); }
});
