import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setup } from '../helpers/setup.js';
import { createUpstreamStore } from '../../apps/api/src/gateway/upstream.js';
import { parseKeysFile, seedUpstreams } from '../../apps/api/src/gateway/seed-upstreams.js';
import { shouldInsertFixturePrice } from '../../scripts/local/portal.js';

const f = await setup();
const keys = { regular: `regular-${randomUUID()}`, premium: `premium-${randomUUID()}`, unrestricted: `bad-${randomUUID()}` };
const server = createServer((req, res) => {
  const key = req.headers.authorization?.replace('Bearer ', '');
  if (key !== keys.regular && key !== keys.premium) { res.writeHead(401).end(); return; }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: key === keys.regular ? 'regular-model' : 'premium-model' }] }));
});
server.listen({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Missing server address');
const baseURL = `http://127.0.0.1:${address.port}`;
after(async () => { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); await f.database.end(); });

test('keys parser accepts comments and CRLF, and masks invalid lines', () => {
  assert.deepEqual(parseKeysFile(` # comment\r\nregular: ${keys.regular}\r\n\r\npremium: ${keys.premium}\r\n`), { regular: keys.regular, premium: keys.premium });
  assert.throws(() => parseKeysFile(`# comment\nunknown: ${keys.unrestricted}`), e => e instanceof Error && e.message.includes('line 2') && !e.message.includes(keys.unrestricted));
  assert.equal(shouldInsertFixturePrice(false), true);
  assert.equal(shouldInsertFixturePrice(true), false);
});

test('seeds missing tiers, preserves existing connections, and isolates rejected keys', async () => {
  const owner = await f.auth.api.signUpEmail({ body: { name: 'Owner', email: 'seed@example.test', password: 'password-12345' } });
  const store = createUpstreamStore(f.database, 'test-secret-at-least-32-characters-long');
  const result = await seedUpstreams(store, owner.user.id, { baseURL, keys });
  assert.deepEqual(result, [{ tier: 'regular', result: 'seeded', models: 1 }, { tier: 'premium', result: 'seeded', models: 1 }, { tier: 'unrestricted', result: 'failed', code: 'rejected' }]);
  const row = (await f.database.query('SELECT api_key_ciphertext, api_key_last4, base_url FROM upstream_tier WHERE tier=$1', ['regular'])).rows[0];
  assert.notEqual(row.api_key_ciphertext, keys.regular);
  assert.equal(row.api_key_ciphertext.includes(keys.regular), false);
  assert.equal(row.api_key_last4, keys.regular.slice(-4));
  const again = await seedUpstreams(store, owner.user.id, { baseURL: 'https://invalid.example', keys: { regular: 'different-key' } });
  assert.deepEqual(again, [{ tier: 'regular', result: 'skipped' }]);
  const unchanged = (await f.database.query('SELECT api_key_ciphertext, base_url FROM upstream_tier WHERE tier=$1', ['regular'])).rows[0];
  assert.equal(unchanged.api_key_ciphertext, row.api_key_ciphertext);
  assert.equal(unchanged.base_url, baseURL);
});
