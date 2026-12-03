import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { BillingError, createBillingStore } from '../../apps/api/src/billing/store.js';
import type { MeteredCall } from '../../apps/api/src/gateway/contracts.js';

const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const store = createBillingStore(db);
const model = 'production-gateway-test-model';
const initialCredits = 100_000_000n;
const conservationInitialCredits = 1_000_000_000n;
const accounts = {
  request: 'production-request',
  overage: 'production-overage',
  caps: 'production-caps',
  stats: 'production-stats',
  conservation: 'production-conservation',
} as const;

const migrations = [
  '001_identity',
  '002_billing',
  '003_gateway',
  '004_payments',
  '005_payment_reconciliation_identity',
  '006_manual_shopeepay',
  '007_topup_rate',
  '008_merchant_qris',
  '009_manual_unique_amount',
  '010_upstream_tiers',
  '011_tier_balances',
  '012_playground',
  '013_production_gateway',
];

function call(id: string, accountId: string, overrides: Partial<MeteredCall> = {}): MeteredCall {
  return {
    id,
    accountId,
    tier: 'regular',
    model,
    endpoint: 'chat',
    source: 'api',
    holdInput: 1n,
    holdOutput: 1n,
    inputBound: 1n,
    outputBound: 1n,
    ...overrides,
  };
}

async function balance(accountId: string) {
  const result = await db.query('SELECT credits FROM customer_tier_balance WHERE user_id = $1 AND tier = \'regular\'', [accountId]);
  return BigInt(result.rows[0].credits);
}

before(async () => {
  for (const migration of migrations) await db.query(await readFile(`db/migrations/${migration}.sql`, 'utf8'));
  await db.query(
    `INSERT INTO "user" (id, name, email, "emailVerified")
     VALUES ${Object.values(accounts).map((id, index) => `($${index * 3 + 1}, $${index * 3 + 2}, $${index * 3 + 3}, true)`).join(', ')},
       ('production-owner', 'Production Owner', 'production-owner@example.test', true)`,
    Object.values(accounts).flatMap((id, index) => [id, id, `${id}@example.test`]),
  );
  for (const accountId of Object.values(accounts)) {
      const credits = accountId === accounts.conservation ? conservationInitialCredits : initialCredits;
    await db.query('UPDATE customer_balance SET credits = $1 WHERE user_id = $2', [credits.toString(), accountId]);
    await db.query('UPDATE customer_tier_balance SET credits = $1 WHERE user_id = $2 AND tier = \'regular\'', [credits.toString(), accountId]);
    await db.query('INSERT INTO billing_ledger (id, user_id, amount, kind, tier) VALUES ($1, $2, $3, \'funding\', \'regular\')', [`funding-${accountId}`, accountId, credits.toString()]);
  }
  await store.setPrice(model, 1_000_000n, 'production-owner');
});

after(async () => {
  await db.end();
});

test('reservation retries reject changed parameters', async () => {
  const original = call('retry-conflict', accounts.request);
  await store.reserveCall(original);
  for (const change of [{ endpoint: 'embeddings' }, { source: 'playground' }, { apiKeyId: 'different' }, { holdInput: 2n }, { holdOutput: 2n }, { inputBound: 2n }, { outputBound: 2n }] as Partial<MeteredCall>[]) {
    await assert.rejects(store.reserveCall({ ...original, ...change }), /Reservation id conflict/);
  }
  await store.releaseCall(original.id, original.accountId);
});

test('request-sized holds use the request estimate instead of the tier bounds', async () => {
  const reservation = await store.reserveCall(call('request-sized-hold', accounts.request, {
    holdInput: 3n,
    holdOutput: 2n,
    inputBound: 100n,
    outputBound: 200n,
  }));

  assert.equal(reservation.hold, 5_000_000n);
  assert.equal(await balance(accounts.request), initialCredits - 5_000_000n);
  const row = (await db.query(
    `SELECT input_bound, output_bound, hold_input, hold_output, hold_amount
       FROM billing_reservation WHERE id = $1`,
    ['request-sized-hold'],
  )).rows[0];
  assert.deepEqual(row, {
    input_bound: '100',
    output_bound: '200',
    hold_input: '3',
    hold_output: '2',
    hold_amount: '5000000',
  });

  await store.releaseCall('request-sized-hold', accounts.request, 'interrupted');
  assert.equal(await balance(accounts.request), initialCredits);
});

