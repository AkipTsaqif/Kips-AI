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
  await f.database.query("UPDATE customer_tier_balance SET credits=100000000 WHERE user_id=$1 AND tier='regular'", [id]);
  await f.database.query('UPDATE customer_balance SET credits=100000000 WHERE user_id=$1', [id]);
  const fixture = JSON.parse(await readFile('tests/fixtures/upstream/embeddings-basic.json', 'utf8'));
  const server = createServer((_request, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(fixture.response.body)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const app = createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', omniRoute: { model: 'fixture-embed', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'fake', inputBound: 1000, outputBound: 100 } });
  try {
    await app.ready();
    const response = await app.inject({ method: 'POST', url: '/v1/embeddings', headers: { authorization: `Bearer ${key}` }, payload: fixture.request });
    assert.equal(response.statusCode, 200); assert.equal(response.json().model, 'fixture-embed');
    const row = (await f.database.query('SELECT * FROM billing_reservation WHERE user_id=$1', [id])).rows[0];
    assert.equal(row.status, 'settled'); assert.equal(row.input_tokens, '4'); assert.equal(row.endpoint, 'embeddings');
  } finally { await app.close(); await new Promise<void>(resolve => server.close(() => resolve())); await f.database.end(); }
});
