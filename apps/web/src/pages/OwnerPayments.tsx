import { ReconciliationReview } from './ReconciliationReview.js';
import jsQR from 'jsqr';
import { Upload } from 'lucide-react';
import { DataTable } from '../ui/data-table.js';
import type {VerifiedPortal} from '../usePortalSession.js';
import React, { useEffect, useRef, useState } from 'react';
import { api, tierLabel, ApiError, type OwnerPaymentOrder } from '../api.js';
import { usePaged } from '../hooks/usePaged.js';
import { formatCredits, formatDate, formatIdr } from '../format.js';
import { Button, Card, CopyButton, Field, Notice, PageHeader, StatusBadge } from '../ui/index.js';

const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';

type SessionBoundary = { isCurrent(): boolean };

type OrderRowProps = {
  item: OwnerPaymentOrder;
  boundary: SessionBoundary;
  onApproved: (orderId: string) => void;
};

const approvalErrors: Record<string, string> = {
  amount_mismatch: 'The amount does not match this order. Refresh the list and try again.',
  transaction_reference_used: 'This merchant transaction ID was already used for another order.',
  review_required: 'This order was flagged for review and cannot be approved here.',
  balance_overflow: 'The customer balance is too large to add these tokens right now.',
};

function OrderRow({ item, boundary, onApproved }: OrderRowProps) {
  const [transactionRef, setTransactionRef] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const active = useRef(true);

  async function approve(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || !boundary.isCurrent()) return;
    busy.current = true;
    active.current = true;
    setPending(true);
    setError('');
    setNotice('Approving…');
    try {
      await api.approveOwnerOrder(item.orderId, item.amountIdr, transactionRef.trim() || undefined);
      if (!boundary.isCurrent() || !active.current) return;
      setNotice('Approved. Tokens added.');
      onApproved(item.orderId);
    } catch (error) {
      if (boundary.isCurrent() && active.current) {
        setNotice('');
        setError(error instanceof ApiError && error.serverError && approvalErrors[error.serverError] ? approvalErrors[error.serverError] : message(error));
      }
    } finally {
      busy.current = false;
      if (boundary.isCurrent() && active.current) setPending(false);
    }
  }

  useEffect(() => () => { active.current = false; }, []);
  const status = item.claimedAt ? 'claimed' : Date.parse(item.expiresAt) > Date.now() ? 'pending' : 'expired';

  return <li data-testid={`order-${item.orderId}`}>
    <Card className="min-w-0 space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-3"><span className="text-2xl font-bold" data-testid="order-amount">{formatIdr(item.amountIdr)}</span><span className="rounded-md border px-2 py-1 text-sm">{tierLabel(item.tier ?? 'regular')}</span><code className="text-sm">{item.reference}</code></div>
        <StatusBadge status={status} />
      </div>
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <dl data-testid="order-details" className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Customer</dt><dd className="break-all">{item.email}</dd></div>
          <div><dt className="text-muted-foreground">Tokens</dt><dd>{formatCredits(item.credits)}</dd></div>
          <div><dt className="text-muted-foreground">Created</dt><dd>{formatDate(item.createdAt)}</dd></div>
          <div><dt className="text-muted-foreground">Customer said paid</dt><dd>{item.claimedAt ? formatDate(item.claimedAt) : 'Not yet'}</dd></div>
          {item.uniqueCodeIdr > 0 && <div className="sm:col-span-2"><dt className="text-muted-foreground">Amount breakdown</dt><dd>{formatIdr(item.baseAmountIdr)} + {formatIdr(item.uniqueCodeIdr)} unique code</dd></div>}
          {item.payerReference && <div className="sm:col-span-2"><dt className="text-muted-foreground">Customer receipt reference (old flow)</dt><dd><code className="break-all">{item.payerReference}</code></dd></div>}
        </dl>
        <form className="min-w-0 space-y-3" onSubmit={approve} aria-busy={pending}>
          <fieldset disabled={pending || item.reviewRequired} className="min-w-0 space-y-3">
            <legend className="text-sm text-muted-foreground">Find an incoming payment of exactly <strong className="text-foreground">{formatIdr(item.amountIdr)}</strong> in your ShopeePay merchant app, then approve.</legend>
            <Field label="Merchant transaction ID (optional)" aria-label={`Merchant transaction ID for ${item.reference}`} value={transactionRef} onChange={event => setTransactionRef(event.target.value)} autoComplete="off" hint="Saved for your records. The same ID can't be used twice." />
            <Button type="submit">{pending ? 'Approving…' : `Approve ${formatIdr(item.amountIdr)}`}</Button>
          </fieldset>
          {item.reviewRequired && <Notice variant="warning">Flagged for review under the old receipt flow. It can't be approved here.</Notice>}
          {notice && <p role="status">{notice}</p>}
          {error && <Notice variant="error">{error}</Notice>}
        </form>
      </div>
    </Card>
  </li>;
}

