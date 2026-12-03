import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, tierLabel, type ModelTest, type Price, type UpstreamConnection, type UpstreamOverview, type Tier } from '../api.js';
import { formatDate, formatDateTitle } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useLatest } from '../hooks/useLatest.js';
import { useMounted } from '../hooks/useMounted.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../ui/alert-dialog.js';
import { Badge, Button, buttonVariants, Card, Field, Notice, PageHeader } from '../ui/index.js';

const DEFAULT_INPUT_BOUND = 16000;
const DEFAULT_OUTPUT_BOUND = 4000;

const errorText = (error: unknown) => error instanceof ApiError && error.serverError ? error.serverError : error instanceof Error ? error.message : 'Request failed.';
const isLoopback = (value: string) => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname); } catch { return false; } };
const isPlainHttp = (value: string) => value.trim().toLowerCase().startsWith('http://') && !isLoopback(value.trim());

function ConnectionStatus({ connection }: { connection: UpstreamConnection | null }) {
  if (!connection) return <Badge variant="neutral">Not connected</Badge>;
  if (connection.lastError) return <Badge variant="red">Last check failed</Badge>;
  return <Badge variant="green">Connected</Badge>;
}

/** One-click owner test of a model. Not billed to any customer; logged on the server. */
function ModelTestButton({ boundary, model, disabled, onTested }: Pick<VerifiedPortal, 'boundary'> & { model: string; disabled: boolean; onTested: (result: ModelTest) => void }) {
  const action = useGuardedAction(boundary);
  const mounted = useMounted();
  const [result, setResult] = useState<ModelTest | null>(null);
  const [failure, setFailure] = useState('');
  function test() {
    setFailure('');
    void action.run(async () => {
      try {
        const next = await api.testModel(model);
        if (!mounted() || !boundary.isCurrent()) return;
        setResult(next);
        onTested(next);
      } catch (error) {
        if (mounted() && boundary.isCurrent()) setFailure(errorText(error));
      }
    });
  }
  return <div className="flex min-w-0 flex-col items-end gap-1">
    <Button type="button" size="sm" variant="outline" disabled={disabled || action.pending} onClick={test} aria-label={`Test ${model}`}>{action.pending ? 'Testing…' : 'Test'}</Button>
    {result && <p className="text-right text-xs" data-testid={`test-result-${model}`}>
      {result.ok ? <><Badge variant="green">Works</Badge> {(result.latencyMs / 1000).toFixed(1)} s · {result.inputTokens} in / {result.outputTokens} out{result.reply ? <> · <span className="break-words">“{result.reply.slice(0, 60)}”</span></> : null}</> : <><Badge variant="red">Failed</Badge> <span className="break-words">{result.error}</span></>}
    </p>}
    {failure && <p className="text-right text-xs text-red-700 dark:text-red-400">{failure}</p>}
  </div>;
}

function TestLog({ items }: { items: ModelTest[] }) {
  if (!items.length) return null;
  return <Card className="min-w-0 space-y-3 p-5">
    <h2 className="text-xl font-bold">Recent model tests</h2>
    <p className="text-sm text-muted-foreground">Owner tests go straight to OmniRoute and are not charged to any customer. Each test sends a short prompt with a 64-token output cap.</p>
    <ul className="divide-y rounded-lg border" aria-label="Recent model tests">
      {items.map(item => <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="flex min-w-0 items-center gap-2"><Badge variant={item.ok ? 'green' : 'red'}>{item.ok ? 'OK' : 'Failed'}</Badge><code className="break-all">{item.model}</code><span className="text-muted-foreground">{tierLabel(item.tier)}</span></span>
        <span className="text-xs text-muted-foreground">{item.ok ? `${item.inputTokens} in / ${item.outputTokens} out · ` : `${item.error} · `}{(item.latencyMs / 1000).toFixed(1)} s{item.createdAt ? <> · <time title={formatDateTitle(item.createdAt)}>{formatDate(item.createdAt)}</time></> : null}</span>
      </li>)}
    </ul>
  </Card>;
}

