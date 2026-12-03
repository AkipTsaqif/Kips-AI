import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { BillingError, createBillingStore } from '../../apps/api/src/billing/store.js';

const origin = 'http://127.0.0.1:3000';
const password = 'password-12345';

type Account = { id: string; cookie: string };
type KeyLimit = { tier: string; tokens: number; period: string; used: string };
type KeyRow = {
  id: string;
  name: string | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  allowed_models: string[] | null;
  limits: KeyLimit[];
};

type CreatedKey = { id: string; key: string };

const f = await setup();
let app = f.createTestApp();
let root = '';

before(async () => {
  root = await app.listen({ host: '127.0.0.1', port: 0 });
});

after(async () => {
  await app.close();
  await f.database.end();
});

function headers(cookie?: string, requestOrigin: string | null = origin) {
  const result: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie) result.cookie = cookie;
  if (requestOrigin !== null) result.origin = requestOrigin;
  return result;
}

function post(path: string, body: unknown, cookie?: string, requestOrigin: string | null = origin) {
  return fetch(root + path, {
    method: 'POST',
    headers: headers(cookie, requestOrigin),
    body: JSON.stringify(body),
  });
}

function patch(path: string, body: unknown, cookie?: string, requestOrigin: string | null = origin) {
  return fetch(root + path, {
    method: 'PATCH',
    headers: headers(cookie, requestOrigin),
    body: JSON.stringify(body),
  });
}

function remove(path: string, cookie?: string, requestOrigin: string | null = origin) {
  const requestHeaders: Record<string, string> = {};
  if (cookie) requestHeaders.cookie = cookie;
  if (requestOrigin !== null) requestHeaders.origin = requestOrigin;
  return fetch(root + path, {
    method: 'DELETE',
    headers: requestHeaders,
  });
}

function get(path: string, cookie?: string) {
  return fetch(root + path, { headers: cookie ? { cookie } : undefined });
}

async function register(email: string): Promise<Account> {
  const signup = await post('/api/auth/sign-up/email', { name: email, email, password });
  assert.equal(signup.status, 200);

  const verification = new URL(f.messages.at(-1)!.url);
  const verified = await fetch(root + verification.pathname + verification.search, { redirect: 'manual' });
  assert.ok(verified.status < 400);

  const login = await post('/api/auth/sign-in/email', { email, password });
  assert.equal(login.status, 200);
  return {
    id: (await f.database.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0].id as string,
    cookie: login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
  };
}

async function listKeys(cookie: string): Promise<KeyRow[]> {
  const response = await get('/api/keys', cookie);
  assert.equal(response.status, 200);
  return await response.json() as KeyRow[];
}