function Orders({ boundary }: { boundary: SessionBoundary }) {
  const { items, nextCursor, loading, error, failedAppend, reload, loadMore, updateItems } = usePaged(boundary, async cursor => {
    const page = await api.ownerPaymentOrders(cursor);
    return { ...page, nextCursor: page.nextCursor ?? null };
  }, true);

  function approved(orderId: string) {
    if (!boundary.isCurrent()) return;
    updateItems(previous => previous.filter(item => item.orderId !== orderId));
  }
  const claimed = items.filter(item => item.claimedAt).length;

  return <section className="space-y-4" aria-busy={loading}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">Open top-ups</h2>
      <div className="flex flex-wrap items-center gap-3">
        {!loading && (!error || failedAppend) && <span className="text-sm text-muted-foreground">{claimed} marked paid · {items.length} open</span>}
        <Button variant="outline" onClick={() => void reload()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</Button>
      </div>
    </div>
    <p className="text-sm text-muted-foreground">Each order has a unique amount. When a payment arrives, match it here by the exact amount. Orders the customer marked as paid are labelled <em>claimed</em>.</p>
    {loading && <p role="status">Loading orders…</p>}
    {!loading && !error && items.length === 0 && <p>Queue is clear. No top-ups are waiting.</p>}
    {items.length > 0 && <ul className="space-y-4" aria-label="Open top-ups">{items.map(item => <OrderRow key={item.orderId} item={item} boundary={boundary} onApproved={approved} />)}</ul>}
    {nextCursor && <Button variant="outline" onClick={() => void loadMore()} disabled={loading}>{loading ? 'Loading…' : 'Load more'}</Button>}
    {error && <Notice variant="error">{error}</Notice>}
  </section>;
}

function PaymentContact({ boundary }: { boundary: SessionBoundary }) {
  const [current, setCurrent] = useState<string | null | undefined>(undefined);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);
  const active = useRef(true);
  const edited = useRef(false);

  useEffect(() => {
    active.current = true;
    void api.ownerPaymentContact().then(result => {
      if (!active.current || !boundary.isCurrent()) return;
      setCurrent(result.whatsappNumber);
      // A late load must not overwrite what the owner already typed.
      if (!edited.current) setValue(result.whatsappNumber ?? '');
    }).catch(error => { if (active.current && boundary.isCurrent()) setError(message(error)); });
    return () => { active.current = false; };
  }, [boundary]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (pending || !boundary.isCurrent()) return;
    setPending(true); setError(''); setSaved(false);
    try {
      const result = await api.setOwnerPaymentContact(value.trim());
      if (active.current && boundary.isCurrent()) { edited.current = false; setCurrent(result.whatsappNumber); setValue(result.whatsappNumber ?? ''); setSaved(true); }
    } catch (error) {
      if (active.current && boundary.isCurrent()) setError(error instanceof ApiError && error.status === 400 && error.serverError ? error.serverError : message(error));
    } finally { if (active.current && boundary.isCurrent()) setPending(false); }
  }

  return <Card className="min-w-0 space-y-4 p-4">
    <h2 className="text-xl font-bold">Payment confirmations</h2>
    {current === null && <Notice variant="warning" role="note">No WhatsApp number set. Customers won't see a "Confirm via WhatsApp" button.</Notice>}
    <form className="max-w-md space-y-3" onSubmit={save} aria-busy={pending}>
      <Field label="WhatsApp number" inputMode="tel" placeholder="6281234567890" value={value} onChange={event => { edited.current = true; setValue(event.target.value); setSaved(false); }} hint="Country code first. 08… is converted to 628…. Leave empty to turn it off." />
      <Button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save number'}</Button>
    </form>
    {saved && <p role="status">Saved.</p>}
    {error && <Notice variant="error">{error}</Notice>}
  </Card>;
}

function MerchantQris({ boundary }: { boundary: SessionBoundary }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.merchantQris>> | null>(null);
  const [payload, setPayload] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const active = useRef(true);
  const readSequence = useRef(0);
  const uploadSequence = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    active.current = true;
    const sequence = ++readSequence.current;
    void api.merchantQris().then(result => {
      if (active.current && boundary.isCurrent() && sequence === readSequence.current) setData(result);
    }).catch(error => {
      if (active.current && boundary.isCurrent() && sequence === readSequence.current) setError(message(error));
    });
    return () => { active.current = false; readSequence.current++; uploadSequence.current++; };
  }, [boundary]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || !boundary.isCurrent()) return;
    busy.current = true;
    const sequence = ++readSequence.current;
    uploadSequence.current++;
    setPending(true);
    setError('');
    try {
      await api.setMerchantQris(payload);
      const result = await api.merchantQris();
      if (active.current && boundary.isCurrent() && sequence === readSequence.current) { setData(result); setPayload(''); }
    } catch (error) {
      if (active.current && boundary.isCurrent()) setError(error instanceof ApiError && error.status === 400 && error.serverError ? error.serverError : message(error));
    } finally {
      busy.current = false;
      if (active.current && boundary.isCurrent()) setPending(false);
    }
  }

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    const sequence = ++uploadSequence.current;
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Use a PNG, JPEG, or WebP image.');
      if (file.size > 10 * 1024 * 1024) throw new Error('Image must be 10 MB or smaller.');
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement('canvas');
        if (!bitmap.width || !bitmap.height || bitmap.width > 12000 || bitmap.height > 12000 || bitmap.width * bitmap.height > 40000000) throw new Error('Image dimensions are too large.');
        const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Unable to read image.');
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(image.data, image.width, image.height);
        if (!decoded) throw new Error('No QR code found in this image.');
        if (active.current && boundary.isCurrent() && sequence === uploadSequence.current) { setPayload(decoded.data); setError(''); }
      } finally { bitmap.close(); }
    } catch (error) {
      if (active.current && boundary.isCurrent() && sequence === uploadSequence.current) setError(message(error));
    }
  }

  return <Card className="min-w-0 space-y-4 p-4">
    <h2 className="text-xl font-bold">Payment QR code</h2>
    {data?.usingDemo && <Notice variant="warning" role="note">Demo QR in use. Customers cannot pay it. Upload your ShopeePay static QRIS.</Notice>}
    {data?.current && <p>{data.current.merchantName} · {data.current.merchantCity} · {formatDate(data.current.effectiveAt)}</p>}
    <form className="space-y-3" onSubmit={save} aria-busy={pending}>
      <label className="grid gap-2 font-medium">QRIS text<textarea className="min-h-24 w-full rounded-md border border-border bg-background px-3 py-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={payload} onChange={event => { uploadSequence.current++; setPayload(event.target.value); }} maxLength={512} /></label>
      <div><Button type="button" variant="secondary" onClick={() => fileInput.current?.click()}><Upload aria-hidden="true" />Upload QR image</Button><input ref={fileInput} className="sr-only" tabIndex={-1} aria-label="Upload QR image" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => void upload(event)} /></div>
      <Button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save QR code'}</Button>
    </form>
    {error && <Notice variant="error">{error}</Notice>}
    {data && data.history.length > 0 && <DataTable rows={data.history} getRowKey={row => row.version} columns={[
      { key: 'version', header: 'Version', cell: row => row.version },
      { key: 'merchant', header: 'Merchant', cell: row => row.merchantName },
      { key: 'effective', header: 'Effective at', cell: row => formatDate(row.effectiveAt) },
    ]} />}
  </Card>;
}

