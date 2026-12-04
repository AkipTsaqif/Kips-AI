import { useEffect, useRef, useState } from 'react';
import { BalanceStat } from '../ui/balance-stat.js';
import { QRCodeSVG } from 'qrcode.react';
import { api, tierLabel, tiers, type Order, type Page, type Tier } from '../api.js';
import { formatCredits, formatDate, formatDateTitle, formatIdr, truncateMiddle } from '../format.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button, Card, CopyButton, Countdown, DataTable, EmptyState, Field, Notice, PageHeader, StatusBadge, type DataTableColumn } from '../ui/index.js';

const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';
function isHttps(value: string | null | undefined) { try { return new URL(value ?? '').protocol === 'https:'; } catch { return false; } }
type Quote = Awaited<ReturnType<typeof api.quote>>;

/** Pre-filled WhatsApp message so the owner can match the payment by amount and code. */
export function whatsappLink(number: string, order: Order) {
  const text = `Hi, I've paid ${formatIdr(order.amountIdr)} via QRIS for Kips AI top-up ${order.reference ?? order.id} (${formatCredits(order.credits)} tokens). Please confirm.`;
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

export function TopUp({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const [balance, setBalance] = useState<Record<Tier, string>>();
  const [options, setOptions] = useState<Awaited<ReturnType<typeof api.options>>>();
  const [tier, setTier] = useState<Tier>('regular');
  const [amount, setAmount] = useState('');
  const [quote, setQuote] = useState<Quote>();
  const [consumed, setConsumed] = useState(false);
  const [order, setOrder] = useState<Order>();
  const [orders, setOrders] = useState<Page<Order>>();
  const [error, setError] = useState('');
  const [contact, setContact] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [returnLookupFailed, setReturnLookupFailed] = useState(false);
  const returnId = useRef(new URLSearchParams(window.location.search).get('order'));
  const [now, setNow] = useState(Date.now());
  const mounted = useRef(false);
  const quoteSeq = useRef(0), orderSeq = useRef(0), historySeq = useRef(0), balanceSeq = useRef(0);
  const createBusy = useRef(false), claimBusy = useRef(false), historyBusy = useRef(false), explicitOrders = useRef(0);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = () => mounted.current && boundary.isCurrent();
  const numeric = Number(amount);
  const valid = !!options && /^\d+$/.test(amount) && Number.isSafeInteger(numeric) && numeric >= options.minAmountIdr && numeric <= options.maxAmountIdr;
  const fieldError = amount && options && !valid ? `Enter an amount between ${formatIdr(options.minAmountIdr)} and ${formatIdr(options.maxAmountIdr)}.` : '';

  async function load() {
    const b = ++balanceSeq.current, h = ++historySeq.current;
    const results = await Promise.allSettled([api.balance(), api.options(), api.orders()] as const);
    if (!active()) return;
    void api.paymentContact().then(result => { if (active()) setContact(result.whatsappNumber); }, () => {});
    if (results[0].status === 'fulfilled' && b === balanceSeq.current) setBalance(results[0].value.balances);
    if (results[1].status === 'fulfilled') setOptions(results[1].value);
    if (results[2].status === 'fulfilled' && h === historySeq.current) setOrders(results[2].value);
    if (results.some(result => result.status === 'rejected')) setError('Some payment data is unavailable. Please try again later.');
  }
  useEffect(() => {
    mounted.current = true;
    void load();
    if (returnId.current) void open(returnId.current, true);
    return () => { mounted.current = false; quoteSeq.current++; orderSeq.current++; historySeq.current++; balanceSeq.current++; clearTimeout(debounce.current); };
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!order || order.provider !== 'sumopod' || order.status !== 'pending') return;
    let stopped = false, polling = false;
    const started = Date.now();
    setPollTimedOut(false);
    const timer = setInterval(() => {
      if (!active()) { clearInterval(timer); return; }
      if (Date.now() - started >= 120000) { stopped = true; clearInterval(timer); setPollTimedOut(true); return; }
      if (polling || explicitOrders.current) return;
      polling = true;
      const sequence = ++orderSeq.current;
      void api.order(order.id).then(result => {
        if (!stopped && active() && sequence === orderSeq.current) {
          setOrder(result);
          if (result.status !== 'pending') void load();
        }
      }, err => { if (!stopped && active() && sequence === orderSeq.current) setError(message(err)); }).finally(() => { polling = false; });
    }, 3000);
    return () => { stopped = true; clearInterval(timer); };
  }, [order?.id, order?.status, order?.provider, boundary]);

  async function fetchQuote(value: number, sequence: number, selectedTier: Tier) {
    try {
      const result = await api.quote(value, selectedTier);
      if (active() && sequence === quoteSeq.current) { setQuote(result); setNow(Date.now()); }
    } catch (err) { if (active() && sequence === quoteSeq.current) setError(message(err)); }
  }
  function changeAmount(value: string, immediate: boolean) {
    clearTimeout(debounce.current);
    const sequence = ++quoteSeq.current;
    orderSeq.current++;
    setAmount(value); setQuote(undefined); setConsumed(false); setError('');
    const number = Number(value);
    if (!options || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < options.minAmountIdr || number > options.maxAmountIdr) return;
    if (immediate) void fetchQuote(number, sequence, tier);
    else debounce.current = setTimeout(() => void fetchQuote(number, sequence, tier), 300);
  }
  function changeTier(next: Tier) {
    clearTimeout(debounce.current);
    const sequence = ++quoteSeq.current;
    orderSeq.current++;
    setTier(next); setQuote(undefined); setConsumed(false); setError('');
    if (valid && options?.tokensRates?.[next]) void fetchQuote(numeric, sequence, next);
  }
  async function pay() {
    if (createBusy.current || !active() || !options?.tokensRates?.[tier] || !valid || ((options.provider === 'sumopod' || !consumed) && (!quote || quote.amountIdr !== numeric || (options.provider === 'sumopod' && Date.parse(quote.expiresAt) <= Date.now())))) return;
    createBusy.current = true; explicitOrders.current++; setCreating(true); setError('');
    const sequence = ++orderSeq.current, qSequence = quoteSeq.current;
    try {
      let current = quote;
      if (!current || !(Date.parse(current.expiresAt) > Date.now())) {
        current = await api.quote(numeric, tier);
        if (!active() || sequence !== orderSeq.current || qSequence !== quoteSeq.current) return;
        setQuote(current);
        if (!(Date.parse(current.expiresAt) > Date.now())) throw new Error('The quote has expired. Please try again.');
      }
      const result = await api.createOrder(current.quoteId);
      if (!active() || sequence !== orderSeq.current) return;
      setQuote(undefined); setConsumed(true); const nextQuoteSequence = ++quoteSeq.current;
      setOrder(result); setNow(Date.now());
      if (options.provider === 'sumopod') void fetchQuote(numeric, nextQuoteSequence, tier);
      if (options.provider === 'sumopod') {
        let url: URL;
        try { url = new URL(result.paymentUrl ?? ''); } catch { throw new Error('Invalid payment link.'); }
        if (url.protocol !== 'https:') throw new Error('Invalid payment link: HTTPS is required.');
        window.location.assign(url.href);
        return;
      }
      await load();
    } catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
    finally { createBusy.current = false; explicitOrders.current--; if (active()) setCreating(false); }
  }
  async function open(id: string, isReturn = false) {
    if (!active()) return;
    const sequence = ++orderSeq.current;
    explicitOrders.current++;
    setError(''); setReturnLookupFailed(false);
    try { const result = await api.order(id); if (active() && sequence === orderSeq.current) { setOrder(result); setNow(Date.now()); } }
    catch (err) { if (active() && sequence === orderSeq.current) { setError(message(err)); if (isReturn) setReturnLookupFailed(true); } }
    finally { explicitOrders.current--; }
  }
  async function refresh() {
    if (!order || !active()) return;
    const sequence = ++orderSeq.current;
    explicitOrders.current++;
    setError('');
    try {
      const result = await api.order(order.id);
      if (active() && sequence === orderSeq.current) { setOrder(result); setNow(Date.now()); await load(); }
    } catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
    finally { explicitOrders.current--; }
  }
  async function claim() {
    if (!order || order.status !== 'pending' || claimBusy.current || !active()) return;
    claimBusy.current = true; explicitOrders.current++; setClaiming(true); setError('');
    const sequence = ++orderSeq.current;
    try {
      await api.claimOrder(order.id);
      if (!active() || sequence !== orderSeq.current) return;
      const result = await api.order(order.id);
      if (active() && sequence === orderSeq.current) { setOrder(result); await load(); }
    } catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
    finally { claimBusy.current = false; explicitOrders.current--; if (active()) setClaiming(false); }
  }
  async function more() {
    if (!orders?.nextCursor || historyBusy.current || !active()) return;
    historyBusy.current = true;
    const sequence = ++historySeq.current;
    try {
      const next = await api.orders(orders.nextCursor);
      if (active() && sequence === historySeq.current) setOrders({ items: [...orders.items, ...next.items], nextCursor: next.nextCursor });
    } catch (err) { if (active() && sequence === historySeq.current) setError(message(err)); }
    finally { historyBusy.current = false; }
  }
  const columns: DataTableColumn<Order>[] = [
    { key: 'date', header: 'Date', cell: item => <time title={formatDateTitle(item.createdAt)}>{formatDate(item.createdAt)}</time> },
    { key: 'id', header: 'Order ID', cell: item => <code title={item.id}>{truncateMiddle(item.id, 20)}</code> },
    { key: 'amount', header: 'Amount', align: 'right', cell: item => formatIdr(item.amountIdr) },
    { key: 'tier', header: 'Tier', cell: item => tierLabel(item.tier ?? 'regular') },
    { key: 'credits', header: 'Tokens', align: 'right', cell: item => formatCredits(item.credits) },
    { key: 'status', header: 'Status', cell: item => <StatusBadge status={item.status} /> },
    { key: 'action', header: 'Action', cell: item => item.provider === 'sumopod' && item.status === 'pending' && Date.parse(item.expiresAt) > now && isHttps(item.paymentUrl) ? <Button asChild variant="ghost"><a href={item.paymentUrl!}>Continue payment</a></Button> : <Button variant="ghost" className="md:-ml-4" onClick={() => void open(item.id)}>Open payment</Button> },
  ];
  const showQr = order?.status === 'pending' && !!order.qrisPayload && Date.parse(order.expiresAt) > now;
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <section className="min-w-0 space-y-6">
      <PageHeader title="Top up" description="Buy tokens for API calls." />
      <BalanceStat balance={balance} /><p className="text-sm text-muted-foreground">Standard models use 1 token per token processed. Some models cost more.</p>
      {(sessionError || error) && <Notice variant="error">{sessionError || error}</Notice>}
      {returnLookupFailed && returnId.current && <Button variant="secondary" onClick={() => void open(returnId.current!, true)}>Retry payment lookup</Button>}
      {options && <Card className="space-y-4 p-5">
        <p id="token-tier-label">Token tier</p>
        <div role="group" aria-labelledby="token-tier-label" className="flex flex-wrap gap-2">{tiers.map(item => <Button key={item} variant={tier === item ? "primary" : "outline"} aria-pressed={tier === item} onClick={() => changeTier(item)}>{tierLabel(item)}</Button>)}</div>
        <div className="flex flex-wrap gap-2">{options.presetAmountsIdr.map(value => <Button key={value} variant={valid && numeric === value ? "primary" : "outline"} aria-pressed={valid && numeric === value} onClick={() => changeAmount(String(value), true)}>{formatIdr(value)}</Button>)}</div>
        <div className="w-full max-w-xs"><Field label="Amount (IDR)" inputMode="numeric" value={amount} onChange={event => changeAmount(event.target.value, false)} hint={`${formatIdr(options.minAmountIdr)} – ${formatIdr(options.maxAmountIdr)}`} error={fieldError} /></div>
        <p className="text-sm text-muted-foreground">{options.tokensRates?.[tier] ? `${formatIdr(options.tokensRates[tier]!.idrPerMillionTokens)} per 1M tokens` : "No rate set for this tier yet"}</p>
        {valid && quote && quote.amountIdr === numeric && <p>You get {formatCredits(quote.credits)} {tierLabel(tier)} tokens</p>}
        {options.provider === 'sumopod' && valid && quote && quote.amountIdr === numeric && Date.parse(quote.expiresAt) > now && <dl><div><dt className="inline">Amount </dt><dd className="inline">{formatIdr(numeric)}</dd></div><div><dt className="inline">Payment fee </dt><dd className="inline">{formatIdr(quote.surchargeIdr)}</dd></div><div className="font-bold"><dt className="inline">Total </dt><dd className="inline">{formatIdr(numeric + quote.surchargeIdr)}</dd></div></dl>}
        <Button disabled={!options.tokensRates?.[tier] || !valid || ((options.provider === 'sumopod' || !consumed) && (!quote || quote.amountIdr !== numeric || (options.provider === 'sumopod' && Date.parse(quote.expiresAt) <= now))) || creating} onClick={() => void pay()}>{valid ? `Pay ${formatIdr(numeric + (options.provider === 'sumopod' ? quote?.surchargeIdr ?? 0 : 0))}` : 'Choose an amount'}</Button>
      </Card>}
      {order && <Card className="space-y-4 p-5" data-order-id={order.id} data-order-status={order.status}>
        <h2 className="text-xl font-bold">Payment</h2><p>{tierLabel(order.tier ?? 'regular')} tokens</p>
        <div className="grid gap-6 md:grid-cols-2"><div className="space-y-4"><StatusBadge status={order.status} />
        <p className="sr-only">Payment {order.id}: {order.status}</p>
        {order.manualReview && order.status !== 'paid' && order.reference && <p className="flex flex-wrap items-center gap-2 text-sm">Order code <code className="font-bold">{order.reference}</code><CopyButton value={order.reference} label="Copy order code" iconOnly /></p>}
        {order.manualReview && (order.uniqueCodeIdr ?? 0) > 0 && order.status !== 'paid'
          ? <div className="space-y-1"><p className="text-sm text-muted-foreground">Pay exactly</p><p className="flex flex-wrap items-center gap-2 text-3xl font-bold" data-testid="payable-amount">{formatIdr(order.amountIdr)}<CopyButton value={String(order.amountIdr)} label="Copy amount" iconOnly /></p><p className="text-sm text-muted-foreground">{formatIdr(order.baseAmountIdr ?? order.amountIdr)} + {formatIdr(order.uniqueCodeIdr!)} unique code so we can find your payment · {formatCredits(order.credits)} tokens</p></div>
          : <p>{formatIdr(order.amountIdr)} · {formatCredits(order.credits)} tokens</p>}
        {showQr && <div className="w-fit max-w-full rounded-md bg-white p-2"><QRCodeSVG className="h-auto max-w-full" value={order.qrisPayload!} marginSize={4} size={256} title="Scan to pay with QRIS" /></div>}
        {order.status === 'pending' && <p>Expires in <Countdown until={order.expiresAt} /></p>}
        </div><div className="space-y-4">
        {order.provider === 'sumopod' && <div role="status" className="space-y-3">
          {order.status === 'pending' && <p>{pollTimedOut ? 'We are still waiting for SumoPod. This page updates when you come back.' : 'Waiting for payment confirmation…'}</p>}
          {order.status === 'paid' && <p>Payment received. Your {tierLabel(order.tier ?? 'regular')} tokens are available.</p>}
          {order.status === 'failed' && <p>Payment failed.</p>}
          {order.status === 'expired' && <p>Payment link expired.</p>}
          {(order.status === 'failed' || order.status === 'expired') && <Button onClick={() => setOrder(undefined)}>Retry</Button>}
        </div>}
        {order.manualReview && <div className="space-y-3"><h3 className="font-bold">Pay with ShopeePay</h3>
          {order.status === 'pending' && Date.parse(order.expiresAt) > now && <><ol className="list-decimal space-y-1 pl-5"><li>Scan the QR with ShopeePay or any QRIS app.</li><li>Pay exactly {formatIdr(order.amountIdr)}. The amount is already filled in.</li><li>Tap <strong>I've paid</strong>{contact ? ' and send us the WhatsApp message' : ''}.</li></ol>
            <Button disabled={claiming} onClick={() => void claim()}>{claiming ? 'Sending…' : "I've paid"}</Button></>}
          {order.status === 'pending' && !showQr && Date.parse(order.expiresAt) <= now && <p role="status">This payment expired. If you already paid, tap I've paid{contact ? ' and message us' : ''} and we will check it.</p>}
          {order.status === 'pending' && !showQr && Date.parse(order.expiresAt) <= now && <Button variant="outline" disabled={claiming} onClick={() => void claim()}>I've paid</Button>}
          {order.status === 'claimed' && <Notice variant="success">Thanks! We will add the tokens after we see your payment in our records. This order stays pending until then.</Notice>}
          {(order.status === 'claimed' || (order.status === 'pending' && Date.parse(order.expiresAt) > now)) && contact && <Button asChild variant={order.status === 'claimed' ? 'primary' : 'outline'}><a href={whatsappLink(contact, order)} target="_blank" rel="noopener noreferrer">Confirm via WhatsApp</a></Button>}
          {order.status === 'paid' && <p role="status">Payment approved. Your tokens are available.</p>}
          {order.status === 'expired' && <p role="status">This payment expired. Create a new payment to try again.</p>}
        </div>}
        <Button variant="secondary" onClick={() => void refresh()}>Refresh payment</Button>
        </div></div>
      </Card>}
      <div className="space-y-4"><h2 className="text-xl font-bold">Payment history</h2>
        {!orders ? <p>Unavailable</p> : orders.items.length === 0 ? <EmptyState title="No top-ups yet." /> : <DataTable columns={columns} rows={orders.items} getRowKey={item => item.id} rowProps={item => ({ 'data-testid': `payment-${item.id}` })} />}
        {orders?.nextCursor && <Button variant="secondary" onClick={() => void more()}>Load more payments</Button>}
      </div>
    </section>
  </main>;
}
