export type MerchantQrisEntry = { version: string; merchantName: string; merchantCity: string; ownerAccountId: string; effectiveAt: string };
export type CustomerModel = { id: string; tier: Tier; multiplier: string | null; status: 'available' | 'degraded' | 'unavailable'; inputOverheadTokens: number; streamInputOverheadTokens: number };
export type CustomerModelTest = { ok: boolean; latencyMs: number; inputTokens: number; outputTokens: number; charged: string; reply: string };
export type Account = { id: string; email: string; isOwner: boolean; models: { id: string; tier: Tier; inputOverheadTokens?: number; streamInputOverheadTokens?: number }[] };
export type Price = { version: string; model: string; multiplier: string; ownerAccountId: string; effectiveAt: string };
export type Tier = 'regular' | 'premium' | 'unrestricted';
export type ModelCapabilities = {
  contextLength?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  tools?: boolean;
  reasoning?: boolean;
  structuredOutput?: boolean;
  kind?: string;
  pricingUsdPerMillion?: { input?: number; output?: number };
};

export type UpstreamConnection = {
  modelNames?: { upstreamId: string; publicName: string }[];
  tier: Tier;
  baseURL: string;
  apiKeyLast4: string;
  allowInsecureHttp: boolean;
  inputBound: number;
  outputBound: number;
  defaultOutputHold?: number;
  timeoutFirstTokenMs?: number;
  timeoutIdleMs?: number;
  timeoutTotalMs?: number;
  trustedPrivateHttp?: boolean;
  models: string[];
  capabilities?: Record<string, ModelCapabilities>;
  modelsRefreshedAt: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
};
export type UpstreamOverview = { available: boolean; envOverride: boolean; customerTier: Tier; duplicates: string[]; tiers: { tier: Tier; connection: UpstreamConnection | null }[] };

/** Settings sent by the owner models page. Timeouts are milliseconds at the API boundary. */
export type UpstreamInput = {
  baseURL: string;
  apiKey?: string;
  allowInsecureHttp: boolean;
  inputBound: number;
  outputBound: number;
  defaultOutputHold?: number;
  timeoutFirstTokenMs?: number;
  timeoutIdleMs?: number;
  timeoutTotalMs?: number;
  trustedPrivateHttp?: boolean;
};

export const tiers: Tier[] = ['regular', 'premium', 'unrestricted'];
export const tierLabel = (tier: Tier) => tier[0].toUpperCase() + tier.slice(1);
export type TopupRate = { tier: Tier; version: string; idrPerMillionTokens: number; ownerAccountId: string; effectiveAt: string };
export type Session = { user: { id: string; email: string }; session?: { expiresAt: string } } | null;
export type Key = { id: string; created_at: string; revoked_at: string | null };
export type Call = { tier: Tier; source?: 'api' | 'playground'; requestId: string; createdAt: string; model: string; status: string; inputTokens: number | null; outputTokens: number | null; multiplier: string | null; creditsDeducted: string; ledgerEntryId: string | null };
export type OrderStatus = 'pending' | 'claimed' | 'paid' | 'expired' | 'failed';
export type Order = { tier?: Tier; id: string; provider?: string; surchargeIdr?: number; paymentUrl?: string | null; reference?: string; status: OrderStatus; amountIdr: number; uniqueCodeIdr?: number; baseAmountIdr?: number; credits: string; createdAt: string; expiresAt: string; qrisPayload: string | null; manualReview?: boolean };
export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type PlaygroundReply = { id: string; model: string; choices: { message: { role: 'assistant'; content: string }; finish_reason: string }[]; usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }; kips: { tier: Tier | null; latencyMs: number } };
export type ModelTestMode = 'basic' | 'stream' | 'tools' | 'all';
export type ModelTest = { id: string; tier: Tier; model: string; mode?: Exclude<ModelTestMode, 'all'>; ok: boolean; latencyMs: number; ttftMs?: number | null; inputTokens?: number | null; inputOverheadTokens?: number; outputTokens?: number | null; finishReason?: string | null; error?: string | null; reply?: string; replyPreview?: string | null; createdAt?: string };

/** The aggregate returned when an owner asks the API to run more than one probe. */
export type ModelTestResponse = ModelTest & {
  tests?: ModelTest[];
  results?: ModelTest[];
  subResults?: ModelTest[];
};

