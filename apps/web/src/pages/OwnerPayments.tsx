import jsQR from 'jsqr';
import { Upload } from 'lucide-react';
import { DataTable } from '../ui/data-table.js';
import type {VerifiedPortal} from '../usePortalSession.js';
import React, { useEffect, useRef, useState } from 'react';
import { api, ApiError, type OwnerPaymentClaim } from '../api.js';
import { usePaged } from '../hooks/usePaged.js';
import { formatCredits, formatDate, formatIdr } from '../format.js';
import { Button, Card, CopyButton, Field, Notice, PageHeader, StatusBadge } from '../ui/index.js';

const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';

type SessionBoundary = { isCurrent(): boolean };

type ClaimRowProps = {
  claim: OwnerPaymentClaim;
  boundary: SessionBoundary;
  onApproved: (orderId: string) => void;
};

function ClaimRow({ claim, boundary, onApproved }: ClaimRowProps) {
  const [transactionRef, setTransactionRef] = useState('');
  const [amountIdr, setAmountIdr] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const active = useRef(true);

  async function approve(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || !boundary.isCurrent()) return;
    const merchantReference = transactionRef.trim();
    const merchantAmount = Number(amountIdr);
    if (!merchantReference) {
      setError('Enter the merchant transaction reference after checking the merchant record.');
      return;
    }
    if (!Number.isSafeInteger(merchantAmount) || merchantAmount <= 0) {
      setError('Enter the verified merchant amount in IDR.');
      return;
    }
    busy.current = true;
    active.current = true;
    setPending(true);
    setError('');
    setNotice('');
    try {
      setNotice('Submitting approval…');
      await api.approveOwnerClaim(claim.orderId, merchantReference, merchantAmount);
      if (!boundary.isCurrent() || !active.current) return;
      setNotice('Approved after merchant verification.');
      onApproved(claim.orderId);
    } catch (error) {
      if (boundary.isCurrent() && active.current) {
        setNotice('');
        setError(message(error));
      }
    } finally {
      busy.current = false;
      if (boundary.isCurrent() && active.current) setPending(false);
    }
  }

  useEffect(() => () => { active.current = false; }, []);

  return <li data-testid={`claim-${claim.orderId}`}>
    <Card className="min-w-0 space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2"><h3 className="font-bold">Order ID</h3><code className="break-all">{claim.orderId}</code><CopyButton value={claim.orderId} label="Copy order ID" iconOnly /></div>
        <StatusBadge status="claimed" />
      </div>
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <div data-testid="claim-details" className="min-w-0 space-y-4">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Customer</dt><dd className="break-all">{claim.userId}</dd></div>
            <div><dt className="text-muted-foreground">Claimed at</dt><dd>{formatDate(claim.claimedAt)}</dd></div>
            <div><dt className="text-muted-foreground">Claimed amount</dt><dd>{formatIdr(claim.amountIdr)}</dd></div>
            <div><dt className="text-muted-foreground">Tokens</dt><dd>{formatCredits(claim.credits)}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">Customer receipt reference</dt><dd><code className="break-all">{claim.payerReference}</code></dd></div>
          </dl>
          <Notice variant="warning">The customer reference is not evidence of settlement. Check the merchant transaction and customer independently before approving.</Notice>
        </div>
        <form className="min-w-0 space-y-3" onSubmit={approve} aria-busy={pending}>
          <fieldset disabled={pending} className="min-w-0 space-y-3">
            <legend className="font-bold">Merchant verification record</legend>
            <p className="text-sm text-muted-foreground">Enter values copied from the merchant record, not from the customer receipt.</p>
            <Field label="Merchant transaction reference" aria-label={`Merchant transaction reference for ${claim.orderId}`} value={transactionRef} onChange={event => setTransactionRef(event.target.value)} autoComplete="off" />
            <Field label="Verified merchant amount (IDR)" aria-label={`Verified merchant amount for ${claim.orderId}`} type="number" min="1" step="1" value={amountIdr} onChange={event => setAmountIdr(event.target.value)} inputMode="numeric" />
            <Button type="submit" disabled={pending}>{pending ? 'Approving…' : 'Approve verified payment'}</Button>
          </fieldset>
          {notice && <p role="status">{notice}</p>}
          {error && <Notice variant="error">{error}</Notice>}
        </form>
      </div>
    </Card>
  </li>;
}

function Claims({ boundary }: { boundary: SessionBoundary }) {
  const { items: claims, nextCursor, loading, error, failedAppend, reload, loadMore, updateItems } = usePaged(boundary, async cursor => {
    const page = await api.ownerClaims(cursor);
    return { ...page, nextCursor: page.nextCursor ?? null };
  }, true);

  function approved(orderId: string) {
    if (!boundary.isCurrent()) return;
    updateItems(previous => previous.filter(claim => claim.orderId !== orderId));
  }

  return <section className="space-y-4" aria-busy={loading}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">Manual ShopeePay claims</h2>
      <div className="flex flex-wrap items-center gap-3">
        {!loading && (!error || failedAppend) && <span className="text-sm text-muted-foreground">{claims.length} awaiting review</span>}
        <Button variant="outline" onClick={() => void reload()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh claims'}</Button>
      </div>
    </div>
    {loading && <p role="status">Loading claims…</p>}
    {!loading && !error && claims.length === 0 && <p>Queue is clear. No claims are waiting for review.</p>}
    {claims.length > 0 && <ul className="space-y-4" aria-label="Payment claims awaiting review">{claims.map(claim => <ClaimRow key={claim.orderId} claim={claim} boundary={boundary} onApproved={approved} />)}</ul>}
    {nextCursor && <Button variant="outline" onClick={() => void loadMore()} disabled={loading}>{loading ? 'Loading…' : 'Load more claims'}</Button>}
    {error && <Notice variant="error">{error}</Notice>}
  </section>;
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

export function OwnerPayments({session, error, checking, boundary}: VerifiedPortal) {
  return <main key={session.user.id} inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Payment approvals" description="Verify incoming merchant payments before adding customer tokens." />
      {error && <Notice variant="error">{error}</Notice>}
      <MerchantQris boundary={boundary} />
      <Claims boundary={boundary} />
    </div>
  </main>;
}
