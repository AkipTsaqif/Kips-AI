import type { AlertKind, AlertPayload } from './alerts.js';

/** Five consecutive upstream failures mark a model degraded. */
export const MODEL_DEGRADED_FAILURE_THRESHOLD = 5;
type AlertSink = { raise(kind: AlertKind, dedupeKey: string, payload: AlertPayload): Promise<{ created: boolean }> };
export function maskEmail(email: string): string {
  const [local, domain, ...extra] = email.split('@');
  if (!local || !domain || extra.length) return '[masked]';
  const parts = domain.split('.');
  if (parts.length < 2 || parts.some(part => !part)) return '[masked]';
  return `${local[0]}***@${parts[0][0]}***.${parts.slice(1).join('.')}`;
}
export function createAlertTriggers(alerts: AlertSink) {
  return {
    onModelDegraded: (model: string, tier: string, failures: number, error: string) => alerts.raise('model_degraded', JSON.stringify([model, tier]), { model, tier, consecutiveFailures: failures, error }),
    onUpstreamUnreachable: (tier: string, error: string) => alerts.raise('upstream_unreachable', tier, { tier, error }),
    onPaymentNeedsReview: (reconciliationId: string, orderReference: string, amountIdr: number, reason: string) => alerts.raise('payment_needs_review', reconciliationId, { orderReference, amountIdr, reason }),
    onPaymentFeeShortfall: (orderReference: string, feeIdr: number, surchargeIdr: number) => alerts.raise('payment_fee_shortfall', orderReference, { orderReference, feeIdr, surchargeIdr }),
    onPaymentWaiting: (orderReference: string, amountIdr: number, customerEmailMasked: string) => alerts.raise('payment_waiting', orderReference, { orderReference, amountIdr, customerEmailMasked: customerEmailMasked.includes('*') ? customerEmailMasked : maskEmail(customerEmailMasked) }),
    onNegativeBalance: (userId: string, emailMasked: string, tier: string, balance: number) => alerts.raise('negative_balance', JSON.stringify([userId, tier]), { customerEmailMasked: emailMasked, tier, balance }),
    onOverageSpike: (userId: string, tier: string, overageTokens: number) => alerts.raise('overage_spike', JSON.stringify([userId, tier]), { tier, overageTokens }),
  };
}
