import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api, advanceSessionGeneration, isCurrentSessionGeneration, type Call, type Key, type Order, type Page, type Session } from '../api.js';

const message = (e: unknown) => e instanceof Error ? e.message : 'Request failed.';
const unavailable = (value: string | number | null) => value === null ? 'Unavailable' : value;
const date = (value: string) => new Date(value).toLocaleString();

type SessionBoundary = { isCurrent(): boolean };

export function Auth({ onLogin }: { onLogin: () => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(new URLSearchParams(location.search).has('token') ? 'reset' : 'login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [name, setName] = useState(''); const [notice, setNotice] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setNotice('');
    try {
      if (mode === 'login') { await api.auth('sign-in/email', { email, password }); setPassword(''); onLogin(); }
      if (mode === 'register') { await api.auth('sign-up/email', { name, email, password }); setPassword(''); setNotice('Check your email to verify your account before signing in.'); }
      if (mode === 'forgot') { await api.auth('request-password-reset', { email, redirectTo: `${location.origin}/reset` }); setNotice('If the account exists, a reset email will be sent.'); }
      if (mode === 'reset') { await api.auth('reset-password', { token: new URLSearchParams(location.search).get('token'), newPassword: password }); setPassword(''); history.replaceState(null, '', '/'); setMode('login'); setNotice('Password reset. Sign in again.'); onLogin(); }
    } catch (err) { setNotice(message(err)); }
  }
  async function google() { try { const result = await api.auth<{ url: string }>('sign-in/social', { provider: 'google', callbackURL: location.origin }); location.assign(result.url); } catch (err) { setNotice(message(err)); } }
  return <main className="shell"><h1>Kips AI</h1><h2>{mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Reset password' : 'Choose a new password'}</h2><form onSubmit={submit} className="stack">
    {mode === 'register' && <label>Name<input required value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>}
    {mode !== 'reset' && <label>Email<input required type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" /></label>}
    {mode !== 'forgot' && <label>Password<input required type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>}
    <button type="submit">{mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Reset password'}</button></form>
    {mode === 'login' && <><button onClick={google}>Sign in with Google</button><button onClick={async () => { if (!email) { setNotice('Enter your email first.'); return; } try { await api.auth('send-verification-email', { email, callbackURL: location.origin }); setNotice('If the account needs verification, an email will be sent.'); } catch (e) { setNotice(message(e)); } }}>Resend verification email</button></>}
    <nav aria-label="Portal navigation"><a href="/">Customer portal</a><a href="/owner/payments">Owner payments</a><a href="/owner/pricing">Owner pricing</a></nav><nav aria-label="Account options"><button onClick={() => { setMode('login'); setNotice(''); }}>Sign in</button><button onClick={() => { setMode('register'); setNotice(''); }}>Create account</button><button onClick={() => { setMode('forgot'); setNotice(''); }}>Forgot password</button></nav><p role="status">{notice}</p></main>;
}

function Keys({ boundary }: { boundary: SessionBoundary }) {
  const [keys, setKeys] = useState<Key[]>([]); const [secret, setSecret] = useState(''); const [error, setError] = useState('');
  const alive = useRef(true); const sequence = useRef(0); const busy = useRef(false); const [pending, setPending] = useState(false);
  async function load() { const current = ++sequence.current; try { const result = await api.keys(); if (alive.current && boundary.isCurrent() && current === sequence.current) setKeys(result); } catch (e) { if (alive.current && boundary.isCurrent() && current === sequence.current) setError(message(e)); } }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; sequence.current++; }; }, []);
  async function action(run: () => Promise<void>) { if (busy.current || !boundary.isCurrent()) return; busy.current = true; setPending(true); setError(''); try { await run(); } catch (e) { if (alive.current && boundary.isCurrent()) setError(message(e)); } finally { busy.current = false; if (alive.current) setPending(false); } }
  return <section><h2>API keys</h2><p>Copy a new key now. It will not be shown again.</p><button disabled={pending} onClick={() => void action(async () => { setSecret(''); const created = await api.createKey(); if (!alive.current || !boundary.isCurrent()) return; setSecret(created.key); await load(); })}>Create key</button>
    {secret && <div role="status"><p>New key (shown once):</p><code className="break-all">{secret}</code><button onClick={() => setSecret('')}>Dismiss key</button></div>}
    <ul>{keys.map(key => <li key={key.id}><code>{key.id}</code> · {date(key.created_at)} · {key.revoked_at ? 'Revoked' : 'Active'} {!key.revoked_at && <button disabled={pending} onClick={() => void action(async () => { await api.revokeKey(key.id); if (alive.current && boundary.isCurrent()) await load(); })}>Revoke</button>}</li>)}</ul><p role="alert">{error}</p></section>;
}

function ManualPaymentOrder({ boundary, order, now, onOrder, onError }: { boundary: SessionBoundary; order: Order; now: number; onOrder: (order: Order) => void; onError: (error: string) => void }) {
  const [payerReference, setPayerReference] = useState('');
  const busy = useRef(false);
  const sequence = useRef(0);
  const active = () => boundary.isCurrent();

  useEffect(() => {
    setPayerReference('');
    sequence.current++;
  }, [order.id]);

  async function refresh() {
    if (!active()) return;
    const current = ++sequence.current;
    onError('');
    try {
      const result = await api.order(order.id);
      if (active() && current === sequence.current) onOrder(result);
    } catch (error) {
      if (active() && current === sequence.current) onError(message(error));
    }
  }

  async function claim(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || !active() || order.status !== 'pending') return;
    const reference = payerReference.trim();
    if (!reference) {
      onError('Enter the ShopeePay receipt transaction reference.');
      return;
    }
    busy.current = true;
    const current = ++sequence.current;
    onError('');
    try {
      await api.claimOrder(order.id, reference);
      if (!active() || current !== sequence.current) return;
      const result = await api.order(order.id);
      if (active() && current === sequence.current) onOrder(result);
    } catch (error) {
      if (active() && current === sequence.current) onError(message(error));
    } finally {
      busy.current = false;
    }
  }

  const manual = order.manualReview === true;
  const expiredByClock = order.status === 'pending' && Number.isFinite(Date.parse(order.expiresAt)) && Date.parse(order.expiresAt) <= now;
  return <div className="payment-order">
    <p>Payment {order.id}: {order.status} · {order.amountIdr.toLocaleString()} IDR · {order.credits} credits · expires {date(order.expiresAt)}</p>
    {manual ? <div className="manual-payment">
      <h3>ShopeePay manual review</h3>
      {order.status === 'pending' && !expiredByClock && <>
        {order.qrisPayload && <QRCodeSVG value={order.qrisPayload} marginSize={4} size={256} title="Scan to pay with QRIS" />}
        <p>Complete the ShopeePay payment using the instructions for this order. After paying, enter the transaction reference shown on your ShopeePay receipt.</p>
        <p className="notice notice-warning"><strong>Important:</strong> the receipt reference is a payer-submitted reference, not evidence that settlement has been verified. An owner will check the merchant transaction and customer independently.</p>
        <form className="stack" onSubmit={claim}>
          <label>ShopeePay receipt transaction reference<input value={payerReference} onChange={event => setPayerReference(event.target.value)} autoComplete="off" placeholder="Enter the reference from your receipt" /></label>
          <button type="submit" disabled={busy.current || !payerReference.trim()}>Submit receipt reference</button>
        </form>
      </>}
      {expiredByClock && <p role="status">This payment may have expired. Refresh before submitting a receipt reference.</p>}
      {order.status === 'claimed' && <p role="status">Receipt reference submitted. Your payment remains pending while the owner independently verifies the merchant transaction.</p>}
      {order.status === 'paid' && <p role="status">Payment approved. Your credits are available.</p>}
      {order.status === 'expired' && <p role="status">This payment expired. Create a new payment to try again.</p>}
    </div> : order.status === 'pending' && order.qrisPayload && Date.parse(order.expiresAt) > now ? <QRCodeSVG value={order.qrisPayload} marginSize={4} size={256} title="Scan to pay with QRIS" /> : <p>Scan instructions unavailable.</p>}
    <button type="button" onClick={() => void refresh()}>Refresh payment</button>
  </div>;
}

