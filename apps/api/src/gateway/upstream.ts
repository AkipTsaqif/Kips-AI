import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { createOmniRouteAdapter, normalizeBaseURL, type OmniRouteAdapter } from './omniroute.js';
import { createUpstreamClient } from './upstream-client.js';
import { deriveModelCapabilitiesMap, modelIdsFromRows, normalizeModelCapabilitiesMap, type ModelCapabilitiesMap } from './capabilities.js';

export const TIERS = ['regular', 'premium', 'unrestricted'] as const;
export type Tier = typeof TIERS[number];

export type UpstreamTierSettings = {
  defaultOutputHold: number;
  timeoutFirstTokenMs: number;
  timeoutIdleMs: number;
  timeoutTotalMs: number;
  trustedPrivateHttp: boolean;
};

export const DEFAULT_UPSTREAM_SETTINGS: UpstreamTierSettings = {
  defaultOutputHold: 1024,
  timeoutFirstTokenMs: 120_000,
  timeoutIdleMs: 90_000,
  timeoutTotalMs: 900_000,
  trustedPrivateHttp: false,
};

type TierSettingInput = Partial<UpstreamTierSettings>;

export type UpstreamSettings = {
  baseURL: string;
  allowInsecureHttp: boolean;
  inputBound: number;
  outputBound: number;
} & Partial<UpstreamTierSettings>;

export type UpstreamSettingsInput = {
  baseURL: string;
  allowInsecureHttp?: boolean;
  inputBound: number;
  outputBound: number;
} & TierSettingInput;

export type UpstreamStatus = {
  tier: Tier;
  baseURL: string;
  allowInsecureHttp: boolean;
  inputBound: number;
  outputBound: number;
  apiKeyLast4: string;
  models: string[];
  capabilities: ModelCapabilitiesMap;
  modelsRefreshedAt: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
} & UpstreamTierSettings;

const MAX_MODELS = 2000;
const MAX_MODEL_ID = 300;
const MODELS_TIMEOUT_MS = 15_000;
const MAX_DEFAULT_OUTPUT_HOLD = 10_000_000;
const PRIVATE_HTTP_ERROR = 'Trusted private HTTP is only allowed for loopback, RFC1918, *.internal, or dotless private-network hosts.';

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

