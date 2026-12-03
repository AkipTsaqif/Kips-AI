import { useEffect, useMemo, useState } from 'react';
import { alertsApi, type AlertKind, type AlertPayload, type OwnerAlert } from '../api-alerts.js';
import { ApiError } from '../api.js';
import { formatDate, formatDateTitle } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useLatest } from '../hooks/useLatest.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Badge, Button, Card, EmptyState, Notice, PageHeader } from '../ui/index.js';

const ALERT_FIELDS: Record<AlertKind, string[]> = {
  model_degraded: ['model', 'tier', 'consecutiveFailures', 'error'],
  upstream_unreachable: ['tier', 'error'],
  payment_waiting: ['orderReference', 'amountIdr', 'customerEmailMasked'],
  negative_balance: ['tier', 'balance', 'customerEmailMasked'],
  overage_spike: ['tier', 'overageTokens'],
  test_failed: ['model', 'tier', 'error'],
};

const clean = (value: unknown) => String(value).replace(/(sk-|kips_|Bearer\s)[^\s]+/gi, '[redacted]').slice(0, 200);

/** Keep the owner UI aligned with the server's Telegram-safe alert summary. */
export function formatAlert(kind: AlertKind, payload: AlertPayload): string {
  return [kind.replace(/_/g, ' '), ...(ALERT_FIELDS[kind] ?? []).filter(key => typeof payload[key] === 'string' || typeof payload[key] === 'number').map(key => `${key}: ${clean(payload[key])}`)].join(' · ');
}

const kindLabel = (kind: AlertKind) => kind.replace(/_/g, ' ');
const kindVariant = (kind: AlertKind) => {
  if (kind === 'payment_waiting') return 'amber' as const;
  if (kind === 'negative_balance' || kind === 'model_degraded' || kind === 'upstream_unreachable' || kind === 'test_failed') return 'red' as const;
  return 'blue' as const;
};
const errorText = (error: unknown) => error instanceof ApiError && error.serverError ? error.serverError : error instanceof Error ? error.message : 'Request failed.';

function AlertRow({ alert, boundary, onAcknowledged }: { alert: OwnerAlert; boundary: VerifiedPortal['boundary']; onAcknowledged: (id: string) => void }) {
  const action = useGuardedAction(boundary);
  const [failure, setFailure] = useState('');
  const acknowledged = alert.acknowledged_at !== null;

  function acknowledge() {
    setFailure('');
    void action.run(async () => {
      try {
        const result = await alertsApi.acknowledge(alert.id);
        if (!boundary.isCurrent()) return;
        if (result.acknowledged) onAcknowledged(alert.id);
      } catch (error) {
        if (boundary.isCurrent()) setFailure(errorText(error));
      }
    });
  }

  return <li data-testid={`alert-${alert.id}`} className="min-w-0 border-b last:border-b-0">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 px-4 py-4">
      <div className="min-w-0 space-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={kindVariant(alert.kind)}>{kindLabel(alert.kind)}</Badge>
          {acknowledged && <Badge variant="neutral">Acknowledged</Badge>}
        </div>
        <p className="break-words text-sm">{formatAlert(alert.kind, alert.payload)}</p>
        <time className="text-xs text-muted-foreground" title={formatDateTitle(alert.created_at)} dateTime={alert.created_at}>{formatDate(alert.created_at)}</time>
        {failure && <Notice variant="error">{failure}</Notice>}
      </div>
      {!acknowledged && <Button type="button" size="sm" variant="outline" disabled={action.pending} onClick={acknowledge}>{action.pending ? 'Acknowledging…' : 'Acknowledge'}</Button>}
    </div>
  </li>;
}

export function OwnerAlerts({ boundary, checking, error }: VerifiedPortal) {
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const [alerts, setAlerts] = useState<OwnerAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [acknowledgingAll, setAcknowledgingAll] = useState(false);
  const [actionError, setActionError] = useState('');
  const latest = useLatest(boundary);
  const action = useGuardedAction(boundary);

  async function load(includeAcknowledged = showAcknowledged) {
    const ticket = latest.begin();
    setLoading(true);
    setLoadError('');
    try {
      const result = await alertsApi.list(includeAcknowledged);
      if (ticket.isLatest()) setAlerts(result.alerts);
    } catch (failure) {
      if (ticket.isLatest()) setLoadError(errorText(failure));
    } finally {
      if (ticket.isLatest()) setLoading(false);
    }
  }

  useEffect(() => { void load(showAcknowledged); }, [showAcknowledged]);

  const openAlerts = useMemo(() => alerts.filter(alert => alert.acknowledged_at === null), [alerts]);

  function acknowledgeOne(id: string) {
    if (!boundary.isCurrent()) return;
    setAlerts(current => current.map(alert => alert.id === id ? { ...alert, acknowledged_at: new Date().toISOString() } : alert));
  }

  function acknowledgeAll() {
    setActionError('');
    setAcknowledgingAll(true);
    void action.run(async () => {
      try {
        await alertsApi.acknowledgeAll();
        if (!boundary.isCurrent()) return;
        setAlerts(current => current.map(alert => alert.acknowledged_at === null ? { ...alert, acknowledged_at: new Date().toISOString() } : alert));
      } catch (failure) {
        if (boundary.isCurrent()) setActionError(errorText(failure));
      } finally {
        if (boundary.isCurrent()) setAcknowledgingAll(false);
      }
    });
  }

  const list = showAcknowledged ? alerts : openAlerts;

  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <section className="min-w-0 space-y-6">
      <PageHeader title="Owner alerts" description="Review service health, payments, and balance alerts for Kips AI." actions={<div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={loading} onClick={() => void load()}>{loading ? 'Refreshing…' : 'Refresh'}</Button>{openAlerts.length > 0 && <Button type="button" disabled={acknowledgingAll || action.pending} onClick={acknowledgeAll}>{acknowledgingAll || action.pending ? 'Acknowledging…' : 'Acknowledge all'}</Button>}</div>} />
      {error && <Notice variant="error">{error}</Notice>}
      {loadError && <Notice variant="error">{loadError}</Notice>}
      {actionError && <Notice variant="error">{actionError}</Notice>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showAcknowledged} onChange={event => setShowAcknowledged(event.target.checked)} />Show acknowledged</label>
      {loading && <p role="status">Loading alerts…</p>}
      {!loading && !loadError && list.length === 0 && <EmptyState title={showAcknowledged ? 'No alerts yet' : 'No open alerts'} description={showAcknowledged ? 'Alerts will appear here when Kips AI detects an issue.' : 'Everything looks clear right now.'} />}
      {list.length > 0 && <Card className="min-w-0 overflow-hidden"><ul aria-label="Owner alerts">{list.map(alert => <AlertRow key={alert.id} alert={alert} boundary={boundary} onAcknowledged={acknowledgeOne} />)}</ul></Card>}
    </section>
  </main>;
}
