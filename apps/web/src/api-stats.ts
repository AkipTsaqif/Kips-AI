import { request, type Page, type Tier } from './api.js';
export type Range = '1d' | '7d' | '30d' | 'lifetime';
type Metrics = { requests: number; inputTokens: number; outputTokens: number; tokensCharged: string };
export type ActivityData = { totals: Omit<Metrics, 'tokensCharged'> & { tokensCharged: Record<Tier, string>; avgLatencyMs: number | null; avgTtftMs: number | null; tokensPerSecond: number | null; errorRate: number }; series: (Metrics & { bucket: string; tokensChargedByTier: Record<Tier, string> })[]; byModel: (Metrics & { model: string; tier: Tier })[]; byKey: { keyId: string | null; name: string | null; requests: number; tokensCharged: string }[] };
export function activity(range: Range) { return request<ActivityData>(`/api/stats/activity?${new URLSearchParams({ range, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })}`); }

export type RequestFilters = { from: string; to: string; model: string; tier: string; status: string; endpoint: string; source: string };
export type RequestLog = { id: string; generationId: string; createdAt: string; model: string; tier: Tier | null; endpoint: string; source: string; keyId: string | null; keyName: string | null; status: string; inputTokens: number | null; outputTokens: number | null; cachedTokens: number | null; reasoningTokens: number | null; multiplier: string | null; tokensCharged: string; overage: string; estimated: boolean; streamed: boolean; cancelled: boolean; finishReason: string | null; nativeFinishReason: string | null; errorCode: string | null; latencyMs: number | null; ttftMs: number | null; tokensPerSecond: number | null };
export function requestQuery(filters: RequestFilters, cursor?: string) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value.trim()) query.set(key, value.trim());
  if (cursor) query.set('cursor', cursor);
  return query.toString();
}
export function requestLogs(filters: RequestFilters, cursor?: string) { return request<Page<RequestLog>>(`/api/stats/requests?${requestQuery(filters, cursor)}`); }
