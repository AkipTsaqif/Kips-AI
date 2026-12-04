// Local disposable runner, invoked only by local-pricing.sh with its fresh container.
import pg from 'pg';
import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { spawnSync } from 'node:child_process';
import { createAuth } from '../../apps/api/src/auth/auth.js';
import { createApp } from '../../apps/api/src/app.js';

const container = process.argv[2] ?? '';
if (!/^kips-pricing-[a-f0-9]{32}$/.test(container)) throw new Error('Disposable container required');
const inspect = spawnSync('timeout', ['-k', '2s', '5s', 'docker', 'port', container, '5432'], { encoding: 'utf8' });
const match = /^127\.0\.0\.1:(\d+)\s*$/.exec(inspect.stdout);
if (inspect.status !== 0 || !match) throw new Error('Disposable container must have a loopback-only database port');
const dbPort = Number(match[1]);
if (dbPort < 1 || dbPort > 65535) throw new Error('Invalid disposable database port');
const database = new pg.Pool({ connectionString: `postgres://postgres:local-test@127.0.0.1:${dbPort}/kips_test` });
const baseURL = 'http://127.0.0.1:4178';
let api: ReturnType<typeof createApp> | undefined;
let vite: Awaited<ReturnType<typeof createServer>> | undefined;
try {
  if ((await database.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' LIMIT 1")).rowCount) throw new Error('Database must be empty');
  for (const name of ['001_identity', '002_billing', '003_gateway', '004_payments', '005_payment_reconciliation_identity', '006_manual_shopeepay', '007_topup_rate', '008_merchant_qris', '009_manual_unique_amount', '010_upstream_tiers', '011_tier_balances', '012_playground', '013_production_gateway', '014_model_test_kind', '015_key_usage_index', '016_responses_routing', '017_alert_settings', '018_model_overhead', '019_sumopod', '020_sumopod_transitions', '021_payment_fee_shortfall', '022_reconciliation_review']) {
    await database.query(await readFile(`db/migrations/${name}.sql`, 'utf8'));
  }
  const mail: string[] = [];
  const auth = createAuth(database, baseURL, randomBytes(32).toString('hex'), { clientId: 'local-fixture', clientSecret: 'local-fixture' }, { async send(_to, _subject, url) { mail.push(url); } });
  const password = process.env.LOCAL_PRICING_PASSWORD || randomBytes(18).toString('base64url');
  const owner = await auth.api.signUpEmail({ body: { name: 'Local owner', email: 'owner@local.invalid', password } });
  const verify = new URL(mail.pop()!);
  await auth.api.verifyEmail({ query: { token: verify.searchParams.get('token')! } });
  await auth.api.signUpEmail({ body: { name: 'Local customer', email: 'customer@local.invalid', password } });
  const customerVerify = new URL(mail.pop()!);
  await auth.api.verifyEmail({ query: { token: customerVerify.searchParams.get('token')! } });
  api = createApp({ auth, database, baseURL, ownerAccountId: owner.user.id, payments: { minIdr: 1000, maxIdr: 100000, presets: [10000, 50000], creditsPerIdr: 1000n, manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS, demo: true } } });
  const apiURL = await api.listen({ host: '127.0.0.1', port: 0 });
  vite = await createServer({ configFile: 'apps/web/vite.config.ts', envDir: false, server: { host: '127.0.0.1', port: 4178, strictPort: true, proxy: { '/api': apiURL, '/v1': apiURL } } });
  await vite.listen();
  if (process.env.LOCAL_PRICING_PASSWORD) console.log(`Local pricing ready at ${baseURL}`);
  else console.log(`Local pricing: ${baseURL}/owner/pricing\nOwner email: owner@local.invalid\nCustomer email: customer@local.invalid\nTemporary password for both: ${password}\nDatabase and accounts are removed on exit. Press Ctrl-C to stop.`);
  const stop = async () => { await vite?.close(); await api?.close(); await database.end(); process.exit(0); };
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
} catch (error) {
  await vite?.close(); await api?.close(); await database.end();
  throw error;
}
