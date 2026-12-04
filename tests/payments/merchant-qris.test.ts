import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { createApp } from '../../apps/api/src/app.js';
import { crc16 } from '../../apps/api/src/payments/shopeepay.js';
import { prepare } from '../../scripts/local/portal.js';
import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';

const f = await setup({ omitMerchantQris: true, poolMax: 2 });
await f.database.query(`CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (7);
  INSERT INTO "user" (id, name, email, "emailVerified") VALUES ('legacy', 'Legacy', 'legacy@qris.test', true);
  INSERT INTO payment_quote (id, user_id, amount_idr, credits, expires_at) VALUES ('legacy-q', 'legacy', 10000, 10000, '2030-01-01');
  INSERT INTO payment_order (id, user_id, provider, amount_idr, credits, currency, quote_id, expires_at, qris_payload) VALUES ('legacy-o', 'legacy', 'shopeepay-manual', 10000, 10000, 'IDR', 'legacy-q', '2030-01-01', 'old-payload')`);
const legacyOrder = (await f.database.query("SELECT * FROM payment_order WHERE id='legacy-o'")).rows[0];
await prepare(f.database);
let app = f.createTestApp();
let root = await app.listen({ host: '127.0.0.1', port: 0 });
after(async () => { await app.close(); await f.database.end(); });
const origin = 'http://127.0.0.1:3000';
const post = (path: string, body: object, cookie = '', requestOrigin = origin) => fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: requestOrigin, cookie }, body: JSON.stringify(body) });
const get = (path: string, cookie = '') => fetch(root + path, { headers: { cookie } });
async function register(email: string) {
  await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' });
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  return login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}

const fields = (payload: string) => {
  const result = new Map<string, string>();
  for (let i = 0; i < payload.length;) { const tag = payload.slice(i, i + 2); const length = Number(payload.slice(i + 2, i + 4)); result.set(tag, payload.slice(i + 4, i + 4 + length)); i += 4 + length; }
  return result;
};
const withCrc = (body: string) => { const header = body + '6304'; return header + crc16(header); };
const base = SYNTHETIC_MERCHANT_QRIS.slice(0, -8).replace('5915SYNTHETIC STORE', '5911TOKO MELATI').replace('6007JAKARTA', '6007BANDUNG');
const merchant = withCrc(base);