function ProviderOrders({ boundary }: { boundary: SessionBoundary }) {
  const { items, nextCursor, loading, error, loadMore } = usePaged(boundary, async cursor => {
    const page = await api.ownerProviderOrders(cursor);
    return { items: page.orders, nextCursor: page.nextCursor };
  }, true);
  return <section className="space-y-4" aria-busy={loading}>
    <h2 className="text-xl font-bold">SumoPod payments</h2>
    {error && <Notice variant="error">{error}</Notice>}
    <DataTable rows={items} getRowKey={item => item.id} columns={[
      { key: 'date', header: 'Date', cell: item => formatDate(item.createdAt) },
      { key: 'reference', header: 'Reference', cell: item => item.reference },
      { key: 'tier', header: 'Tier', cell: item => tierLabel(item.tier) },
      { key: 'amount', header: 'Amount', cell: item => formatIdr(item.amountIdr) },
      { key: 'fee', header: 'Fee charged', cell: item => formatIdr(item.surchargeIdr) },
      { key: 'realFee', header: 'Real fee', cell: item => item.providerFeeIdr === null ? '—' : formatIdr(item.providerFeeIdr) },
      { key: 'net', header: 'Net', cell: item => item.providerNetIdr === null ? '—' : formatIdr(item.providerNetIdr) },
      { key: 'status', header: 'Status', cell: item => <><StatusBadge status={item.status} /> {item.feeShortfall && <span className="rounded-md border border-amber-500 px-2 py-1 text-sm text-amber-700 dark:text-amber-300">Fee shortfall</span>}</> },
    ]} />
    {nextCursor && <Button variant="secondary" disabled={loading} onClick={() => void loadMore()}>Load more payments</Button>}
  </section>;
}

export function OwnerPayments({session, error, checking, boundary}: VerifiedPortal) {
  const [provider, setProvider] = useState<string>();
  const [providerError, setProviderError] = useState('');
  useEffect(() => {
    let active = true;
    void api.options().then(result => { if (active && boundary.isCurrent()) setProvider(result.provider === 'shopeepay-manual' ? 'manual' : result.provider); }, err => { if (active && boundary.isCurrent()) { if (err instanceof ApiError && err.status === 404) setProvider('manual'); else setProviderError(message(err)); } });
    return () => { active = false; };
  }, [boundary]);
  return <main key={session.user.id} inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Payment approvals" description={provider === 'sumopod' ? 'Review SumoPod payments.' : "Match incoming ShopeePay payments by amount, then add the customer's tokens."} />
      {(error || providerError) && <Notice variant="error">{error || providerError}</Notice>}
      <ReconciliationReview boundary={boundary} />
      {provider === 'sumopod' && <ProviderOrders boundary={boundary} />}
      {provider === 'manual' && <><Orders boundary={boundary} /><PaymentContact boundary={boundary} /><MerchantQris boundary={boundary} /></>}
    </div>
  </main>;
}
