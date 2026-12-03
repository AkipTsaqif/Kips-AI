import type { Pool } from 'pg';

export type ModelOverhead = { inputOverheadTokens: number; streamInputOverheadTokens: number };
const zero: ModelOverhead = { inputOverheadTokens: 0, streamInputOverheadTokens: 0 };

export function createOverheadStore(database: Pool) {
  const cache = new Map<string, { expires: number; value: ModelOverhead }>();
  return {
    invalidate(model: string) { cache.delete(model); },
    async get(model: string): Promise<ModelOverhead> {
      const entry = cache.get(model);
      if (entry && entry.expires > Date.now()) return entry.value;
      const result = await database.query('SELECT input_overhead_tokens, stream_input_overhead_tokens FROM model_overhead WHERE model=$1', [model]);
      const row = result.rows[0];
      const value = row ? { inputOverheadTokens: row.input_overhead_tokens as number, streamInputOverheadTokens: row.stream_input_overhead_tokens as number } : zero;
      cache.set(model, { expires: Date.now() + 30_000, value });
      return value;
    },
  };
}
