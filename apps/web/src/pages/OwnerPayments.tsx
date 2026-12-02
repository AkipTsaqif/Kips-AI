import { Auth as OwnerAuth } from './CustomerPortal.js';
import {usePortalSession} from '../usePortalSession.js';
import React, { useEffect, useRef, useState } from 'react';
import { api, type OwnerPaymentClaim, type OwnerPaymentClaims } from '../api.js';

const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';
const date = (value: string) => new Date(value).toLocaleString();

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

  return <li className="record rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none" data-testid={`claim-${claim.orderId}`}>
    <div className="claim-summary grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow mb-1 text-[11px] font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Pending claim</p>
            <h3 className="break-all text-base font-bold text-neutral-950 dark:text-neutral-50">Order {claim.orderId}</h3>
          </div>
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-bold text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">Awaiting verification</span>
        </div>
        <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs font-bold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">Customer</dt><dd className="mt-0.5 break-all text-neutral-800 dark:text-neutral-200">{claim.userId}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">Claimed at</dt><dd className="mt-0.5 text-neutral-800 dark:text-neutral-200">{date(claim.claimedAt)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">Claimed amount</dt><dd className="mt-0.5 text-neutral-800 dark:text-neutral-200">{claim.amountIdr.toLocaleString()} IDR</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">Credits</dt><dd className="mt-0.5 text-neutral-800 dark:text-neutral-200">{claim.credits}</dd></div>
          <div className="sm:col-span-2"><dt className="text-xs font-bold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">Customer receipt reference</dt><dd className="mt-0.5 break-all font-mono text-xs text-neutral-800 dark:text-neutral-200">{claim.payerReference}</dd></div>
        </dl>
      </div>
      <div className="notice notice-warning rounded-md border border-amber-300/80 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
        <p className="font-bold">Independent merchant check required</p>
        <p className="mt-1">The customer reference is not evidence of settlement. Check the merchant transaction and customer independently before approving.</p>
      </div>
    </div>
    <form className="workspace-card mt-4 rounded-md border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950" onSubmit={approve} aria-busy={pending}>
      <fieldset disabled={pending} className="space-y-3">
        <legend className="px-1 text-sm font-bold text-neutral-950 dark:text-neutral-50">Merchant verification record</legend>
        <p className="text-xs text-neutral-600 dark:text-neutral-400">Enter values copied from the merchant record, not from the customer receipt.</p>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,15rem)_auto] sm:items-end">
          <label className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Merchant transaction reference<input aria-label={`Merchant transaction reference for ${claim.orderId}`} className="mt-1 border-neutral-300 bg-white text-neutral-950 placeholder:text-neutral-400 focus-visible:ring-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus-visible:ring-neutral-200" value={transactionRef} onChange={event => setTransactionRef(event.target.value)} autoComplete="off" placeholder="Enter merchant reference" /></label>
          <label className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Verified merchant amount (IDR)<input aria-label={`Verified merchant amount for ${claim.orderId}`} className="mt-1 border-neutral-300 bg-white text-neutral-950 placeholder:text-neutral-400 focus-visible:ring-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus-visible:ring-neutral-200" type="number" min="1" step="1" value={amountIdr} onChange={event => setAmountIdr(event.target.value)} placeholder="Enter amount after checking" inputMode="numeric" /></label>
          <button type="submit" disabled={pending}>{pending ? 'Approving…' : 'Approve verified payment'}</button>
        </div>
      </fieldset>
      {pending && <p role="status" className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">Reviewing merchant verification…</p>}
      {!pending && notice && <p role="status" className="mt-3 text-sm text-neutral-700 dark:text-neutral-300">{notice}</p>}
      {error && <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{error}</p>}
    </form>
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

  return <section className="workspace-card rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none sm:p-5" aria-busy={loading || pending}>
    <div className="workspace-header mb-4 flex flex-col gap-3 border-b border-neutral-200 pb-4 dark:border-neutral-800 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <p className="eyebrow mb-1 text-xs font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Payments / review queue</p>
        <h2>Manual ShopeePay claims</h2>
        <p className="mt-1 max-w-3xl text-sm text-neutral-600 dark:text-neutral-400">Review customer receipt references against the merchant record. Approval is the owner’s independent verification, not an automatic settlement.</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {claims && !loading && <span className="text-xs text-neutral-500 dark:text-neutral-400">{claims.items.length} awaiting review</span>}
        <button type="button" onClick={() => void load()} disabled={pending}>{pending ? 'Refreshing…' : 'Refresh claims'}</button>
      </div>
    </div>
    {loading && <p role="status" className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400"><span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-neutral-300 border-t-neutral-900 dark:border-neutral-700 dark:border-t-neutral-100" />Loading claims…</p>}
    {!loading && claims && claims.items.length === 0 && <div className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-5 text-sm text-neutral-600 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-400"><p className="font-semibold text-neutral-900 dark:text-neutral-100">Queue is clear.</p><p className="mt-1">No claims are waiting for review.</p></div>}
    {claims && claims.items.length > 0 && <ul className="stack" aria-label="Payment claims awaiting review">{claims.items.map(claim => <ClaimRow key={claim.orderId} claim={claim} boundary={boundary} onApproved={approved} />)}</ul>}
    {claims?.nextCursor && <button type="button" onClick={() => void loadMore()} disabled={pending}>{pending ? 'Loading…' : 'Load more claims'}</button>}
    {error && <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{error}</p>}
  </section>;
}

export function OwnerPayments() {
  const {session, error, setError, refresh, checking, clear, boundary} = usePortalSession();
  if (session === undefined) return <main className="shell mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8"><p role="status" className="rounded-lg border border-neutral-200 bg-white p-4 text-sm text-neutral-600 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400 dark:shadow-none">{error || 'Loading account…'}</p>{error && <button onClick={refresh}>Retry</button>}</main>;
  if (!session) return <OwnerAuth onLogin={refresh} />;
  return <main key={session.user.id} inert={checking} aria-busy={checking} style={checking ? {visibility: 'hidden'} : undefined} className="shell mx-auto w-full max-w-6xl space-y-5 p-4 text-neutral-950 dark:text-neutral-50 sm:p-6 lg:p-8">
    <header className="workspace-header flex flex-col gap-4 rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none sm:flex-row sm:items-start sm:justify-between sm:p-5">
      <div>
        <p className="eyebrow mb-1 text-xs font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Owner workspace / payments</p>
        <h1>Payment approvals</h1>
        <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">Verify incoming merchant payments before adding customer credits.</p>
      </div>
      <div className="flex flex-col items-start gap-2 text-sm sm:items-end">
        <p className="text-neutral-600 dark:text-neutral-400">Signed in as <span className="font-semibold text-neutral-900 dark:text-neutral-100">{session.user.email}</span></p>
        <button type="button" onClick={async () => { try { clear(); await api.auth('sign-out', {}); localStorage.setItem('portal:session-change', String(Date.now())); void refresh(); } catch (error) { setError(message(error)); void refresh(); } }}>Sign out</button>
      </div>
      {error && <p role="alert" className="basis-full rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{error}</p>}
    </header>
    <Claims boundary={boundary} />
  </main>;
}
