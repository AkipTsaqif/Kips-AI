import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MAX_UNITS, tokenCharge } from './fixed.js';

type Reservation = { id: string; accountId: string; model: string; inputBound: bigint; outputBound: bigint; tier?: 'regular' | 'premium' | 'unrestricted'; source?: 'api' | 'playground' };

export function createBillingStore(db: Pool, generation?: () => string | undefined) {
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
        await client.query('UPDATE customer_tier_balance SET credits = credits - $1 WHERE user_id = $2 AND tier = $3', [hold.toString(), request.accountId, tier]);
        if (tier === 'regular') await client.query('UPDATE customer_balance SET credits = credits - $1 WHERE user_id = $2', [hold.toString(), request.accountId]);
        const values = [request.id, request.accountId, request.model, price.rows[0].version, multiplier.toString(), request.inputBound.toString(), request.outputBound.toString(), hold.toString(), tier];
        // `source` (migration 012) is written only for playground calls, so API calls work on older schemas too.
        if (request.source === 'playground') await client.query('INSERT INTO billing_reservation (id, user_id, model, price_version, multiplier, input_bound, output_bound, hold_amount, tier, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [...values, 'playground']);
        else await client.query('INSERT INTO billing_reservation (id, user_id, model, price_version, multiplier, input_bound, output_bound, hold_amount, tier) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', values);
        return { id: request.id, multiplier, hold };
      });
    },
    async settle(id: string, accountId: string, input: bigint, output: bigint, signal?: AbortSignal) {
      return transaction(async client => {
        const tierResult = await client.query('SELECT tier FROM billing_reservation WHERE id = $1 AND user_id = $2', [id, accountId]);
        if (!tierResult.rowCount) throw new Error('Reservation not found');
        const tier = tierResult.rows[0].tier as string;
        await lockAccount(client, accountId, tier);
        const result = await client.query('SELECT * FROM billing_reservation WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, accountId]);
        if (!result.rowCount) throw new Error('Reservation not found');
        const row = result.rows[0];
        if (row.status === 'settled') {
          if (BigInt(row.input_tokens) !== input || BigInt(row.output_tokens) !== output) throw new Error('Settlement conflict');
          return { charge: BigInt(row.charge) };
        }
        if (row.status !== 'held') throw new Error('Reservation released');
        if (input > BigInt(row.input_bound) || output > BigInt(row.output_bound)) throw new Error('Usage exceeds bound');
        const charge = tokenCharge(input, output, BigInt(row.multiplier));
        const hold = BigInt(row.hold_amount);
        if (charge > hold) throw new Error('Charge exceeds hold');
        await client.query(`UPDATE billing_reservation SET outcome = 'completed', status = $1, input_tokens = $2, output_tokens = $3, charge = $4 WHERE id = $5`, ['settled', input.toString(), output.toString(), charge.toString(), id]);
        await client.query('UPDATE customer_tier_balance SET credits = credits + $1 WHERE user_id = $2 AND tier = $3', [(hold - charge).toString(), accountId, tier]);
        if (tier === 'regular') await client.query('UPDATE customer_balance SET credits = credits + $1 WHERE user_id = $2', [(hold - charge).toString(), accountId]);
        await client.query("INSERT INTO billing_ledger (id, user_id, reservation_id, amount, kind, tier) VALUES ($1,$2,$3,$4,'charge',$5)", [randomUUID(), accountId, id, (-charge).toString(), tier]);
        return { charge };
      }, signal);
    },
    async release(id: string, accountId: string, outcome: 'interrupted' | 'failed' | 'recovered' = 'interrupted') {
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
        await client.query("UPDATE billing_reservation SET status = 'released', outcome = $2 WHERE id = $1", [id, outcome]);
        await client.query('UPDATE customer_tier_balance SET credits = credits + $1 WHERE user_id = $2 AND tier = $3', [row.hold_amount, accountId, tier]);
        if (tier === 'regular') await client.query('UPDATE customer_balance SET credits = credits + $1 WHERE user_id = $2', [row.hold_amount, accountId]);
      });
    },
  };
}
