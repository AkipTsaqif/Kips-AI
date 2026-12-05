// Local rehearsal only. The production server is intentionally a separate entrypoint.
import pg from 'pg';
import { seedDemoReview } from './demo-review.js';
import { PORTAL_ROUTES } from '../../apps/web/src/routes.js';
import { readFile, readdir } from 'node:fs/promises';
import { createApp } from '../../apps/api/src/app.js';
import { createUpstreamStore, TIERS } from '../../apps/api/src/gateway/upstream.js';
import { parseKeysFile, seedUpstreams } from '../../apps/api/src/gateway/seed-upstreams.js';
import { createAuth } from '../../apps/api/src/auth/auth.js';
import { applyDefaultPrices, defaultPricesPath, loadDefaultPrices } from '../../apps/api/src/billing/default-prices.js';
import { SYNTHETIC_MERCHANT_QRIS } from '../../tests/helpers/synthetic-qris.js';

// upstreamSecret encrypts owner-entered OmniRoute keys (Owner models page).
type LocalOptions = { databaseURL: string; origin: string; host: string; port: number; password: string; authSecret: string; upstreamSecret?: string };
const root = new URL('../../', import.meta.url);
const migrations = ['001_identity', '002_billing', '003_gateway', '004_payments', '005_payment_reconciliation_identity', '006_manual_shopeepay', '007_topup_rate', '008_merchant_qris', '009_manual_unique_amount', '010_upstream_tiers', '011_tier_balances', '012_playground', '013_production_gateway', '014_model_test_kind', '015_key_usage_index', '016_responses_routing', '017_alert_settings', '018_model_overhead', '019_sumopod', '020_sumopod_transitions', '021_payment_fee_shortfall', '022_reconciliation_review'];

