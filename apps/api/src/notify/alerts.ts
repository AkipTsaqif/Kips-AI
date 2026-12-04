import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export type AlertKind = 'model_degraded' | 'upstream_unreachable' | 'payment_waiting' | 'negative_balance' | 'overage_spike' | 'test_failed' | 'payment_fee_shortfall' | 'payment_needs_review';
export type AlertPayload = Record<string, unknown>;
const fields: Record<AlertKind, string[]> = {
  model_degraded: ['model', 'tier', 'consecutiveFailures', 'error'],
  upstream_unreachable: ['tier', 'error'],
  payment_fee_shortfall: ['orderReference', 'feeIdr', 'surchargeIdr'],
  payment_needs_review: ['orderReference', 'amountIdr', 'reason'],
  payment_waiting: ['orderReference', 'amountIdr', 'customerEmailMasked'],
  negative_balance: ['tier', 'balance', 'customerEmailMasked'],
  overage_spike: ['tier', 'overageTokens'],
  test_failed: ['model', 'tier', 'error'],
};
const clean = (value: unknown) => String(value)
  .replace(/https?:\/\/[^\s/]*:[^\s/]*@/gi, '[redacted]@')
  .replace(/(?:sk-|kips_|Bearer\s+|key=|token=)[^\s&]+/gi, '[redacted]')
  .replace(/[A-Za-z0-9+/=_-]{32,}/g, '[redacted]')
  .slice(0, 120);
const safeError = (value: unknown) => typeof value === 'string' && /^(?:[A-Z][A-Z0-9_]{1,39}|[1-5][0-9]{2})$/.test(value) ? value : 'UPSTREAM_ERROR';
export function formatAlert(kind: AlertKind, payload: AlertPayload): string {
  return [kind.replace(/_/g, ' '), ...(fields[kind] ?? []).filter(key => typeof payload[key] === 'string' || typeof payload[key] === 'number').map(key => `${key}: ${key === 'error' ? safeError(payload[key]) : clean(payload[key])}`)].join(' · ');
}
export function createAlertService({ database, telegram, now = () => new Date() }: { database: Pool; telegram?: { botToken: string; chatId: string; baseURL?: string; fetchImpl?: typeof fetch }; now?: () => Date }) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  let controller: AbortController | undefined;
  let lastSend = -Infinity;
  const retryAt = new Map<string, number>();
  async function raise(kind: AlertKind, dedupeKey: string, payload: AlertPayload) {
    const safePayload = Object.fromEntries((fields[kind] ?? []).flatMap<[string, string | number]>(key => {
      const value = payload[key];
      if (typeof value === 'number' && Number.isFinite(value)) return [[key, value]];
      if (typeof value !== 'string') return [];
      if (key === 'error') return [[key, safeError(value)]];
      if (key === 'customerEmailMasked' && !/^[^@\s]\*{3}@[^@\s]\*{3}\.[a-z.]+$/i.test(value)) return [[key, '[masked]']];
      return [[key, clean(value)]];
    }));
    const result = await database.query('INSERT INTO owner_alert (id, kind, dedupe_key, payload) VALUES ($1,$2,$3,$4) ON CONFLICT (kind, dedupe_key) WHERE acknowledged_at IS NULL DO NOTHING RETURNING id', [randomUUID(), kind, dedupeKey, JSON.stringify(safePayload)]);
    return { created: (result.rowCount ?? 0) > 0 };
  }
  async function list({ includeAcknowledged = false, limit = 100 }: { includeAcknowledged?: boolean; limit?: number } = {}) {
    const result = await database.query('SELECT * FROM owner_alert WHERE ($1::boolean OR acknowledged_at IS NULL) ORDER BY created_at DESC, id DESC LIMIT $2', [includeAcknowledged, Math.max(1, Math.min(200, Number.isFinite(limit) ? Math.floor(limit) : 100))]);
    return result.rows;
  }
  async function acknowledge(id: string) { const result = await database.query('UPDATE owner_alert SET acknowledged_at = $2 WHERE id = $1 AND acknowledged_at IS NULL RETURNING id', [id, now()]); return { acknowledged: (result.rowCount ?? 0) > 0 }; }
  async function acknowledgeAll() { const result = await database.query('UPDATE owner_alert SET acknowledged_at = $1 WHERE acknowledged_at IS NULL', [now()]); return { acknowledged: result.rowCount ?? 0 }; }
  async function flushTelegram(): Promise<void> {
    if (!telegram || running) return;
    running = true;
    controller = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(10000), controller.signal]);
    try {
      const result = await database.query('SELECT id, kind, payload, telegram_attempts FROM owner_alert WHERE acknowledged_at IS NULL AND telegram_sent_at IS NULL AND telegram_attempts < 5 ORDER BY created_at, id LIMIT 20');
      for (const row of result.rows) {
        const current = now().getTime();
        if (current < (retryAt.get(row.id) ?? 0)) continue;
        const wait = 1000 - (current - lastSend);
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        // Claim an attempt only if the alert is still open and unsent.
        const claimed = await database.query('UPDATE owner_alert SET telegram_attempts = telegram_attempts + 1 WHERE id = $1 AND acknowledged_at IS NULL AND telegram_sent_at IS NULL AND telegram_attempts < 5 RETURNING telegram_attempts', [row.id]);
        if (!claimed.rows.length) continue;
        lastSend = now().getTime();
        try {
          const response = await (telegram.fetchImpl ?? fetch)(`${(telegram.baseURL ?? 'https://api.telegram.org').replace(/\/$/, '')}/bot${telegram.botToken}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: telegram.chatId, text: formatAlert(row.kind as AlertKind, row.payload) }), signal });
          if (!response.ok) throw new Error('send failed');
          await database.query('UPDATE owner_alert SET telegram_sent_at = $2 WHERE id = $1', [row.id, now()]);
          retryAt.delete(row.id);
        } catch { retryAt.set(row.id, now().getTime() + Math.min(300000, 1000 * 2 ** (claimed.rows[0].telegram_attempts - 1))); }
      }
    } catch { /* Notifications must never disrupt callers. */ } finally { controller = undefined; running = false; }
  }
  function start(intervalMs = 30000) { if (!timer) { timer = setInterval(() => { void flushTelegram(); }, intervalMs); timer.unref(); } }
  function stop() { if (timer) clearInterval(timer); timer = undefined; controller?.abort(); }
  return { raise, list, acknowledge, acknowledgeAll, flushTelegram, start, stop };
}
