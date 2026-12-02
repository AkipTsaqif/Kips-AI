import { useEffect, useRef, useState } from 'react';
import { BalanceStat } from '../ui/balance-stat.js';
import { QRCodeSVG } from 'qrcode.react';
import { api, type Order, type Page } from '../api.js';
import { formatCredits, formatDate, formatDateTitle, formatIdr, truncateMiddle } from '../format.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button, Card, Countdown, DataTable, EmptyState, Field, Notice, PageHeader, StatusBadge, type DataTableColumn } from '../ui/index.js';

const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';
type Quote = Awaited<ReturnType<typeof api.quote>>;

export function TopUp({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const [balance, setBalance] = useState<string>();
  const [options, setOptions] = useState<Awaited<ReturnType<typeof api.options>>>();
  const [amount, setAmount] = useState('');
  const [quote, setQuote] = useState<Quote>();
  const [consumed, setConsumed] = useState(false);
  const [order, setOrder] = useState<Order>();
  const [orders, setOrders] = useState<Page<Order>>();
  const [error, setError] = useState('');
  const [reference, setReference] = useState('');
  const [creating, setCreating] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [now, setNow] = useState(Date.now());
  const mounted = useRef(false);
  const quoteSeq = useRef(0), orderSeq = useRef(0), historySeq = useRef(0), balanceSeq = useRef(0);
  const createBusy = useRef(false), claimBusy = useRef(false), historyBusy = useRef(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = () => mounted.current && boundary.isCurrent();
  const numeric = Number(amount);
  const valid = !!options && /^\d+$/.test(amount) && Number.isSafeInteger(numeric) && numeric >= options.minAmountIdr && numeric <= options.maxAmountIdr;
  const fieldError = amount && options && !valid ? `Enter an amount between ${formatIdr(options.minAmountIdr)} and ${formatIdr(options.maxAmountIdr)}.` : '';

  async function load() {
    const b = ++balanceSeq.current, h = ++historySeq.current;
    const results = await Promise.allSettled([api.balance(), api.options(), api.orders()] as const);
    if (!active()) return;
    if (results[0].status === 'fulfilled' && b === balanceSeq.current) setBalance(results[0].value.availableCredits);
    if (results[1].status === 'fulfilled') setOptions(results[1].value);
    if (results[2].status === 'fulfilled' && h === historySeq.current) setOrders(results[2].value);
    if (results.some(result => result.status === 'rejected')) setError('Some payment data is unavailable. Please try again later.');
  }
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; quoteSeq.current++; orderSeq.current++; historySeq.current++; balanceSeq.current++; clearTimeout(debounce.current); };
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { setReference(''); }, [order?.id]);

  async function fetchQuote(value: number, sequence: number) {
    try {
      const result = await api.quote(value);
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
    if (immediate) void fetchQuote(number, sequence);
    else debounce.current = setTimeout(() => void fetchQuote(number, sequence), 300);
  }
  async function pay() {
    if (createBusy.current || !active() || !valid || (!consumed && (!quote || quote.amountIdr !== numeric))) return;
    createBusy.current = true; setCreating(true); setError('');
    const sequence = ++orderSeq.current, qSequence = quoteSeq.current;
    try {
      let current = quote;
      if (!current || !(Date.parse(current.expiresAt) > Date.now())) {
        current = await api.quote(numeric);
        if (!active() || sequence !== orderSeq.current || qSequence !== quoteSeq.current) return;
        setQuote(current);
        if (!(Date.parse(current.expiresAt) > Date.now())) throw new Error('The quote has expired. Please try again.');
      }
      const result = await api.createOrder(current.quoteId);
      if (!active() || sequence !== orderSeq.current) return;
      setQuote(undefined); setConsumed(true); ++quoteSeq.current;
      setOrder(result); setNow(Date.now());
      await load();
    } catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
    finally { createBusy.current = false; if (active()) setCreating(false); }
  }
  async function open(id: string) {
    if (!active()) return;
    const sequence = ++orderSeq.current;
    setError('');
    try { const result = await api.order(id); if (active() && sequence === orderSeq.current) { setOrder(result); setNow(Date.now()); } }
    catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
  }
  async function refresh() {
    if (!order || !active()) return;
    const sequence = ++orderSeq.current;
    setError('');
    try {
      const result = await api.order(order.id);
      if (active() && sequence === orderSeq.current) { setOrder(result); setNow(Date.now()); await load(); }
    } catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
  }
  async function claim(event: React.FormEvent) {
    event.preventDefault();
    if (!order || order.status !== 'pending' || claimBusy.current || !active()) return;
    if (!reference.trim()) { setError('Enter the ShopeePay receipt transaction reference.'); return; }
    claimBusy.current = true; setClaiming(true); setError('');
    const sequence = ++orderSeq.current;
    try {
      await api.claimOrder(order.id, reference.trim());
      if (!active() || sequence !== orderSeq.current) return;
      const result = await api.order(order.id);
      if (active() && sequence === orderSeq.current) { setOrder(result); await load(); }
    } catch (err) { if (active() && sequence === orderSeq.current) setError(message(err)); }
    finally { claimBusy.current = false; if (active()) setClaiming(false); }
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
    { key: 'credits', header: 'Tokens', align: 'right', cell: item => formatCredits(item.credits) },
    { key: 'status', header: 'Status', cell: item => <StatusBadge status={item.status} /> },
    { key: 'action', header: 'Action', cell: item => <Button variant="ghost" className="md:-ml-4" onClick={() => void open(item.id)}>Open payment</Button> },
  ];
  const showQr = order?.status === 'pending' && !!order.qrisPayload && Date.parse(order.expiresAt) > now;
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <section className="min-w-0 space-y-6">
      <PageHeader title="Top up" description="Buy tokens for API calls." />
      <BalanceStat balance={balance} /><p className="text-sm text-muted-foreground">Standard models use 1 token per token processed. Some models cost more.</p>
      {(sessionError || error) && <Notice variant="error">{sessionError || error}</Notice>}
      {options && <Card className="space-y-4 p-5">
        <div className="flex flex-wrap gap-2">{options.presetAmountsIdr.map(value => <Button key={value} variant={valid && numeric === value ? "primary" : "outline"} aria-pressed={valid && numeric === value} onClick={() => changeAmount(String(value), true)}>{formatIdr(value)}</Button>)}</div>
        <div className="w-full max-w-xs"><Field label="Amount (IDR)" inputMode="numeric" value={amount} onChange={event => changeAmount(event.target.value, false)} hint={`${formatIdr(options.minAmountIdr)} – ${formatIdr(options.maxAmountIdr)}`} error={fieldError} /></div>
        {options.tokensRate && <p className="text-sm text-muted-foreground">{formatIdr(options.tokensRate.idrPerMillionTokens)} per 1M tokens</p>}
        {valid && quote && quote.amountIdr === numeric && <p>You get {formatCredits(quote.credits)} tokens</p>}
        <Button disabled={!valid || (!consumed && (!quote || quote.amountIdr !== numeric)) || creating} onClick={() => void pay()}>{valid ? `Pay ${formatIdr(numeric)}` : 'Choose an amount'}</Button>
      </Card>}
      {order && <Card className="space-y-4 p-5" data-order-id={order.id} data-order-status={order.status}>
        <h2 className="text-xl font-bold">Payment</h2>
        <div className="grid gap-6 md:grid-cols-2"><div className="space-y-4"><StatusBadge status={order.status} />
        <p className="sr-only">Payment {order.id}: {order.status}</p>
        <p>{formatIdr(order.amountIdr)} · {formatCredits(order.credits)} tokens</p>
        {showQr && <div className="w-fit max-w-full rounded-md bg-white p-2"><QRCodeSVG className="h-auto max-w-full" value={order.qrisPayload!} marginSize={4} size={256} title="Scan to pay with QRIS" /></div>}
        {order.status === 'pending' && <p>Expires in <Countdown until={order.expiresAt} /></p>}
        </div><div className="space-y-4">
        {order.manualReview && <div className="space-y-3"><h3 className="font-bold">Pay with ShopeePay</h3>
          {order.status === 'pending' && Date.parse(order.expiresAt) > now && <><ol className="list-decimal space-y-1 pl-5"><li>Scan the QR in ShopeePay.</li><li>Pay exactly {formatIdr(order.amountIdr)}.</li><li>Enter the transaction reference from your ShopeePay receipt.</li></ol>
            <form className="space-y-3" onSubmit={claim}><Field label="ShopeePay receipt transaction reference" value={reference} onChange={event => setReference(event.target.value)} autoComplete="off" /><Button disabled={claiming || !reference.trim()}>Submit receipt reference</Button></form></>}
          {order.status === 'pending' && !showQr && Date.parse(order.expiresAt) <= now && <p role="status">This payment may have expired. Refresh before submitting a receipt reference.</p>}
          {order.status === 'claimed' && <Notice variant="success">Receipt reference submitted. We will add the tokens after we confirm the payment. This order remains pending until then.</Notice>}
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
