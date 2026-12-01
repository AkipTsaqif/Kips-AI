import React, { useEffect, useRef, useState } from 'react';
import { api, advanceSessionGeneration, isCurrentSessionGeneration, type OwnerPaymentClaim, type OwnerPaymentClaims, type Session } from '../api.js';
import { Auth } from './CustomerPortal.js';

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
  const busy = useRef(false);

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
    setError('');
    setNotice('');
    try {
      await api.approveOwnerClaim(claim.orderId, merchantReference, merchantAmount);
      if (!boundary.isCurrent()) return;
      setNotice('Approved after merchant verification.');
      onApproved(claim.orderId);
    } catch (error) {
      if (boundary.isCurrent()) setError(message(error));
    } finally {
      busy.current = false;
    }
  }

  return <li className="record" data-testid={`claim-${claim.orderId}`}>
    <div className="claim-summary">
      <div>
        <h3>Order {claim.orderId}</h3>
        <dl>
          <dt>Customer</dt><dd>{claim.userId}</dd>
          <dt>Claimed at</dt><dd>{date(claim.claimedAt)}</dd>
          <dt>Claimed amount</dt><dd>{claim.amountIdr.toLocaleString()} IDR</dd>
          <dt>Credits</dt><dd>{claim.credits}</dd>
          <dt>Customer receipt reference</dt><dd className="break-all">{claim.payerReference}</dd>
        </dl>
      </div>
      <p className="notice notice-warning"><strong>Pending verification.</strong> The customer reference is not evidence of settlement. Check the merchant transaction and customer independently before approving.</p>
    </div>
    <form className="stack owner-approval-form" onSubmit={approve}>
      <fieldset disabled={busy.current}>
        <legend>Merchant verification record</legend>
        <label>Merchant transaction reference<input aria-label={`Merchant transaction reference for ${claim.orderId}`} value={transactionRef} onChange={event => setTransactionRef(event.target.value)} autoComplete="off" placeholder="Enter merchant reference" /></label>
        <label>Verified merchant amount (IDR)<input aria-label={`Verified merchant amount for ${claim.orderId}`} type="number" min="1" step="1" value={amountIdr} onChange={event => setAmountIdr(event.target.value)} placeholder="Enter amount after checking" inputMode="numeric" /></label>
        <button type="submit" disabled={busy.current}>Approve verified payment</button>
      </fieldset>
      <p role="status">{notice}</p><p role="alert">{error}</p>
    </form>
  </li>;
}

function Claims({ boundary }: { boundary: SessionBoundary }) {
  const [claims, setClaims] = useState<OwnerPaymentClaims>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const busy = useRef(false);
  const sequence = useRef(0);

  async function load(reset = true) {
    if (busy.current || !boundary.isCurrent()) return;
    busy.current = true;
    const current = ++sequence.current;
    if (reset) setLoading(true);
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
      if (boundary.isCurrent() && current === sequence.current) setLoading(false);
    }
  }

  async function loadMore() {
    if (busy.current || !boundary.isCurrent() || !claims?.nextCursor) return;
    busy.current = true;
    const current = ++sequence.current;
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
    }
  }

  useEffect(() => {
    void load();
    return () => { sequence.current++; };
  }, []);

  function approved(orderId: string) {
    if (!boundary.isCurrent()) return;
    setClaims(previous => previous && { ...previous, items: previous.items.filter(claim => claim.orderId !== orderId) });
  }

  return <section>
    <div className="section-heading"><div><h2>Manual ShopeePay claims</h2><p>Review customer receipt references against the merchant record. Approval is the owner’s independent verification, not an automatic settlement.</p></div><button type="button" onClick={() => void load()} disabled={busy.current}>Refresh claims</button></div>
    {loading && <p role="status">Loading claims…</p>}
    {!loading && claims && claims.items.length === 0 && <p>No claims are waiting for review.</p>}
    {claims && claims.items.length > 0 && <ul className="stack">{claims.items.map(claim => <ClaimRow key={claim.orderId} claim={claim} boundary={boundary} onApproved={approved} />)}</ul>}
    {claims?.nextCursor && <button type="button" onClick={() => void loadMore()} disabled={busy.current}>Load more claims</button>}
    <p role="alert">{error}</p>
  </section>;
}

export function OwnerPayments() {
  const [session, setSession] = useState<Session | undefined>();
  const [error, setError] = useState('');
  const generation = useRef(0);

  function newBoundary(): SessionBoundary {
    const boundaryGeneration = ++generation.current;
    advanceSessionGeneration();
    return { isCurrent: () => boundaryGeneration === generation.current };
  }

  async function refresh() {
    const boundary = newBoundary();
    // Recheck on focus, but keep a signed-out form mounted while it is pending.
    // Signed-in screens still disappear immediately until the account is verified.
    setSession(previous => previous === null ? null : undefined);
    setError('');
    try {
      const verified = await api.session();
      if (boundary.isCurrent()) setSession(verified && Date.parse(verified.session?.expiresAt ?? '') > Date.now() ? verified : null);
    } catch (error) {
      if (boundary.isCurrent()) setError(message(error));
    }
  }

  useEffect(() => {
    void refresh();
    const revalidate = () => { void refresh(); };
    const visible = () => { if (document.visibilityState === 'visible') revalidate(); };
    const storage = (event: StorageEvent) => { if (event.key === 'portal:session-change') revalidate(); };
    const unauthorized = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      if (detail === undefined || isCurrentSessionGeneration(detail)) revalidate();
    };
    window.addEventListener('portal:unauthorized', unauthorized);
    window.addEventListener('focus', revalidate);
    window.addEventListener('storage', storage);
    document.addEventListener('visibilitychange', visible);
    return () => {
      generation.current++;
      advanceSessionGeneration();
      window.removeEventListener('portal:unauthorized', unauthorized);
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('storage', storage);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const expiry = Date.parse(session.session?.expiresAt ?? '');
    let timer: number;
    function schedule() {
      const remaining = expiry - Date.now();
      if (remaining > 0) timer = window.setTimeout(schedule, Math.min(remaining, 0x7fffffff));
      else void refresh();
    }
    schedule();
    return () => window.clearTimeout(timer);
  }, [session]);

  if (session === undefined) return <main className="shell"><p role="status">{error || 'Loading account…'}</p>{error && <button onClick={refresh}>Retry</button>}</main>;
  if (!session) return <Auth onLogin={refresh} />;
  const accountGeneration = generation.current;
  const boundary: SessionBoundary = { isCurrent: () => generation.current === accountGeneration };
  return <main key={session.user.id} className="shell">
    <header><h1>Kips AI owner portal</h1><nav aria-label="Portal navigation"><a href="/">Customer portal</a><a href="/owner/payments" aria-current="page">Owner payments</a><a href="/owner/pricing">Owner pricing</a></nav><p>Signed in as {session.user.email}</p><button onClick={async () => { try { advanceSessionGeneration(); generation.current++; setSession(undefined); await api.auth('sign-out', {}); localStorage.setItem('portal:session-change', String(Date.now())); void refresh(); } catch (error) { setError(message(error)); void refresh(); } }}>Sign out</button><p role="alert">{error}</p></header>
    <Claims boundary={boundary} />
  </main>;
}
