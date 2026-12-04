import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { createBillingStore } from '../../apps/api/src/billing/store.js';

 test('billing store serializes holds and preserves immutable price and charge history', async () => {
  const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    assert.equal((await db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'")).rowCount, 0);
    await db.query(await readFile('db/migrations/001_identity.sql', 'utf8'));
    await db.query(await readFile('db/migrations/002_billing.sql', 'utf8'));
    for (const file of ['003_gateway', '004_payments', '005_payment_reconciliation_identity', '006_manual_shopeepay', '007_topup_rate', '008_merchant_qris', '009_manual_unique_amount', '010_upstream_tiers', '011_tier_balances', '012_playground', '013_production_gateway', '014_model_test_kind', '015_key_usage_index', '016_responses_routing', '017_alert_settings', '018_model_overhead', '019_sumopod', '020_sumopod_transitions', '021_payment_fee_shortfall', '022_reconciliation_review']) await db.query(await readFile(`db/migrations/${file}.sql`, 'utf8'));
    await db.query(`INSERT INTO "user" (id, name, email, "emailVerified") VALUES ('owner', 'Owner', 'owner@test.invalid', true), ('customer', 'Customer', 'customer@test.invalid', true)`);
    // Funding is deliberately test-only and the database is disposable.
    await db.query("UPDATE customer_balance SET credits = 10000000 WHERE user_id = 'customer'");
    await db.query("UPDATE customer_tier_balance SET credits = 10000000 WHERE user_id = 'customer' AND tier = 'regular'");
    await db.query("INSERT INTO billing_ledger (id, user_id, amount, kind) VALUES ('test-funding', 'customer', 10000000, 'funding')");
    const store = createBillingStore(db);
    await store.setPrice('fixture-enabled', 1000000n, 'owner');
    const results = await Promise.allSettled([
      store.reserve({ id: 'a', accountId: 'customer', model: 'fixture-enabled', inputBound: 4n, outputBound: 3n }),
      store.reserve({ id: 'b', accountId: 'customer', model: 'fixture-enabled', inputBound: 4n, outputBound: 3n }),
    ]);
    assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
    const winner = results.find(x => x.status === 'fulfilled');
    assert.ok(winner && winner.status === 'fulfilled');
    const id = winner.value.id;
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id = 'customer'")).rows[0].credits, '3000000');
    await store.setPrice('fixture-enabled', 2000000n, 'owner');
    const settled = await Promise.all([store.settle(id, 'customer', 2n, 3n), store.settle(id, 'customer', 2n, 3n)]);
    assert.deepEqual(settled.map(x => x.charge), [5000000n, 5000000n]);
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id = 'customer'")).rows[0].credits, '5000000');
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind = 'charge'")).rows[0].count, '1');
    const hold = await store.reserve({ id: 'c', accountId: 'customer', model: 'fixture-enabled', inputBound: 1n, outputBound: 1n });
    assert.equal(hold.multiplier, 2000000n);
    const same = await store.reserve({ id: 'c', accountId: 'customer', model: 'fixture-enabled', inputBound: 1n, outputBound: 1n });
    assert.equal(same.hold, 4000000n);
    await Promise.all([store.release('c', 'customer'), store.release('c', 'customer')]);
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id = 'customer'")).rows[0].credits, '5000000');
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind = 'charge'")).rows[0].count, '1');
    await assert.rejects(store.settle('c', 'customer', 1n, 1n));
    await assert.rejects(db.query('UPDATE billing_price SET multiplier = 1'));
    await assert.rejects(db.query("DELETE FROM billing_ledger WHERE id = 'test-funding'"));
    await assert.rejects(db.query("UPDATE billing_reservation SET charge = 0 WHERE id = $1", [id]));
    await assert.rejects(db.query("DELETE FROM billing_reservation WHERE id = $1", [id]));
    await assert.rejects(store.settle(id, 'customer', 1n, 1n));
    await assert.rejects(store.reserve({ id: 'c', accountId: 'customer', model: 'fixture-enabled', inputBound: 1n, outputBound: 1n }));
    await assert.rejects(store.reserve({ id: 'c', accountId: 'customer', model: 'fixture-enabled', inputBound: 2n, outputBound: 1n }));
    await assert.rejects(store.reserve({ id: 'overflow', accountId: 'customer', model: 'fixture-enabled', inputBound: 9223372036854775807n, outputBound: 1n }));
    await assert.rejects(store.reserve({ id: 'zero', accountId: 'customer', model: 'fixture-enabled', inputBound: 10n, outputBound: 1n }));
    await store.reserve({ id: 'race', accountId: 'customer', model: 'fixture-enabled', inputBound: 1n, outputBound: 1n });
    const race = await Promise.allSettled([store.settle('race', 'customer', 1n, 1n), store.release('race', 'customer')]);
    assert.equal(race.filter(x => x.status === 'fulfilled').length, 1);
    await store.setPrice('precise', 0n, 'owner');
    const huge = 9007199254740993n;
    await store.reserve({ id: 'precise', accountId: 'customer', model: 'precise', inputBound: huge, outputBound: 0n });
    await store.settle('precise', 'customer', huge, 0n);
    assert.equal((await db.query("SELECT input_tokens FROM billing_reservation WHERE id = 'precise'")).rows[0].input_tokens, huge.toString());
    await assert.rejects(store.settleUsage('precise', 'customer', { promptTokens: Number(huge), completionTokens: 0 }), /Invalid usage/);
    const raceRow = (await db.query("SELECT status FROM billing_reservation WHERE id = 'race'")).rows[0];
    const raceCharges = Number((await db.query("SELECT count(*) FROM billing_ledger WHERE reservation_id = 'race'")).rows[0].count);
    assert.equal(raceCharges, raceRow.status === 'settled' ? 1 : 0);
  } finally { await db.end(); }
});
