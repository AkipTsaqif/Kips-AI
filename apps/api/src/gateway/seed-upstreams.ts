import { TIERS, UpstreamError, type Tier, type UpstreamStore } from './upstream.js';

export function parseKeysFile(text: string): Partial<Record<Tier, string>> {
  const keys: Partial<Record<Tier, string>> = {};
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(regular|premium|unrestricted)\s*:\s*(\S+)\s*$/.exec(line);
    if (!match) throw new Error(`Invalid keys file line ${index + 1}`);
    keys[match[1] as Tier] = match[2];
  }
  return keys;
}

export type SeedResult = { tier: Tier; result: 'seeded' | 'skipped' | 'failed'; models?: number; code?: string };
export async function seedUpstreams(store: UpstreamStore, ownerId: string, options: { baseURL: string; keys: Partial<Record<Tier, string>> }): Promise<SeedResult[]> {
  const results: SeedResult[] = [];
  for (const tier of TIERS) {
    const apiKey = options.keys[tier];
    if (!apiKey) continue;
    try {
      if (await store.status(tier)) { results.push({ tier, result: 'skipped' }); continue; }
      const saved = await store.save(tier, ownerId, { baseURL: options.baseURL, apiKey, allowInsecureHttp: false, inputBound: 16000, outputBound: 4000 }, { onlyIfMissing: true });
      results.push(saved ? { tier, result: 'seeded', models: saved.models.length } : { tier, result: 'skipped' });
    } catch (error) {
      results.push({ tier, result: 'failed', code: error instanceof UpstreamError ? error.code : 'internal_error' });
    }
  }
  return results;
}
