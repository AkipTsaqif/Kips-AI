import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { readFile, readdir } from 'node:fs/promises';
import { runMigrations } from '../../apps/api/src/migrate.js';
import { prepare } from '../../scripts/local/portal.js';

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
test('migration runner applies migrations once, adopts rehearsal, and refuses unknown databases', async () => {
  try {
    await runMigrations(pool);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='payment_order' AND column_name IN ('base_amount_idr','surcharge_idr','provider_payment_id','provider_link_url','provider_fee_idr','provider_net_idr','provider_status','paid_at')")).rows[0].n, 8);
    assert.equal((await pool.query('SELECT * FROM schema_migrations')).rowCount, 22);
    await runMigrations(pool);
    assert.equal((await pool.query('SELECT * FROM schema_migrations')).rowCount, 22);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await prepare(pool);
    assert.equal((await pool.query("SELECT to_regclass('payment_webhook_event') AS name")).rows[0].name, 'payment_webhook_event');
    await runMigrations(pool);
    assert.equal((await pool.query('SELECT * FROM schema_migrations')).rowCount, 22);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    for (const name of (await readdir('db/migrations')).filter(n => /^0(?:0[1-9]|1[0-8])_.*\.sql$/.test(n)).sort()) await pool.query(await readFile(`db/migrations/${name}`, 'utf8'));
    await pool.query(`CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (18);
      INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('legacy','Legacy','legacy@example.test',true);
      INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at) VALUES ('q','legacy',10000,10000,'2030-01-01');
      INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at) VALUES ('o','legacy','manual',10000,10000,'IDR','q','2030-01-01')`);
    const before = (await pool.query("SELECT * FROM payment_order WHERE id='o'")).rows[0];
    await prepare(pool); await prepare(pool);
    assert.equal((await pool.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 22);
    const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='payment_order' AND is_nullable='YES' AND column_name IN ('base_amount_idr','surcharge_idr','provider_payment_id','provider_link_url','provider_fee_idr','provider_net_idr','provider_status','paid_at')")).rows;
    assert.equal(columns.length, 8);
    assert.deepEqual((await pool.query("SELECT * FROM payment_order WHERE id='o'")).rows[0], { ...before, base_amount_idr: null, surcharge_idr: null, provider_payment_id: null, provider_link_url: null, provider_fee_idr: null, provider_net_idr: null, provider_status: null, paid_at: null });
    await pool.query("INSERT INTO payment_webhook_event(svix_id,provider,event_type,order_id) VALUES ('id','sumopod','test','o')");
    await assert.rejects(pool.query("UPDATE payment_webhook_event SET event_type='changed'"), /append-only/);
    await assert.rejects(pool.query('DELETE FROM payment_webhook_event'), /append-only/);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    for (const name of (await readdir('db/migrations')).filter(n => /^0(?:0[1-9]|1[0-9])_.*\.sql$/.test(n)).sort()) await pool.query(await readFile(`db/migrations/${name}`, 'utf8'));
    await pool.query('CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (19)');
    await prepare(pool); await prepare(pool);
    assert.equal((await pool.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 22);
    assert.match((await pool.query("SELECT pg_get_functiondef('payment_order_transition()'::regprocedure) AS definition")).rows[0].definition, /'failed'/);
    for (const [applied, marker] of [[20, 20], [20, 19], [21, 19], [21, 20], [22, 19], [22, 20], [22, 21], [22, 22]] as const) {
      await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
      for (const name of (await readdir('db/migrations')).filter(n => /^\d{3}_.*\.sql$/.test(n) && Number(n.slice(0, 3)) <= applied).sort()) await pool.query(await readFile(`db/migrations/${name}`, 'utf8'));
      await pool.query(`CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (${marker});
        INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('legacy','Legacy','legacy@example.test',true);
        INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at) VALUES ('q','legacy',10000,10000,'2030-01-01');
        INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at) VALUES ('o','legacy','manual',10000,10000,'IDR','q','2030-01-01')`);
      const order = (await pool.query("SELECT * FROM payment_order WHERE id='o'")).rows[0];
      const balances = (await pool.query("SELECT * FROM customer_tier_balance WHERE user_id='legacy' ORDER BY tier")).rows;
      await prepare(pool);
      assert.equal((await pool.query('SELECT version FROM kips_local_rehearsal')).rows[0].version, 22);
      assert.deepEqual((await pool.query("SELECT * FROM payment_order WHERE id='o'")).rows[0], order);
      assert.deepEqual((await pool.query("SELECT * FROM customer_tier_balance WHERE user_id='legacy' ORDER BY tier")).rows, balances);
      await assert.rejects(pool.query("UPDATE payment_order SET status='failed' WHERE id='o'"), /transition/);
      await assert.rejects(pool.query("UPDATE payment_order SET amount_idr=9999 WHERE id='o'"), /transition/);
      for (const status of ['failed', 'expired']) {
        await pool.query(`INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at) VALUES ($1,'legacy',10000,10000,'2030-01-01')`, ['q-' + status]);
        await pool.query(`INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at) VALUES ($1,'legacy','sumopod',10000,10000,'IDR',$2,'2030-01-01')`, [status, 'q-' + status]);
        await pool.query('UPDATE payment_order SET status=$1 WHERE id=$2', [status, status]);
        await pool.query("INSERT INTO billing_ledger (id,user_id,amount,kind,tier) VALUES ($1,'legacy',10000,'funding','regular')", ['ledger-' + status]);
        await pool.query("UPDATE payment_order SET status='paid', ledger_id=$2 WHERE id=$1", [status, 'ledger-' + status]);
        await assert.rejects(pool.query("UPDATE payment_order SET status='expired' WHERE id=$1", [status]), /transition/);
      }

    }
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public; CREATE TABLE unknown_table(id int)');
    await assert.rejects(runMigrations(pool), /non-empty database/);
  } finally { await pool.end(); }
});
