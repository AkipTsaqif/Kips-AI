import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Price, type TopupRate } from '../api.js';
import { formatDate, formatDateTitle, formatIdr } from '../format.js';
import { useAccount } from '../hooks/useAccount.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button, Card, DataTable, Field, Label, Notice, PageHeader, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, type DataTableColumn } from '../ui/index.js';

const columns: DataTableColumn<Price>[] = [
  { key: 'version', header: 'Version', mobileHeader: true, cell: price => price.version },
  { key: 'model', header: 'Model', cell: price => price.model },
  { key: 'multiplier', header: 'Multiplier', align: 'right', cell: price => price.multiplier },
  { key: 'effective', header: 'Effective at', cell: price => <time title={formatDateTitle(price.effectiveAt)}>{formatDate(price.effectiveAt)}</time> },
  { key: 'owner', header: 'Owner', cell: price => <code className="block truncate" title={price.ownerAccountId}>{price.ownerAccountId || 'Unavailable'}</code> },
];

const rateColumns: DataTableColumn<TopupRate>[] = [
  { key: 'version', header: 'Version', mobileHeader: true, cell: rate => rate.version },
  { key: 'rate', header: 'Rp per 1M tokens', align: 'right', cell: rate => formatIdr(rate.idrPerMillionTokens) },
  { key: 'effective', header: 'Effective at', cell: rate => <time title={formatDateTitle(rate.effectiveAt)}>{formatDate(rate.effectiveAt)}</time> },
  { key: 'owner', header: 'Owner', cell: rate => <code className="block truncate" title={rate.ownerAccountId}>{rate.ownerAccountId || 'Unavailable'}</code> },
];

type RateData = Awaited<ReturnType<typeof api.topupRate>>;

function TopupRateCard({ boundary }: Pick<VerifiedPortal, 'boundary'>) {
  const [data, setData] = useState<RateData>();
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const active = useRef(false);
  const sequence = useRef(0);
  const number = Number(value);
  const valid = /^\d+$/.test(value) && Number.isSafeInteger(number) && number >= 1;

  async function load() {
    const current = ++sequence.current;
    try {
      const result = await api.topupRate();
      if (active.current && boundary.isCurrent() && current === sequence.current) setData(result);
    } catch {
      if (active.current && boundary.isCurrent() && current === sequence.current) setData(undefined);
    }
  }

  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; sequence.current++; };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy.current || !boundary.isCurrent() || !valid) return;
    busy.current = true;
    setPending(true);
    setMessage('');
    try {
      await api.setTopupRate(number);
      if (!active.current || !boundary.isCurrent()) return;
      await load();
      if (active.current && boundary.isCurrent()) setMessage('Rate saved.');
    } catch {
      if (active.current && boundary.isCurrent()) setMessage('Could not save the rate. Check the value and owner session.');
    } finally {
      busy.current = false;
      if (active.current && boundary.isCurrent()) setPending(false);
    }
  }

  return <Card className="space-y-4 p-5">
    <h2 className="text-xl font-bold">Top-up rate</h2>
    <p>How many tokens a customer gets per rupiah. Applies to new quotes only.</p>
    {data && (data.current ? <p>{formatIdr(data.current.idrPerMillionTokens)} per 1M tokens · Effective <time title={formatDateTitle(data.current.effectiveAt)}>{formatDate(data.current.effectiveAt)}</time></p> : <p>Using the server default: {data.defaultIdrPerMillionTokens == null ? 'Not set' : `${formatIdr(data.defaultIdrPerMillionTokens)} per 1M tokens`}</p>)}
    <form onSubmit={save} className="max-w-md space-y-4" aria-busy={pending}>
      <Field label="Rp per 1M tokens" type="number" inputMode="numeric" min={1} step={1} required value={value} onChange={event => setValue(event.target.value)} />
      {valid && <p>Rp 50,000 buys {(50000n * 1000000n / BigInt(number)).toLocaleString('en-US')} tokens</p>}
      <Button type="submit" disabled={pending || !valid}>{pending ? 'Saving…' : 'Save rate'}</Button>
    </form>
    <p aria-live="polite" className={message ? '' : 'sr-only'}>{message}</p>
    {data && data.history.length > 0 && <DataTable columns={rateColumns} rows={data.history} getRowKey={rate => rate.version} rowProps={rate => ({ 'data-testid': `rate-${rate.version}` })} />}
  </Card>;
}

