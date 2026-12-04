import React, { useState } from 'react';
import { api, ApiError, tierLabel, type ReconciliationItem } from '../api.js';
import { formatCredits, formatDate, formatIdr } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useMounted } from '../hooks/useMounted.js';
import { usePaged } from '../hooks/usePaged.js';
import { Button, Card, Notice } from '../ui/index.js';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../ui/alert-dialog.js';

type Boundary = { isCurrent(): boolean };
const reasons = {
  mismatch: ['Mismatch', 'The payment did not match this order. It cannot be credited here; refund or contact the customer, then dismiss.'],
  late: ['Late payment', 'Paid after the order expired.'],
  balance_overflow: ['Balance too large', 'Crediting would exceed the balance limit.'],
};
const errors: Record<string, string> = {
  already_resolved: 'Someone already resolved this item. Refresh the list.',
  not_creditable: 'This item cannot be credited. Dismiss it instead.',
  order_already_paid: 'This order is already paid. Dismiss this item.',
  balance_overflow: 'The customer balance is too large to add these tokens right now.',
};

function ReviewItem({ item, boundary, resolved, onDone }: { item: ReconciliationItem; boundary: Boundary; resolved: boolean; onDone: (id: string, message: string) => void }) {
  const [dialog, setDialog] = useState<'credit' | 'dismiss' | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const action = useGuardedAction(boundary);
  const mounted = useMounted();
  const valid = note.trim().length > 0 && note.trim().length <= 500;
  function submit() {
    if (!dialog || (dialog === 'dismiss' && !valid)) return;
    void action.run(async () => {
      setError('');
      try {
        if (dialog === 'credit') await api.creditReconciliation(item.id);
        else await api.dismissReconciliation(item.id, note.trim());
        if (!mounted() || !boundary.isCurrent()) return;
        setDialog(null);
        onDone(item.id, dialog === 'credit' ? 'Tokens credited.' : 'Dismissed.');
      } catch (e) {
        if (mounted() && boundary.isCurrent()) setError(e instanceof ApiError && e.status === 409 && e.serverError && errors[e.serverError] ? errors[e.serverError] : e instanceof Error ? e.message : 'Request failed.');
      }
    });
  }
  return <li><Card className="min-w-0 space-y-3 p-4">
    <div className="flex flex-wrap items-center gap-3"><h3 className="font-bold">{reasons[item.reason][0]}</h3><span>{formatIdr(item.amountIdr)}</span><code className="break-all">{item.orderReference}</code></div>
    <p className="text-sm text-muted-foreground">{reasons[item.reason][1]}</p>
    <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
      <div><dt>Date</dt><dd>{formatDate(item.createdAt)}</dd></div><div><dt>Provider</dt><dd className="break-all">{item.provider}</dd></div>
      {item.order && <><div><dt>Customer</dt><dd className="break-all">{item.order.email}</dd></div><div><dt>Tier</dt><dd>{tierLabel(item.order.tier)}</dd></div><div><dt>Order status</dt><dd>{item.order.status}</dd></div><div><dt>Tokens</dt><dd>{formatCredits(item.order.credits)}</dd></div></>}
      {resolved && item.resolution && <><div><dt>Action</dt><dd>{item.resolution.action === 'credited' ? 'Credited' : 'Dismissed'}</dd></div><div><dt>Note</dt><dd className="break-words">{item.resolution.note || '—'}</dd></div><div><dt>Resolved by</dt><dd className="break-all">{item.resolution.resolvedBy}</dd></div><div><dt>Resolved at</dt><dd>{formatDate(item.resolution.resolvedAt)}</dd></div></>}
    </dl>
    {!resolved && <div className="flex flex-wrap gap-2">{item.canCredit && <Button onClick={() => { setError(''); setDialog('credit'); }}>Credit tokens</Button>}<Button variant="outline" onClick={() => { setError(''); setNote(''); setDialog('dismiss'); }}>Dismiss</Button></div>}
    <AlertDialog open={dialog !== null} onOpenChange={open => { if (!open && !action.pending) setDialog(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{dialog === 'credit' ? `Credit ${formatCredits(item.order?.credits ?? '0')} tokens to ${item.order?.email ?? 'customer'}?` : 'Dismiss this item?'}</AlertDialogTitle><AlertDialogDescription>{dialog === 'credit' ? 'This adds tokens to the customer balance.' : 'Record why this item was dismissed.'}</AlertDialogDescription></AlertDialogHeader>
      {dialog === 'dismiss' && <label className="grid gap-2 text-sm">Note<textarea className="min-h-24 w-full rounded-md border bg-background p-2" value={note} onChange={event => setNote(event.target.value)} /></label>}
      {error && <Notice variant="error">{error}</Notice>}<AlertDialogFooter><AlertDialogCancel disabled={action.pending}>Cancel</AlertDialogCancel><Button disabled={action.pending || (dialog === 'dismiss' && !valid)} onClick={submit}>{dialog === 'credit' ? 'Confirm' : 'Save'}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </Card></li>;
}

function ReviewList({ boundary, state }: { boundary: Boundary; state: 'open' | 'resolved' }) {
  const { items, nextCursor, loading, error, failedAppend, reload, loadMore, updateItems } = usePaged(boundary, cursor => api.ownerReconciliation(state, cursor), true);
  const [notice, setNotice] = useState('');
  return <section className="min-w-0 space-y-4" aria-busy={loading}>
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-bold">Needs review {state === 'open' && !loading && (!error || failedAppend) && <span className="rounded-md border px-2 py-1 text-sm">{items.length} open</span>}</h2><Button variant="outline" disabled={loading} onClick={() => void reload()}>Refresh</Button></div>
    <ReviewToggle state={state} />
    {notice && <p role="status">{notice}</p>}{loading && <p role="status">Loading review items…</p>}{error && <Notice variant="error">Could not load review items: {error}</Notice>}
    {!loading && !error && items.length === 0 && <p>No {state} review items.</p>}
    <ul className="space-y-4">{items.map(item => <ReviewItem key={item.id} item={item} boundary={boundary} resolved={state === 'resolved'} onDone={(id, text) => { updateItems(previous => previous.filter(entry => entry.id !== id)); setNotice(text); }} />)}</ul>
    {nextCursor && <Button variant="outline" disabled={loading} onClick={() => void loadMore()}>Load more</Button>}
  </section>;
}

const ToggleContext = React.createContext<(state: 'open' | 'resolved') => void>(() => {});
function ReviewToggle({ state }: { state: 'open' | 'resolved' }) {
  const setState = React.useContext(ToggleContext);
  return <div className="flex gap-2" aria-label="Review state"><Button variant={state === 'open' ? 'primary' : 'outline'} aria-pressed={state === 'open'} onClick={() => setState('open')}>Open</Button><Button variant={state === 'resolved' ? 'primary' : 'outline'} aria-pressed={state === 'resolved'} onClick={() => setState('resolved')}>Resolved</Button></div>;
}
export function ReconciliationReview({ boundary }: { boundary: Boundary }) {
  const [state, setState] = useState<'open' | 'resolved'>('open');
  return <ToggleContext.Provider value={setState}><ReviewList key={state} state={state} boundary={boundary} /></ToggleContext.Provider>;
}
