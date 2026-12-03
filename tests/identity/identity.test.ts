import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setup } from '../helpers/setup.js';
import { createSmtpMailer } from '../../apps/api/src/auth/mail.js';

const f = await setup();
let app = f.createTestApp();
let root = await app.listen({ host: '127.0.0.1', port: 0 });
after(async () => { await app.close(); await f.database.end(); });
const post = (path: string, body: object, cookie?: string) => fetch(`${root}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body), redirect: 'manual' });

async function register(email: string) {
  const response = await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' });
  assert.equal(response.status, 200);
  const denied = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  assert.equal(denied.status, 403);
  const url = new URL(f.messages.at(-1)!.url);
  const verified = await fetch(`${root}${url.pathname}${url.search}`, { redirect: 'manual' });
  assert.ok(verified.status < 400);
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  assert.equal(login.status, 200);
  return login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

test('verification, reset, session keys, isolation and revocation', async () => {
  const alice = await register('alice@example.test');
  const bob = await register('bob@example.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email = $1', ['alice@example.test'])).rows[0].id as string;
  await app.close();
  const ownerApp = (await import('../../apps/api/src/app.js')).createApp({ auth: f.auth, database: f.database, baseURL: 'http://127.0.0.1:3000', ownerAccountId: ownerId });
  const ownerRoot = await ownerApp.listen({ host: '127.0.0.1', port: 0 });
  try {
    assert.equal((await fetch(`${ownerRoot}/api/account`)).status, 401);
    assert.deepEqual(await (await fetch(`${ownerRoot}/api/account`, { headers: { cookie: alice } })).json(), { id: ownerId, email: 'alice@example.test', isOwner: true, models: [{ id: 'fixture-enabled', tier: 'regular', inputOverheadTokens: 0, streamInputOverheadTokens: 0 }] });
    assert.equal((await (await fetch(`${ownerRoot}/api/account`, { headers: { cookie: bob } })).json() as { isOwner: boolean }).isOwner, false);
    assert.equal((await fetch(`${ownerRoot}/api/account`, { headers: { cookie: bob, origin: 'http://evil.test' } })).status, 403);
    assert.equal((await fetch(`${ownerRoot}/api/owner/prices`)).status, 401);
    assert.equal((await fetch(`${ownerRoot}/api/owner/prices`, { headers: { cookie: bob } })).status, 403);
    const priceBody = JSON.stringify({ model: 'fixture-enabled', multiplier: '1.25' });
    assert.equal((await fetch(`${ownerRoot}/api/owner/prices`, { method: 'POST', headers: { cookie: alice, 'content-type': 'application/json' }, body: priceBody })).status, 403);
    assert.equal((await fetch(`${ownerRoot}/api/owner/prices`, { method: 'POST', headers: { cookie: bob, origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' }, body: priceBody })).status, 403);
    assert.equal((await fetch(`${ownerRoot}/api/owner/prices`, { method: 'POST', headers: { cookie: alice, origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' }, body: priceBody })).status, 201);
    const prices = await (await fetch(`${ownerRoot}/api/owner/prices`, { headers: { cookie: alice } })).json() as { multiplier: string }[];
    assert.equal(prices[0].multiplier, '1.25');
    const sendPrice = (multiplier: string) => fetch(`${ownerRoot}/api/owner/prices`, { method: 'POST', headers: { cookie: alice, origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', multiplier }) });
    assert.equal((await sendPrice('1844674407370.955161')).status, 201);
    assert.equal((await sendPrice('1844674407370.955162')).status, 400);
    const versions = await (await fetch(`${ownerRoot}/api/owner/prices`, { headers: { cookie: alice } })).json() as { multiplier: string }[];
    assert.equal(versions.length, 2);
    assert.equal(versions[0].multiplier, '1844674407370.955161');
    assert.equal((await sendPrice('1.25')).status, 201);
  } finally { await ownerApp.close(); app = f.createTestApp(); root = await app.listen({ host: '127.0.0.1', port: 0 }); }
  assert.equal((await fetch(`${root}/api/keys`)).status, 401);
  assert.equal((await post('/api/keys', {})).status, 401);
  assert.equal((await fetch(`${root}/api/keys`, { method: 'POST', headers: { cookie: alice } })).status, 403);
  const created = await post('/api/keys', {}, alice);
  assert.equal(created.status, 201);
  const { id, key } = await created.json() as { id: string; key: string };
  assert.equal((await fetch(`${root}/api/keys/${id}`, { method: 'DELETE', headers: { origin: 'http://127.0.0.1:3000' } })).status, 401);
  assert.equal((await post('/api/auth/link-social', { provider: 'google', callbackURL: 'http://127.0.0.1:3000/done' })).status, 401);
  const stored = await f.database.query('SELECT digest FROM api_key WHERE id = $1', [id]);
  assert.notEqual(stored.rows[0].digest, key);
  const balances = await f.database.query('SELECT credits FROM customer_balance');
  assert.deepEqual(balances.rows.map((r) => r.credits), ['0', '0']);
  const ownList = await (await fetch(`${root}/api/keys`, { headers: { cookie: alice } })).text();
  assert.ok(!ownList.includes(key) && !ownList.includes(stored.rows[0].digest));
  assert.equal((await fetch(`${root}/api/keys/${id}`, { method: 'DELETE', headers: { cookie: alice } })).status, 403);
  const list = await fetch(`${root}/api/keys`, { headers: { cookie: bob } });
  assert.deepEqual(await list.json(), []);
  assert.equal((await fetch(`${root}/api/keys/${id}`, { method: 'DELETE', headers: { cookie: bob, origin: 'http://127.0.0.1:3000' } })).status, 404);
  for (const path of ['/v1/models', '/v1/chat/completions']) {
    const opts = path.endsWith('models') ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }] }) };
    assert.equal((await fetch(root + path, opts)).status, 401);
    assert.equal((await fetch(root + path, { ...opts, headers: { ...opts.headers, authorization: `Bearer ${key}` } })).status, path.endsWith('models') ? 200 : 402);
  }
  assert.equal((await fetch(`${root}/api/keys/${id}`, { method: 'DELETE', headers: { cookie: alice, origin: 'http://127.0.0.1:3000' } })).status, 204);
  for (const path of ['/v1/models', '/v1/chat/completions']) {
    const opts = path.endsWith('models') ? {} : { method: 'POST', body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hi' }] }) };
    assert.equal((await fetch(root + path, { ...opts, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } })).status, 401);
  }
  assert.equal((await post('/api/auth/request-password-reset', { email: 'alice@example.test', redirectTo: 'http://127.0.0.1:3000/reset' })).status, 200);
  const reset = new URL(f.messages.at(-1)!.url);
  const emailLink = await fetch(`${root}${reset.pathname}${reset.search}`, { redirect: 'manual' });
  const token = new URL(emailLink.headers.get('location')!).searchParams.get('token');
  assert.ok(token);
  assert.equal((await post('/api/auth/reset-password', { token, newPassword: 'new-password-12345' })).status, 200);
  assert.notEqual((await post('/api/auth/reset-password', { token, newPassword: 'another-password-12345' })).status, 200);
  assert.equal((await fetch(`${root}/api/keys`, { headers: { cookie: alice } })).status, 401);
  assert.equal((await post('/api/auth/sign-in/email', { email: 'alice@example.test', password: 'password-12345' })).status, 401);
  assert.equal((await post('/api/auth/sign-in/email', { email: 'alice@example.test', password: 'new-password-12345' })).status, 200);
});

test('SMTP configuration fails closed', () => { assert.throws(() => createSmtpMailer({}), /SMTP/); });

test('production startup rejects missing configuration', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'apps/api/src/server.ts'], { encoding: 'utf8', env: { ...process.env, KIPS_PUBLIC_URL: '' } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /KIPS_PUBLIC_URL is required/);
});

test('Google OAuth requires explicit linking and preserves the original account', async () => {
  const provider = (await f.auth.$context).socialProviders.find((p) => p.id === 'google');
  assert.ok(provider);
  const identities = new Map([
    ['fresh-code', { sub: 'google-fresh', email: 'fresh@example.test', name: 'Fresh', email_verified: true }],
    ['different-code', { sub: 'google-other', email: 'other@example.test', name: 'Other', email_verified: true }],
    ['unverified-code', { sub: 'google-unverified', email: 'alice@example.test', name: 'Alice', email_verified: false }],
    ['unverified-new-code', { sub: 'google-unverified-new', email: 'unverified@example.test', name: 'Unverified', email_verified: false }],
    ['alice-code', { sub: 'google-alice', email: 'alice@example.test', name: 'Alice', email_verified: true }],
  ]);
  // Replace only the external provider exchange; Better Auth still handles
  // authorization URLs, PKCE/state cookies, callbacks, sessions and linking.
  provider.validateAuthorizationCode = async ({ code, codeVerifier, redirectURI }) => {
    assert.ok(codeVerifier);
    assert.equal(redirectURI, 'http://127.0.0.1:3000/api/auth/callback/google');
    assert.ok(identities.has(code));
    const profile = identities.get(code)!;
    const payload = Buffer.from(JSON.stringify(profile)).toString('base64url');
    return { idToken: `e30.${payload}.fixture` };
  };
  async function oauth(code: string, cookie?: string, link = false) {
    const start = await post(link ? '/api/auth/link-social' : '/api/auth/sign-in/social', { provider: 'google', callbackURL: 'http://127.0.0.1:3000/done', errorCallbackURL: 'http://127.0.0.1:3000/error' }, cookie);
    assert.equal(start.status, 200);
    const data = await start.json() as { url: string };
    const url = new URL(data.url);
    assert.equal(url.hostname, 'accounts.google.com');
    assert.ok(url.searchParams.get('code_challenge'));
    const state = url.searchParams.get('state');
    assert.ok(state);
    const stateCookies = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.ok(stateCookies);
    return fetch(`${root}/api/auth/callback/google?code=${code}&state=${encodeURIComponent(state)}`, { headers: { cookie: [cookie, stateCookies].filter(Boolean).join('; ') }, redirect: 'manual' });
  }
  const invalidState = await fetch(`${root}/api/auth/callback/google?code=fresh-code`, { redirect: 'manual' });
  assert.match(invalidState.headers.get('location')!, /error/);
  const unverifiedNew = await oauth('unverified-new-code');
  assert.match(unverifiedNew.headers.get('location')!, /error/);
  assert.equal((await f.database.query('SELECT 1 FROM "user" WHERE email = $1', ['unverified@example.test'])).rowCount, 0);
  const fresh = await oauth('fresh-code');
  assert.equal(fresh.status, 302);
  assert.match(fresh.headers.get('location')!, /\/done/);
  const freshCookie = fresh.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  assert.ok(freshCookie);
  const freshSession = await fetch(`${root}/api/auth/get-session`, { headers: { cookie: freshCookie } });
  assert.equal(((await freshSession.json()) as { user: { email: string } }).user.email, 'fresh@example.test');

  const freshId = ((await (await fetch(`${root}/api/auth/get-session`, { headers: { cookie: freshCookie } })).json()) as { user: { id: string } }).user.id;
  assert.equal((await f.database.query('SELECT credits FROM customer_balance WHERE user_id = $1', [freshId])).rows[0].credits, '0');
  assert.equal((await post('/api/keys', {}, freshCookie)).status, 201);

  const before = await f.database.query('SELECT id FROM "user" WHERE email = $1', ['alice@example.test']);
  const refused = await oauth('alice-code');
  assert.equal(refused.status, 302);
  assert.match(refused.headers.get('location')!, /error/);
  assert.equal((await f.database.query('SELECT 1 FROM account WHERE "providerId" = $1 AND "accountId" = $2', ['google', 'google-alice'])).rowCount, 0);
  const login = await post('/api/auth/sign-in/email', { email: 'alice@example.test', password: 'new-password-12345' });
  assert.equal(login.status, 200);
  const alice = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  assert.equal((await fetch(`${root}/api/auth/link-social`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: alice }, body: JSON.stringify({ provider: 'google', callbackURL: 'http://127.0.0.1:3000/done' }) })).status, 403);
  for (const code of ['different-code', 'unverified-code']) {
    const denied = await oauth(code, alice, true);
    assert.match(denied.headers.get('location')!, /error/);
  }
  const linked = await oauth('alice-code', alice, true);
  assert.equal(linked.status, 302);
  assert.match(linked.headers.get('location')!, /\/done/);
  const linkedAccount = await f.database.query('SELECT "userId" FROM account WHERE "providerId" = $1 AND "accountId" = $2', ['google', 'google-alice']);
  assert.equal(linkedAccount.rows[0].userId, before.rows[0].id);
  await assert.rejects(f.database.query('INSERT INTO account (id, "accountId", "providerId", "userId", "updatedAt") VALUES ($1, $2, $3, $4, now())', ['duplicate', 'google-alice', 'google', before.rows[0].id]), { code: '23505' });
  const signedIn = await oauth('alice-code');
  assert.equal(signedIn.status, 302);
  assert.match(signedIn.headers.get('location')!, /\/done/);
  const cookie = signedIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const session = await fetch(`${root}/api/auth/get-session`, { headers: { cookie } });
  assert.equal(((await session.json()) as { user: { id: string } }).user.id, before.rows[0].id);
  assert.equal((await f.database.query('SELECT 1 FROM "user" WHERE email = $1', ['alice@example.test'])).rowCount, 1);
});


test('unexpected auth adapter errors are sanitized before logging and response', async () => {
  await app.close();
  // Ignore only the tsx loader deprecation; application stderr must still be empty.
  const result = spawnSync(process.execPath, ['--disable-warning=DEP0205', '--import', 'tsx', 'tests/helpers/error-fixture.ts'], { encoding: 'utf8', env: process.env });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.ok(!result.stdout.includes('synthetic-sensitive-marker'));
  assert.deepEqual(JSON.parse(result.stdout), { status: 500, body: '{"error":"Internal Server Error"}' });
});
