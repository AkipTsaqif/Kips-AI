import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { api, ApiError, tierLabel, type CustomerModel, type CustomerModelTest } from '../api.js';
import { formatCredits } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Badge, Button, Card, Field, Notice, PageHeader } from '../ui/index.js';

type Result = { result?: CustomerModelTest; error?: number };
export function Models({ boundary }: VerifiedPortal) {
  const [items, setItems] = useState<CustomerModel[]>([]);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [tier, setTier] = useState('all');
  const [status, setStatus] = useState('all');
  const [results, setResults] = useState<Record<string, Result>>({});
  const action = useGuardedAction(boundary);
  useEffect(() => {
    let active = true;
    void api.models().then(data => { if (active && boundary.isCurrent()) setItems(data.items); }).catch(() => { if (active && boundary.isCurrent()) setError('Could not load models.'); });
    return () => { active = false; };
  }, [boundary]);
  function test(model: CustomerModel) {
    void action.run(async () => {
      try {
        const result = await api.customerModelTest(model.id);
        if (boundary.isCurrent()) setResults(old => ({ ...old, [model.id]: { result } }));
      } catch (err) {
        if (boundary.isCurrent()) setResults(old => ({ ...old, [model.id]: { error: err instanceof ApiError ? err.status : 500 } }));
      }
    });
  }
  const filtered = items.filter(item => item.id.toLowerCase().includes(search.toLowerCase()) && (tier === 'all' || item.tier === tier) && (status === 'all' || item.status === status));
  return <div className="min-w-0 space-y-4">
    <PageHeader title="Models" description="Find and test models. Tests use your tier balance." />
    {error && <Notice>{error}</Notice>}
    <Card className="space-y-3 p-4">
      <Field label="Search models" value={search} onChange={event => setSearch(event.target.value)} />
      <div className="flex flex-wrap gap-3">
        <label className="min-w-0 flex-1 text-sm">Tier<select aria-label="Tier" className="mt-1 w-full rounded-md border bg-background p-2" value={tier} onChange={event => setTier(event.target.value)}><option value="all">All</option><option value="regular">Regular</option><option value="premium">Premium</option><option value="unrestricted">Unrestricted</option></select></label>
        <label className="min-w-0 flex-1 text-sm">Status<select aria-label="Status" className="mt-1 w-full rounded-md border bg-background p-2" value={status} onChange={event => setStatus(event.target.value)}><option value="all">All</option><option value="available">Available</option><option value="degraded">Degraded</option><option value="unavailable">Unavailable</option></select></label>
      </div>
    </Card>
    {filtered.map(model => { const value = results[model.id]; return <Card key={model.id} className="min-w-0 space-y-2 p-4">
      <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h2 className="break-all font-semibold">{model.id}</h2><p className="text-sm">{tierLabel(model.tier)} · {model.multiplier === null ? 'No price' : `${model.multiplier}×`}</p></div><Button type="button" size="sm" aria-label={`Test ${model.id}`} disabled={model.status === 'unavailable' || action.pending} onClick={() => test(model)}><Play size={16} /></Button></div>
      <Badge>{model.status[0].toUpperCase() + model.status.slice(1)}</Badge>
      {model.inputOverheadTokens > 0 && <p className="text-sm">Estimated hidden input: {model.inputOverheadTokens} tokens</p>}
      {value?.result && <p className="text-sm">{value.result.ok ? 'Works' : 'Failed'} · {value.result.latencyMs} ms · {value.result.inputTokens} in / {value.result.outputTokens} out · {formatCredits(value.result.charged)} tokens charged</p>}
      {value?.error === 402 ? <p className="text-sm">Not enough {tierLabel(model.tier)} tokens. <a className="underline" href="/top-up">Top up</a> to test this model.</p> : value?.error === 429 ? <p className="text-sm">Wait a few seconds</p> : value?.error ? <p className="text-sm">Failed to test this model.</p> : null}
    </Card>; })}
  </div>;
}