function TierCard({ tier, boundary, connection, prices, duplicates, onChanged, onTested }: Pick<VerifiedPortal, 'boundary'> & { tier: Tier; connection: UpstreamConnection | null; prices: Map<string, Price>; duplicates: Set<string>; onChanged: (next: UpstreamConnection | null) => void; onTested: (result: ModelTest) => void }) {
  const label = tier[0].toUpperCase() + tier.slice(1);
  const [baseURL, setBaseURL] = useState(connection?.baseURL ?? '');
  const [apiKey, setApiKey] = useState('');
  const [inputBound, setInputBound] = useState(String(connection?.inputBound ?? DEFAULT_INPUT_BOUND));
  const [outputBound, setOutputBound] = useState(String(connection?.outputBound ?? DEFAULT_OUTPUT_BOUND));
  const [allowInsecureHttp, setAllowInsecureHttp] = useState(connection?.allowInsecureHttp ?? false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const action = useGuardedAction(boundary);
  const mounted = useMounted();
  const live = () => mounted() && boundary.isCurrent();

  const plainHttp = isPlainHttp(baseURL);
  const bounds = [Number(inputBound), Number(outputBound)];
  const boundsValid = bounds.every(value => Number.isSafeInteger(value) && value >= 1 && value <= 10_000_000);
  const canSave = baseURL.trim() !== '' && (apiKey.trim() !== '' || connection !== null) && boundsValid && (!plainHttp || allowInsecureHttp);

  function run(label: string, fn: () => Promise<UpstreamConnection | null>, done: (next: UpstreamConnection | null) => string) {
    setMessage(label);
    setFailure('');
    void action.run(async () => {
      try {
        const next = await fn();
        if (!live()) return;
        onChanged(next);
        setApiKey('');
        setMessage(done(next));
      } catch (error) {
        if (!live()) return;
        setMessage('');
        setFailure(errorText(error));
      }
    });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    run('Connecting to OmniRoute and loading models…', () => api.saveUpstream(tier, {
      baseURL: baseURL.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      allowInsecureHttp: plainHttp && allowInsecureHttp,
      inputBound: bounds[0],
      outputBound: bounds[1],
    }), next => `Saved. OmniRoute returned ${next?.models.length ?? 0} model${next?.models.length === 1 ? '' : 's'}.`);
  }

  const models = connection?.models ?? [];
  const unpriced = models.filter(model => !duplicates.has(model) && !prices.has(model));

  return <Card className="space-y-5 p-5" data-testid={`tier-${tier}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-xl font-bold">{label} tier</h2>

      </div>
      <ConnectionStatus connection={connection} />
    </div>

    <form onSubmit={save} className="max-w-xl space-y-4" aria-busy={action.pending}>
      <Field label="OmniRoute base URL" value={baseURL} onChange={event => setBaseURL(event.target.value)} required autoComplete="off" spellCheck={false} placeholder="https://omniroute.example.com/v1" hint="The OpenAI-compatible root. /v1 is added if missing." />
      {plainHttp && <div className="space-y-2">
        <Notice variant="warning">This is plain HTTP. The API key and every prompt travel unencrypted. Use HTTPS, or a loopback address when Kips runs on the same machine as OmniRoute.</Notice>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={allowInsecureHttp} onChange={event => setAllowInsecureHttp(event.target.checked)} />I understand. Allow plain HTTP for this connection.</label>
      </div>}
      <Field label="OmniRoute API key" type="password" value={apiKey} onChange={event => setApiKey(event.target.value)} autoComplete="new-password" spellCheck={false} required={!connection}
        placeholder={connection ? `Saved key ends in ${connection.apiKeyLast4}` : 'sk-…'}
        hint={connection ? 'Leave blank to keep the saved key. It is stored encrypted and never shown again.' : 'Stored encrypted on the server. It is never shown again.'} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Input token limit" type="number" inputMode="numeric" min={1} step={1} value={inputBound} onChange={event => setInputBound(event.target.value)} required />
        <Field label="Output token limit" type="number" inputMode="numeric" min={1} step={1} value={outputBound} onChange={event => setOutputBound(event.target.value)} required />
      </div>
      <p className="text-sm text-muted-foreground">Each call holds (input + output limit) × multiplier tokens from the balance, then charges the real usage. The output limit is sent as <code>max_tokens</code>.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={action.pending || !canSave}>{action.pending ? 'Working…' : connection ? 'Save and reload models' : 'Connect and load models'}</Button>
        {connection && <Button type="button" variant="outline" disabled={action.pending} onClick={() => run('Loading models from OmniRoute…', () => api.refreshUpstream(tier), next => `Reloaded. OmniRoute returned ${next?.models.length ?? 0} model${next?.models.length === 1 ? '' : 's'}.`)}>Reload models</Button>}
        {connection && <AlertDialog>
          <AlertDialogTrigger asChild><Button type="button" variant="ghost" className="text-red-700 dark:text-red-400" disabled={action.pending}>Disconnect</Button></AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Disconnect the {label} tier?</AlertDialogTitle>
              <AlertDialogDescription>The saved key is deleted. The models from this connection will no longer be offered.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction className={buttonVariants({ variant: 'destructive' })} onClick={() => run('Disconnecting…', async () => { await api.removeUpstream(tier); return null; }, () => 'Disconnected.')}>Disconnect</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
      </div>
    </form>

    <p role="status" aria-live="polite" data-testid="tier-message" className={message ? 'text-sm' : 'sr-only'}>{message}</p>
    {failure && <Notice variant="error">{failure}</Notice>}
    {connection?.lastError && !failure && <Notice variant="error">Last check failed: {connection.lastError} The previous model list is still in use.</Notice>}

    {connection && <section className="space-y-3" aria-labelledby={`${tier}-models-heading`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`${tier}-models-heading`} className="text-lg font-bold">Models from OmniRoute ({models.length})</h3>
        {connection.modelsRefreshedAt && <p className="text-sm text-muted-foreground">Loaded <time title={formatDateTitle(connection.modelsRefreshedAt)}>{formatDate(connection.modelsRefreshedAt)}</time></p>}
      </div>
      {models.length === 0
        ? <Notice variant="warning">OmniRoute returned no models for this key. Check the key's model permissions in OmniRoute.</Notice>
        : <>
          {unpriced.length > 0 && <Notice variant="warning">{unpriced.length} model{unpriced.length === 1 ? ' has' : 's have'} no price, so customers cannot call {unpriced.length === 1 ? 'it' : 'them'} yet. Set a multiplier on <a className="underline" href="/owner/pricing">Owner pricing</a>.</Notice>}
          <ul className="divide-y rounded-lg border" aria-label={`${label} tier models`}>
            {models.map(model => {
              const price = prices.get(model);
              return <li key={model} className="flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-sm" data-testid={`model-${model}`}>
                <span className="flex min-w-0 flex-wrap items-center gap-2"><code className="min-w-0 break-all">{model}</code>
                {duplicates.has(model) ? <Badge variant="red">Not offered</Badge> : price ? <Badge variant="green">× {price.multiplier}</Badge> : <Badge variant="amber">No price</Badge>}</span>
                <ModelTestButton boundary={boundary} model={model} disabled={duplicates.has(model)} onTested={onTested} />
              </li>;
            })}
          </ul>
        </>}
    </section>}
  </Card>;
}

export function OwnerModels({ boundary, checking, error }: VerifiedPortal) {
  const [overview, setOverview] = useState<UpstreamOverview>();
  const [prices, setPrices] = useState<Map<string, Price>>(new Map());
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tests, setTests] = useState<ModelTest[]>([]);
  const latest = useLatest(boundary);
  const testsLatest = useLatest(boundary);

  async function loadTests() {
    const ticket = testsLatest.begin();
    try { const result = await api.modelTests(); if (ticket.isLatest()) setTests(result.items); } catch { /* the log is informational */ }
  }

  async function loadPrices() {
    const ticket = latest.begin();
    try {
      const list = await api.prices();
      if (!ticket.isLatest()) return;
      // Newest version per model wins.
      const map = new Map<string, Price>();
      for (const price of [...list].sort((a, b) => Number(b.version) - Number(a.version))) if (!map.has(price.model)) map.set(price.model, price);
      setPrices(map);
    } catch { /* Prices are a hint here; the page still works without them. */ }
  }

  async function load() {
    const ticket = latest.begin();
    setLoading(true);
    setLoadError('');
    try {
      const result = await api.upstreams();
      if (ticket.isLatest()) setOverview(result);
    } catch (failure) {
      if (ticket.isLatest()) setLoadError(failure instanceof ApiError && failure.status === 403 ? 'A verified owner session is required.' : errorText(failure));
    } finally {
      if (ticket.isLatest()) setLoading(false);
    }
    await loadPrices();
  }

  useEffect(() => { void load(); void loadTests(); }, []);

  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Owner models" description="Connect an OmniRoute API key per tier. Kips loads the models that key may use from OmniRoute's /v1/models." />
      {error && <Notice variant="error">{error}</Notice>}
      {loadError && <Notice variant="error">{loadError}</Notice>}
      {loading && !overview && <p role="status">Loading connections…</p>}
      {overview && !overview.available && <Notice variant="warning">Key storage is not configured on this server. Set <code>KIPS_UPSTREAM_SECRET</code> (32+ characters) and restart.</Notice>}
      {overview?.envOverride && <Notice variant="warning">The server was started with a fixed OmniRoute model from environment variables. Customers use that model, not the tier connections below, until it is restarted without <code>KIPS_LOCAL_MODEL_MODE=omniroute</code>.</Notice>}
      {overview?.duplicates?.length ? <Notice variant="warning">Listed by more than one tier — not offered: {overview.duplicates.join(', ')}</Notice> : null}
      {overview?.available && (['regular', 'premium', 'unrestricted'] as const).map(tier => <TierCard key={tier} tier={tier} boundary={boundary} connection={overview.tiers.find(item => item.tier === tier)?.connection ?? null} prices={prices} duplicates={new Set(overview.duplicates ?? [])} onTested={() => void loadTests()}
        onChanged={next => { setOverview(current => {
          if (!current) return current;
          const tiers = current.tiers.map(item => item.tier === tier ? { ...item, connection: next } : item);
          const seen = new Set<string>(); const duplicates = new Set<string>();
          for (const item of tiers) for (const model of item.connection?.models ?? []) { if (seen.has(model)) duplicates.add(model); else seen.add(model); }
          return { ...current, tiers, duplicates: [...duplicates].sort() };
        }); void loadPrices(); }} />)}
      {overview?.available && <TestLog items={tests} />}
    </div>
  </main>;
}
