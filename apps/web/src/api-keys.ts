import { request, type Tier } from './api.js';

export type KeyPeriod = 'daily' | 'weekly' | 'monthly' | 'lifetime';
export type KeyLimit = { tier: Tier; tokens: number; period: KeyPeriod; used: string };
export type KeyModel = { id: string; tier: Tier };
export type KeyAccount = { id: string; email: string; isOwner: boolean; models: KeyModel[] };
export type ApiKey = {
  id: string;
  name: string | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  allowed_models: string[] | null;
  limits: KeyLimit[];
};
export type KeySettings = {
  name?: string;
  allowedModels?: string[] | null;
  limits?: { tier: Tier; tokens: number; period: KeyPeriod }[];
};
export type CreatedApiKey = { id: string; key: string };

const tiers: readonly Tier[] = ['regular', 'premium', 'unrestricted'];
const periods: readonly KeyPeriod[] = ['daily', 'weekly', 'monthly', 'lifetime'];

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizeLimit(value: unknown): KeyLimit | null {
  const input = record(value);
  const tier = input.tier;
  const period = input.period;
  const rawTokens = input.tokens;
  const tokens = typeof rawTokens === 'number' ? rawTokens : typeof rawTokens === 'string' && /^\d+$/.test(rawTokens) ? Number(rawTokens) : NaN;
  if (!tiers.includes(tier as Tier) || !periods.includes(period as KeyPeriod) || !Number.isSafeInteger(tokens) || tokens < 1) return null;
  return { tier: tier as Tier, tokens, period: period as KeyPeriod, used: typeof input.used === 'string' ? input.used : '0' };
}

export function normalizeApiKey(value: unknown): ApiKey {
  const input = record(value);
  const allowed = input.allowed_models;
  const limits = Array.isArray(input.limits) ? input.limits.map(normalizeLimit).filter((item): item is KeyLimit => item !== null) : [];
  return {
    id: typeof input.id === 'string' ? input.id : '',
    name: nullableString(input.name),
    created_at: typeof input.created_at === 'string' ? input.created_at : '',
    revoked_at: nullableString(input.revoked_at),
    last_used_at: nullableString(input.last_used_at),
    allowed_models: Array.isArray(allowed) && allowed.every(model => typeof model === 'string') ? allowed as string[] : null,
    limits,
  };
}

export function normalizeApiKeys(value: unknown): ApiKey[] {
  return Array.isArray(value) ? value.map(normalizeApiKey).filter(key => key.id.length > 0) : [];
}

export const apiKeys = {
  list: async () => normalizeApiKeys(await request<unknown>('/api/keys')),
  account: () => request<KeyAccount>('/api/account'),
  create: (settings: KeySettings = {}) => request<CreatedApiKey>('/api/keys', 'POST', settings),
  update: (id: string, settings: KeySettings) => request<void>(`/api/keys/${encodeURIComponent(id)}`, 'PATCH', settings),
  revoke: (id: string) => request<void>(`/api/keys/${encodeURIComponent(id)}`, 'DELETE'),
};

// Named aliases keep the small client convenient for pages and browser tests.
export const keysApi = apiKeys;
export const keyApi = apiKeys;
