import { request } from './api.js';

export type AlertKind = 'model_degraded' | 'upstream_unreachable' | 'payment_waiting' | 'negative_balance' | 'overage_spike' | 'test_failed' | 'payment_fee_shortfall' | 'payment_needs_review';
export type AlertPayload = Record<string, unknown>;
export type OwnerAlert = {
  id: string;
  kind: AlertKind;
  dedupe_key: string;
  payload: AlertPayload;
  created_at: string;
  acknowledged_at: string | null;
  telegram_sent_at: string | null;
  telegram_attempts: number;
};

export type OwnerAlertsResponse = { alerts: OwnerAlert[] };

export const alertsApi = {
  list: (includeAcknowledged = false) => request<OwnerAlertsResponse>(`/api/owner/alerts${includeAcknowledged ? '?include=all' : ''}`),
  acknowledge: (id: string) => request<{ acknowledged: boolean }>(`/api/owner/alerts/${encodeURIComponent(id)}/ack`, 'POST', {}),
  acknowledgeAll: () => request<{ acknowledged: number }>('/api/owner/alerts/ack-all', 'POST', {}),
};
