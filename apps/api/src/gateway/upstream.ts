import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { createOmniRouteAdapter, normalizeBaseURL, type OmniRouteAdapter } from './omniroute.js';
import { createUpstreamClient } from './upstream-client.js';

export const TIERS = ['regular', 'premium', 'unrestricted'] as const;
export type Tier = typeof TIERS[number];

export type UpstreamSettings = { baseURL: string; allowInsecureHttp: boolean; inputBound: number; outputBound: number };
export type UpstreamStatus = UpstreamSettings & {
  tier: Tier;
  apiKeyLast4: string;
  models: string[];
  modelsRefreshedAt: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
};

const MAX_MODELS = 2000;
const MAX_MODEL_ID = 300;
const MODELS_TIMEOUT_MS = 15_000;

// AES-256-GCM. The key is derived from a dedicated server secret so a database
// dump alone does not reveal the OmniRoute key.
function cipherKey(secret: string) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Upstream secret must be at least 32 characters');
  return createHash('sha256').update('kips-upstream-key:v1\0').update(secret).digest();
}

export function sealApiKey(secret: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(secret), iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function openApiKey(secret: string, sealed: string): string {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || body === undefined) throw new Error('Unsupported sealed key');
  const decipher = createDecipheriv('aes-256-gcm', cipherKey(secret), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}

export class UpstreamError extends Error {
  constructor(readonly code: 'not_configured' | 'invalid_settings' | 'unreachable' | 'rejected' | 'invalid_response', message: string, readonly status?: number) {
    super(message);
    this.name = 'UpstreamError';
  }
}

function modelsURL(baseURL: string, allowInsecureHttp: boolean) {
  const url = new URL(normalizeBaseURL(baseURL, allowInsecureHttp));
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/models`;
  return url.toString();
}

/** Calls the upstream's OpenAI-compatible GET /v1/models with the tier key. */
export async function fetchUpstreamModels(settings: UpstreamSettings, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  let url: string;
  try { url = modelsURL(settings.baseURL, settings.allowInsecureHttp); }
  catch (error) { throw new UpstreamError('invalid_settings', error instanceof Error ? error.message : 'Invalid base URL'); }
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
  } catch {
    throw new UpstreamError('unreachable', 'Could not reach OmniRoute. Check the base URL and that the server is running.');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* never surface upstream content */ }
    if (response.status === 401 || response.status === 403) throw new UpstreamError('rejected', `OmniRoute rejected the API key (HTTP ${response.status}).`, response.status);
    throw new UpstreamError('rejected', `OmniRoute returned HTTP ${response.status} for /v1/models.`, response.status);
  }
  let body: unknown;
  try { body = await response.json(); }
  catch { throw new UpstreamError('invalid_response', 'OmniRoute /v1/models did not return JSON. Is the base URL the OmniRoute API (…/v1)?'); }
  const data = body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data) ? (body as { data: unknown[] }).data : null;
  if (!data) throw new UpstreamError('invalid_response', 'OmniRoute /v1/models response has no data list.');
  const ids = new Set<string>();
  for (const item of data) {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id === 'string' && id.length > 0 && id.length <= MAX_MODEL_ID && !/[\u0000-\u001f]/.test(id)) ids.add(id);
    if (ids.size >= MAX_MODELS) break;
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}

type Row = {
  tier: Tier; base_url: string; api_key_ciphertext: string; api_key_last4: string; allow_insecure_http: boolean;
  input_bound: number; output_bound: number; models: string[]; models_refreshed_at: Date | null;
  last_error: string | null; last_checked_at: Date | null; updated_at: Date;
  default_output_hold?: number; timeout_first_token_ms?: number; timeout_idle_ms?: number; timeout_total_ms?: number; trusted_private_http?: boolean;
};

const iso = (value: Date | null) => value ? value.toISOString() : null;
function present(row: Row): UpstreamStatus {
  return {
    tier: row.tier, baseURL: row.base_url, apiKeyLast4: row.api_key_last4, allowInsecureHttp: row.allow_insecure_http,
    inputBound: row.input_bound, outputBound: row.output_bound, models: row.models, modelsRefreshedAt: iso(row.models_refreshed_at),
    lastError: row.last_error, lastCheckedAt: iso(row.last_checked_at), updatedAt: row.updated_at.toISOString(),
  };
}

export type UpstreamStore = ReturnType<typeof createUpstreamStore>;

export function createUpstreamStore(database: Pool, secret: string, fetchImpl: typeof fetch = fetch) {
  cipherKey(secret);
  // One adapter per tier, rebuilt whenever the row changes.
  const adapters = new Map<Tier, { stamp: string; adapter: OmniRouteAdapter }>();

  async function row(tier: Tier): Promise<Row | undefined> {
    return (await database.query<Row>('SELECT * FROM upstream_tier WHERE tier = $1', [tier])).rows[0];
  }

  async function recordCheck(tier: Tier, result: { models: string[] } | { error: string }) {
    if ('models' in result) {
      await database.query("UPDATE upstream_tier SET models = $2::jsonb, models_refreshed_at = clock_timestamp(), last_error = NULL, last_checked_at = clock_timestamp() WHERE tier = $1", [tier, JSON.stringify(result.models)]);
    } else {
      await database.query('UPDATE upstream_tier SET last_error = $2, last_checked_at = clock_timestamp() WHERE tier = $1', [tier, result.error.slice(0, 500)]);
    }
  }

  return {
    async status(tier: Tier) {
      const current = await row(tier);
      return current ? present(current) : null;
    },

    /**
     * Saves settings and, when given, a new key. The models are fetched with the
     * candidate key first; nothing is stored unless OmniRoute accepts it, so a
     * typo cannot silently replace a working key.
     */
    async save(tier: Tier, ownerId: string, input: UpstreamSettings & { apiKey?: string }) {
      const existing = await row(tier);
      const apiKey = input.apiKey ?? (existing ? openApiKey(secret, existing.api_key_ciphertext) : undefined);
      if (!apiKey) throw new UpstreamError('invalid_settings', 'Enter the OmniRoute API key.');
      const settings: UpstreamSettings = { baseURL: input.baseURL, allowInsecureHttp: input.allowInsecureHttp, inputBound: input.inputBound, outputBound: input.outputBound };
      try { createOmniRouteAdapter({ baseURL: settings.baseURL, apiKey, model: 'validation-only', inputBound: settings.inputBound, outputBound: settings.outputBound }, { allowInsecureHttp: settings.allowInsecureHttp }); }
      catch (error) { throw new UpstreamError('invalid_settings', error instanceof Error ? error.message : 'Invalid settings'); }
      const models = await fetchUpstreamModels(settings, apiKey, fetchImpl);
      const sealed = input.apiKey ? sealApiKey(secret, input.apiKey) : existing!.api_key_ciphertext;
      const last4 = input.apiKey ? input.apiKey.slice(-4) : existing!.api_key_last4;
      await database.query(
        `INSERT INTO upstream_tier (tier, base_url, api_key_ciphertext, api_key_last4, allow_insecure_http, input_bound, output_bound, models, models_refreshed_at, last_error, last_checked_at, owner_id, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,clock_timestamp(),NULL,clock_timestamp(),$9,clock_timestamp())
         ON CONFLICT (tier) DO UPDATE SET base_url = EXCLUDED.base_url, api_key_ciphertext = EXCLUDED.api_key_ciphertext, api_key_last4 = EXCLUDED.api_key_last4,
           allow_insecure_http = EXCLUDED.allow_insecure_http, input_bound = EXCLUDED.input_bound, output_bound = EXCLUDED.output_bound, models = EXCLUDED.models,
           models_refreshed_at = EXCLUDED.models_refreshed_at, last_error = NULL, last_checked_at = EXCLUDED.last_checked_at, owner_id = EXCLUDED.owner_id, updated_at = EXCLUDED.updated_at`,
        [tier, settings.baseURL, sealed, last4, settings.allowInsecureHttp, settings.inputBound, settings.outputBound, JSON.stringify(models), ownerId],
      );
      adapters.delete(tier);
      return present((await row(tier))!);
    },

    /** Re-reads GET /v1/models with the stored key. Keeps the old list on failure. */
    async refresh(tier: Tier) {
      const current = await row(tier);
      if (!current) throw new UpstreamError('not_configured', 'This tier has no OmniRoute connection yet.');
      const settings = { baseURL: current.base_url, allowInsecureHttp: current.allow_insecure_http, inputBound: current.input_bound, outputBound: current.output_bound };
      try {
        const models = await fetchUpstreamModels(settings, openApiKey(secret, current.api_key_ciphertext), fetchImpl);
        await recordCheck(tier, { models });
      } catch (error) {
        await recordCheck(tier, { error: error instanceof Error ? error.message : 'Model refresh failed' });
        throw error;
      }
      return present((await row(tier))!);
    },

    async remove(tier: Tier) {
      await database.query('DELETE FROM upstream_tier WHERE tier = $1', [tier]);
      adapters.delete(tier);
    },

    /** The live connection used for customer traffic, or null when the tier is not set up. */
    async resolve(tier: Tier) {
      const current = await row(tier);
      if (!current) return null;
      const stamp = `${current.updated_at.toISOString()}|${current.api_key_ciphertext}`;
      let cached = adapters.get(tier);
      if (!cached || cached.stamp !== stamp) {
        const apiKey = openApiKey(secret, current.api_key_ciphertext);
        const adapter = createOmniRouteAdapter({ baseURL: current.base_url, apiKey, model: 'per-request', inputBound: current.input_bound, outputBound: current.output_bound }, { allowInsecureHttp: current.allow_insecure_http || current.trusted_private_http, fetchImpl });
        cached = { stamp, adapter };
        adapters.set(tier, cached);
      }
      const settings = { defaultOutputHold: current.default_output_hold ?? 1024, timeoutFirstTokenMs: current.timeout_first_token_ms ?? 120000, timeoutIdleMs: current.timeout_idle_ms ?? 90000, timeoutTotalMs: current.timeout_total_ms ?? 900000, trustedPrivateHttp: current.trusted_private_http ?? false };
      const upstreamClient = createUpstreamClient({ baseURL: current.base_url, apiKey: openApiKey(secret, current.api_key_ciphertext), allowInsecureHttp: current.allow_insecure_http, ...settings, fetchImpl });
      return { models: current.models, inputBound: current.input_bound, outputBound: current.output_bound, adapter: cached.adapter, upstreamClient, ...settings };
    },
  };
}
