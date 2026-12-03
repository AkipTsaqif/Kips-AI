import { request, type Tier } from './api.js';
export type Range = '1d' | '7d' | '30d' | 'lifetime';
type Metrics = { requests: number; inputTokens: number; outputTokens: number; tokensCharged: string };
export type ActivityData = { totals: Omit<Metrics, 'tokensCharged'> & { tokensCharged: Record<Tier, string>; avgLatencyMs: number | null; avgTtftMs: number | null; tokensPerSecond: number | null; errorRate: number }; series: (Metrics & { bucket: string; tokensChargedByTier: Record<Tier, string> })[]; byModel: (Metrics & { model: string; tier: Tier })[]; byKey: { keyId: string | null; name: string | null; requests: number; tokensCharged: string }[] };
export function activity(range: Range) { return request<ActivityData>(`/api/stats/activity?${new URLSearchParams({ range, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })}`); }
