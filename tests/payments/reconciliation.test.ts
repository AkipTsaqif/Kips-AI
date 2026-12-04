import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import Fastify from 'fastify';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { paymentRoutes, orderReference, type PaymentGateway, type PaymentOptions } from '../../apps/api/src/payments/routes.js';

let db: pg.Pool;

before(async () => {
  if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL must point to a fresh disposable database');
  db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  assert.equal((await db.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'")).rowCount, 0);
  for (const file of ['001_identity.sql', '002_billing.sql', '004_payments.sql']) {
    await db.query(await readFile(`db/migrations/${file}`, 'utf8'));
  }
  await db.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ('historic-1','legacy','legacy-order','1','IDR','mismatch'),('historic-2','legacy','legacy-order','1','IDR','mismatch')");
  await db.query(await readFile('db/migrations/005_payment_reconciliation_identity.sql', 'utf8'));
  await db.query(await readFile('db/migrations/006_manual_shopeepay.sql', 'utf8'));
  await db.query(await readFile('db/migrations/007_topup_rate.sql', 'utf8'));
  await db.query(await readFile('db/migrations/008_merchant_qris.sql', 'utf8'));
  await db.query(await readFile('db/migrations/009_manual_unique_amount.sql', 'utf8'));
  await db.query(await readFile('db/migrations/010_upstream_tiers.sql', 'utf8'));
  await db.query(await readFile('db/migrations/011_tier_balances.sql', 'utf8'));
  await db.query(await readFile('db/migrations/012_playground.sql', 'utf8'));
  await db.query(await readFile('db/migrations/013_production_gateway.sql', 'utf8'));
  await db.query(await readFile('db/migrations/014_model_test_kind.sql', 'utf8'));
  await db.query(await readFile('db/migrations/015_key_usage_index.sql', 'utf8'));
    await db.query(await readFile('db/migrations/016_responses_routing.sql', 'utf8'));
    await db.query(await readFile('db/migrations/017_alert_settings.sql', 'utf8'));
    await db.query(await readFile('db/migrations/018_model_overhead.sql', 'utf8'));
    await db.query(await readFile('db/migrations/019_sumopod.sql', 'utf8'));
    await db.query(await readFile('db/migrations/020_sumopod_transitions.sql', 'utf8'));
      await db.query(await readFile('db/migrations/021_payment_fee_shortfall.sql', 'utf8'));
  await db.query(await readFile('db/migrations/022_reconciliation_review.sql', 'utf8'));
  await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('a','A','a@test.invalid',true)`);
});

after(async () => { await db?.end(); });

function makeApp(now = () => new Date(), alerts?: PaymentOptions['alerts']) {
  const app = Fastify();
  const gateway: PaymentGateway = {
    provider: 'fixture',
    instructions: async () => 'fixture-qr',
    verify: async request => request.body as Awaited<ReturnType<PaymentGateway['verify']>>,
  };
  return app.register(paymentRoutes, {
    database: db,
    gateway,
    sessionUser: async () => 'a',
    baseURL: 'http://local',
    creditsPerIdr: 1_000_000n,
    minIdr: 1,
    maxIdr: 10,
    presets: [1], now, alerts,
  }).then(() => app);
}

test('concurrent repeats keep one manual-review row per identity and preserve distinct cases', async () => {
  const app = await makeApp();
  try {
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: 'http://local' }, payload });
    const quote = (await post('/api/payments/quote', { amountIdr: 1 })).json();
    const order = (await post('/api/payments/orders', { quoteId: quote.quoteId })).json();
    const confirmation = { provider: 'fixture', orderId: order.id, amountIdr: '2', currency: 'IDR' };
    const results = await Promise.all(Array.from({ length: 32 }, () => post('/api/payments/confirmations', confirmation)));
    assert.ok(results.every(response => response.statusCode === 409));
    assert.equal((await db.query('SELECT count(*) FROM payment_reconciliation WHERE provider=$1 AND order_id=$2 AND amount_idr=$3 AND currency=$4 AND reason=$5', ['fixture', order.id, '2', 'IDR', 'mismatch'])).rows[0].count, '1');

    const distinct = await post('/api/payments/confirmations', { ...confirmation, amountIdr: '3' });
    assert.equal(distinct.statusCode, 409);
    assert.deepEqual((await db.query('SELECT amount_idr, reason FROM payment_reconciliation WHERE order_id=$1 ORDER BY amount_idr', [order.id])).rows, [
      { amount_idr: '2', reason: 'mismatch' },
      { amount_idr: '3', reason: 'mismatch' },
    ]);
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id=$1', ['a'])).rows[0].credits, '0');
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind='funding'")).rows[0].count, '0');
  } finally { await app.close(); }
});

test('generic confirmation alerts see committed rows and isolate sink failures', async () => {
  let time = Date.now();
  const calls: unknown[][] = []; const checks: Promise<void>[] = [];
  let failure: 'sync' | 'async' | null = null;
  // A dedicated reader on its own client (not from the route's pool). READ COMMITTED
  // means it sees the row only if the route's transaction has committed. The read runs
  // synchronously inside the sink, i.e. at the moment the alert is raised, so a sink
  // called before COMMIT would see no row.
  const reader = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await reader.connect();
  const alerts: NonNullable<PaymentOptions['alerts']> = {
    onNegativeBalance: async () => ({ created: false }), onOverageSpike: async () => ({ created: false }),
    onPaymentWaiting: async () => ({ created: false }), onPaymentFeeShortfall: async () => ({ created: false }),
    onPaymentNeedsReview: (...args) => {
      calls.push(args);
      checks.push(reader.query('SELECT id FROM payment_reconciliation WHERE id=$1', [args[0]]).then(r => { assert.equal(r.rowCount, 1, `reconciliation ${String(args[0])} must be committed when the alert is raised`); }));
      if (failure === 'sync') throw new Error('sync');
      if (failure === 'async') return Promise.reject(new Error('async'));
      return Promise.resolve({ created: false });
    },
  };
  const app = await makeApp(() => new Date(time), alerts);
  try {
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/payments/' + path, headers: { origin: 'http://local' }, payload });
    const create = async () => { const q = (await post('quote', { amountIdr: 1 })).json(); return (await post('orders', { quoteId: q.quoteId })).json(); };
    const order = await create(); const event = { provider: 'fixture', orderId: order.id, amountIdr: '2', currency: 'IDR' };
    const mismatch = await post('confirmations', event); assert.equal(mismatch.statusCode, 409); assert.equal(mismatch.json().error, 'reconciliation_required');
    const row = (await db.query('SELECT id FROM payment_reconciliation WHERE order_id=$1', [order.id])).rows[0];
    assert.deepEqual(calls, [[row.id, orderReference(order.id), 2, 'mismatch']]);
    assert.equal((await post('confirmations', event)).statusCode, 409); assert.equal(calls.length, 1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM payment_reconciliation WHERE order_id=$1', [order.id])).rows[0].n, 1);
    const late = await create(); time = Date.parse(late.expiresAt) + 1;
    assert.equal((await post('confirmations', { ...event, orderId: late.id, amountIdr: '1' })).statusCode, 409);
    assert.equal(calls.at(-1)![3], 'late');
    time = Date.now(); const overflow = await create();
    await db.query("UPDATE customer_balance SET credits=9223372036854775807 WHERE user_id='a'; UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id='a' AND tier='regular'");
    assert.equal((await post('confirmations', { ...event, orderId: overflow.id, amountIdr: '1' })).statusCode, 409);
    assert.equal(calls.at(-1)![3], 'balance_overflow'); assert.equal(calls.length, 3);
    for (const mode of ['sync', 'async'] as const) {
      failure = mode; const current = await create();
      const response = await post('confirmations', { ...event, orderId: current.id });
      assert.equal(response.statusCode, 409); assert.equal(response.json().error, 'reconciliation_required');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM payment_reconciliation WHERE order_id=$1', [current.id])).rows[0].n, 1);
    }
    await Promise.all(checks); assert.equal(checks.length, 5); assert.equal(calls.length, 5);
  } finally { await app.close(); await reader.end(); }
});

test('historical duplicate reconciliation rows remain while new identity is unique', async () => {
  const rows = await db.query("SELECT id, repeat_identity_active FROM payment_reconciliation WHERE order_id='legacy-order' ORDER BY id");
  assert.deepEqual(rows.rows, [{ id: 'historic-1', repeat_identity_active: true }, { id: 'historic-2', repeat_identity_active: false }]);
  await assert.rejects(db.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ('historic-3','legacy','legacy-order','1','IDR','mismatch')"));
});

test('late and overflow retries each leave a single review case and no funding', async () => {
  let time = Date.now();
  const app = await makeApp(() => new Date(time));
  try {
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/payments/' + path, headers: { origin: 'http://local' }, payload });
    const quote = (await post('quote', { amountIdr: 1 })).json();
    const order = (await post('orders', { quoteId: quote.quoteId })).json();
    const event = { provider: 'fixture', orderId: order.id, amountIdr: '1', currency: 'IDR' };
    await db.query("UPDATE customer_balance SET credits=9223372036854775807 WHERE user_id='a'; UPDATE customer_tier_balance SET credits=9223372036854775807 WHERE user_id='a' AND tier='regular'");
    for (const reason of ['balance_overflow', 'late']) {
      if (reason === 'late') time = Date.parse(order.expiresAt) + 1;
      const deliveries = await Promise.all(Array.from({length: 4}, () => post('confirmations', event)));
      assert.deepEqual(deliveries.map(r => r.statusCode), [409,409,409,409]);
      assert.equal((await db.query('SELECT count(*) FROM payment_reconciliation WHERE order_id=$1 AND reason=$2', [order.id, reason])).rows[0].count, '1');
    }
    assert.equal((await db.query('SELECT status FROM payment_order WHERE id=$1', [order.id])).rows[0].status, 'pending');
    assert.equal((await db.query("SELECT credits FROM customer_balance WHERE user_id='a'")).rows[0].credits, '9223372036854775807');
    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind='funding'")).rows[0].count, '0');
  } finally { await app.close(); }
});
