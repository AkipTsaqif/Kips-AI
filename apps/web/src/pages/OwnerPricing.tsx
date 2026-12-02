import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Price } from '../api.js';
import { formatDate, formatDateTitle } from '../format.js';
import { useAccount } from '../hooks/useAccount.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Button, Card, DataTable, Field, Notice, PageHeader, type DataTableColumn } from '../ui/index.js';

const columns: DataTableColumn<Price>[] = [
  { key: 'version', header: 'Version', mobileHeader: true, cell: price => price.version },
  { key: 'model', header: 'Model', cell: price => price.model },
  { key: 'multiplier', header: 'Multiplier', align: 'right', cell: price => price.multiplier },
  { key: 'effective', header: 'Effective at', cell: price => <time title={formatDateTitle(price.effectiveAt)}>{formatDate(price.effectiveAt)}</time> },
  { key: 'owner', header: 'Owner', cell: price => <code className="block truncate" title={price.ownerAccountId}>{price.ownerAccountId || 'Unavailable'}</code> },
];

export function OwnerPricing({ boundary, checking, error }: VerifiedPortal) {
  const { models, loading: modelsLoading } = useAccount(boundary);
  const [model, setModel] = useState('');
  const [prices, setPrices] = useState<Price[]>([]);
  const [multiplier, setMultiplier] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [savePending, setSavePending] = useState(false);
  const busy = useRef(false);
  const sequence = useRef(0);
  const active = useRef(true);

  useEffect(() => { if (!models.includes(model)) setModel(models[0] ?? ''); }, [models, model]);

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
      <PageHeader title="Owner pricing" description="Set the multiplier used when enabled models reserve and settle customer credits." />
      {error && <Notice variant="error">{error}</Notice>}
      <p role="status" aria-live="polite" className={message ? '' : 'sr-only'}>{message}</p>
      {!modelsLoading && models.length === 0 && <Notice role="note">No models are available.</Notice>}
      <Card className="space-y-4 p-5">
        <h2 className="text-xl font-bold">Set multiplier</h2>
        <form onSubmit={save} className="max-w-md space-y-4" aria-busy={savePending}>
          <label className="block space-y-1 text-sm font-medium">Model<select className="block w-full rounded-md border border-border bg-background px-3 py-2" value={model} onChange={event => setModel(event.target.value)}>{models.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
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
