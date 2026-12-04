import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { createAuth } from '../../apps/api/src/auth/auth.js';
import { createApp } from '../../apps/api/src/app.js';
import { createKeyStore } from '../../apps/api/src/keys/keys.js';

export async function setup(options: { omitTopupRate?: boolean; omitMerchantQris?: boolean; omitUniqueAmount?: boolean; poolMax?: number } = {}) {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('TEST_DATABASE_URL must point to a fresh disposable database');
  const database = new pg.Pool({ connectionString, max: options.poolMax });
  const existing = await database.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  if (existing.rowCount) throw new Error('Test database is not empty');
  await database.query(await readFile('db/migrations/001_identity.sql', 'utf8'));
  await database.query(await readFile('db/migrations/002_billing.sql', 'utf8'));
  await database.query(await readFile('db/migrations/003_gateway.sql', 'utf8'));
  await database.query(await readFile('db/migrations/004_payments.sql', 'utf8'));
  await database.query(await readFile('db/migrations/005_payment_reconciliation_identity.sql', 'utf8'));
  await database.query(await readFile('db/migrations/006_manual_shopeepay.sql', 'utf8'));
  if (!options.omitTopupRate) await database.query(await readFile('db/migrations/007_topup_rate.sql', 'utf8'));
  if (!options.omitMerchantQris) await database.query(await readFile('db/migrations/008_merchant_qris.sql', 'utf8'));
  if (!options.omitMerchantQris && !options.omitUniqueAmount) await database.query(await readFile('db/migrations/009_manual_unique_amount.sql', 'utf8'));
  if (!options.omitMerchantQris && !options.omitUniqueAmount) {
    await database.query(await readFile('db/migrations/010_upstream_tiers.sql', 'utf8'));
    if (!options.omitTopupRate) await database.query(await readFile('db/migrations/011_tier_balances.sql', 'utf8'));
    if (!options.omitTopupRate) await database.query(await readFile('db/migrations/012_playground.sql', 'utf8'));
    if (!options.omitTopupRate) await database.query(await readFile('db/migrations/013_production_gateway.sql', 'utf8'));
    if (!options.omitTopupRate) await database.query(await readFile('db/migrations/014_model_test_kind.sql', 'utf8'));
    if (!options.omitTopupRate) await database.query(await readFile('db/migrations/015_key_usage_index.sql', 'utf8'));
  if (!options.omitTopupRate) await database.query(await readFile('db/migrations/016_responses_routing.sql', 'utf8'));
  if (!options.omitTopupRate) await database.query(await readFile('db/migrations/017_alert_settings.sql', 'utf8'));
  if (!options.omitTopupRate) await database.query(await readFile('db/migrations/018_model_overhead.sql', 'utf8'));
    if (!options.omitTopupRate) {
      await database.query(await readFile('db/migrations/019_sumopod.sql', 'utf8'));
      await database.query(await readFile('db/migrations/020_sumopod_transitions.sql', 'utf8'));
      await database.query(await readFile('db/migrations/021_payment_fee_shortfall.sql', 'utf8'));
  await database.query(await readFile('db/migrations/022_reconciliation_review.sql', 'utf8'));
    }
  }
  const messages: { to: string; subject: string; url: string }[] = [];
  const baseURL = 'http://127.0.0.1:3000';
  const auth = createAuth(database, baseURL, 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, { async send(to, subject, url) { messages.push({ to, subject, url }); } });
  const keys = createKeyStore(database);
  const createTestApp = (streamSource?: (outputCap: number) => AsyncGenerator<string>) => createApp({ auth, database, baseURL, streamSource });
  return { database, auth, keys, messages, createTestApp };
}
