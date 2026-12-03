import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import Fastify from 'fastify';
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { setup } from '../helpers/setup.js';
import { manualShopeePayRoutes, normalizeWhatsApp } from '../../apps/api/src/payments/manual.js';
import { allocateManualUniqueCode, MAX_UNIQUE_CODE } from '../../apps/api/src/payments/shopeepay.js';

let db: pg.Pool;

before(async () => {
  db = (await setup()).database;
  for (const id of ['a', 'b', 'owner']) await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$1,$2,true)`, [id, `${id}@test.invalid`]);
});

after(async () => { await db?.end(); });

async function createOrder(id: string, userId: string, amountIdr = 10, options: { expiresAt?: Date; createdAt?: Date; uniqueCode?: number; tier?: string } = {}) {
  const quoteId = randomUUID();
  const expiresAt = options.expiresAt ?? new Date(Date.now() + 60_000);
  await db.query('INSERT INTO payment_quote (id, user_id, amount_idr, credits, expires_at, tier) VALUES ($1, $2, $3, $4, $5, $6)', [quoteId, userId, amountIdr, amountIdr * 1_000_000, expiresAt, options.tier ?? 'regular']);
  await db.query(
    `INSERT INTO payment_order (id, user_id, provider, amount_idr, credits, currency, quote_id, expires_at, qris_payload, unique_code_idr, created_at, tier)
     VALUES ($1, $2, 'shopeepay-manual', $3, $4, 'IDR', $5, $6, NULL, $7, COALESCE($8, clock_timestamp()), $9)`,
    [id, userId, amountIdr + (options.uniqueCode ?? 0), amountIdr * 1_000_000, quoteId, expiresAt, options.uniqueCode ?? 0, options.createdAt ?? null, options.tier ?? 'regular'],
  );
}

function routes() {
  const app = Fastify();
  void app.register(manualShopeePayRoutes, {
    database: db,
    baseURL: 'http://local',
    ownerAccountId: 'owner',
    sessionUser: async request => typeof request.headers['x-user'] === 'string' ? request.headers['x-user'] : null,
  });
  const post = (url: string, payload: object, user: string, origin = 'http://local') => app.inject({ method: 'POST', url, headers: { origin, 'x-user': user }, payload });
  const get = (url: string, user: string) => app.inject({ method: 'GET', url, headers: { 'x-user': user } });
  return { app, post, get };
}

const credits = async (user: string) => (await db.query('SELECT credits FROM customer_balance WHERE user_id = $1', [user])).rows[0].credits as string;

test('customers mark orders paid without a receipt reference; owner approves by exact amount, exactly once', async () => {
  const { app, post, get } = routes();
  const orderA = randomUUID(), orderB = randomUUID(), unclaimed = randomUUID();
  await createOrder(orderA, 'a', 10, { uniqueCode: 137 });
  await createOrder(orderB, 'b', 10, { uniqueCode: 42 });
  await createOrder(unclaimed, 'a', 20);
  const beforeA = BigInt(await credits('a')), beforeB = BigInt(await credits('b'));
  try {
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, {}, 'b')).statusCode, 404);
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, {}, 'a', 'http://evil')).statusCode, 403);
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, {}, '')).statusCode, 401);
    const claimA = await post(`/api/payments/orders/${orderA}/claim`, {}, 'a');
    assert.equal(claimA.statusCode, 201);
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, {}, 'a')).statusCode, 200, 'claim is idempotent');
    assert.equal((await post(`/api/payments/orders/${orderB}/claim`, {}, 'b')).statusCode, 201);

    assert.equal((await get('/api/owner/payments/orders', 'a')).statusCode, 403);
    const listed = (await get('/api/owner/payments/orders', 'owner')).json();
    const ids = listed.items.map((item: { orderId: string }) => item.orderId);
    assert.ok(ids.includes(orderA) && ids.includes(orderB) && ids.includes(unclaimed), 'claimed and recent unclaimed orders are listed');
    const itemA = listed.items.find((item: { orderId: string }) => item.orderId === orderA);
    assert.equal(itemA.amountIdr, 147);
    assert.equal(itemA.uniqueCodeIdr, 137);
    assert.equal(itemA.baseAmountIdr, 10);
    assert.equal(itemA.email, 'a@test.invalid');
    assert.match(itemA.reference, /^KP-[0-9A-F]{8}$/);
    assert.ok(itemA.claimedAt);
    const paged = (await get('/api/owner/payments/orders?limit=1', 'owner')).json();
    assert.equal(paged.items.length, 1);
    assert.ok(paged.nextCursor);

    // The approved amount must be the order's exact payable amount.
    assert.equal((await post(`/api/owner/payments/orders/${orderA}/approve`, { amountIdr: 10 }, 'owner')).json().error, 'amount_mismatch');
    assert.equal((await post(`/api/owner/payments/orders/${orderA}/approve`, { amountIdr: 147 }, 'a')).statusCode, 403);
    assert.equal((await post(`/api/owner/payments/orders/${orderA}/approve`, { amountIdr: 147, transactionRef: 42 }, 'owner')).statusCode, 400);

    // Concurrent approvals credit once.
    const approvals = await Promise.all([1, 2, 3].map(() => post(`/api/owner/payments/orders/${orderA}/approve`, { amountIdr: 147, transactionRef: ' MERCHANT-1 ' }, 'owner')));
    assert.ok(approvals.every(response => response.json().status === 'paid'));
    assert.equal(BigInt(await credits('a')) - beforeA, 10_000_000n);

    // A merchant transaction ID can be used once.
    assert.equal((await post(`/api/owner/payments/orders/${orderB}/approve`, { amountIdr: 52, transactionRef: 'merchant-1' }, 'owner')).json().error, 'transaction_reference_used');
    // Without a transaction ID, approval still works.
    assert.equal((await post(`/api/owner/payments/orders/${orderB}/approve`, { amountIdr: 52 }, 'owner')).json().status, 'paid');
    assert.equal(BigInt(await credits('b')) - beforeB, 10_000_000n);

    // Owner can approve an order the customer never marked as paid (they only messaged).
    assert.equal((await post(`/api/owner/payments/orders/${unclaimed}/approve`, { amountIdr: 20 }, 'owner')).json().status, 'paid');
    assert.equal(BigInt(await credits('a')) - beforeA, 30_000_000n);
    assert.equal((await post(`/api/payments/orders/${unclaimed}/claim`, {}, 'a')).statusCode, 200, 'claim after approval is harmless');

    const remaining = (await get('/api/owner/payments/orders', 'owner')).json().items.map((item: { orderId: string }) => item.orderId);
    assert.ok(![orderA, orderB, unclaimed].some(id => remaining.includes(id)), 'approved orders leave the queue');
    const audit = await db.query("SELECT a.transaction_ref FROM payment_manual_claim_audit a JOIN payment_manual_claim c ON c.id = a.claim_id WHERE c.order_id = ANY($1) AND a.action = 'approved' ORDER BY a.transaction_ref NULLS LAST", [[orderA, orderB, unclaimed]]);
    assert.deepEqual(audit.rows.map(row => row.transaction_ref), ['MERCHANT-1', null, null]);
    assert.equal((await db.query("SELECT count(*) FROM payment_order WHERE id = ANY($1) AND status = 'paid'", [[orderA, orderB, unclaimed]])).rows[0].count, '3');
  } finally {
    await app.close();
  }
});

test('stale unclaimed orders leave the queue; claimed and legacy held claims stay visible', async () => {
  const { app, post, get } = routes();
  const stale = randomUUID(), staleClaimed = randomUUID(), legacy = randomUUID();
  const old = new Date(Date.now() - 4 * 86_400_000);
  await createOrder(stale, 'a', 30, { createdAt: old, expiresAt: old });
  await createOrder(staleClaimed, 'a', 31, { createdAt: old, expiresAt: old });
  await createOrder(legacy, 'b', 32);
  await db.query("INSERT INTO payment_manual_claim (id, order_id, user_id) VALUES ($1, $2, 'a')", [randomUUID(), staleClaimed]);
  await db.query(
    "INSERT INTO payment_manual_claim (id, order_id, user_id, payer_reference, payer_reference_normalized, review_required, review_reason, review_marked_at, review_marked_by) VALUES ($1, $2, 'b', 'OLD-REF', 'old-ref', true, 'ambiguous_payer_reference', clock_timestamp(), 'owner')",
    [randomUUID(), legacy],
  );
  try {
    const items = (await get('/api/owner/payments/orders', 'owner')).json().items as { orderId: string; payerReference: string | null; reviewRequired: boolean }[];
    assert.ok(!items.some(item => item.orderId === stale));
    assert.ok(items.some(item => item.orderId === staleClaimed));
    const held = items.find(item => item.orderId === legacy)!;
    assert.equal(held.payerReference, 'OLD-REF');
    assert.equal(held.reviewRequired, true);
    assert.equal((await post(`/api/owner/payments/orders/${legacy}/approve`, { amountIdr: 32 }, 'owner')).json().error, 'review_required');
    // A late claim on an expired order is still recorded for the owner to check.
    assert.equal((await post(`/api/payments/orders/${stale}/claim`, {}, 'a')).statusCode, 201);
    assert.ok((await get('/api/owner/payments/orders', 'owner')).json().items.some((item: { orderId: string }) => item.orderId === stale));
  } finally {
    await app.close();
  }
});

test('unique amounts never collide among open orders and serialize under concurrency', async () => {
  const base = 777;
  const allocate = async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const code = await allocateManualUniqueCode(client, base, '3 days');
      await createOrderWith(client, base, code);
      await client.query('COMMIT');
      return code;
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  };
  async function createOrderWith(client: pg.PoolClient, amountIdr: number, code: number) {
    const quoteId = randomUUID();
    await client.query("INSERT INTO payment_quote (id, user_id, amount_idr, credits, expires_at) VALUES ($1, 'a', $2, 1, now() + interval '1 hour')", [quoteId, amountIdr]);
    await client.query("INSERT INTO payment_order (id, user_id, provider, amount_idr, credits, currency, quote_id, expires_at, unique_code_idr) VALUES ($1, 'a', 'shopeepay-manual', $2, 1, 'IDR', $3, now() + interval '1 hour', $4)", [randomUUID(), amountIdr + code, quoteId, code]);
  }
  const codes = await Promise.all(Array.from({ length: 12 }, allocate));
  assert.equal(new Set(codes).size, codes.length, 'concurrent allocations are distinct');
  assert.ok(codes.every(code => code >= 1 && code <= MAX_UNIQUE_CODE));
  const client = await db.connect();
  try {
    // Deterministic picker: always choose the first free code.
    await client.query('BEGIN');
    const first = await allocateManualUniqueCode(client, 5000, '3 days', () => 0);
    assert.equal(first, 1);
    await createOrderWith(client, 5000, 1);
    assert.equal(await allocateManualUniqueCode(client, 5000, '3 days', () => 0), 2, 'taken code is skipped');
    await client.query('ROLLBACK');
  } finally { client.release(); }
});

test('owner WhatsApp contact is normalized, owner-only and visible to customers', async () => {
  assert.equal(normalizeWhatsApp('0812-3456-7890'), '6281234567890');
  assert.equal(normalizeWhatsApp('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizeWhatsApp('12'), null);
  const { app, post, get } = routes();
  try {
    assert.deepEqual((await get('/api/payments/contact', 'a')).json(), { whatsappNumber: null });
    assert.equal((await post('/api/owner/payment-contact', { whatsappNumber: '081234567890' }, 'a')).statusCode, 403);
    assert.equal((await post('/api/owner/payment-contact', { whatsappNumber: 'call me' }, 'owner')).statusCode, 400);
    assert.equal((await post('/api/owner/payment-contact', { whatsappNumber: '081234567890' }, 'owner', 'http://evil')).statusCode, 403);
    assert.equal((await post('/api/owner/payment-contact', { whatsappNumber: '081234567890' }, 'owner')).statusCode, 201);
    assert.deepEqual((await get('/api/payments/contact', 'a')).json(), { whatsappNumber: '6281234567890' });
    assert.deepEqual((await get('/api/owner/payment-contact', 'owner')).json(), { whatsappNumber: '6281234567890' });
    assert.equal((await post('/api/owner/payment-contact', { whatsappNumber: '' }, 'owner')).statusCode, 201);
    assert.deepEqual((await get('/api/payments/contact', 'a')).json(), { whatsappNumber: null });
    assert.equal((await get('/api/payments/contact', '')).statusCode, 401);
  } finally {
    await app.close();
  }
});

test('manual regular payment headroom excludes premium holds but includes regular holds', async () => {
  const { app, post } = routes();
  const { createBillingStore } = await import('../../apps/api/src/billing/store.js');
  try {
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('manual-headroom','Headroom','manual-headroom@test.invalid',true);
      UPDATE customer_balance SET credits=9223372036853775807 WHERE user_id='manual-headroom';
      UPDATE customer_tier_balance SET credits=CASE tier WHEN 'regular' THEN 9223372036853775807 ELSE 2000000 END WHERE user_id='manual-headroom'`);
    const store = createBillingStore(db);
    await store.setPrice('manual-headroom-model', 1000000n, 'owner');
    await store.reserve({ id:'manual-premium', accountId:'manual-headroom', model:'manual-headroom-model', inputBound:1n, outputBound:0n, tier:'premium' });
    await store.reserve({ id:'manual-regular', accountId:'manual-headroom', model:'manual-headroom-model', inputBound:1n, outputBound:0n });
    const first = randomUUID(), second = randomUUID(), premium = randomUUID();
    await createOrder(first, 'manual-headroom', 1);
    await createOrder(second, 'manual-headroom', 1);
    await createOrder(premium, 'manual-headroom', 1, { tier: 'premium' });
    assert.equal((await post(`/api/owner/payments/orders/${first}/approve`, { amountIdr: 1 }, 'owner')).statusCode, 200);
    const rejected = await post(`/api/owner/payments/orders/${second}/approve`, { amountIdr: 1 }, 'owner');
    assert.equal(rejected.statusCode, 409);
    assert.equal(rejected.json().error, 'balance_overflow');
    assert.equal((await post(`/api/owner/payments/orders/${premium}/approve`, { amountIdr: 1 }, 'owner')).statusCode, 200);
  } finally { await app.close(); }
});