test('bootstrap upgrades v7, preserves orders, is repeatable and detects existing 008', async () => {
  assert.deepEqual((await f.database.query("SELECT * FROM payment_order WHERE id='legacy-o'")).rows[0], { ...legacyOrder, unique_code_idr: 0, tier: 'regular', base_amount_idr: null, surcharge_idr: null, provider_payment_id: null, provider_link_url: null, provider_fee_idr: null, provider_net_idr: null, provider_status: null, paid_at: null });
  assert.equal((await f.database.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 21);
  await prepare(f.database);
  await f.database.query('UPDATE kips_local_rehearsal SET version=18');
  await prepare(f.database);
  assert.equal((await f.database.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 21);
  await f.database.query('UPDATE kips_local_rehearsal SET version=7');
  await prepare(f.database);
  assert.equal((await f.database.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 21);
  assert.deepEqual((await f.database.query("SELECT * FROM payment_order WHERE id='legacy-o'")).rows[0], { ...legacyOrder, unique_code_idr: 0, tier: 'regular', base_amount_idr: null, surcharge_idr: null, provider_payment_id: null, provider_link_url: null, provider_fee_idr: null, provider_net_idr: null, provider_status: null, paid_at: null });
});

test('owner QRIS configuration validates, audits and applies only to new orders', async () => {
  const owner = await register('owner@qris.test');
  const customer = await register('customer@qris.test');
  const ownerId = (await f.database.query('SELECT id FROM "user" WHERE email=$1', ['owner@qris.test'])).rows[0].id;
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, payments: { minIdr: 1, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS, demo: true } } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, payments: { minIdr: 1, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: merchant, demo: false } } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await (await get('/api/owner/merchant-qris', owner)).json() as any).usingDemo, false);
  await app.close();
  app = createApp({ auth: f.auth, database: f.database, baseURL: origin, ownerAccountId: ownerId, payments: { minIdr: 1, maxIdr: 100000, presets: [10000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS, demo: true } } });
  root = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await get('/api/owner/merchant-qris')).status, 401);
  assert.equal((await post('/api/owner/merchant-qris', { payload: merchant })).status, 401);
  assert.equal((await get('/api/owner/merchant-qris', customer)).status, 403);
  assert.equal((await post('/api/owner/merchant-qris', { payload: merchant }, customer)).status, 403);
  assert.equal((await post('/api/owner/merchant-qris', { payload: merchant }, owner, 'http://evil.test')).status, 403);
  const unverifiedCookie = await register('unverified@qris.test');
  assert.ok(unverifiedCookie);
  await f.database.query('UPDATE "user" SET "emailVerified"=false WHERE email=$1', ['unverified@qris.test']);
  const identity = await get('/api/auth/get-session', unverifiedCookie);
  assert.equal(identity.status, 200);
  assert.equal((await identity.json() as any).user.emailVerified, false);
  assert.equal((await get('/api/owner/merchant-qris', unverifiedCookie)).status, 401);
  assert.equal((await post('/api/owner/merchant-qris', { payload: merchant }, unverifiedCookie)).status, 401);
  for (const body of [{ payload: 'x'.repeat(513) }, { payload: merchant, extra: true }]) assert.equal((await post('/api/owner/merchant-qris', body, owner)).status, 400);
  assert.equal((await (await get('/api/owner/merchant-qris', owner)).json() as any).usingDemo, true);
  const createOrder = async () => { const quote = await (await post('/api/payments/quote', { amountIdr: 10000 }, customer)).json() as any; const response = await post('/api/payments/orders', { quoteId: quote.quoteId }, customer); assert.equal(response.status, 201); return await response.json() as any; };
  const old = await Promise.race([createOrder(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('order timed out with pool size 2')), 5000))]);
  const invalid = [
    merchant.slice(0, -4) + '0000',
    withCrc(base.replace('010211', '010212')),
    withCrc(base.replace('5802ID', '5405100005802ID')),
    withCrc(base.replace('5303360', '5303840')),
    withCrc(base.replace('5802ID', '5802US')),
    withCrc(base.replace('5911TOKO MELATI', '')),
    withCrc(base.replace('5911TOKO MELATI', '5900')),
    ...['55', '56', '57'].map(tag => withCrc(base.replace('5802ID', `${tag}0105802ID`))),
    withCrc(base.replace('26350014ID.CO.QRIS.WWW0213SYNTHMERCHANT', '')),
  ];
  for (const payload of invalid) { const response = await post('/api/owner/merchant-qris', { payload }, owner); assert.equal(response.status, 400); assert.match((await response.json() as any).error, /^Invalid QRIS: .+/); }
  const set = await post('/api/owner/merchant-qris', { payload: ` \n${merchant.slice(0, 30)}\t${merchant.slice(30)}\u200b ` }, owner); assert.equal(set.status, 201);
  assert.equal((await f.database.query('SELECT payload FROM payment_merchant_qris ORDER BY version DESC LIMIT 1')).rows[0].payload, merchant);
  const data = await (await get('/api/owner/merchant-qris', owner)).json() as any;
  assert.equal(data.usingDemo, false); assert.equal(data.current.merchantName, 'TOKO MELATI'); assert.equal(data.current.merchantCity, 'BANDUNG');
  const next = await createOrder(); const decoded = fields(next.qrisPayload);
  assert.equal(decoded.get('59'), 'TOKO MELATI'); assert.equal(decoded.get('60'), 'BANDUNG'); assert.equal(decoded.get('01'), '12'); assert.equal(decoded.get('54'), String(next.amountIdr)); assert.equal(next.amountIdr, 10000 + next.uniqueCodeIdr); assert.ok(next.uniqueCodeIdr >= 1); assert.equal(decoded.get('63'), crc16(next.qrisPayload.slice(0, -4)));
  assert.equal((await (await get('/api/payments/orders/' + old.id, customer)).json() as any).qrisPayload, old.qrisPayload);
  assert.equal((await post('/api/owner/merchant-qris', { payload: merchant }, owner)).status, 201);
  assert.equal((await (await get('/api/owner/merchant-qris', owner)).json() as any).history.length, 2);
  await assert.rejects(f.database.query("UPDATE payment_merchant_qris SET payload='x'"));
  await assert.rejects(f.database.query('DELETE FROM payment_merchant_qris'));
});