export function OwnerPricing({ boundary, checking, error }: VerifiedPortal) {
  const { models, loading: modelsLoading } = useAccount(boundary);
  const [model, setModel] = useState('');
  const [selectOpen, setSelectOpen] = useState(false);
  const [prices, setPrices] = useState<Price[]>([]);
  const [multiplier, setMultiplier] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [savePending, setSavePending] = useState(false);
  const busy = useRef(false);
  const sequence = useRef(0);
  const active = useRef(true);

  useEffect(() => { if (!models.includes(model)) setModel(models[0] ?? ''); }, [models, model]);
  useEffect(() => { if (checking) setSelectOpen(false); }, [checking]);

  async function load() {
    const current = ++sequence.current;
    setLoading(true);
    try {
      const result = await api.prices();
      if (boundary.isCurrent() && current === sequence.current) {
        setPrices(result);
        setMessage('');
      }
    } catch {
      if (boundary.isCurrent() && current === sequence.current) {
        setPrices([]);
        setMessage('A verified owner session is required.');
      }
    } finally {
      if (boundary.isCurrent() && current === sequence.current) setLoading(false);
    }
  }

  useEffect(() => { active.current = true; void load(); return () => { active.current = false; sequence.current++; }; }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy.current || !boundary.isCurrent() || !model) return;
    busy.current = true;
    setSavePending(true);
    setMessage('');
    try {
      await api.setPrice(model, multiplier);
      if (!boundary.isCurrent() || !active.current) return;
      await load();
      if (boundary.isCurrent() && active.current) setMessage('Price saved.');
    } catch {
      if (boundary.isCurrent() && active.current) setMessage('Could not save price. Check the multiplier and owner session.');
    } finally {
      busy.current = false;
      if (boundary.isCurrent() && active.current) setSavePending(false);
    }
  }

  const sorted = [...prices].sort((a, b) => Date.parse(b.effectiveAt) - Date.parse(a.effectiveAt));
  const current = sorted.find(price => price.model === model);
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Owner pricing" description="Set the top-up rate and per-model multipliers." />
      {error && <Notice variant="error">{error}</Notice>}
      <p role="status" aria-live="polite" className={message ? '' : 'sr-only'}>{message}</p>
      <TopupRateCard boundary={boundary} />
      {!modelsLoading && models.length === 0 && <Notice role="note">No models are available.</Notice>}
      <Card className="space-y-4 p-5">
        <h2 className="text-xl font-bold">Model multiplier</h2>
        <p>1.0 = one token per token processed. Use more than 1.0 for expensive models.</p>
        <form onSubmit={save} className="max-w-md space-y-4" aria-busy={savePending}>
          <div data-slot="field" className="space-y-1">
            <Label htmlFor="pricing-model">Model</Label>
            <Select value={model} onValueChange={setModel} open={selectOpen && !checking} onOpenChange={setSelectOpen} disabled={models.length === 0}>
              <SelectTrigger id="pricing-model"><SelectValue /></SelectTrigger>
              <SelectContent>{models.map(item => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Field label="Multiplier" value={multiplier} onChange={event => setMultiplier(event.target.value)} required inputMode="decimal" placeholder="e.g. 1.000000" />
          <Button type="submit" disabled={savePending || models.length === 0}>{savePending ? 'Saving…' : 'Save'}</Button>
        </form>
      </Card>
      <Card className="space-y-2 p-5"><h2 className="text-xl font-bold">Current price</h2>{current ? <p>{current.multiplier} · Effective <time title={formatDateTitle(current.effectiveAt)}>{formatDate(current.effectiveAt)}</time></p> : <p>No current price available.</p>}</Card>
      <section className="space-y-4" aria-busy={loading}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-bold">Price versions</h2><Button variant="outline" onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh versions'}</Button></div>
        {prices.length > 0 ? <DataTable columns={columns} rows={sorted} getRowKey={price => price.version} rowProps={price => ({ 'data-testid': `price-${price.version}` })} /> : <p>{loading ? 'Loading price versions…' : 'No price versions are available for this owner session.'}</p>}
      </section>
    </div>
  </main>;
}
