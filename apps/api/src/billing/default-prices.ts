import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { parseUnits } from './fixed.js';

export type DefaultPrice = { model: string; multiplier: bigint };

export function defaultPricesPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  return resolve(root, env.KIPS_DEFAULT_PRICES_FILE || 'config/default-prices.json');
}

export async function loadDefaultPrices(path: string | URL): Promise<DefaultPrice[]> {
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Default prices ${path}: ${String(error)}`);
  }
  const fail = (entry: string): never => { throw new Error(`Default prices ${path}: invalid ${entry}`); };
  let data: unknown;
  try { data = JSON.parse(text); } catch { return fail('JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('root');
  const entries: DefaultPrice[] = [];
  const seen = new Set<string>();
  for (const [tier, value] of Object.entries(data)) {
    if (tier === '_comment') { if (typeof value !== 'string') fail(tier); continue; }
    if (!['regular', 'premium', 'unrestricted'].includes(tier)) fail(tier);
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(tier);
    for (const [model, multiplier] of Object.entries(value)) {
      if (!model.trim() || model.length > 300 || seen.has(model)) fail(`${tier}.${model}`);
      if (typeof multiplier !== 'string' || multiplier !== multiplier.trim()) fail(`${tier}.${model}`);
      let units: bigint;
      try { units = parseUnits(multiplier as string); } catch { return fail(`${tier}.${model}`); }
      seen.add(model);
      entries.push({ model, multiplier: units });
    }
  }
  return entries;
}

export async function applyDefaultPrices(database: Pool, ownerId: string, entries: DefaultPrice[]): Promise<{ added: string[]; skipped: number }> {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('kips-default-prices',0))");
    const added: string[] = [];
    for (const entry of entries) {
      const result = await client.query('INSERT INTO billing_price(model,multiplier,owner_id) SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM billing_price WHERE model=$1)', [entry.model, entry.multiplier.toString(), ownerId]);
      if (result.rowCount) added.push(entry.model);
    }
    await client.query('COMMIT');
    return { added, skipped: entries.length - added.length };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