export async function prepare(db: pg.Pool) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('kips-local-bootstrap',0))");
    const marked = await client.query("SELECT to_regclass('public.kips_local_rehearsal') AS marker");
    if (!marked.rows[0].marker) {
      const objects = await client.query("SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace LIMIT 1");
      if (objects.rowCount) throw new Error('Refusing a nonempty database without the local rehearsal marker');
      for (const name of migrations) await client.query(await readFile(new URL(`db/migrations/${name}.sql`, root), 'utf8'));
      await client.query("CREATE TABLE kips_local_rehearsal(version integer PRIMARY KEY); INSERT INTO kips_local_rehearsal VALUES (22)");
    } else if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=6')).rowCount) {
      const rate = await client.query("SELECT to_regclass('public.payment_topup_rate') AS rate");
      if (!rate.rows[0].rate) await client.query(await readFile(new URL('db/migrations/007_topup_rate.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=7 WHERE version=6');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=7')).rowCount) {
      const qris = await client.query("SELECT to_regclass('public.payment_merchant_qris') AS qris");
      if (!qris.rows[0].qris) await client.query(await readFile(new URL('db/migrations/008_merchant_qris.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=8 WHERE version=7');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=8')).rowCount) {
      const contact = await client.query("SELECT to_regclass('public.payment_contact') AS contact");
      if (!contact.rows[0].contact) await client.query(await readFile(new URL('db/migrations/009_manual_unique_amount.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=9 WHERE version=8');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=9')).rowCount) {
      const tiers = await client.query("SELECT to_regclass('public.upstream_tier') AS tiers");
      if (!tiers.rows[0].tiers) await client.query(await readFile(new URL('db/migrations/010_upstream_tiers.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=10 WHERE version=9');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=10')).rowCount) {
      const balances = await client.query("SELECT to_regclass('public.customer_tier_balance') AS balances");
      if (!balances.rows[0].balances) await client.query(await readFile(new URL('db/migrations/011_tier_balances.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=11 WHERE version=10');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=11')).rowCount) {
      const tests = await client.query("SELECT to_regclass('public.owner_model_test') AS tests");
      if (!tests.rows[0].tests) await client.query(await readFile(new URL('db/migrations/012_playground.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=12 WHERE version=11');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=12')).rowCount) {
      const production = await client.query("SELECT to_regclass('public.model_health') AS production");
      if (!production.rows[0].production) await client.query(await readFile(new URL('db/migrations/013_production_gateway.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=13 WHERE version=12');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=13')).rowCount) {
      const mode = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='owner_model_test' AND column_name='mode'");
      if (!mode.rowCount) await client.query(await readFile(new URL('db/migrations/014_model_test_kind.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=14 WHERE version=13');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=14')).rowCount) {
      const index = await client.query("SELECT 1 FROM pg_indexes WHERE indexname='billing_reservation_key_tier_time'");
      if (!index.rowCount) await client.query(await readFile(new URL('db/migrations/015_key_usage_index.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=15 WHERE version=14');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=15')).rowCount) {
      const columns = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='responses_owner' AND column_name IN ('tier','reservation_id')");
      if (columns.rowCount === 0) await client.query(await readFile(new URL('db/migrations/016_responses_routing.sql', root), 'utf8'));
      else if (columns.rowCount !== 2) throw new Error('Incomplete responses routing migration');
      await client.query('UPDATE kips_local_rehearsal SET version=16 WHERE version=15');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=16')).rowCount) {
      const settings = await client.query("SELECT to_regclass('public.owner_alert_setting') AS settings");
      if (!settings.rows[0].settings) await client.query(await readFile(new URL('db/migrations/017_alert_settings.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=17 WHERE version=16');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=17')).rowCount) {
      const overhead = await client.query("SELECT to_regclass('public.model_overhead') AS overhead");
      if (!overhead.rows[0].overhead) await client.query(await readFile(new URL('db/migrations/018_model_overhead.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=18 WHERE version=17');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=18')).rowCount) {
      const events = await client.query("SELECT to_regclass('public.payment_webhook_event') AS events");
      if (!events.rows[0].events) await client.query(await readFile(new URL('db/migrations/019_sumopod.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=19 WHERE version=18');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=19')).rowCount) {
      const transition = await client.query("SELECT pg_get_functiondef('payment_order_transition()'::regprocedure) AS definition");
      if (!transition.rows[0].definition.includes("'failed'")) await client.query(await readFile(new URL('db/migrations/020_sumopod_transitions.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=20 WHERE version=19');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=20')).rowCount) {
      const alertKind = await client.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='owner_alert'::regclass AND conname='owner_alert_kind_check'");
      if (!alertKind.rows[0].definition.includes('payment_fee_shortfall')) await client.query(await readFile(new URL('db/migrations/021_payment_fee_shortfall.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=21 WHERE version=20');
    }
    if ((await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=21')).rowCount) {
      const resolution = await client.query("SELECT to_regclass('public.payment_reconciliation_resolution') AS resolution");
      if (!resolution.rows[0].resolution) await client.query(await readFile(new URL('db/migrations/022_reconciliation_review.sql', root), 'utf8'));
      await client.query('UPDATE kips_local_rehearsal SET version=22 WHERE version=21');
    } else if (!(await client.query('SELECT 1 FROM kips_local_rehearsal WHERE version=22')).rowCount) throw new Error('Unsupported rehearsal database version');
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}

function upstream() {
  if (!process.env.KIPS_LOCAL_MODEL_MODE || process.env.KIPS_LOCAL_MODEL_MODE === 'fixture') return undefined;
  if (process.env.KIPS_LOCAL_MODEL_MODE !== 'omniroute') throw new Error('Unknown local model mode');
  const baseURL = process.env.KIPS_OMNI_BASE_URL, model = process.env.KIPS_OMNI_MODEL, apiKey = process.env.KIPS_OMNI_API_KEY;
  const inputBound = Number(process.env.KIPS_OMNI_INPUT_BOUND), outputBound = Number(process.env.KIPS_OMNI_OUTPUT_BOUND);
  if (!baseURL || !model || !apiKey || !Number.isSafeInteger(inputBound) || inputBound < 1 || !Number.isSafeInteger(outputBound) || outputBound < 1) throw new Error('OmniRoute requires an explicit URL, key, model and positive token bounds');
  return { baseURL, model, apiKey, inputBound, outputBound };
}

export function shouldInsertFixturePrice(connected: boolean): boolean { return !connected; }

export async function startLocalPortal(options: LocalOptions) {
  const { host, origin, password, authSecret, port } = options;
  const url = new URL(origin), databaseURL = new URL(options.databaseURL);
  if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !['0.0.0.0','127.0.0.1'].includes(host)) throw new Error('Expected a loopback browser origin');
  if (!['postgres:', 'postgresql:'].includes(databaseURL.protocol) || !['127.0.0.1','db'].includes(databaseURL.hostname) || databaseURL.search || databaseURL.hash) throw new Error('Expected a local rehearsal database');
  if (host === '0.0.0.0' && databaseURL.hostname !== 'db') throw new Error('Only the private Compose service may use a container bind');
  if (password.length < 12 || authSecret.length < 32) throw new Error('Use a local password of at least 12 characters and an auth secret of at least 32');
  const omniRoute = upstream();
  const web = new URL('dist/web/', root);
  const html = await readFile(new URL('index.html', web));
  const assets = await readdir(new URL('assets/', web));
  const db = new pg.Pool({ connectionString: options.databaseURL });
  let app: ReturnType<typeof createApp> | undefined;
  try {
    await prepare(db);
    const verification = new Map<string,string>();
    const demoEmails = ['owner@local.invalid','customer@local.invalid'];
    const auth = createAuth(db, origin, authSecret, {clientId:'fixture',clientSecret:'fixture'}, {async send(to,_subject,url) { if (demoEmails.includes(to)) verification.set(to,url); }});
    async function account(email:string, name:string) {
      const existing = await db.query('SELECT id FROM "user" WHERE email=$1', [email]);
      if (existing.rowCount) return String(existing.rows[0].id);
      const signup = await auth.api.signUpEmail({body:{name,email,password}});
      const token = new URL(verification.get(email)!).searchParams.get('token')!;
      await auth.api.verifyEmail({query:{token}}); verification.delete(email);
      return signup.user.id;
    }
    const ownerAccountId = await account(demoEmails[0], 'Local owner');
    await applyDefaultPrices(db, ownerAccountId, await loadDefaultPrices(defaultPricesPath()));
    const store = createUpstreamStore(db, options.upstreamSecret ?? process.env.KIPS_UPSTREAM_SECRET ?? authSecret);
    if (!omniRoute) {
      let text: string | undefined;
      try { text = await readFile(process.env.KIPS_LOCAL_KEYS_FILE || new URL('keys.txt', root), 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not read local keys file'); }
      if (text !== undefined) {
        const results = await seedUpstreams(store, ownerAccountId, { baseURL: process.env.KIPS_LOCAL_UPSTREAM_URL || 'https://omniroute.vps.relpenasal.org/', keys: parseKeysFile(text) });
        for (const result of results) console.log(result.result === 'seeded' ? `Seeded ${result.tier}: ${result.models} models` : result.result === 'skipped' ? `Skipped ${result.tier}: already connected` : `Could not seed ${result.tier}: ${result.code}`);
      }
    }
    const customerId = await account(demoEmails[1], 'Local customer');
    if (process.env.KIPS_LOCAL_DEMO_REVIEW === '1') await seedDemoReview(db, customerId);
    const connected = (await Promise.all(TIERS.map(tier => store.status(tier)))).some(Boolean);
    if (omniRoute || shouldInsertFixturePrice(connected)) await db.query('INSERT INTO billing_price(model,multiplier,owner_id) SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM billing_price WHERE model=$1)', [omniRoute?.model ?? 'fixture-enabled', omniRoute ? 1000 : 1000000, ownerAccountId]);
    app = createApp({auth,database:db,baseURL:origin,ownerAccountId,omniRoute,upstreamSecret:options.upstreamSecret ?? process.env.KIPS_UPSTREAM_SECRET ?? authSecret, payments:{minIdr:1000,maxIdr:100000,presets:[10000,50000],creditsPerIdr:1000n,manualShopeePay:{staticPayload:SYNTHETIC_MERCHANT_QRIS,demo:true}}});
    app.addHook('onRequest', async (req,reply) => {
      if (req.headers.host !== url.host) return reply.code(403).send({error:'Use the printed loopback URL'});
      if (['/api/auth/sign-in/social','/api/auth/link-social'].includes(req.url.split('?')[0])) return reply.code(503).send({error:'Google login is disabled in local rehearsal'});
    });
    for (const path of PORTAL_ROUTES) app.get(path, (_r,reply) => reply.type('text/html; charset=utf-8').send(html));
    for (const name of assets) {
      if (!/^[\w.-]+\.(js|css|woff2?)$/.test(name)) continue;
      const bytes = await readFile(new URL(`assets/${name}`,web));
      app.get(`/assets/${name}`, (_r,reply) => reply.type(name.endsWith('.woff2')?'font/woff2':name.endsWith('.woff')?'font/woff':name.endsWith('.js')?'application/javascript':'text/css').send(bytes));
    }
    await app.listen({host,port});
    const server = app;
    return { async close() { try { await server.close(); } finally { await db.end(); } } };
  } catch (e) { try { await app?.close(); } finally { await db.end(); } throw e; }
}
