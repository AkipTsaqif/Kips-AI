import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createBillingStore } from '../../apps/api/src/billing/store.js';
import { prepare } from '../../scripts/local/portal.js';

const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const balances = async (id: string) => (await db.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id=$1 ORDER BY tier', [id])).rows;
const expected = (regular: string, premium = '0') => [{tier:'premium',credits:premium}, {tier:'regular',credits:regular}, {tier:'unrestricted',credits:'0'}];
const store = createBillingStore(db);
const request = { accountId:'old', model:'model', inputBound:2n, outputBound:1n };

before(async () => {
  for (const name of ['001_identity', '002_billing', '003_gateway', '004_payments', '005_payment_reconciliation_identity', '006_manual_shopeepay', '007_topup_rate', '008_merchant_qris', '009_manual_unique_amount', '010_upstream_tiers']) await db.query(await readFile(`db/migrations/${name}.sql`, 'utf8'));
  await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('owner','Owner','owner@test.invalid',true), ('old','Old','old@test.invalid',true), ('missing','Missing','missing@test.invalid',true);
    UPDATE customer_balance SET credits=10000000 WHERE user_id='old'; DELETE FROM customer_balance WHERE user_id='missing';
    CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (10)`);
  await prepare(db);
});
after(async () => { await db.end(); });

test('migration preserves legacy funds and initializes users without legacy balances', async () => {
  assert.deepEqual(await balances('old'), expected('10000000'));
  assert.deepEqual(await balances('missing'), expected('0'));
});
test('bootstrap upgrades v10 and re-entry preserves funds', async () => {
  assert.equal((await db.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 22);
  await db.query('UPDATE kips_local_rehearsal SET version=10');
  await prepare(db);
  assert.equal((await db.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 22);
  assert.deepEqual(await balances('old'), expected('10000000'));
});
test('new user receives three zero balances', async () => {
  await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('new','New','new@test.invalid',true)`);
  assert.deepEqual(await balances('new'), expected('0'));
});
test('premium rejects insufficient funds despite positive regular balance', async () => {
  await store.setPrice('model', 1000000n, 'owner');
  await assert.rejects(store.reserve({ ...request, id:'empty', tier:'premium' }), /Insufficient balance/);
  assert.deepEqual(await balances('old'), expected('10000000'));
});
test('regular reservation debits only regular', async () => {
  await store.reserve({ ...request, id:'regular' });
  assert.deepEqual(await balances('old'), expected('7000000'));
});
test('settlement and release restore their reservation tier', async () => {
  await db.query("UPDATE customer_tier_balance SET credits=5000000 WHERE user_id='old' AND tier='premium'");
  await store.reserve({ ...request, id:'premium', tier:'premium' });
  await store.settle('premium', 'old', 1n, 0n);
  assert.equal((await db.query("SELECT tier FROM billing_ledger WHERE reservation_id='premium'")).rows[0].tier, 'premium');
  await store.release('regular', 'old');
  assert.deepEqual(await balances('old'), expected('10000000', '4000000'));
  await store.reserve({ ...request, id:'premium-release', tier:'premium' });
  await store.release('premium-release', 'old');
  assert.deepEqual(await balances('old'), expected('10000000', '4000000'));
});
test('zero-hold calls settle or release at zero balance but negative balances remain blocked', async () => {
  await store.setPrice('free-model', 0n, 'owner');
  const free = { ...request, accountId: 'new', model: 'free-model', tier: 'regular' as const, endpoint: 'chat' as const, source: 'api' as const, holdInput: 2n, holdOutput: 1n };
  const held = await store.reserveCall({ ...free, id: 'free-settle' });
  assert.equal(held.hold, 0n);
  const settled = await store.settleUsage('free-settle', 'new', { promptTokens: 1, completionTokens: 0 });
  assert.equal(settled.charge, 0n);
  assert.deepEqual(await balances('new'), expected('0'));
  assert.equal((await db.query("SELECT amount FROM billing_ledger WHERE reservation_id='free-settle'")).rows[0].amount, '0');
  await store.reserveCall({ ...free, id: 'free-release' });
  await store.releaseCall('free-release', 'new');
  assert.deepEqual(await balances('new'), expected('0'));
  await assert.rejects(store.reserveCall({ ...free, model: 'model', id: 'priced-zero' }), (e: any) => e.code === 'insufficient_balance');
  await db.query("UPDATE customer_tier_balance SET credits=-1 WHERE user_id='new' AND tier='regular'");
  await assert.rejects(store.reserveCall({ ...free, id: 'free-negative' }), (e: any) => e.code === 'negative_balance');
});
test('reservation and order tiers are immutable', async () => {
  await store.reserve({ ...request, id:'immutable', tier:'premium' });
  await assert.rejects(db.query("UPDATE billing_reservation SET status='released', tier='regular' WHERE id='immutable'"), /invalid billing reservation transition/);
  await db.query("INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at) VALUES ('quote','old',1000,1000,'2030-01-01'); INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at) VALUES ('order','old','test',1000,1000,'IDR','quote','2030-01-01')");
  await assert.rejects(db.query("UPDATE payment_order SET status='paid', tier='premium' WHERE id='order'"), /invalid payment order transition/);
});
