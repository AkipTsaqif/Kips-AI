import { useEffect, useState } from 'react';
import { activity, type ActivityData, type Range } from '../api-stats.js';
import { tiers, tierLabel } from '../api.js';
import { useLatest } from '../hooks/useLatest.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button } from '../ui/button.js';
import { LineChart, StackedBarChart } from '../ui/chart.js';
import { DataTable, type DataTableColumn } from '../ui/data-table.js';
import { EmptyState } from '../ui/empty-state.js';
import { Notice } from '../ui/notice.js';
import { PageHeader } from '../ui/page-header.js';

export function Activity({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const [range, setRange] = useState<Range>('7d');
  const [data, setData] = useState<ActivityData | null>(null);
  const [error, setError] = useState('');
  const latest = useLatest(boundary);
  useEffect(() => {
    const ticket = latest.begin(); setData(null); setError('');
    void activity(range).then(result => { if (ticket.isLatest()) setData(result); }, err => { if (ticket.isLatest()) setError(err instanceof Error ? err.message : 'Request failed'); });
    return () => latest.invalidate();
  }, [boundary, range, latest]);
  const modelColumns: DataTableColumn<ActivityData['byModel'][number]>[] = [
    { key: 'model', header: 'Model', cell: row => row.model }, { key: 'tier', header: 'Tier', cell: row => tierLabel(row.tier) }, { key: 'requests', header: 'Requests', cell: row => row.requests }, { key: 'charged', header: 'Tokens charged', cell: row => row.tokensCharged },
  ];
  const keyColumns: DataTableColumn<ActivityData['byKey'][number]>[] = [
    { key: 'name', header: 'Key', cell: row => row.name ?? 'Unavailable' }, { key: 'requests', header: 'Requests', cell: row => row.requests }, { key: 'charged', header: 'Tokens charged', cell: row => row.tokensCharged },
  ];
  const value = (n: number | null, suffix = '') => n == null ? 'Unavailable' : `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}${suffix}`;
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}><section className="min-w-0 space-y-6">
    <PageHeader title="Activity" description="Your API activity and usage." />
    <div className="flex flex-wrap gap-2">{(['1d', '7d', '30d', 'lifetime'] as Range[]).map(r => <Button key={r} variant={r === range ? 'primary' : 'outline'} aria-pressed={r === range} onClick={() => setRange(r)}>{r === 'lifetime' ? 'Lifetime' : r.toUpperCase()}</Button>)}</div>
    {(sessionError || error) && <Notice variant="error">{sessionError || error}</Notice>}
    {data && data.totals.requests === 0 && <EmptyState title="No activity yet" description="Your API activity will appear here." />}
    {data && data.totals.requests > 0 && <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[['Requests', value(data.totals.requests)], ['Input tokens', value(data.totals.inputTokens)], ['Output tokens', value(data.totals.outputTokens)], ...tiers.map(tier => [`${tierLabel(tier)} tokens charged`, data.totals.tokensCharged[tier]]), ['Average latency', value(data.totals.avgLatencyMs, ' ms')], ['Average time to first token', value(data.totals.avgTtftMs, ' ms')], ['Tokens/s', value(data.totals.tokensPerSecond)], ['Error rate', value(data.totals.errorRate * 100, '%')]].map(([label, content]) => <div key={label} className="rounded-lg border p-4"><p className="text-sm text-muted-foreground">{label}</p><p className="text-xl font-semibold">{content}</p></div>)}</div>
      <StackedBarChart label="Tokens charged by tier" series={tiers} data={data.series.map(row => ({ label: row.bucket, values: Object.fromEntries(tiers.map(tier => [tier, Number(row.tokensChargedByTier[tier])])) }))} />
      <LineChart label="Requests" data={data.series.map(row => ({ label: row.bucket, value: row.requests }))} />
      <h2>By model</h2><DataTable columns={modelColumns} rows={data.byModel} getRowKey={row => `${row.model}-${row.tier}`} />
      <h2>By key</h2><DataTable columns={keyColumns} rows={data.byKey} getRowKey={row => row.keyId ?? 'none'} />
    </>}
  </section></main>;
}