export type ModelReadinessTest = { ok: boolean; at: string | null; ttftMs?: number | null };
export type ModelDegraded = { since: string | null; failures: number; lastError: string | null };
export type ModelReadiness = {
  model: string;
  tier: Tier;
  connected: boolean;
  duplicate: boolean;
  priced: boolean;
  multiplier: string | null;
  lastBasic: ModelReadinessTest | null;
  lastStream: ModelReadinessTest | null;
  lastTools?: ModelReadinessTest | null;
  degraded: ModelDegraded | null;
  capabilities: ModelCapabilities;
  ready: boolean;
  blockers: string[];
};
export type ModelReadinessPayload = ModelReadiness[] | { items: ModelReadiness[] } | { models: ModelReadiness[] };

export const modelTestResults = (response: ModelTestResponse): ModelTest[] => {
  const nested = response.tests ?? response.results ?? response.subResults;
  if (nested?.length) return nested;
  return [response];
};

export const readinessItems = (payload: ModelReadinessPayload): ModelReadiness[] => {
  if (Array.isArray(payload)) return payload;
  return 'items' in payload ? payload.items : payload.models;
};
export type Page<T> = { items: T[]; nextCursor: string | null };
export type OwnerProviderOrder = { id: string; reference: string; userId: string; tier: Tier; provider: 'sumopod'; status: 'pending' | 'paid' | 'failed' | 'expired'; amountIdr: number; baseAmountIdr: number; surchargeIdr: number; credits: string; providerPaymentId: string; providerStatus: string | null; providerFeeIdr: number | null; providerNetIdr: number | null; feeShortfall: boolean; paidAt: string | null; createdAt: string; expiresAt: string };
export type OwnerProviderOrders = { orders: OwnerProviderOrder[]; nextCursor: string | null };
export type OwnerPaymentOrder = { tier?: Tier; orderId: string; reference: string; userId: string; email: string; amountIdr: number; uniqueCodeIdr: number; baseAmountIdr: number; credits: string; createdAt: string; expiresAt: string; claimedAt: string | null; payerReference: string | null; reviewRequired: boolean };
export type OwnerPaymentOrders = { items: OwnerPaymentOrder[]; nextCursor?: string | null };
export type ReconciliationItem = { id: string; reason: 'mismatch' | 'late' | 'balance_overflow'; provider: string; orderId: string; orderReference: string; amountIdr: number; currency: string; createdAt: string; order: null | { status: string; tier: Tier; credits: string; amountIdr: number; userId: string; email: string }; canCredit: boolean; resolution: null | { action: 'credited' | 'dismissed'; note: string | null; ledgerId: string | null; resolvedBy: string; resolvedAt: string } };
export type ReconciliationPage = Page<ReconciliationItem>;

export class ApiError extends Error {
  status: number;
  serverError?: string;
  code?: string;

  constructor(status: number, serverError?: string, code?: string) {
    super(`Request failed (${status}). Please try again.`);
    this.name = 'ApiError';
    this.status = status;
    this.serverError = serverError;
    this.code = code;
  }
}

let sessionGeneration = 0;

export function advanceSessionGeneration() { return ++sessionGeneration; }
export function currentSessionGeneration() { return sessionGeneration; }

