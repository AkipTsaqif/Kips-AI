import type {VerifiedPortal} from '../usePortalSession.js';
import React, { useEffect, useRef, useState } from 'react';
import { api, type OwnerPaymentClaim, type OwnerPaymentClaims } from '../api.js';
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
            <div><dt className="text-muted-foreground">Credits</dt><dd>{formatCredits(claim.credits)}</dd></div>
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
  const [claims, setClaims] = useState<OwnerPaymentClaims>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const active = useRef(true);
  const sequence = useRef(0);

  async function load(reset = true) {
    if (busy.current || !boundary.isCurrent()) return;
    busy.current = true;
    const current = ++sequence.current;
    if (reset) setLoading(true);
    setPending(true);
    setError('');
    try {
      const result = await api.ownerClaims();
      if (boundary.isCurrent() && current === sequence.current) setClaims(result);
    } catch (error) {
      if (boundary.isCurrent() && current === sequence.current) {
        setClaims(undefined);
        setError(message(error));
      }
    } finally {
      busy.current = false;
      if (boundary.isCurrent() && current === sequence.current) {
        setPending(false);
        if (reset) setLoading(false);
      }
    }
  }

  async function loadMore() {
    if (busy.current || !boundary.isCurrent() || !claims?.nextCursor) return;
    busy.current = true;
    const current = ++sequence.current;
    setPending(true);
    setError('');
    try {
      const next = await api.ownerClaims(claims.nextCursor);
      if (boundary.isCurrent() && current === sequence.current) {
        setClaims({ items: [...claims.items, ...next.items], nextCursor: next.nextCursor });
      }
    } catch (error) {
      if (boundary.isCurrent() && current === sequence.current) setError(message(error));
    } finally {
      busy.current = false;
      if (boundary.isCurrent() && current === sequence.current) setPending(false);
    }
  }

  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; sequence.current++; };
  }, []);

  function approved(orderId: string) {
    if (!boundary.isCurrent()) return;
    setClaims(previous => previous && { ...previous, items: previous.items.filter(claim => claim.orderId !== orderId) });
  }

  return <section className="space-y-4" aria-busy={loading || pending}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">Manual ShopeePay claims</h2>
      <div className="flex flex-wrap items-center gap-3">
        {claims && !loading && <span className="text-sm text-muted-foreground">{claims.items.length} awaiting review</span>}
        <Button variant="outline" onClick={() => void load()} disabled={pending}>{pending ? 'Refreshing…' : 'Refresh claims'}</Button>
      </div>
    </div>
    {loading && <p role="status">Loading claims…</p>}
    {!loading && claims && claims.items.length === 0 && <p>Queue is clear. No claims are waiting for review.</p>}
    {claims && claims.items.length > 0 && <ul className="space-y-4" aria-label="Payment claims awaiting review">{claims.items.map(claim => <ClaimRow key={claim.orderId} claim={claim} boundary={boundary} onApproved={approved} />)}</ul>}
    {claims?.nextCursor && <Button variant="outline" onClick={() => void loadMore()} disabled={pending}>{pending ? 'Loading…' : 'Load more claims'}</Button>}
    {error && <Notice variant="error">{error}</Notice>}
  </section>;
}

export function OwnerPayments({session, error, checking, boundary}: VerifiedPortal) {
  return <main key={session.user.id} inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Payment approvals" description="Verify incoming merchant payments before adding customer credits." />
      {error && <Notice variant="error">{error}</Notice>}
      <Claims boundary={boundary} />
    </div>
  </main>;
}