test('API key management supports names, allowlists, limits, usage and ownership guards', async () => {
  const alice = await register('keys-alice@example.test');
  const bob = await register('keys-bob@example.test');

  assert.equal((await get('/api/keys')).status, 401);
  assert.equal((await post('/api/keys', {}, alice.cookie, null)).status, 403, 'mutations require same-origin requests');

  const createdResponse = await post('/api/keys', {
    name: ' Production key ',
    allowedModels: ['gpt-mini', 'claude-lite'],
    limits: [
      { tier: 'regular', tokens: 3, period: 'daily' },
      { tier: 'premium', tokens: 20, period: 'weekly' },
    ],
  }, alice.cookie);
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json() as CreatedKey;
  assert.ok(created.id);
  assert.match(created.key, /^kips_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Object.keys(created).sort(), ['id', 'key']);

  const duplicate = await post('/api/keys', { name: 'production KEY' }, alice.cookie);
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'name_taken' });

  const firstList = await listKeys(alice.cookie);
  assert.equal(firstList.length, 1);
  assert.equal(firstList[0].id, created.id);
  assert.equal(firstList[0].name, 'Production key');
  assert.deepEqual(firstList[0].allowed_models, ['gpt-mini', 'claude-lite']);
  assert.equal(firstList[0].revoked_at, null);
  assert.equal(firstList[0].last_used_at, null);
  assert.ok(firstList[0].created_at);
  assert.deepEqual(firstList[0].limits.map(limit => ({ tier: limit.tier, tokens: limit.tokens, period: limit.period, used: limit.used })), [
    { tier: 'premium', tokens: 20, period: 'weekly', used: '0' },
    { tier: 'regular', tokens: 3, period: 'daily', used: '0' },
  ]);
  assert.equal(JSON.stringify(firstList).includes(created.key), false, 'the secret is returned only on creation');

  // The list usage is the sum of settled charges and still-held reservations,
  // represented in whole tokens even when a model multiplier is fractional.
  await f.database.query('UPDATE customer_balance SET credits = 100000000 WHERE user_id = $1', [alice.id]);
  await f.database.query("UPDATE customer_tier_balance SET credits = 100000000 WHERE user_id = $1 AND tier = 'regular'", [alice.id]);
  const billing = createBillingStore(f.database);
  const model = 'keys-v2-limit-model';
  await billing.setPrice(model, 1_250_000n, alice.id);

  const meteredCall = (id: string) => ({
    id,
    accountId: alice.id,
    apiKeyId: created.id,
    tier: 'regular' as const,
    model,
    endpoint: 'chat' as const,
    source: 'api' as const,
    holdInput: 1n,
    holdOutput: 0n,
    inputBound: 1n,
    outputBound: 0n,
  });

  await billing.reserveCall(meteredCall('keys-v2-settled'));
  const settled = await billing.settleUsage('keys-v2-settled', alice.id, { promptTokens: 1, completionTokens: 0 });
  assert.equal(settled.charge, 1_250_000n);
  await billing.reserveCall(meteredCall('keys-v2-held'));

  const usedList = await listKeys(alice.cookie);
  const usedKey = usedList.find(key => key.id === created.id)!;
  assert.ok(usedKey.last_used_at);
  assert.equal(usedKey.limits.find(limit => limit.tier === 'regular')?.used, '2.5');
  assert.equal(usedKey.limits.find(limit => limit.tier === 'premium')?.used, '0');

  await assert.rejects(
    () => billing.reserveCall(meteredCall('keys-v2-over-cap')),
    (error: unknown) => error instanceof BillingError && error.code === 'key_limit_exceeded',
  );
  assert.equal((await f.database.query("SELECT count(*)::int AS count FROM billing_reservation WHERE id = 'keys-v2-over-cap'")).rows[0].count, 0);

  assert.equal((await patch(`/api/keys/${created.id}`, { name: 'Renamed key' }, alice.cookie, null)).status, 403, 'patch also requires same-origin requests');
  const updatedResponse = await patch(`/api/keys/${created.id}`, {
    name: 'Renamed key',
    allowedModels: null,
    limits: [{ tier: 'unrestricted', tokens: 99, period: 'lifetime' }],
  }, alice.cookie);
  assert.equal(updatedResponse.status, 204);

  const updatedList = await listKeys(alice.cookie);
  const updated = updatedList.find(key => key.id === created.id)!;
  assert.equal(updated.name, 'Renamed key');
  assert.equal(updated.allowed_models, null);
  assert.deepEqual(updated.limits, [{ tier: 'unrestricted', tokens: 99, period: 'lifetime', used: '0' }]);

  assert.equal((await patch(`/api/keys/${created.id}`, { name: 'Alice key' }, bob.cookie)).status, 404, 'a different user cannot patch the key');
  assert.equal((await remove(`/api/keys/${created.id}`, alice.cookie, null)).status, 403, 'revoke also requires same-origin requests');
  assert.equal((await remove(`/api/keys/${created.id}`, alice.cookie)).status, 204);
  assert.equal((await patch(`/api/keys/${created.id}`, { name: 'After revoke' }, alice.cookie)).status, 404, 'revoked keys cannot be patched');

  const revokedList = await listKeys(alice.cookie);
  const revoked = revokedList.find(key => key.id === created.id)!;
  assert.ok(revoked.revoked_at);
  assert.equal(revoked.name, 'Renamed key');
  assert.equal((await remove(`/api/keys/${created.id}`, bob.cookie)).status, 404);
});
