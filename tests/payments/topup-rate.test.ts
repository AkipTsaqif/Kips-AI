import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';
import { prepare } from '../../scripts/local/portal.js';

const f = await setup({ omitTopupRate: true });
await f.database.query(`CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (6);
  INSERT INTO "user" (id, name, email, "emailVerified") VALUES ('legacy-user', 'Legacy', 'legacy@rate.test', true);
  INSERT INTO payment_quote (id, user_id, amount_idr, credits, expires_at) VALUES ('legacy-quote', 'legacy-user', 10000, 10000000, '2030-01-01T00:00:00Z')`);
const legacyQuote = (await f.database.query('SELECT * FROM payment_quote WHERE id=$1', ['legacy-quote'])).rows[0];
await prepare(f.database);
let app = f.createTestApp();
let root = await app.listen({ host: '127.0.0.1', port: 0 });
after(async () => { await app.close(); await f.database.end(); });
const origin = 'http://127.0.0.1:3000';
const post = (path: string, body: object, cookie = '', requestOrigin = origin) => fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: requestOrigin, cookie }, body: JSON.stringify(body) });
const get = (path: string, cookie = '') => fetch(root + path, { headers: { cookie } });
async function register(email: string) {
  assert.equal((await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' })).status, 200);
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}

test('local bootstrap upgrades version 6 without changing existing quotes and is repeatable', async () => {
  const upgraded = (await f.database.query('SELECT * FROM payment_quote WHERE id=$1', ['legacy-quote'])).rows[0];
  assert.deepEqual(upgraded, { ...legacyQuote, topup_rate_version: null, tier: 'regular' });
  await prepare(f.database);
  assert.equal((await f.database.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 21);
  await f.database.query('UPDATE kips_local_rehearsal SET version=7');
  await prepare(f.database);
  assert.equal((await f.database.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 21);
  // Earlier F3 bootstraps applied 007 but left the marker at 6.
  await f.database.query('UPDATE kips_local_rehearsal SET version=6');
  await prepare(f.database);
  assert.equal((await f.database.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 21);
});

test('owner rates are audited and quotes retain their rate', async () => {
  const owner = await register('owner@rate.test');
  const customer = await register('customer@rate.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email=$1', ['owner@rate.test'])).rows[0].id;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, payments: { minIdr: 1, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000000n, gateway: { provider: 'test', verify: async () => null, instructions: async () => 'test-qr' } } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await get('/api/owner/topup-rate')).status, 401);
  assert.equal((await get('/api/owner/topup-rate', customer)).status, 403);
  assert.equal((await post('/api/owner/topup-rate', { tier: 'regular', idrPerMillionTokens: 15000 })).status, 401);
  assert.equal((await post('/api/owner/topup-rate', { tier: 'regular', idrPerMillionTokens: 15000 }, customer)).status, 403);
  assert.equal((await post('/api/owner/topup-rate', { tier: 'regular', idrPerMillionTokens: 15000 }, owner, 'http://evil.test')).status, 403);
  for (const body of [{ tier: 'regular', idrPerMillionTokens: 0 }, { tier: 'regular', idrPerMillionTokens: 1.5 }, { tier: 'regular', idrPerMillionTokens: 1000000001 }, { tier: 'regular', idrPerMillionTokens: 10, extra: true }, { tier: 'bad', idrPerMillionTokens: 10 }, { idrPerMillionTokens: 10 }, {}]) assert.equal((await post('/api/owner/topup-rate', body, owner)).status, 400);
  assert.deepEqual((await (await get('/api/payments/options')).json() as any).tokensRate, { idrPerMillionTokens: 1000000 });
  assert.equal((await (await post('/api/payments/quote', { amountIdr: 10 }, customer)).json() as any).credits, '10');
  const first = await (await post('/api/owner/topup-rate', { tier: 'regular', idrPerMillionTokens: 15000 }, owner)).json() as any;
  assert.deepEqual((await (await get('/api/payments/options')).json() as any).tokensRate, { idrPerMillionTokens: 15000 });
  const quote = await (await post('/api/payments/quote', { amountIdr: 15000 }, customer)).json() as any;
  assert.equal(quote.credits, '1000000');
  assert.equal((await (await post('/api/payments/quote', { amountIdr: 10000 }, customer)).json() as any).credits, '666666');
  assert.equal((await (await post('/api/payments/quote', { amountIdr: 1 }, customer)).json() as any).credits, '66');
  assert.equal((await f.database.query('SELECT topup_rate_version FROM payment_quote WHERE id=$1', [quote.quoteId])).rows[0].topup_rate_version, first.version);
  const second = await post('/api/owner/topup-rate', { tier: 'regular', idrPerMillionTokens: 1000001 }, owner);
  assert.equal(second.status, 201);
  const tooSmall = await post('/api/payments/quote', { amountIdr: 1 }, customer);
  assert.equal(tooSmall.status, 400); assert.equal((await tooSmall.json() as any).error, 'Amount too small for the current rate');
  const order = await post('/api/payments/orders', { quoteId: quote.quoteId }, customer);
  assert.equal(order.status, 201); assert.equal((await order.json() as any).credits, '1000000');
  const history = await (await get('/api/owner/topup-rate', owner)).json() as any;
  assert.equal(history.history.length, 2); assert.equal(history.current.idrPerMillionTokens, 1000001); assert.equal(history.history[1].version, first.version);
  assert.equal((await post('/api/owner/topup-rate', { tier: 'premium', idrPerMillionTokens: 30000 }, owner)).status, 201);
  const rates = await (await get('/api/owner/topup-rate', owner)).json() as any;
  assert.equal(rates.tiers.premium.current.idrPerMillionTokens, 30000);
  assert.equal(rates.tiers.regular.history.length, 2);
  assert.equal(rates.tiers.unrestricted.history.length, 0);
  const options = await (await get('/api/payments/options')).json() as any;
  assert.equal(options.tokensRates.premium.idrPerMillionTokens, 30000);
  assert.deepEqual((await (await get('/api/balance', customer)).json() as any).balances, { regular: '0', premium: '0', unrestricted: '0' });
  const premium = await (await post('/api/payments/quote', { amountIdr: 30000, tier: 'premium' }, customer)).json() as any;
  assert.equal(premium.credits, '1000000');
  assert.equal((await f.database.query('SELECT tier FROM payment_quote WHERE id=$1', [premium.quoteId])).rows[0].tier, 'premium');
  const premiumOrder = await (await post('/api/payments/orders', { quoteId: premium.quoteId, tier: 'regular' }, customer)).json() as any;
  assert.equal(premiumOrder.tier, 'premium');
  await assert.rejects(f.database.query("UPDATE payment_order SET tier='regular' WHERE id=$1", [premiumOrder.id]));
  assert.equal((await f.database.query('SELECT tier FROM payment_quote WHERE id=$1', [quote.quoteId])).rows[0].tier, 'regular');
  assert.equal((await post('/api/payments/quote', { amountIdr: 10, tier: 'bad' }, customer)).status, 400);
  await assert.rejects(f.database.query('UPDATE payment_topup_rate SET idr_per_million_tokens=1'));
  await assert.rejects(f.database.query('DELETE FROM payment_topup_rate'));
});