test('settlement records overage, permits a negative balance, and refuses the next reserve', async () => {
  await db.query('UPDATE customer_balance SET credits = 5000000 WHERE user_id = $1', [accounts.overage]);
  await db.query('UPDATE customer_tier_balance SET credits = 5000000 WHERE user_id = $1 AND tier = \'regular\'', [accounts.overage]);

  await store.reserveCall(call('overage-call', accounts.overage, { holdInput: 1n, holdOutput: 1n }));
  const settled = await store.settleUsage('overage-call', accounts.overage, { promptTokens: 1, completionTokens: 8 });
  assert.equal(settled.charge, 9_000_000n);
  assert.equal(settled.overage, 7_000_000n);
  assert.equal(await balance(accounts.overage), -4_000_000n);
  assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id = $1', [accounts.overage])).rows[0].credits, '-4000000');

  const row = (await db.query('SELECT status, charge, overage FROM billing_reservation WHERE id = $1', ['overage-call'])).rows[0];
  assert.deepEqual(row, { status: 'settled', charge: '9000000', overage: '7000000' });

  await assert.rejects(
    () => store.reserveCall(call('blocked-by-negative-balance', accounts.overage)),
    (error: unknown) => error instanceof BillingError && error.code === 'negative_balance',
  );
  assert.equal((await db.query('SELECT count(*)::int AS count FROM billing_reservation WHERE id = $1', ['blocked-by-negative-balance'])).rows[0].count, 0);
});

test('per-key caps serialize concurrent reserves and count held plus settled usage', async () => {
  const keyId = 'production-cap-key';
  await db.query('INSERT INTO api_key (id, user_id, digest) VALUES ($1, $2, $3)', [keyId, accounts.caps, 'production-cap-key-digest']);
  await db.query('INSERT INTO api_key_limit (key_id, tier, tokens, period) VALUES ($1, \'regular\', 2, \'lifetime\')', [keyId]);

  const attempts = await Promise.allSettled(
    Array.from({ length: 5 }, (_, index) => store.reserveCall(call(`cap-concurrent-${index}`, accounts.caps, {
      apiKeyId: keyId,
      holdOutput: 0n,
      outputBound: 0n,
    }))),
  );
  const successful = attempts.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof store.reserveCall>>> => result.status === 'fulfilled');
  const rejected = attempts.filter(result => result.status === 'rejected');
  assert.equal(successful.length, 2);
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every(result => result.reason instanceof BillingError && result.reason.code === 'key_limit_exceeded'));

  const first = successful[0].value.id;
  const second = successful[1].value.id;
  await store.settleUsage(first, accounts.caps, { promptTokens: 1, completionTokens: 0 });
  await assert.rejects(
    () => store.reserveCall(call('cap-after-settlement', accounts.caps, { apiKeyId: keyId })),
    (error: unknown) => error instanceof BillingError && error.code === 'key_limit_exceeded',
  );
  await store.releaseCall(second, accounts.caps);
  assert.equal(await balance(accounts.caps), initialCredits - 1_000_000n);
});

