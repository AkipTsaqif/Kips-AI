import { useEffect, useState } from 'react';
import { api, tierLabel, type Call } from '../api.js';
import { requestLogs, requestQuery, type RequestFilters, type RequestLog } from '../api-stats.js';
import { useLatest } from '../hooks/useLatest.js';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '../ui/alert-dialog.js';
import { formatDate, formatDateTitle, formatInteger } from '../format.js';
import { usePaged } from '../hooks/usePaged.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button } from '../ui/button.js';
import { CopyButton } from '../ui/copy-button.js';
import { DataTable, type DataTableColumn } from '../ui/data-table.js';
import { EmptyState } from '../ui/empty-state.js';
import { Credits } from '../ui/money.js';
import { Notice } from '../ui/notice.js';
import { PageHeader } from '../ui/page-header.js';
import { StatusBadge } from '../ui/status-badge.js';

const unavailable = (value: string | number | null) => value === null ? 'Unavailable' : value;

const columns: DataTableColumn<Call>[] = [
  { key: 'time', header: 'Time', mobileHeader: true, cell: call => <time title={formatDateTitle(call.createdAt)}>{formatDate(call.createdAt)}</time> },
  { key: 'model', header: 'Model', cell: call => <>{call.model}{call.source === 'playground' && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">Playground</span>}</> },
  { key: 'tier', header: 'Tier', cell: call => call.tier ? tierLabel(call.tier) : 'Unavailable' },
  { key: 'status', header: 'Status', mobileHeader: true, cell: call => <StatusBadge status={call.status} /> },
  { key: 'input', header: 'Input tokens', align: 'right', cell: call => call.inputTokens === null ? 'Unavailable' : formatInteger(call.inputTokens) },
  { key: 'output', header: 'Output tokens', align: 'right', cell: call => call.outputTokens === null ? 'Unavailable' : formatInteger(call.outputTokens) },
  { key: 'multiplier', header: 'Multiplier', align: 'right', cell: call => unavailable(call.multiplier) },
  { key: 'debit', header: 'Tokens used', align: 'right', cell: call => <Credits value={call.creditsDeducted} /> },
  { key: 'request', header: 'Request ID', cell: call => <div className="flex min-w-0 items-center gap-1"><code className="min-w-0 flex-1 truncate text-xs leading-4" title={call.requestId}>{call.requestId}</code><CopyButton value={call.requestId} label="Copy request ID" iconOnly /></div> },
  { key: 'ledger', header: 'Ledger entry', cell: call => call.ledgerEntryId === null ? 'Unavailable' : <code className="block truncate text-xs leading-4" title={call.ledgerEntryId}>{call.ledgerEntryId}</code> },
];

const emptyFilters: RequestFilters = { from: '', to: '', model: '', tier: '', status: '', endpoint: '', source: '' };

export function Usage(props: VerifiedPortal) {
  const [draft, setDraft] = useState<RequestFilters>(emptyFilters);
  const [filters, setFilters] = useState<RequestFilters>(emptyFilters);
  const active = Boolean(requestQuery(filters));
  const update = (key: keyof RequestFilters, value: string) => setDraft(previous => ({ ...previous, [key]: value }));
  const select = (key: keyof RequestFilters, options: string[]) => <label className="min-w-0 space-y-1 text-sm"><span className="block capitalize">{key}</span><select className="w-full min-w-0 rounded border bg-background p-2" value={draft[key]} onChange={event => update(key, event.target.value)}><option value="">All</option>{options.map(value => <option key={value} value={value}>{value}</option>)}</select></label>;
  return <main inert={props.checking} aria-busy={props.checking} style={props.checking ? { visibility: 'hidden' } : undefined}><section className="min-w-0 space-y-6">
    <form className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={event => { event.preventDefault(); setFilters({ ...draft }); }}>
      {(['from', 'to', 'model'] as const).map(key => <label key={key} className="min-w-0 space-y-1 text-sm"><span className="block capitalize">{key}</span><input className="w-full min-w-0 rounded border bg-background p-2" type={key === 'model' ? 'text' : 'date'} value={draft[key]} onChange={event => update(key, event.target.value)} /></label>)}
      {select('tier', ['regular', 'premium', 'unrestricted'])}{select('status', ['completed', 'failed', 'interrupted', 'held'])}{select('endpoint', ['chat', 'embeddings', 'messages', 'responses'])}{select('source', ['api', 'playground'])}
      <div className="flex flex-wrap items-end gap-2"><Button type="submit">Apply</Button><Button type="button" variant="outline" onClick={() => { setDraft(emptyFilters); setFilters(emptyFilters); }}>Reset</Button><a className="underline" href={`/api/stats/requests.csv${active ? `?${requestQuery(filters)}` : ''}`} download>Export CSV</a></div>
    </form>
    {active ? <FilteredUsage {...props} filters={filters} /> : <HistoryUsage {...props} />}
  </section></main>;
}

function FilteredUsage({ boundary, error: sessionError, filters }: VerifiedPortal & { filters: RequestFilters }) {
  const [items, setItems] = useState<RequestLog[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<RequestLog | null>(null);
  const latest = useLatest(boundary);
  const query = requestQuery(filters);
  function load(next?: string) {
    const ticket = latest.begin(); setLoading(true); setError('');
    void requestLogs(filters, next).then(page => { if (ticket.isLatest()) { setItems(previous => next ? [...previous, ...page.items] : page.items); setCursor(page.nextCursor); setLoading(false); } }, err => { if (ticket.isLatest()) { setError(err instanceof Error ? err.message : 'Request failed'); setLoading(false); } });
  }
  useEffect(() => { setItems([]); setCursor(null); setSelected(null); load(); return () => latest.invalidate(); }, [boundary, query, latest]);
  const logColumns: DataTableColumn<RequestLog>[] = [
    { key: 'time', header: 'Time', mobileHeader: true, cell: row => <time title={formatDateTitle(row.createdAt)}>{formatDate(row.createdAt)}</time> },
    { key: 'model', header: 'Model', cell: row => <>{row.model}{row.source === 'playground' && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">Playground</span>}</> },
    { key: 'tier', header: 'Tier', cell: row => row.tier ? tierLabel(row.tier) : 'Unavailable' },
    { key: 'status', header: 'Status', mobileHeader: true, cell: row => <StatusBadge status={row.status} /> },
    { key: 'input', header: 'Input tokens', cell: row => row.inputTokens === null ? 'Unavailable' : formatInteger(row.inputTokens) },
    { key: 'output', header: 'Output tokens', cell: row => row.outputTokens === null ? 'Unavailable' : formatInteger(row.outputTokens) },
    { key: 'latency', header: 'Latency', cell: row => row.latencyMs == null ? 'Unavailable' : `${row.latencyMs} ms` },
    { key: 'finish', header: 'Finish reason', cell: row => row.finishReason ?? 'Unavailable' },
    { key: 'details', header: 'Details', cell: row => <Button variant="outline" onClick={() => setSelected(row)}>Details</Button> },
  ];
  return <div className="min-w-0 space-y-6"><PageHeader title="Call history" description="Each API call and the tokens it used." actions={<Button variant="outline" disabled={loading} onClick={() => load()}>Refresh</Button>} />
    {(sessionError || error) && <Notice variant="error">{sessionError || error}</Notice>}{loading && <p role="status">Loading calls...</p>}
    {!loading && !error && items.length === 0 && <EmptyState title="No calls yet" description="No calls match these filters." />}
    {items.length > 0 && <DataTable columns={logColumns} rows={items} getRowKey={row => row.id} rowProps={row => ({ 'data-testid': `call-${row.id}` })} />}
    {cursor && <Button variant="outline" disabled={loading} onClick={() => load(cursor)}>Load more calls</Button>}
    <AlertDialog open={selected !== null} onOpenChange={open => { if (!open) setSelected(null); }}><AlertDialogContent className="max-h-[90vh] overflow-y-auto"><AlertDialogTitle>Request details</AlertDialogTitle><AlertDialogDescription>All recorded request fields.</AlertDialogDescription><dl className="mt-4 space-y-2">{selected && Object.entries(selected).map(([key, value]) => <div className="min-w-0" key={key}><dt className="font-medium">{key}</dt><dd className="flex min-w-0 items-center gap-2 break-all"><span>{value == null ? 'Unavailable' : String(value)}</span>{key === 'generationId' && <CopyButton value={String(value)} label="Copy generation ID" iconOnly />}</dd></div>)}</dl><div className="mt-4"><AlertDialogCancel>Close</AlertDialogCancel></div></AlertDialogContent></AlertDialog>
  </div>;
}

function HistoryUsage({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const { items, nextCursor, loading, error, reload, loadMore } = usePaged(boundary, api.calls);
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <section className="min-w-0 space-y-6">
      <PageHeader title="Call history" description="Each API call and the tokens it used." actions={<Button variant="outline" disabled={loading} onClick={() => void reload()}>Refresh</Button>} />
      {(sessionError || error) && <Notice variant="error">{sessionError || error}</Notice>}
      {loading && <p role="status">Loading calls...</p>}
      {!loading && !error && items.length === 0 && <EmptyState title="No calls yet" description="Create a key to make your first API call." />}
      {items.length > 0 && <DataTable columns={columns} rows={items} getRowKey={call => call.requestId} rowProps={call => ({ 'data-testid': `call-${call.requestId}` })} />}
      {nextCursor && <Button variant="outline" disabled={loading} onClick={() => void loadMore()}>Load more calls</Button>}
    </section>
  </main>;
}
