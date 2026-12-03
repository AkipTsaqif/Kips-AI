import { api, tierLabel, type Call } from '../api.js';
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

export function Usage({ boundary, checking, error: sessionError }: VerifiedPortal) {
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