test('settlement and release persist production request statistics columns', async () => {
  await store.reserveCall(call('stats-settled', accounts.stats, {
    endpoint: 'responses',
    holdInput: 2n,
    holdOutput: 3n,
    inputBound: 40n,
    outputBound: 50n,
  }));
  await store.settleUsage(
    'stats-settled',
    accounts.stats,
    {
      promptTokens: 4,
      completionTokens: 6,
      cachedTokens: 2,
      reasoningTokens: 3,
      estimated: true,
      upstreamCostUsd: '0.0123456789',
      upstreamProvider: 'fixture-provider',
      upstreamRequestId: 'fixture-request-id',
    },
    {
      latencyMs: 321,
      ttftMs: 87,
      streamed: true,
      cancelled: false,
      finishReason: 'stop',
      nativeFinishReason: 'completed',
    },
  );

  const settled = (await db.query(
    `SELECT endpoint, hold_input, hold_output, cached_tokens, reasoning_tokens, usage_estimated,
            upstream_cost_usd, upstream_provider, upstream_request_id, latency_ms, ttft_ms,
            streamed, cancelled, finish_reason, native_finish_reason
       FROM billing_reservation WHERE id = $1`,
    ['stats-settled'],
  )).rows[0];
  assert.deepEqual(settled, {
    endpoint: 'responses',
    hold_input: '2',
    hold_output: '3',
    cached_tokens: '2',
    reasoning_tokens: '3',
    usage_estimated: true,
    upstream_cost_usd: '0.0123456789',
    upstream_provider: 'fixture-provider',
    upstream_request_id: 'fixture-request-id',
    latency_ms: 321,
    ttft_ms: 87,
    streamed: true,
    cancelled: false,
    finish_reason: 'stop',
    native_finish_reason: 'completed',
  });

  await store.reserveCall(call('stats-released', accounts.stats));
  await store.releaseCall('stats-released', accounts.stats, 'failed', {
    latencyMs: 12,
    ttftMs: 0,
    streamed: false,
    cancelled: true,
    nativeFinishReason: 'upstream_error',
    errorCode: 'upstream_timeout',
  });
  const released = (await db.query(
    `SELECT status, outcome, latency_ms, ttft_ms, streamed, cancelled, native_finish_reason, error_code
       FROM billing_reservation WHERE id = $1`,
    ['stats-released'],
  )).rows[0];
  assert.deepEqual(released, {
    status: 'released',
    outcome: 'failed',
    latency_ms: 12,
    ttft_ms: 0,
    streamed: false,
    cancelled: true,
    native_finish_reason: 'upstream_error',
    error_code: 'upstream_timeout',
  });
});

test('balance and ledger conserve credits across 50 seeded reserve, settle, and release operations', async () => {
  let settledCharges = 0n;
  let settledCount = 0;
  let releasedCount = 0;

  for (let index = 0; index < 50; index++) {
    const holdInput = BigInt((index % 4) + 1);
    const holdOutput = BigInt((index % 3) + 1);
    const id = `conservation-${index}`;
    await store.reserveCall(call(id, accounts.conservation, {
      holdInput,
      holdOutput,
      inputBound: holdInput + 100n,
      outputBound: holdOutput + 100n,
    }));

    if (index % 5 === 0) {
      await store.releaseCall(id, accounts.conservation, 'interrupted');
      releasedCount++;
      continue;
    }

    const promptTokens = Number(holdInput + BigInt(index % 2));
    const completionTokens = Number(holdOutput + BigInt(index % 3));
    const result = await store.settleUsage(id, accounts.conservation, { promptTokens, completionTokens });
    settledCharges += result.charge;
    settledCount++;
  }

  assert.equal(settledCount, 40);
  assert.equal(releasedCount, 10);
  const expectedFinal = conservationInitialCredits - settledCharges;
  assert.equal(await balance(accounts.conservation), expectedFinal);
  assert.equal((await db.query('SELECT credits FROM customer_balance WHERE user_id = $1', [accounts.conservation])).rows[0].credits, expectedFinal.toString());

  const ledger = (await db.query(
    `SELECT COALESCE(SUM(amount), 0)::text AS net,
            COALESCE(SUM(amount) FILTER (WHERE kind = 'charge'), 0)::text AS charges,
            count(*) FILTER (WHERE kind = 'charge')::int AS charge_count
       FROM billing_ledger WHERE user_id = $1`,
    [accounts.conservation],
  )).rows[0];
  assert.deepEqual(ledger, {
    net: expectedFinal.toString(),
    charges: (-settledCharges).toString(),
    charge_count: 40,
  });

  const statuses = (await db.query(
    `SELECT status, count(*)::int AS count
       FROM billing_reservation WHERE user_id = $1 GROUP BY status ORDER BY status`,
    [accounts.conservation],
  )).rows;
  assert.deepEqual(statuses, [
    { status: 'released', count: 10 },
    { status: 'settled', count: 40 },
  ]);
});
