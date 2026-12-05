import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MAX_UNITS, tokenCharge } from './fixed.js';
import type { MeteredCall, RequestStats, UsageReport } from '../gateway/contracts.js';

type Tier = 'regular' | 'premium' | 'unrestricted';
/** Legacy reservation shape: holds the full tier bounds. Kept for existing callers and tests. */
type Reservation = { id: string; accountId: string; model: string; inputBound: bigint; outputBound: bigint; tier?: Tier; source?: 'api' | 'playground' };

export class BillingError extends Error {
  constructor(message: string, readonly code: 'insufficient_balance' | 'negative_balance' | 'key_limit_exceeded' | 'price_not_found' | 'charge_overflow', readonly metadata?: Record<string, unknown>) {
    super(message);
    this.name = 'BillingError';
  }
}

/** Start of the current cap window for a per-key limit period (UTC). */
export function periodStart(period: 'daily' | 'weekly' | 'monthly' | 'lifetime', now = new Date()): Date | null {
  if (period === 'lifetime') return null;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === 'weekly') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  if (period === 'monthly') start.setUTCDate(1);
  return start;
}

export function createBillingStore(db: Pool, generation?: () => string | undefined) {
  let hasProductionSchema: Promise<boolean> | undefined;
  /** Migration 013 adds stats/key columns; older schemas (tests, rehearsal) keep working without them. */
  function productionSchema() {
    hasProductionSchema ??= db.query("SELECT to_regclass('public.model_health') IS NOT NULL AS ok").then(r => Boolean(r.rows[0].ok), () => false);
    return hasProductionSchema;
  }

  function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw new Error('Operation aborted');
  }

  async function transaction<T>(fn: (client: PoolClient) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      throwIfAborted(signal);
      if (generation) {
        const expected = generation();
        if (!expected) throw new Error('Gateway unavailable');
        const fence = await client.query('SELECT generation FROM gateway_fence WHERE singleton = true FOR SHARE');
        if (fence.rows[0]?.generation !== expected) throw new Error('Gateway ownership lost');
      }
      const result = await fn(client);
      // A disconnect can arrive while fn is queued behind an account lock. Do
      // not let that transaction commit after the abort has been observed.
      throwIfAborted(signal);
      if (generation && !generation()) throw new Error('Gateway ownership lost');
      throwIfAborted(signal);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async function lockAccount(client: PoolClient, accountId: string, tier: string) {
    if (tier === 'regular') await client.query('SELECT credits FROM customer_balance WHERE user_id = $1 FOR UPDATE', [accountId]);
    const result = await client.query('SELECT credits FROM customer_tier_balance WHERE user_id = $1 AND tier = $2 FOR UPDATE', [accountId, tier]);
    if (!result.rowCount) throw new Error('Account not found');
    return BigInt(result.rows[0].credits);
  }
  async function adjustBalance(client: PoolClient, accountId: string, tier: string, delta: bigint) {
    await client.query('UPDATE customer_tier_balance SET credits = credits + $1 WHERE user_id = $2 AND tier = $3', [delta.toString(), accountId, tier]);
    if (tier === 'regular') await client.query('UPDATE customer_balance SET credits = credits + $1 WHERE user_id = $2', [delta.toString(), accountId]);
  }

  /** Tokens charged plus held on a key in a tier since the cap window started. */
  async function keyUsage(client: PoolClient, keyId: string, tier: string, since: Date | null) {
    const result = await client.query(
      `SELECT COALESCE(SUM(CASE WHEN status = 'settled' THEN charge WHEN status = 'held' THEN hold_amount ELSE 0 END), 0)::text AS used
         FROM billing_reservation WHERE api_key_id = $1 AND tier = $2 AND ($3::timestamptz IS NULL OR created_at >= $3)`,
      [keyId, tier, since],
    );
    return BigInt(result.rows[0].used);
  }

  async function reserveCall(call: MeteredCall) {
    if (call.holdInput < 0n || call.holdOutput < 0n) throw new Error('Invalid hold');
    return transaction(async client => {
      const available = await lockAccount(client, call.accountId, call.tier);
      const existing = await client.query('SELECT * FROM billing_reservation WHERE id = $1', [call.id]);
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (row.user_id !== call.accountId || row.tier !== call.tier || row.model !== call.model || row.endpoint !== call.endpoint || row.source !== call.source || row.api_key_id !== (call.apiKeyId ?? null) || BigInt(row.hold_input) !== call.holdInput || BigInt(row.hold_output) !== call.holdOutput || BigInt(row.input_bound) !== call.inputBound || BigInt(row.output_bound) !== call.outputBound) throw new Error('Reservation id conflict');
        if (row.status !== 'held') throw new Error('Reservation already terminal');
        return { id: row.id as string, multiplier: BigInt(row.multiplier), hold: BigInt(row.hold_amount) };
      }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [call.model]);
      const price = await client.query('SELECT version, multiplier FROM billing_price WHERE model = $1 ORDER BY version DESC LIMIT 1', [call.model]);
      if (!price.rowCount) throw new BillingError('Model has no price', 'price_not_found');
      const multiplier = BigInt(price.rows[0].multiplier);
      let hold: bigint;
      try { hold = tokenCharge(call.holdInput, call.holdOutput, multiplier); }
      catch { throw new BillingError('Model price is not representable', 'charge_overflow'); }
      // A negative tier (usage above an earlier hold) blocks new calls until a top-up.
      if (available < 0n || (available === 0n && hold !== 0n)) throw new BillingError('Insufficient balance', available < 0n ? 'negative_balance' : 'insufficient_balance', { tier: call.tier, balance: available.toString() });
      if (hold > available) throw new BillingError('Insufficient balance', 'insufficient_balance', { tier: call.tier, required: hold.toString(), balance: available.toString() });
      if (call.apiKeyId) {
        // Serialize cap checks per key so concurrent calls cannot both pass.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [call.apiKeyId]);
        const limit = (await client.query('SELECT tokens, period FROM api_key_limit WHERE key_id = $1 AND tier = $2', [call.apiKeyId, call.tier])).rows[0];
        if (limit) {
          const used = await keyUsage(client, call.apiKeyId, call.tier, periodStart(limit.period));
          const cap = BigInt(limit.tokens) * 1_000_000n;
          if (used + hold > cap) throw new BillingError('API key token limit reached', 'key_limit_exceeded', { tier: call.tier, period: limit.period, limit: limit.tokens, used: (used / 1_000_000n).toString() });
        }
      }
      await adjustBalance(client, call.accountId, call.tier, -hold);
      await client.query(
        `INSERT INTO billing_reservation (id, user_id, model, price_version, multiplier, input_bound, output_bound, hold_amount, tier, source, endpoint, api_key_id, hold_input, hold_output)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [call.id, call.accountId, call.model, price.rows[0].version, multiplier.toString(), call.inputBound.toString(), call.outputBound.toString(), hold.toString(), call.tier, call.source, call.endpoint, call.apiKeyId ?? null, call.holdInput.toString(), call.holdOutput.toString()],
      );
      if (call.apiKeyId) await client.query('UPDATE api_key SET last_used_at = clock_timestamp() WHERE id = $1', [call.apiKeyId]);
      return { id: call.id, multiplier, hold };
    });
  }

  /**
   * Charges the full real usage: (prompt + completion) x multiplier. The charge may exceed
   * the hold; the difference (overage) is taken from the tier balance, which may go negative.
   */
  async function settleInternal(id: string, accountId: string, input: bigint, output: bigint, usage: Partial<UsageReport>, stats: RequestStats = {}, signal?: AbortSignal, legacyBounds = false) {
    if (input < 0n || output < 0n) throw new Error('Invalid usage');
    const production = await productionSchema();
    return transaction(async client => {
      const tierResult = await client.query('SELECT tier FROM billing_reservation WHERE id = $1 AND user_id = $2', [id, accountId]);
      if (!tierResult.rowCount) throw new Error('Reservation not found');
      const tier = tierResult.rows[0].tier as string;
      const balance = await lockAccount(client, accountId, tier);
      const result = await client.query('SELECT * FROM billing_reservation WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, accountId]);
      if (!result.rowCount) throw new Error('Reservation not found');
      const row = result.rows[0];
      if (row.status === 'settled') {
        if (BigInt(row.input_tokens) !== input || BigInt(row.output_tokens) !== output) throw new Error('Settlement conflict');
        return { charge: BigInt(row.charge), overage: BigInt(row.overage ?? 0), balance, tier, newlySettled: false };
      }
      if (row.status !== 'held') throw new Error('Reservation released');
      if (legacyBounds && (input > BigInt(row.input_bound) || output > BigInt(row.output_bound))) throw new Error('Usage exceeds bound');
      const charge = tokenCharge(input, output, BigInt(row.multiplier));
      const hold = BigInt(row.hold_amount);
      if (legacyBounds && charge > hold) throw new Error('Charge exceeds hold');
      const overage = charge > hold ? charge - hold : 0n;
      if (production) {
        await client.query(
          `UPDATE billing_reservation SET outcome = 'completed', status = 'settled', input_tokens = $2, output_tokens = $3, charge = $4, overage = $5,
             cached_tokens = $6, reasoning_tokens = $7, usage_estimated = $8, upstream_cost_usd = $9, upstream_provider = $10, upstream_request_id = $11,
             latency_ms = $12, ttft_ms = $13, streamed = $14, cancelled = $15, finish_reason = $16, native_finish_reason = $17
           WHERE id = $1`,
          [id, input.toString(), output.toString(), charge.toString(), overage.toString(), usage.cachedTokens ?? null, usage.reasoningTokens ?? null, usage.estimated === true,
            usage.upstreamCostUsd ?? null, usage.upstreamProvider?.slice(0, 120) ?? null, usage.upstreamRequestId?.slice(0, 200) ?? null,
            stats.latencyMs ?? null, stats.ttftMs ?? null, stats.streamed === true, stats.cancelled === true, stats.finishReason?.slice(0, 60) ?? null, stats.nativeFinishReason?.slice(0, 60) ?? null],
        );
      } else {
        await client.query(`UPDATE billing_reservation SET outcome = 'completed', status = 'settled', input_tokens = $2, output_tokens = $3, charge = $4 WHERE id = $1`, [id, input.toString(), output.toString(), charge.toString()]);
      }
      await adjustBalance(client, accountId, tier, hold - charge);
      await client.query("INSERT INTO billing_ledger (id, user_id, reservation_id, amount, kind, tier) VALUES ($1,$2,$3,$4,'charge',$5)", [randomUUID(), accountId, id, (-charge).toString(), tier]);
      return { charge, overage, balance: balance + hold - charge, tier, newlySettled: true };
    }, signal);
  }

  async function settleUsage(id: string, accountId: string, usage: UsageReport, stats: RequestStats = {}, signal?: AbortSignal) {
    if (!Number.isSafeInteger(usage.promptTokens) || !Number.isSafeInteger(usage.completionTokens)) throw new Error('Invalid usage');
    return settleInternal(id, accountId, BigInt(usage.promptTokens), BigInt(usage.completionTokens), usage, stats, signal);
  }

  async function releaseCall(id: string, accountId: string, outcome: 'interrupted' | 'failed' | 'recovered' = 'interrupted', stats: RequestStats = {}) {
    const production = await productionSchema();
    return transaction(async client => {
      const tierResult = await client.query('SELECT tier FROM billing_reservation WHERE id = $1 AND user_id = $2', [id, accountId]);
      if (!tierResult.rowCount) throw new Error('Reservation not found');
      const tier = tierResult.rows[0].tier as string;
      await lockAccount(client, accountId, tier);
      const result = await client.query('SELECT status, hold_amount FROM billing_reservation WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, accountId]);
      if (!result.rowCount) throw new Error('Reservation not found');
      const row = result.rows[0];
      if (row.status === 'released') return;
      if (row.status !== 'held') throw new Error('Reservation settled');
      if (production) {
        await client.query(
          `UPDATE billing_reservation SET status = 'released', outcome = $2, latency_ms = $3, ttft_ms = $4, streamed = $5, cancelled = $6, finish_reason = $7, native_finish_reason = $8, error_code = $9 WHERE id = $1`,
          [id, outcome, stats.latencyMs ?? null, stats.ttftMs ?? null, stats.streamed === true, stats.cancelled === true || outcome === 'interrupted', stats.finishReason?.slice(0, 60) ?? null, stats.nativeFinishReason?.slice(0, 60) ?? null, stats.errorCode?.slice(0, 80) ?? null],
        );
      } else {
        await client.query("UPDATE billing_reservation SET status = 'released', outcome = $2 WHERE id = $1", [id, outcome]);
      }
      await adjustBalance(client, accountId, tier, BigInt(row.hold_amount));
    });
  }

  return {
    async setPrice(model: string, multiplier: bigint, ownerId: string) {
      if (!model || multiplier < 0n || multiplier > MAX_UNITS) throw new Error('Invalid price');
      return transaction(async client => {
        // Serialize price inserts and admission for the same model.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [model]);
        const result = await client.query('INSERT INTO billing_price (model, multiplier, owner_id) VALUES ($1, $2, $3) RETURNING version, effective_at', [model, multiplier.toString(), ownerId]);
        return { version: BigInt(result.rows[0].version), effectiveAt: result.rows[0].effective_at as Date };
      });
    },
    reserveCall,
    settleUsage,
    releaseCall,
    /** Legacy API: holds the full bounds and keeps the old usage<=bound, charge<=hold rules. */
    async reserve(request: Reservation) {
      return transaction(async client => {
        const tier = request.tier ?? 'regular';
        const available = await lockAccount(client, request.accountId, tier);
        const existing = await client.query('SELECT * FROM billing_reservation WHERE id = $1', [request.id]);
        if (existing.rowCount) {
          const row = existing.rows[0];
          if (row.user_id !== request.accountId || row.tier !== tier || row.model !== request.model || BigInt(row.input_bound) !== request.inputBound || BigInt(row.output_bound) !== request.outputBound) throw new Error('Reservation id conflict');
          if (row.status !== 'held') throw new Error('Reservation already terminal');
          return { id: row.id as string, multiplier: BigInt(row.multiplier), hold: BigInt(row.hold_amount) };
        }
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [request.model]);
        const price = await client.query('SELECT version, multiplier FROM billing_price WHERE model = $1 ORDER BY version DESC LIMIT 1', [request.model]);
        if (!price.rowCount) throw new Error('Price not found');
        const multiplier = BigInt(price.rows[0].multiplier);
        const hold = tokenCharge(request.inputBound, request.outputBound, multiplier);
        if (hold > available) throw new Error('Insufficient balance');
        await adjustBalance(client, request.accountId, tier, -hold);
        const values = [request.id, request.accountId, request.model, price.rows[0].version, multiplier.toString(), request.inputBound.toString(), request.outputBound.toString(), hold.toString(), tier];
        // `source` (migration 012) is written only for playground calls, so API calls work on older schemas too.
        if (request.source === 'playground') await client.query('INSERT INTO billing_reservation (id, user_id, model, price_version, multiplier, input_bound, output_bound, hold_amount, tier, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [...values, 'playground']);
        else await client.query('INSERT INTO billing_reservation (id, user_id, model, price_version, multiplier, input_bound, output_bound, hold_amount, tier) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', values);
        return { id: request.id, multiplier, hold };
      });
    },
    async settle(id: string, accountId: string, input: bigint, output: bigint, signal?: AbortSignal) {
      const result = await settleInternal(id, accountId, input, output, {}, {}, signal, true);
      return { charge: result.charge };
    },
    async release(id: string, accountId: string, outcome: 'interrupted' | 'failed' | 'recovered' = 'interrupted') {
      return releaseCall(id, accountId, outcome);
    },
  };
}