test('manual premium payment headroom excludes regular holds but includes premium holds', async () => {
  const { app, post } = routes();
  const { createBillingStore } = await import('../../apps/api/src/billing/store.js');
  try {
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('manual-premium-headroom','Headroom','manual-premium-headroom@test.invalid',true);
      UPDATE customer_balance SET credits=2000000 WHERE user_id='manual-premium-headroom';
      UPDATE customer_tier_balance SET credits=CASE tier WHEN 'premium' THEN 9223372036853775807 ELSE 2000000 END WHERE user_id='manual-premium-headroom'`);
    const store = createBillingStore(db);
    await store.setPrice('manual-premium-headroom-model', 1000000n, 'owner');
    await store.reserve({ id: 'manual-premium-headroom-premium', accountId: 'manual-premium-headroom', model: 'manual-premium-headroom-model', inputBound: 1n, outputBound: 0n, tier: 'premium' });
    await store.reserve({ id: 'manual-premium-headroom-regular', accountId: 'manual-premium-headroom', model: 'manual-premium-headroom-model', inputBound: 1n, outputBound: 0n, tier: 'regular' });
    const first = randomUUID(), overflow = randomUUID(), regular = randomUUID();
    await createOrder(first, 'manual-premium-headroom', 1, { tier: 'premium' });
    await createOrder(overflow, 'manual-premium-headroom', 1, { tier: 'premium' });
    await createOrder(regular, 'manual-premium-headroom', 1);
    assert.equal((await post(`/api/owner/payments/orders/${first}/approve`, { amountIdr: 1 }, 'owner')).statusCode, 200);
    const rejected = await post(`/api/owner/payments/orders/${overflow}/approve`, { amountIdr: 1 }, 'owner');
    assert.equal(rejected.statusCode, 409);
    assert.equal(rejected.json().error, 'balance_overflow');
    assert.equal((await post(`/api/owner/payments/orders/${regular}/approve`, { amountIdr: 1 }, 'owner')).statusCode, 200);
  } finally { await app.close(); }
});

test('premium approval credits only premium and records its tier', async () => {
  const { app, post, get } = routes();
  const id = randomUUID();
  await createOrder(id, 'b', 10, { tier: 'premium' });
  try {
    const regular = await credits('b');
    const regularTier = (await db.query("SELECT credits FROM customer_tier_balance WHERE user_id='b' AND tier='regular'")).rows[0].credits;
    const before = BigInt((await db.query("SELECT credits FROM customer_tier_balance WHERE user_id='b' AND tier='premium'")).rows[0].credits);
    assert.equal((await get('/api/owner/payments/orders', 'owner')).json().items.find((x: { orderId: string }) => x.orderId === id).tier, 'premium');
    assert.equal((await post(`/api/owner/payments/orders/${id}/approve`, { amountIdr: 10 }, 'owner')).statusCode, 200);
    assert.equal(await credits('b'), regular);
    assert.equal((await db.query("SELECT credits FROM customer_tier_balance WHERE user_id='b' AND tier='regular'")).rows[0].credits, regularTier);
    assert.equal(BigInt((await db.query("SELECT credits FROM customer_tier_balance WHERE user_id='b' AND tier='premium'")).rows[0].credits), before + 10000000n);
    assert.equal((await db.query('SELECT l.tier FROM billing_ledger l JOIN payment_order o ON o.ledger_id=l.id WHERE o.id=$1', [id])).rows[0].tier, 'premium');
  } finally { await app.close(); }
});
