import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import Fastify from 'fastify';
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { setup } from '../helpers/setup.js';
import { manualShopeePayRoutes } from '../../apps/api/src/payments/manual.js';

let db: pg.Pool;

before(async () => {
  db = (await setup()).database;
  for (const id of ['a','b','owner']) await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$1,$2,true)`, [id, `${id}@test.invalid`]);
});

after(async () => { await db?.end(); });

async function createOrder(id: string, userId: string, amountIdr = 10, expiresAt = new Date(Date.now() + 60_000)) {
  const quoteId = randomUUID();
  await db.query(
    'INSERT INTO payment_quote (id, user_id, amount_idr, credits, expires_at) VALUES ($1, $2, $3, $4, $5)',
    [quoteId, userId, amountIdr, amountIdr * 1_000_000, expiresAt],
  );
  await db.query(
    `INSERT INTO payment_order
      (id, user_id, provider, amount_idr, credits, currency, quote_id, expires_at, qris_payload)
     VALUES ($1, $2, 'shopeepay-manual', $3, $4, 'IDR', $5, $6, NULL)`,
    [id, userId, amountIdr, amountIdr * 1_000_000, quoteId, expiresAt],
  );
}

test('manual claims are scoped, references are verified, ambiguity is held, and approval is exactly once', async () => {
  const app = Fastify();
  await app.register(manualShopeePayRoutes, {
    database: db,
    baseURL: 'http://local',
    ownerAccountId: 'owner',
    sessionUser: async request => typeof request.headers['x-user'] === 'string' ? request.headers['x-user'] : null,
  });
  const orderA = randomUUID();
  const orderB = randomUUID();
  const ambiguousA = randomUUID();
  const ambiguousB = randomUUID();
  await createOrder(orderA, 'a');
  await createOrder(orderB, 'b');
  await createOrder(ambiguousA, 'a');
  await createOrder(ambiguousB, 'b');

  const post = (url: string, payload: object, user: string, origin = 'http://local') => app.inject({ method: 'POST', url, headers: { origin, 'x-user': user }, payload });
  const get = (url: string, user: string) => app.inject({ method: 'GET', url, headers: { 'x-user': user } });
  try {
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, { payerReference: 'pay-A' }, 'b')).statusCode, 404);
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, { payerReference: 'pay-A' }, 'a', 'http://evil')).statusCode, 403);

    const claimA = await post(`/api/payments/orders/${orderA}/claim`, { payerReference: ' PAY-A ' }, 'a');
    assert.equal(claimA.statusCode, 201);
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, { payerReference: 'pay-a' }, 'a')).statusCode, 200);
    assert.equal((await post(`/api/payments/orders/${orderA}/claim`, { payerReference: 'different-ref' }, 'a')).statusCode, 409);
    const claimAId = claimA.json().claimId as string;

    const claimB = await post(`/api/payments/orders/${orderB}/claim`, { payerReference: 'pay-B' }, 'b');
    assert.equal(claimB.statusCode, 201);
    const claimBId = claimB.json().claimId as string;

    assert.equal((await get('/api/owner/payments/claims', 'a')).statusCode, 403);
    const listed = await get('/api/owner/payments/claims?limit=1', 'owner');
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json().items.length, 1);
    assert.ok(listed.json().nextCursor);
    const listedAll = await get(`/api/owner/payments/claims?cursor=${listed.json().nextCursor}`, 'owner');
    assert.equal(listedAll.statusCode, 200);
    assert.equal(listedAll.json().items.length, 1);

    assert.equal((await post(`/api/owner/payments/claims/${claimAId}/approve`, { transactionRef: 'different', amountIdr: 10 }, 'owner')).json().error, 'reference_mismatch');
    assert.equal((await post(`/api/owner/payments/claims/${claimAId}/approve`, { transactionRef: 'PAY-A', amountIdr: 11 }, 'owner')).json().error, 'amount_mismatch');
    assert.equal((await post(`/api/owner/payments/claims/${claimAId}/approve`, { transactionRef: ' PAY-A ', amountIdr: 10 }, 'owner')).json().status, 'paid');
    assert.equal((await post(`/api/owner/payments/claims/${claimAId}/approve`, { transactionRef: 'pay-a', amountIdr: 10 }, 'owner')).json().status, 'paid');

    assert.equal((await post(`/api/owner/payments/claims/${claimBId}/approve`, { transactionRef: 'pay-a', amountIdr: 10 }, 'owner')).json().error, 'reference_mismatch');
    assert.equal((await post(`/api/owner/payments/claims/${claimBId}/approve`, { transactionRef: 'pay-B', amountIdr: 10 }, 'owner')).json().status, 'paid');

    const duplicateOne = await post(`/api/payments/orders/${ambiguousA}/claim`, { payerReference: 'REUSED-42' }, 'a');
    const duplicateTwo = await post(`/api/payments/orders/${ambiguousB}/claim`, { payerReference: ' reused-42 ' }, 'b');
    assert.equal(duplicateOne.statusCode, 201);
    assert.equal(duplicateTwo.statusCode, 201);
    const duplicateApproval = await post(`/api/owner/payments/claims/${duplicateOne.json().claimId}/approve`, { transactionRef: 'REUSED-42', amountIdr: 10 }, 'owner');
    assert.equal(duplicateApproval.statusCode, 409);
    assert.equal(duplicateApproval.json().error, 'review_required');
    assert.deepEqual((await db.query('SELECT status, review_required FROM payment_manual_claim WHERE id IN ($1, $2) ORDER BY id', [duplicateOne.json().claimId, duplicateTwo.json().claimId])).rows, [
      { status: 'pending', review_required: true },
      { status: 'pending', review_required: true },
    ]);
    assert.deepEqual((await db.query('SELECT status FROM payment_order WHERE id IN ($1, $2) ORDER BY id', [ambiguousA, ambiguousB])).rows, [{ status: 'pending' }, { status: 'pending' }]);

    assert.equal((await db.query("SELECT count(*) FROM billing_ledger WHERE kind = 'funding'")).rows[0].count, '2');
    assert.equal((await db.query('SELECT count(*) FROM billing_ledger WHERE user_id = \'a\' AND kind = \'funding\'')).rows[0].count, '1');
    assert.equal((await db.query('SELECT count(*) FROM billing_ledger WHERE user_id = \'b\' AND kind = \'funding\'')).rows[0].count, '1');
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id = \'a\'')).rows[0].credits, '10000000');
    assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id = \'b\'')).rows[0].credits, '10000000');
    assert.equal((await db.query('SELECT count(*) FROM payment_manual_claim_audit WHERE action = \'approved\'')).rows[0].count, '2');
    assert.equal((await db.query('SELECT count(*) FROM payment_manual_claim_audit WHERE action = \'held\'')).rows[0].count, '2');
  } finally {
    await app.close();
  }
});
