import type { Pool } from 'pg';
import type { Tier } from './upstream.js';

// Only upstream_error, timeout, missing_usage and upstream_auth_error count.
// In particular, client cancellation, request validation and insufficient balance do not.
export const UPSTREAM_FAILURE_CODES = new Set(['upstream_error', 'timeout', 'missing_usage', 'upstream_auth_error']);

export function createModelHealth(database: Pool, options: {
  failureThreshold?: number;
  onDegraded?: (model: string, tier: Tier, failures: number, error: string) => Promise<unknown>;
} = {}) {
  const threshold = options.failureThreshold ?? 5;
  if (!Number.isSafeInteger(threshold) || threshold < 1) throw new Error('Invalid failure threshold');
  return {
    async recordSuccess(model: string, tier: Tier) {
      await database.query(`INSERT INTO model_health (model, tier, last_success_at)
        VALUES ($1, $2, clock_timestamp()) ON CONFLICT (model) DO UPDATE SET
        tier = EXCLUDED.tier, consecutive_failures = 0, last_error = NULL,
        degraded_since = NULL, last_success_at = clock_timestamp(), updated_at = clock_timestamp()`, [model, tier]);
    },
    async recordFailure(model: string, tier: Tier, errorCode: string) {
      if (!UPSTREAM_FAILURE_CODES.has(errorCode)) return;
      const result = await database.query<{ consecutive_failures: number; newly_degraded: boolean }>(
        `INSERT INTO model_health (model, tier, consecutive_failures, last_error, last_failure_at, degraded_since)
         VALUES ($1, $2, 1, $3, clock_timestamp(), CASE WHEN $4::integer = 1 THEN clock_timestamp() END)
         ON CONFLICT (model) DO UPDATE SET tier = EXCLUDED.tier,
           consecutive_failures = model_health.consecutive_failures + 1,
           last_error = EXCLUDED.last_error, last_failure_at = clock_timestamp(), updated_at = clock_timestamp(),
           degraded_since = CASE WHEN model_health.degraded_since IS NULL AND model_health.consecutive_failures + 1 >= $4
             THEN clock_timestamp() ELSE model_health.degraded_since END
         RETURNING consecutive_failures, consecutive_failures = $4 AS newly_degraded`, [model, tier, errorCode, threshold]);
      const row = result.rows[0];
      if (row.newly_degraded && options.onDegraded) await options.onDegraded(model, tier, row.consecutive_failures, errorCode);
    },
    async get(model: string) { return (await database.query('SELECT * FROM model_health WHERE model = $1', [model])).rows[0] ?? null; },
    async list() { return (await database.query('SELECT * FROM model_health ORDER BY model')).rows; },
    async clear(model: string) { await database.query('DELETE FROM model_health WHERE model = $1', [model]); },
  };
}
