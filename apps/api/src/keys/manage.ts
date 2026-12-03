import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { periodStart } from '../billing/store.js';

export type KeyLimit = { tier: 'regular' | 'premium' | 'unrestricted'; tokens: number; period: 'daily' | 'weekly' | 'monthly' | 'lifetime' };
export type KeyChanges = { name?: string; allowedModels?: string[] | null; limits?: KeyLimit[] };

// Billing stores charged tokens (including the model multiplier) in millionths.
function wholeTokens(micro: string): string {
  const value = BigInt(micro);
  const fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${value / 1_000_000n}${fraction ? `.${fraction}` : ''}`;
}

export function createKeyManager(db: Pool) {
  async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async function replaceLimits(client: PoolClient, id: string, limits: KeyLimit[]) {
    await client.query('DELETE FROM api_key_limit WHERE key_id = $1', [id]);
    for (const limit of limits) await client.query('INSERT INTO api_key_limit (key_id, tier, tokens, period) VALUES ($1, $2, $3, $4)', [id, limit.tier, limit.tokens, limit.period]);
  }
  return {
    async list(userId: string) {
      const keys = (await db.query('SELECT id, name, created_at, revoked_at, last_used_at, allowed_models FROM api_key WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200', [userId])).rows;
      const ids = keys.map(key => key.id);
      const limits = (await db.query('SELECT key_id, tier, tokens, period FROM api_key_limit WHERE key_id = ANY($1::text[]) ORDER BY tier', [ids])).rows;
      const now = new Date();
      const usage = (await db.query(`SELECT l.key_id, l.tier,
        COALESCE(SUM(CASE WHEN r.status = 'settled' THEN r.charge WHEN r.status = 'held' THEN r.hold_amount ELSE 0 END), 0)::text AS used
        FROM api_key_limit l LEFT JOIN billing_reservation r ON r.api_key_id = l.key_id AND r.tier = l.tier
          AND (CASE l.period WHEN 'daily' THEN $2::timestamptz WHEN 'weekly' THEN $3::timestamptz WHEN 'monthly' THEN $4::timestamptz ELSE NULL END IS NULL
            OR r.created_at >= CASE l.period WHEN 'daily' THEN $2::timestamptz WHEN 'weekly' THEN $3::timestamptz WHEN 'monthly' THEN $4::timestamptz ELSE NULL END)
        WHERE l.key_id = ANY($1::text[]) GROUP BY l.key_id, l.tier`,
      [ids, periodStart('daily', now), periodStart('weekly', now), periodStart('monthly', now)])).rows;
      const usageByLimit = new Map(usage.map(row => [`${row.key_id}:${row.tier}`, row.used]));
      for (const key of keys) {
        key.limits = limits.filter(l => l.key_id === key.id).map(limit => ({ tier: limit.tier, tokens: Number(limit.tokens), period: limit.period, used: wholeTokens(usageByLimit.get(`${key.id}:${limit.tier}`) ?? '0') }));
      }
      return keys;
    },
    async create(userId: string, changes: KeyChanges) {
      const key = `kips_${randomBytes(32).toString('base64url')}`;
      const id = randomUUID();
      await transaction(async client => {
        await client.query('INSERT INTO api_key (id, user_id, digest, name, allowed_models) VALUES ($1, $2, $3, $4, $5::jsonb)', [id, userId, createHash('sha256').update(key).digest('hex'), changes.name ?? null, changes.allowedModels == null ? null : JSON.stringify(changes.allowedModels)]);
        await replaceLimits(client, id, changes.limits ?? []);
      });
      return { id, key };
    },
    async update(userId: string, id: string, changes: KeyChanges) {
      return transaction(async client => {
        const result = await client.query('SELECT id FROM api_key WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL FOR UPDATE', [id, userId]);
        if (!result.rowCount) return false;
        if (changes.name !== undefined) await client.query('UPDATE api_key SET name = $1 WHERE id = $2', [changes.name, id]);
        if (changes.allowedModels !== undefined) await client.query('UPDATE api_key SET allowed_models = $1::jsonb WHERE id = $2', [changes.allowedModels === null ? null : JSON.stringify(changes.allowedModels), id]);
        if (changes.limits !== undefined) await replaceLimits(client, id, changes.limits);
        return true;
      });
    },
  };
}