export async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const generation = sessionGeneration;
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401 && path !== '/api/auth/get-session' && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<number>('portal:unauthorized', { detail: generation }));
  }
  if (!response.ok) {
    let serverError: string | undefined;
    let code: string | undefined;
    try {
      const body: unknown = await response.json();
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
        serverError = body.error;
      }
      if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string') code = body.code;
    } catch {
      // Error responses need not contain JSON.
    }
    throw new ApiError(response.status, serverError, code);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const page = (path: string, cursor?: string) => `${path}?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;

export const api = {
  account: () => request<Account>('/api/account'),
  models: () => request<{ items: CustomerModel[] }>('/api/models'),
  customerModelTest: (model: string) => request<CustomerModelTest>('/api/models/test', 'POST', { model }),
  prices: () => request<Price[]>('/api/owner/prices'),
  upstreams: () => request<UpstreamOverview>('/api/owner/upstreams'),
  testModel: (model: string, prompt?: string, mode: ModelTestMode = 'all') => request<ModelTestResponse>('/api/owner/model-tests', 'POST', prompt ? { model, prompt, mode } : { model, mode }),
  modelTests: () => request<{ items: ModelTest[] }>('/api/owner/model-tests'),
  playground: (model: string, messages: ChatMessage[]) => request<PlaygroundReply>('/api/playground/completions', 'POST', { model, messages }),
  saveUpstream: (tier: Tier, input: UpstreamInput) => request<UpstreamConnection>(`/api/owner/upstreams/${tier}`, 'PUT', input),
  refreshUpstream: (tier: Tier) => request<UpstreamConnection>(`/api/owner/upstreams/${tier}/refresh`, 'POST', {}),
  removeUpstream: (tier: Tier) => request<void>(`/api/owner/upstreams/${tier}`, 'DELETE'),
  setPrice: (model: string, multiplier: string) => request<{ version: string; effectiveAt: string }>('/api/owner/prices', 'POST', { model, multiplier }),
  ownerReadiness: () => request<ModelReadinessPayload>('/api/owner/readiness'),
  clearModelHealth: (model: string) => request<void>(`/api/owner/model-health/${encodeURIComponent(model)}/clear`, 'POST', {}),
  merchantQris: () => request<{ current: (MerchantQrisEntry & { payload: string }) | null; history: MerchantQrisEntry[]; usingDemo: boolean }>('/api/owner/merchant-qris'),
  setMerchantQris: (payload: string) => request<{ version: string; merchantName: string; effectiveAt: string }>('/api/owner/merchant-qris', 'POST', { payload }),
  topupRate: () => request<{ tiers: Record<Tier, { current: TopupRate | null; history: TopupRate[] }>; current: TopupRate | null; history: TopupRate[]; defaultIdrPerMillionTokens: number | null }>('/api/owner/topup-rate'),
  setTopupRate: (tier: Tier, idrPerMillionTokens: number) => request<{ version: string; effectiveAt: string }>('/api/owner/topup-rate', 'POST', { tier, idrPerMillionTokens }),
  linkGoogle: () => request<{ url: string }>('/api/auth/link-social', 'POST', { provider: 'google', callbackURL: location.origin }),
  session: () => request<Session>('/api/auth/get-session'),
  auth: <T = unknown>(action: string, body: object) => request<T>(`/api/auth/${action}`, 'POST', body),
  keys: () => request<Key[]>('/api/keys'),
  createKey: () => request<{ id: string; key: string }>('/api/keys', 'POST', {}),
  revokeKey: (id: string) => request<void>(`/api/keys/${encodeURIComponent(id)}`, 'DELETE'),
  balance: () => request<{ balances: Record<Tier, string>; availableCredits: string }>('/api/balance'),
  options: () => request<{ provider: string; feeSettings: { feeBps: number; fixedIdr: number; leewayBps: number } | null; presetAmountsIdr: number[]; minAmountIdr: number; maxAmountIdr: number; tokensRates: Record<Tier, { idrPerMillionTokens: number } | null>; tokensRate: { idrPerMillionTokens: number } | null }>('/api/payments/options'),
  quote: (amountIdr: number, tier?: Tier) => request<{ quoteId: string; amountIdr: number; surchargeIdr: number; credits: string; expiresAt: string }>('/api/payments/quote', 'POST', { amountIdr, tier }),
  createOrder: (quoteId: string) => request<Order>('/api/payments/orders', 'POST', { quoteId }),
  order: (id: string) => request<Order>(`/api/payments/orders/${encodeURIComponent(id)}`),
  claimOrder: (id: string) => request<{claimId: string}>(`/api/payments/orders/${encodeURIComponent(id)}/claim`, 'POST', {}),
  paymentContact: () => request<{ whatsappNumber: string | null }>('/api/payments/contact'),
  ownerPaymentContact: () => request<{ whatsappNumber: string | null }>('/api/owner/payment-contact'),
  setOwnerPaymentContact: (whatsappNumber: string) => request<{ whatsappNumber: string | null }>('/api/owner/payment-contact', 'POST', { whatsappNumber }),
  orders: (cursor?: string) => request<Page<Order>>(page('/api/payments/orders', cursor)),
  calls: (cursor?: string) => request<Page<Call>>(page('/api/history/calls', cursor)),
  ownerReconciliation: (state: 'open' | 'resolved', cursor?: string) => request<ReconciliationPage>(`/api/owner/payments/reconciliation?state=${state}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  creditReconciliation: (id: string) => request<ReconciliationItem>(`/api/owner/payments/reconciliation/${encodeURIComponent(id)}/credit`, 'POST', {}),
  dismissReconciliation: (id: string, note: string) => request<ReconciliationItem>(`/api/owner/payments/reconciliation/${encodeURIComponent(id)}/dismiss`, 'POST', { note }),
  ownerProviderOrders: (cursor?: string) => request<OwnerProviderOrders>(`/api/owner/payments/provider-orders${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
  ownerPaymentOrders: (cursor?: string) => request<OwnerPaymentOrders>(page('/api/owner/payments/orders', cursor)),
  approveOwnerOrder: (orderId: string, amountIdr: number, transactionRef?: string) => request<{status: string}>(`/api/owner/payments/orders/${encodeURIComponent(orderId)}/approve`, 'POST', transactionRef ? { amountIdr, transactionRef } : { amountIdr }),
};

export function isCurrentSessionGeneration(generation: number) { return generation === sessionGeneration; }
