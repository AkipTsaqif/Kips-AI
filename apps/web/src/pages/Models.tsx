import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { api, ApiError, tierLabel, type CustomerModel, type CustomerModelTest } from '../api.js';
import { formatCredits } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useLatest } from '../hooks/useLatest.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { Badge, Button, Card, Field, Notice, PageHeader, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/index.js';

type Result = { result?: CustomerModelTest; error?: number };
export function Models({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const [items, setItems] = useState<CustomerModel[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [tier, setTier] = useState('all');
  const [status, setStatus] = useState('all');
  const [results, setResults] = useState<Record<string, Result>>({});
  const action = useGuardedAction(boundary);
  const latest = useLatest(boundary);
  useEffect(() => {
    const ticket = latest.begin();
    setItems(null); setError(''); setResults({});
    void api.models().then(data => { if (ticket.isLatest()) setItems(data.items); }).catch(() => { if (ticket.isLatest()) setError('Could not load models.'); });
    return () => latest.invalidate();
  }, [boundary, latest]);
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
  const filtered = (items ?? []).filter(item => item.id.toLowerCase().includes(search.toLowerCase()) && (tier === 'all' || item.tier === tier) && (status === 'all' || item.status === status));
  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}><div className="min-w-0 space-y-4">
    <PageHeader title="Models" description="Find and test models. Tests use your tier balance." />
    {(sessionError || error) && <Notice variant="error">{sessionError || error}</Notice>}
    <Card className="space-y-3 p-4">
      <Field label="Search models" value={search} onChange={event => setSearch(event.target.value)} />
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 flex-1 text-sm">Tier<Select value={tier} onValueChange={setTier}><SelectTrigger aria-label="Tier"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="regular">Regular</SelectItem><SelectItem value="premium">Premium</SelectItem><SelectItem value="unrestricted">Unrestricted</SelectItem></SelectContent></Select></div>
        <div className="min-w-0 flex-1 text-sm">Status<Select value={status} onValueChange={setStatus}><SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="available">Available</SelectItem><SelectItem value="degraded">Degraded</SelectItem><SelectItem value="unavailable">Unavailable</SelectItem></SelectContent></Select></div>
      </div>
    </Card>
    {!items && !error && <p>Loading models...</p>}
    {items && filtered.length === 0 && <p>No models match your search.</p>}
    {filtered.map(model => { const value = results[model.id]; return <Card key={model.id} className="min-w-0 space-y-2 p-4">
      <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h2 className="break-all font-semibold">{model.id}</h2><p className="text-sm">{tierLabel(model.tier)} · {model.multiplier === null ? 'No price' : `× ${model.multiplier}`}</p></div><Button type="button" size="sm" aria-label={`Test ${model.id}`} disabled={model.status === 'unavailable' || action.pending} onClick={() => test(model)}><Play size={16} /></Button></div>
      <Badge variant={model.status === 'available' ? 'green' : model.status === 'degraded' ? 'amber' : 'neutral'}>{model.status[0].toUpperCase() + model.status.slice(1)}</Badge>
      {model.inputOverheadTokens > 0 && <p className="text-sm text-muted-foreground">Estimated extra input: {model.inputOverheadTokens.toLocaleString()} tokens per call; {model.streamInputOverheadTokens.toLocaleString()} when streaming. Provider-added instructions or other processing may contribute. Estimates can vary; zero can mean no estimate is available. All provider-reported input tokens are charged like your own tokens.</p>}
      {value?.result && <p className="text-sm">{value.result.ok ? 'Works' : 'Failed'} · {(value.result.latencyMs / 1000).toFixed(2)} s · {value.result.inputTokens} in / {value.result.outputTokens} out · {formatCredits(value.result.charged)} tokens charged</p>}
      {value?.error === 402 ? <p className="text-sm">Not enough {tierLabel(model.tier)} tokens. <a className="underline" href="/top-up">Top up</a> to test this model.</p> : value?.error === 429 ? <p className="text-sm">Wait a few seconds</p> : value?.error ? <p className="text-sm">Failed to test this model.</p> : null}
    </Card>; })}
  </div></main>;
}