function isRfc1918Hostname(hostname: string): boolean {
  const value = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (value === 'localhost' || value === '::1' || value === '0:0:0:0:0:0:0:1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(value) || /^10(?:\.\d{1,3}){3}$/.test(value)) return true;
  const private172 = /^(?:172)\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  return false;
}

function isPrivateNetworkHost(hostname: string): boolean {
  const value = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return isRfc1918Hostname(value) || value.endsWith('.internal') || (!value.includes('.') && !value.includes(':'));
}

/**
 * Validate the extra consent needed when an owner explicitly trusts plain HTTP.
 * Plain HTTP to loopback remains allowed by the existing adapter validation.
 * A trusted non-loopback HTTP host must be a private-network destination.
 */
export function validateTrustedPrivateHttp(baseURL: string, trustedPrivateHttp = false): void {
  let url: URL;
  try { url = new URL(baseURL); }
  catch { throw new UpstreamError('invalid_settings', 'Invalid OmniRoute base URL'); }
  if (url.protocol !== 'http:' || !trustedPrivateHttp) return;
  if (!isPrivateNetworkHost(url.hostname)) throw new UpstreamError('invalid_settings', PRIVATE_HTTP_ERROR);
}

function modelsURL(baseURL: string, allowInsecureHttp: boolean) {
  const url = new URL(normalizeBaseURL(baseURL, allowInsecureHttp));
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/models`;
  return url.toString();
}

type UpstreamModelRowsResult = { ids: string[]; capabilities: ModelCapabilitiesMap };

/** Calls the upstream's OpenAI-compatible GET /v1/models with the tier key. */
export async function fetchUpstreamModelRows(settings: UpstreamSettings, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<UpstreamModelRowsResult> {
  let url: string;
  try {
    validateTrustedPrivateHttp(settings.baseURL, settings.trustedPrivateHttp);
    url = modelsURL(settings.baseURL, settings.allowInsecureHttp === true || settings.trustedPrivateHttp === true);
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError('invalid_settings', error instanceof Error ? error.message : 'Invalid base URL');
  }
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
  const limited = data.slice(0, MAX_MODELS);
  return { ids: modelIdsFromRows(limited), capabilities: deriveModelCapabilitiesMap(limited) };
}

/** Backwards-compatible id-only view of GET /v1/models. */
export async function fetchUpstreamModels(settings: UpstreamSettings, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  return (await fetchUpstreamModelRows(settings, apiKey, fetchImpl)).ids;
}

type Row = {
  tier: Tier; base_url: string; api_key_ciphertext: string; api_key_last4: string; allow_insecure_http: boolean;
  input_bound: number; output_bound: number; default_output_hold: number; timeout_first_token_ms: number;
  timeout_idle_ms: number; timeout_total_ms: number; trusted_private_http: boolean;
  models: string[]; capabilities: unknown; models_refreshed_at: Date | null;
  last_error: string | null; last_checked_at: Date | null; updated_at: Date;
};

type ModelCheck = { models: string[]; capabilities: ModelCapabilitiesMap };

const iso = (value: Date | null) => value ? value.toISOString() : null;
function present(row: Row): UpstreamStatus {
  return {
    tier: row.tier,
    baseURL: row.base_url,
    apiKeyLast4: row.api_key_last4,
    allowInsecureHttp: row.allow_insecure_http,
    inputBound: row.input_bound,
    outputBound: row.output_bound,
    defaultOutputHold: row.default_output_hold ?? DEFAULT_UPSTREAM_SETTINGS.defaultOutputHold,
    timeoutFirstTokenMs: row.timeout_first_token_ms ?? DEFAULT_UPSTREAM_SETTINGS.timeoutFirstTokenMs,
    timeoutIdleMs: row.timeout_idle_ms ?? DEFAULT_UPSTREAM_SETTINGS.timeoutIdleMs,
    timeoutTotalMs: row.timeout_total_ms ?? DEFAULT_UPSTREAM_SETTINGS.timeoutTotalMs,
    trustedPrivateHttp: row.trusted_private_http ?? DEFAULT_UPSTREAM_SETTINGS.trustedPrivateHttp,
    models: row.models,
    capabilities: normalizeModelCapabilitiesMap(row.capabilities),
    modelsRefreshedAt: iso(row.models_refreshed_at),
    lastError: row.last_error,
    lastCheckedAt: iso(row.last_checked_at),
    updatedAt: row.updated_at.toISOString(),
  };
}

export type UpstreamStore = ReturnType<typeof createUpstreamStore>;

export function createUpstreamStore(database: Pool, secret: string, fetchImpl: typeof fetch = fetch) {
  cipherKey(secret);
  // One adapter per tier, rebuilt whenever the row changes.
  const adapters = new Map<Tier, { stamp: string; adapter: OmniRouteAdapter; upstreamClient: ReturnType<typeof createUpstreamClient> }>();

  async function row(tier: Tier): Promise<Row | undefined> {
    return (await database.query<Row>('SELECT * FROM upstream_tier WHERE tier = $1', [tier])).rows[0];
  }

  async function recordCheck(tier: Tier, result: ModelCheck | { error: string }) {
    if ('models' in result) {
      await database.query("UPDATE upstream_tier SET models = $2::jsonb, capabilities = $3::jsonb, models_refreshed_at = clock_timestamp(), last_error = NULL, last_checked_at = clock_timestamp(), updated_at = clock_timestamp() WHERE tier = $1", [tier, JSON.stringify(result.models), JSON.stringify(result.capabilities)]);
    } else {
      await database.query('UPDATE upstream_tier SET last_error = $2, last_checked_at = clock_timestamp() WHERE tier = $1', [tier, result.error.slice(0, 500)]);
    }
  }

  function settingsFromInput(input: UpstreamSettingsInput): UpstreamSettings {
    const settings: UpstreamSettings = {
      baseURL: input.baseURL,
      allowInsecureHttp: input.allowInsecureHttp === true,
      inputBound: input.inputBound,
      outputBound: input.outputBound,
      defaultOutputHold: input.defaultOutputHold ?? DEFAULT_UPSTREAM_SETTINGS.defaultOutputHold,
      timeoutFirstTokenMs: input.timeoutFirstTokenMs ?? DEFAULT_UPSTREAM_SETTINGS.timeoutFirstTokenMs,
      timeoutIdleMs: input.timeoutIdleMs ?? DEFAULT_UPSTREAM_SETTINGS.timeoutIdleMs,
      timeoutTotalMs: input.timeoutTotalMs ?? DEFAULT_UPSTREAM_SETTINGS.timeoutTotalMs,
      trustedPrivateHttp: input.trustedPrivateHttp === true,
    };
    validateTrustedPrivateHttp(settings.baseURL, settings.trustedPrivateHttp === true);
    const defaultOutputHold = settings.defaultOutputHold ?? DEFAULT_UPSTREAM_SETTINGS.defaultOutputHold;
    const timeoutFirstTokenMs = settings.timeoutFirstTokenMs ?? DEFAULT_UPSTREAM_SETTINGS.timeoutFirstTokenMs;
    const timeoutIdleMs = settings.timeoutIdleMs ?? DEFAULT_UPSTREAM_SETTINGS.timeoutIdleMs;
    const timeoutTotalMs = settings.timeoutTotalMs ?? DEFAULT_UPSTREAM_SETTINGS.timeoutTotalMs;
    if (!Number.isSafeInteger(defaultOutputHold) || defaultOutputHold < 1 || defaultOutputHold > MAX_DEFAULT_OUTPUT_HOLD) throw new UpstreamError('invalid_settings', 'Invalid default output hold.');
    if (!Number.isSafeInteger(timeoutFirstTokenMs) || timeoutFirstTokenMs < 1_000 || timeoutFirstTokenMs > 900_000) throw new UpstreamError('invalid_settings', 'Invalid first-token timeout.');
    if (!Number.isSafeInteger(timeoutIdleMs) || timeoutIdleMs < 1_000 || timeoutIdleMs > 900_000) throw new UpstreamError('invalid_settings', 'Invalid idle timeout.');
    if (!Number.isSafeInteger(timeoutTotalMs) || timeoutTotalMs < 1_000 || timeoutTotalMs > 3_600_000) throw new UpstreamError('invalid_settings', 'Invalid total timeout.');
    return settings;
  }

  function settingsFromRow(current: Row): UpstreamSettings {
    return {
      baseURL: current.base_url,
      allowInsecureHttp: current.allow_insecure_http,
      inputBound: current.input_bound,
      outputBound: current.output_bound,
      defaultOutputHold: current.default_output_hold,
      timeoutFirstTokenMs: current.timeout_first_token_ms,
      timeoutIdleMs: current.timeout_idle_ms,
      timeoutTotalMs: current.timeout_total_ms,
      trustedPrivateHttp: current.trusted_private_http,
    };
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
    async save(tier: Tier, ownerId: string, input: UpstreamSettingsInput & { apiKey?: string }, options?: { onlyIfMissing?: boolean }) {
      const existing = await row(tier);
      const apiKey = input.apiKey ?? (existing ? openApiKey(secret, existing.api_key_ciphertext) : undefined);
      if (!apiKey) throw new UpstreamError('invalid_settings', 'Enter the OmniRoute API key.');
      const settings = settingsFromInput(input);
      try { createOmniRouteAdapter({ baseURL: settings.baseURL, apiKey, model: 'validation-only', inputBound: settings.inputBound, outputBound: settings.outputBound }, { allowInsecureHttp: settings.allowInsecureHttp || settings.trustedPrivateHttp === true }); }
      catch (error) { throw new UpstreamError('invalid_settings', error instanceof Error ? error.message : 'Invalid settings'); }
      const modelRows = await fetchUpstreamModelRows(settings, apiKey, fetchImpl);
      const sealed = input.apiKey ? sealApiKey(secret, input.apiKey) : existing!.api_key_ciphertext;
      const last4 = input.apiKey ? input.apiKey.slice(-4) : existing!.api_key_last4;
      const saved = await database.query(
        `INSERT INTO upstream_tier (tier, base_url, api_key_ciphertext, api_key_last4, allow_insecure_http, input_bound, output_bound,
           default_output_hold, timeout_first_token_ms, timeout_idle_ms, timeout_total_ms, trusted_private_http, models, capabilities,
           models_refreshed_at, last_error, last_checked_at, owner_id, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,clock_timestamp(),NULL,clock_timestamp(),$15,clock_timestamp())
         ON CONFLICT (tier) DO UPDATE SET base_url = EXCLUDED.base_url, api_key_ciphertext = EXCLUDED.api_key_ciphertext, api_key_last4 = EXCLUDED.api_key_last4,
           allow_insecure_http = EXCLUDED.allow_insecure_http, input_bound = EXCLUDED.input_bound, output_bound = EXCLUDED.output_bound,
           default_output_hold = EXCLUDED.default_output_hold, timeout_first_token_ms = EXCLUDED.timeout_first_token_ms,
           timeout_idle_ms = EXCLUDED.timeout_idle_ms, timeout_total_ms = EXCLUDED.timeout_total_ms, trusted_private_http = EXCLUDED.trusted_private_http,
           models = EXCLUDED.models, capabilities = EXCLUDED.capabilities, models_refreshed_at = EXCLUDED.models_refreshed_at,
           last_error = NULL, last_checked_at = EXCLUDED.last_checked_at, owner_id = EXCLUDED.owner_id, updated_at = EXCLUDED.updated_at
         WHERE NOT $16`,
        [tier, settings.baseURL, sealed, last4, settings.allowInsecureHttp, settings.inputBound, settings.outputBound,
          settings.defaultOutputHold, settings.timeoutFirstTokenMs, settings.timeoutIdleMs, settings.timeoutTotalMs, settings.trustedPrivateHttp,
          JSON.stringify(modelRows.ids), JSON.stringify(modelRows.capabilities), ownerId, options?.onlyIfMissing === true],
      );
      if (!saved.rowCount) return null;
      adapters.delete(tier);
      return present((await row(tier))!);
    },

    /** Re-reads GET /v1/models with the stored key. Keeps the old list on failure. */
    async refresh(tier: Tier) {
      const current = await row(tier);
      if (!current) throw new UpstreamError('not_configured', 'This tier has no OmniRoute connection yet.');
      const settings = settingsFromRow(current);
      try {
        const modelRows = await fetchUpstreamModelRows(settings, openApiKey(secret, current.api_key_ciphertext), fetchImpl);
        await recordCheck(tier, { models: modelRows.ids, capabilities: modelRows.capabilities });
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

    async resolveRaw(tier: Tier) {
      const current = await row(tier);
      if (!current) return null;
      return { ...settingsFromRow(current), apiKey: openApiKey(secret, current.api_key_ciphertext) };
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
        const upstreamClient = createUpstreamClient({ baseURL: current.base_url, apiKey, allowInsecureHttp: current.allow_insecure_http, trustedPrivateHttp: current.trusted_private_http, timeoutFirstTokenMs: current.timeout_first_token_ms, timeoutIdleMs: current.timeout_idle_ms, timeoutTotalMs: current.timeout_total_ms, fetchImpl });
        cached = { stamp, adapter, upstreamClient };
        adapters.set(tier, cached);
      }
      return {
        models: current.models,
        capabilities: normalizeModelCapabilitiesMap(current.capabilities),
        inputBound: current.input_bound,
        outputBound: current.output_bound,
        defaultOutputHold: current.default_output_hold,
        timeoutFirstTokenMs: current.timeout_first_token_ms,
        timeoutIdleMs: current.timeout_idle_ms,
        timeoutTotalMs: current.timeout_total_ms,
        trustedPrivateHttp: current.trusted_private_http,
        adapter: cached.adapter,
        upstreamClient: cached.upstreamClient,
      };
    },
  };
}