function Payments({ boundary }: { boundary: SessionBoundary }) {
  const [balance, setBalance] = useState<string>(); const [options, setOptions] = useState<Awaited<ReturnType<typeof api.options>>>(); const [amount, setAmount] = useState(''); const [quote, setQuote] = useState<Awaited<ReturnType<typeof api.quote>>>(); const [order, setOrder] = useState<Order>(); const [orders, setOrders] = useState<Page<Order>>(); const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const balanceRequest = useRef(0); const ordersSequence = useRef(0); const ordersBusy = useRef(false); const quoteSequence = useRef(0); const orderSequence = useRef(0); const quoteBusy = useRef(false); const orderBusy = useRef(false);
  const active = () => boundary.isCurrent();
  async function load() {
    const balanceSequence = ++balanceRequest.current; const historySequence = ++ordersSequence.current;
    const results = await Promise.allSettled([api.balance(), api.options(), api.orders()] as const);
    if (!active()) return;
    if (results[0].status === 'fulfilled' && balanceSequence === balanceRequest.current) setBalance(results[0].value.availableCredits);
    if (results[1].status === 'fulfilled') setOptions(results[1].value);
    if (results[2].status === 'fulfilled' && historySequence === ordersSequence.current) setOrders(results[2].value);
    if (results.some(r => r.status === 'rejected')) setError('Some payment data is unavailable. Please try again later.');
  }
  function clearQuote() { quoteSequence.current++; orderSequence.current++; setQuote(undefined); }
  useEffect(() => { void load(); return () => { orderSequence.current++; ordersSequence.current++; balanceRequest.current++; quoteSequence.current++; }; }, []);
  useEffect(() => { if (!order && !quote) return; setNow(Date.now()); const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, [order, quote]);
  return <section><h2>Balance and top-up</h2><p>Available credits: <strong>{balance ?? 'Unavailable'}</strong></p>{options && <><div className="flex flex-wrap gap-2">{options.presetAmountsIdr.map(n => <button key={n} onClick={() => { setAmount(String(n)); clearQuote(); }}>{n.toLocaleString()} IDR</button>)}</div><form onSubmit={async e => { e.preventDefault(); if (quoteBusy.current || !active()) return; quoteBusy.current = true; const sequence = ++quoteSequence.current; setError(''); setQuote(undefined); try { const result = await api.quote(Number(amount)); if (active() && sequence === quoteSequence.current) { setNow(Date.now()); setQuote(result); } } catch (err) { if (active() && sequence === quoteSequence.current) setError(message(err)); } finally { quoteBusy.current = false; } }}><label>Amount (IDR)<input type="number" required min={options.minAmountIdr} max={options.maxAmountIdr} step="1" value={amount} onChange={e => { setAmount(e.target.value); clearQuote(); }} /></label><button>Get quote</button></form></>}
    {quote && <div><p>{quote.amountIdr.toLocaleString()} IDR → {quote.credits} credits. Expires {date(quote.expiresAt)}.</p><button disabled={Date.parse(quote.expiresAt) <= now} onClick={async () => { if (orderBusy.current || !active() || Date.parse(quote.expiresAt) <= Date.now()) return; orderBusy.current = true; const sequence = ++orderSequence.current; try { const result = await api.createOrder(quote.quoteId); if (active() && sequence === orderSequence.current) { setNow(Date.now()); setOrder(result); clearQuote(); await load(); } } catch (e) { if (active() && sequence === orderSequence.current) setError(message(e)); } finally { orderBusy.current = false; } }}>Create payment</button></div>}
    {order && <ManualPaymentOrder boundary={boundary} order={order} now={now} onOrder={next => { setNow(Date.now()); setOrder(next); void load(); }} onError={setError} />}
    <h3>Payment history</h3>{orders ? <><ul>{orders.items.map(o => <li key={o.id}>{date(o.createdAt)} · {o.id} · {o.status} · {o.amountIdr.toLocaleString()} IDR · {o.credits} credits {(o.status === 'pending' || o.manualReview === true) && <button onClick={async () => { if (!active()) return; const sequence = ++orderSequence.current; try { const result = await api.order(o.id); if (active() && sequence === orderSequence.current) { setNow(Date.now()); setOrder(result); } } catch (e) { if (active() && sequence === orderSequence.current) setError(message(e)); } }}>Open payment</button>}</li>)}</ul>{orders.nextCursor && <button onClick={async () => { if (ordersBusy.current || !active()) return; ordersBusy.current = true; const sequence = ++ordersSequence.current; try { const next = await api.orders(orders.nextCursor!); if (active() && sequence === ordersSequence.current) setOrders({ items: [...orders.items, ...next.items], nextCursor: next.nextCursor }); } catch (e) { if (active() && sequence === ordersSequence.current) setError(message(e)); } finally { ordersBusy.current = false; } }}>Load more payments</button>}</> : <p>Unavailable</p>}<p role="alert">{error}</p></section>;
}

function History({ boundary }: { boundary: SessionBoundary }) {
  const [calls, setCalls] = useState<Page<Call>>(); const [error, setError] = useState(''); const busy = useRef(false); const sequence = useRef(0);
  useEffect(() => { const current = ++sequence.current; api.calls().then(result => { if (boundary.isCurrent() && current === sequence.current) setCalls(result); }).catch(e => { if (boundary.isCurrent() && current === sequence.current) setError(message(e)); }); return () => { sequence.current++; }; }, []);
  return <section><h2>Call history</h2>{calls && <><ul className="stack">{calls.items.map(call => <li className="record" key={call.requestId}><p><strong>{call.model}</strong> · {call.status} · {date(call.createdAt)}</p><dl><dt>Request ID</dt><dd>{call.requestId}</dd><dt>Input tokens</dt><dd>{unavailable(call.inputTokens)}</dd><dt>Output tokens</dt><dd>{unavailable(call.outputTokens)}</dd><dt>Multiplier</dt><dd>{unavailable(call.multiplier)}</dd><dt>Actual debit</dt><dd>{call.creditsDeducted}</dd><dt>Ledger entry ID</dt><dd>{unavailable(call.ledgerEntryId)}</dd></dl></li>)}</ul>{calls.nextCursor && <button onClick={async () => { if (busy.current || !boundary.isCurrent()) return; busy.current = true; const current = ++sequence.current; try { const next = await api.calls(calls.nextCursor!); if (boundary.isCurrent() && current === sequence.current) setCalls({ items: [...calls.items, ...next.items], nextCursor: next.nextCursor }); } catch (e) { if (boundary.isCurrent() && current === sequence.current) setError(message(e)); } finally { busy.current = false; } }}>Load more calls</button>}</>}<p role="alert">{error}</p></section>;
}

export function CustomerPortal() {
  const [session, setSession] = useState<Session | undefined>(); const [error, setError] = useState('');
  const generation = useRef(0);
  function newBoundary(): SessionBoundary { const boundaryGeneration = ++generation.current; advanceSessionGeneration(); return { isCurrent: () => boundaryGeneration === generation.current }; }
  async function refresh() {
    const boundary = newBoundary();
    // Recheck on focus, but keep a signed-out form mounted while it is pending.
    // Signed-in screens still disappear immediately until the account is verified.
    setSession(previous => previous === null ? null : undefined); setError('');
    try {
      const verified = await api.session();
      if (boundary.isCurrent()) setSession(verified && Date.parse(verified.session?.expiresAt ?? '') > Date.now() ? verified : null);
    }
    catch (e) { if (boundary.isCurrent()) setError(message(e)); }
  }
  useEffect(() => {
    void refresh();
    const revalidate = () => { void refresh(); };
    const visible = () => { if (document.visibilityState === 'visible') revalidate(); };
    const storage = (event: StorageEvent) => { if (event.key === 'portal:session-change') revalidate(); };
    const unauthorized = (event: Event) => { const detail = (event as CustomEvent<number>).detail; if (detail === undefined || isCurrentSessionGeneration(detail)) revalidate(); };
    window.addEventListener('portal:unauthorized', unauthorized); window.addEventListener('focus', revalidate);
    window.addEventListener('storage', storage); document.addEventListener('visibilitychange', visible);
    return () => { generation.current++; advanceSessionGeneration(); window.removeEventListener('portal:unauthorized', unauthorized); window.removeEventListener('focus', revalidate); window.removeEventListener('storage', storage); document.removeEventListener('visibilitychange', visible); };
  }, []);
  useEffect(() => {
    if (!session) return;
    const expiry = Date.parse(session.session?.expiresAt ?? '');
    // Browser delays are signed 32-bit milliseconds. Re-arm long sessions
    // without refreshing or unmounting forms before the actual deadline.
    let timer: number;
    function schedule() {
      const remaining = expiry - Date.now();
      if (remaining > 0) timer = window.setTimeout(schedule, Math.min(remaining, 0x7fffffff));
      else void refresh();
    }
    schedule();
    return () => window.clearTimeout(timer);
  }, [session]);
  if (new URLSearchParams(location.search).has('token') && location.pathname === '/reset') return <Auth onLogin={refresh} />;
  if (session === undefined) return <main className="shell"><p role="status">{error || 'Loading account…'}</p>{error && <button onClick={refresh}>Retry</button>}</main>;
  if (!session) return <Auth onLogin={() => { localStorage.setItem('portal:session-change', String(Date.now())); void refresh(); }} />;
  const accountGeneration = generation.current;
  const boundary: SessionBoundary = { isCurrent: () => generation.current === accountGeneration };
  return <main key={session.user.id} className="shell"><header><h1>Kips AI</h1><nav aria-label="Portal navigation"><a href="/">Customer portal</a><a href="/owner/payments">Owner payments</a><a href="/owner/pricing">Owner pricing</a></nav><p>Signed in as {session.user.email}</p><button onClick={async () => { try { advanceSessionGeneration(); generation.current++; setSession(undefined); await api.auth('sign-out', {}); localStorage.setItem('portal:session-change', String(Date.now())); void refresh(); } catch (e) { setError(message(e)); void refresh(); } }}>Sign out</button><button onClick={async () => { try { const result = await api.auth<{ url: string }>('link-social', { provider: 'google', callbackURL: location.origin }); location.assign(result.url); } catch (e) { setError(message(e)); } }}>Link Google account</button><p role="alert">{error}</p></header><Payments boundary={boundary} /><Keys boundary={boundary} /><History boundary={boundary} /></main>;
}
