import { useEffect, useState } from 'react';
import { api, tierLabel, type Call, type Order, type Tier } from '../api.js';
import { formatCredits, formatDate, formatDateTitle, formatIdr } from '../format.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { BalanceStat } from '../ui/balance-stat.js';
import { Button, Card, CopyButton, Countdown, DataTable, EmptyState, Notice, PageHeader, StatusBadge, type DataTableColumn } from '../ui/index.js';

const columns: DataTableColumn<Call>[] = [
  { key: 'time', header: 'Time', mobileHeader: true, cell: call => <time title={formatDateTitle(call.createdAt)}>{formatDate(call.createdAt)}</time> },
  { key: 'model', header: 'Model', cell: call => call.model },
  { key: 'tier', header: 'Tier', cell: call => call.tier ? tierLabel(call.tier) : 'Unavailable' },
  { key: 'status', header: 'Status', mobileHeader: true, cell: call => <StatusBadge status={call.status} /> },
  { key: 'credits', header: 'Tokens used', align: 'right', cell: call => call.creditsDeducted == null ? 'Unavailable' : formatCredits(call.creditsDeducted) },
];

export function Overview({ boundary, checking, error }: VerifiedPortal) {
  const [balance, setBalance] = useState<Record<Tier, string>>();
  const [order, setOrder] = useState<Order>();
  const [calls, setCalls] = useState<Call[]>();
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    let active = true;
    void api.balance().then(value => { if (active && boundary.isCurrent()) setBalance(value.balances); }).catch(() => {});
    void api.orders().then(value => { if (active && boundary.isCurrent()) setOrder(value.items[0]); }).catch(() => {});
    void api.calls().then(value => { if (active && boundary.isCurrent()) setCalls(value.items.slice(0, 5)); }).catch(() => {});
    return () => { active = false; };
  }, []);

  const pending = order?.status === 'pending' && !expired && Date.parse(order.expiresAt) > Date.now();
  const baseUrl = `${location.origin}/v1`;
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <section className="min-w-0 space-y-6">
      <PageHeader title="Your workspace" description="Your tokens, keys and recent API calls." />
      {error && <Notice variant="error">{error}</Notice>}
      {pending && <Notice variant="warning">You have a payment waiting. {formatIdr(order.amountIdr)} · expires in <Countdown until={order.expiresAt} onExpire={() => setExpired(true)} /> <a className="font-bold underline" href="/top-up">Continue payment</a></Notice>}
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <Card className="space-y-4 p-5"><BalanceStat balance={balance} /><p className="text-sm text-muted-foreground">Standard models use 1 token per token processed. Some models cost more.</p><Button asChild><a href="/top-up">Top up</a></Button></Card>
        <Card className="min-w-0 space-y-4 p-5">
          <h2 className="text-xl font-bold">Quick actions</h2>
          <div className="flex flex-wrap gap-2"><Button variant="outline" asChild><a href="/keys">Create a key</a></Button><Button variant="outline" asChild><a href="/usage">View usage</a></Button></div>
          <div className="flex min-w-0 flex-wrap items-center gap-2"><code className="min-w-0 break-all">{baseUrl}</code><CopyButton value={baseUrl} label="Copy base URL" /></div>
        </Card>
      </div>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-bold">Recent calls</h2><Button variant="outline" asChild><a href="/usage">View all</a></Button></div>
        {!calls ? <p>Unavailable</p> : calls.length === 0 ? <EmptyState title="No calls yet. Create a key to start." /> : <DataTable columns={columns} rows={calls} getRowKey={call => call.requestId} rowProps={call => ({ 'data-testid': `recent-call-${call.requestId}` })} />}
      </div>
    </section>
  </main>;
}
