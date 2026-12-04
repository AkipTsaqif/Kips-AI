import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// The runner owns a new container and random database for this invocation.
export async function prepareDatabase(env: NodeJS.ProcessEnv, connect = (url: string) => new pg.Pool({ connectionString: url }), inspect = (name: string) => JSON.parse(execFileSync('docker', ['inspect', name], { encoding: 'utf8' }))[0]) {
  const { TEST_DATABASE_URL: url, PAYMENTS_TEST_CONTAINER: container, PAYMENTS_TEST_TOKEN: token } = env;
  if (!url || !container || !token || !/^[a-f0-9]{32}$/.test(token) || container !== `kips-payments-${token}`) throw new Error('Missing disposable payments database configuration');
  const parsed = new URL(url);
  if (parsed.protocol !== 'postgres:' || parsed.hostname !== '127.0.0.1' || !parsed.port || parsed.pathname !== `/payments_${token}` || parsed.username !== 'postgres' || parsed.password !== token || parsed.search || parsed.hash) throw new Error('Invalid disposable payments database URL');
  const inspected = inspect(container);
  const ports = inspected.NetworkSettings.Ports['5432/tcp'];
  if (!inspected.State.Running || inspected.Name !== `/${container}` || inspected.Config.Labels?.['kips.payments.test'] !== token || !Array.isArray(ports) || ports.length !== 1 || ports[0].HostIp !== '127.0.0.1' || ports[0].HostPort !== parsed.port || !inspected.Config.Env.includes(`POSTGRES_DB=payments_${token}`) || !inspected.Config.Env.includes(`POSTGRES_PASSWORD=${token}`)) throw new Error('Disposable container ownership check failed');
  const db = connect(url);
  try {
    const objects = await db.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' UNION ALL SELECT 1 FROM pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema','public') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%' UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' LIMIT 1");
    if (objects.rowCount !== 0) throw new Error('Disposable database schema is not empty');
    for (const file of ['001_identity.sql', '002_billing.sql', '003_gateway.sql', '004_payments.sql', '005_payment_reconciliation_identity.sql', '006_manual_shopeepay.sql', '007_topup_rate.sql', '008_merchant_qris.sql', '009_manual_unique_amount.sql', '010_upstream_tiers.sql', '011_tier_balances.sql', '012_playground.sql', '013_production_gateway.sql', '014_model_test_kind.sql', '015_key_usage_index.sql', '016_responses_routing.sql', '017_alert_settings.sql', '018_model_overhead.sql', '019_sumopod.sql', '020_sumopod_transitions.sql', '021_payment_fee_shortfall.sql', '022_reconciliation_review.sql']) await db.query(await readFile(`db/migrations/${file}`, 'utf8'));
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('a','A','a@test.invalid',true),('b','B','b@test.invalid',true)`);
    return db;
  } catch (error) { await db.end(); throw error; }
}
