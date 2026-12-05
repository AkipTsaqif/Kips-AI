import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, modelTestResults, readinessItems, tierLabel, type ModelCapabilities, type ModelReadiness, type ModelTest, type Price, type UpstreamConnection, type UpstreamOverview, type Tier, type UpstreamInput } from '../api.js';
import { formatDate, formatDateTitle } from '../format.js';
import { overheadApi, type ModelOverhead } from '../api-overhead.js';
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
function ModelTestButton({ boundary, model, disabled, capabilities, onTested }: Pick<VerifiedPortal, 'boundary'> & { model: string; disabled: boolean; capabilities?: ModelCapabilities; onTested: (result: ModelTest) => void }) {
  const action = useGuardedAction(boundary);
  const mounted = useMounted();
  const [results, setResults] = useState<ModelTest[]>([]);
  const [failure, setFailure] = useState('');
  function test() {
    setFailure('');
    void action.run(async () => {
      try {
        const response = await api.testModel(model, undefined, 'all');
        if (!mounted() || !boundary.isCurrent()) return;
        const next = modelTestResults(response);
        setResults(next);
        for (const item of next) onTested(item);
      } catch (error) {
        if (mounted() && boundary.isCurrent()) setFailure(errorText(error));
      }
    });
  }
  return <div className="flex min-w-0 flex-col items-end gap-1">
    <Button type="button" size="sm" variant="outline" disabled={disabled || action.pending} onClick={test} aria-label={`Test ${model}`}>{action.pending ? 'Testing…' : 'Test'}</Button>
    {results.length > 0 && <div className="space-y-1 text-right text-xs" data-testid={`test-result-${model}`}>
      {results.map(result => <p key={`${result.id}-${result.mode ?? 'basic'}`}>
        <Badge variant={result.ok ? 'green' : 'red'}>{result.ok ? 'Works' : 'Failed'}</Badge>{result.mode && <><span className="ml-1">{result.mode}</span></>}{' '}
        {(result.latencyMs / 1000).toFixed(1)} s{result.ttftMs != null ? ` · TTFT ${(result.ttftMs / 1000).toFixed(1)} s` : ''}
        {result.inputTokens != null && result.outputTokens != null ? ` · ${result.inputTokens} in / ${result.outputTokens} out` : ''}
        {result.inputOverheadTokens != null ? ` · Hidden input ≈ ${result.inputOverheadTokens.toLocaleString()} tokens` : ''}
        {!result.ok && result.error ? <> · <span className="break-words">{result.error}</span></> : null}
        {result.ok && result.reply ? <> · <span className="break-words">“{result.reply.slice(0, 60)}”</span></> : null}
      </p>)}
      {capabilities?.tools && !results.some(result => result.mode === 'tools') && <p className="text-muted-foreground">Tools probe not returned.</p>}
    </div>}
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
        <span className="flex min-w-0 items-center gap-2"><Badge variant={item.ok ? 'green' : 'red'}>{item.ok ? 'OK' : 'Failed'}</Badge><code className="break-all">{item.model}</code><span className="text-muted-foreground">{tierLabel(item.tier)}</span>{item.mode && <Badge variant="neutral">{item.mode}</Badge>}</span>
        <span className="text-xs text-muted-foreground">{item.ok ? `${item.inputTokens ?? 0} in / ${item.outputTokens ?? 0} out · ` : `${item.error} · `}{(item.latencyMs / 1000).toFixed(1)} s{item.ttftMs != null ? ` · TTFT ${(item.ttftMs / 1000).toFixed(1)} s` : ''}{item.createdAt ? <> · <time title={formatDateTitle(item.createdAt)}>{formatDate(item.createdAt)}</time></> : null}</span>
      </li>)}
    </ul>
  </Card>;
}

function OverheadEditor({ boundary, model, value, onChanged }: Pick<VerifiedPortal, 'boundary'> & { model: string; value?: ModelOverhead; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('0');
  const [stream, setStream] = useState('0');
  const [error, setError] = useState('');
  const action = useGuardedAction(boundary);
  const mounted = useMounted();
  const pending = action.pending;
  const valid = [input, stream].every(v => /^\d+$/.test(v) && Number(v) <= 1_000_000);
  function run(reset: boolean) {
    if (!reset && !valid) return;
    void action.run(async () => {
      setError('');
      try {
        if (reset) await overheadApi.reset(model);
        else await overheadApi.save(model, Number(input), Number(stream));
        if (!mounted() || !boundary.isCurrent()) return;
        setOpen(false);
        onChanged();
      } catch (e) {
        if (mounted() && boundary.isCurrent()) setError(errorText(e));
      }
    });
  }
  return <div className="space-y-1 text-xs">
    {value && <p>Hidden input ≈ {value.inputOverheadTokens.toLocaleString()} tokens (stream ≈ {value.streamInputOverheadTokens.toLocaleString()}) · {value.source}</p>}
    <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { setError(''); setInput(String(value?.inputOverheadTokens ?? 0)); setStream(String(value?.streamInputOverheadTokens ?? 0)); setOpen(true); }}>Edit hidden input</Button>
    {value && <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => void run(true)}>Reset</Button>}
    <AlertDialog open={open} onOpenChange={setOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Edit hidden input for {model}</AlertDialogTitle><AlertDialogDescription>Set the estimated extra input tokens for each mode. Owner tests estimate these from reported usage; they cannot identify the exact cause. Reset removes both values until the next test.</AlertDialogDescription></AlertDialogHeader>
      <Field label="Input overhead tokens" type="number" min={0} max={1000000} step={1} value={input} onChange={e => setInput(e.target.value)} />
      <Field label="Streaming input overhead tokens" type="number" min={0} max={1000000} step={1} value={stream} onChange={e => setStream(e.target.value)} />
      {error && <Notice variant="error">{error}</Notice>}<AlertDialogFooter><AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel><Button type="button" disabled={!valid || pending} onClick={() => void run(false)}>Save</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
    {!open && error && <Notice variant="error">{error}</Notice>}
  </div>;
}

function TierCard({ tier, boundary, connection, prices, duplicates, readiness, overhead, onOverheadChanged, onChanged, onTested, onHealthCleared }: Pick<VerifiedPortal, 'boundary'> & { tier: Tier; connection: UpstreamConnection | null; prices: Map<string, Price>; duplicates: Set<string>; readiness: Map<string, ModelReadiness>; overhead: Map<string, ModelOverhead>; onOverheadChanged: () => void; onChanged: (next: UpstreamConnection | null) => void; onTested: (result: ModelTest) => void; onHealthCleared: (model: string) => void }) {
  const label = tier[0].toUpperCase() + tier.slice(1);
  const [baseURL, setBaseURL] = useState(connection?.baseURL ?? '');
  const [apiKey, setApiKey] = useState('');
  const [inputBound, setInputBound] = useState(String(connection?.inputBound ?? DEFAULT_INPUT_BOUND));
  const [outputBound, setOutputBound] = useState(String(connection?.outputBound ?? DEFAULT_OUTPUT_BOUND));
  const [defaultOutputHold, setDefaultOutputHold] = useState(String(connection?.defaultOutputHold ?? 1024));
  const [timeoutFirstToken, setTimeoutFirstToken] = useState(String(Math.round((connection?.timeoutFirstTokenMs ?? 120000) / 1000)));
  const [timeoutIdle, setTimeoutIdle] = useState(String(Math.round((connection?.timeoutIdleMs ?? 90000) / 1000)));
  const [timeoutTotal, setTimeoutTotal] = useState(String(Math.round((connection?.timeoutTotalMs ?? 900000) / 1000)));
  const [allowInsecureHttp, setAllowInsecureHttp] = useState(connection?.allowInsecureHttp ?? false);
  const [trustedPrivateHttp, setTrustedPrivateHttp] = useState(connection?.trustedPrivateHttp ?? false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const action = useGuardedAction(boundary);
  const mounted = useMounted();
  const live = () => mounted() && boundary.isCurrent();

  const plainHttp = isPlainHttp(baseURL);
  const bounds = [Number(inputBound), Number(outputBound)];
  const advanced = [Number(defaultOutputHold), Number(timeoutFirstToken), Number(timeoutIdle), Number(timeoutTotal)];
  const boundsValid = bounds.every(value => Number.isSafeInteger(value) && value >= 1 && value <= 10_000_000);
  const advancedValid = Number.isSafeInteger(advanced[0]) && advanced[0] >= 1 && advanced[0] <= 10_000_000
    && Number.isSafeInteger(advanced[1]) && advanced[1] >= 1 && advanced[1] <= 900
    && Number.isSafeInteger(advanced[2]) && advanced[2] >= 1 && advanced[2] <= 900
    && Number.isSafeInteger(advanced[3]) && advanced[3] >= 1 && advanced[3] <= 3_600;
  const canSave = baseURL.trim() !== '' && (apiKey.trim() !== '' || connection !== null) && boundsValid && advancedValid && (!plainHttp || allowInsecureHttp || trustedPrivateHttp);
  const hasStoredAdvancedSettings = connection !== null && [connection.defaultOutputHold, connection.timeoutFirstTokenMs, connection.timeoutIdleMs, connection.timeoutTotalMs].some(value => value !== undefined);
  const advancedChanged = hasStoredAdvancedSettings || trustedPrivateHttp || advanced[0] !== 1024 || advanced[1] !== 120 || advanced[2] !== 90 || advanced[3] !== 900;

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
    const input: UpstreamInput = {
      baseURL: baseURL.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      allowInsecureHttp: plainHttp && allowInsecureHttp,
      inputBound: bounds[0],
      outputBound: bounds[1],
      ...(advancedChanged ? {
        defaultOutputHold: advanced[0],
        timeoutFirstTokenMs: advanced[1] * 1000,
        timeoutIdleMs: advanced[2] * 1000,
        timeoutTotalMs: advanced[3] * 1000,
        trustedPrivateHttp,
      } : {}),
    };
    run('Connecting to OmniRoute and loading models…', () => api.saveUpstream(tier, input), next => `Saved. OmniRoute returned ${next?.models.length ?? 0} model${next?.models.length === 1 ? '' : 's'}.`);
  }

  const upstreamNames = connection?.modelNames ?? (connection?.models ?? []).map(upstreamId => ({ upstreamId, publicName: `kips/${{ regular: 'reg', premium: 'pre', unrestricted: 'unc' }[tier]}/${upstreamId.split('/').pop()}` }));
  const models = upstreamNames.map(item => item.publicName);
  const unpriced = models.filter(model => !duplicates.has(model) && !prices.has(model));
  const modelCapabilities = connection?.capabilities ?? {};
  const capabilityBadges = (capabilities: ModelCapabilities | undefined) => {
    if (!capabilities) return null;
    const items: string[] = [];
    if (capabilities.contextLength != null) items.push(`Context ${(capabilities.contextLength / 1000).toFixed(capabilities.contextLength >= 10000 ? 0 : 1)}k`);
    if (capabilities.maxOutputTokens != null) items.push(`Max output ${capabilities.maxOutputTokens.toLocaleString()}`);
    if (capabilities.vision) items.push('Vision');
    if (capabilities.tools) items.push('Tools');
    if (capabilities.reasoning) items.push('Reasoning');
    if (capabilities.structuredOutput) items.push('JSON output');
    return items.map(item => <Badge key={item} variant="neutral">{item}</Badge>);
  };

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
      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer font-semibold">Advanced</summary>
        <div className="mt-4 space-y-4">
          <p className="text-sm text-muted-foreground">Timeouts are entered in seconds. The API stores milliseconds. The default output hold applies when a customer does not set a maximum output.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Default output hold (tokens)" type="number" min={1} step={1} value={defaultOutputHold} onChange={event => setDefaultOutputHold(event.target.value)} required />
            <Field label="First-token timeout (seconds)" type="number" min={1} step={1} value={timeoutFirstToken} onChange={event => setTimeoutFirstToken(event.target.value)} required />
            <Field label="Idle timeout (seconds)" type="number" min={1} step={1} value={timeoutIdle} onChange={event => setTimeoutIdle(event.target.value)} required />
            <Field label="Total timeout (seconds)" type="number" min={1} step={1} value={timeoutTotal} onChange={event => setTimeoutTotal(event.target.value)} required />
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={trustedPrivateHttp} onChange={event => setTrustedPrivateHttp(event.target.checked)} /> <span><strong>Trusted private network (plain HTTP)</strong><span className="block text-muted-foreground">Allow plain HTTP without the consent checkbox for private network hosts only. Public hosts are always rejected.</span></span></label>
        </div>
      </details>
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
            {upstreamNames.map(({ publicName: model, upstreamId }) => {
              const price = prices.get(model);
              const readinessItem = readiness.get(`${tier}:${model}`) ?? readiness.get(model);
              const blockers = readinessItem?.blockers ?? (duplicates.has(model) ? ['Duplicate model'] : !price ? ['No price'] : []);
              return <li key={upstreamId} className="flex min-w-0 flex-wrap items-start justify-between gap-3 px-3 py-3 text-sm" data-testid={`model-${model}`}>
                <div className="min-w-0 space-y-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2"><code className="min-w-0 break-all">{model}</code><span className="text-muted-foreground">Upstream: <code>{upstreamId}</code></span>
                    {readinessItem?.ready ? <Badge variant="green">Ready for customers</Badge> : duplicates.has(model) ? <Badge variant="red">Not offered</Badge> : price ? <Badge variant="green">× {price.multiplier}</Badge> : <Badge variant="amber">No price</Badge>}
                  </div>
                  <div className="flex flex-wrap gap-1">{capabilityBadges(readinessItem?.capabilities ?? modelCapabilities[upstreamId])}</div>
                  <OverheadEditor boundary={boundary} model={model} value={overhead.get(model)} onChanged={onOverheadChanged} />
                  {blockers.length > 0 && <ul className="list-disc pl-5 text-xs text-amber-800 dark:text-amber-200">{blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul>}
                  {readinessItem?.degraded && <div className="flex flex-wrap items-center gap-2 text-xs"><Badge variant="red">Degraded: {readinessItem.degraded.failures} failures</Badge><Button type="button" size="sm" variant="ghost" onClick={() => onHealthCleared(model)}>Mark healthy</Button></div>}
                </div>
                <ModelTestButton boundary={boundary} model={model} disabled={duplicates.has(model)} capabilities={readinessItem?.capabilities ?? modelCapabilities[upstreamId]} onTested={onTested} />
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
  const [readiness, setReadiness] = useState<Map<string, ModelReadiness>>(new Map());
  const [overhead, setOverhead] = useState<Map<string, ModelOverhead>>(new Map());
  const overheadLatest = useLatest(boundary);
  async function loadOverhead() {
    const ticket = overheadLatest.begin();
    try { const result = await overheadApi.list(); if (ticket.isLatest()) setOverhead(new Map(result.items.map(item => [item.model, item]))); } catch { /* supplementary data */ }
  }
  const latest = useLatest(boundary);
  const readinessLatest = useLatest(boundary);
  const testsLatest = useLatest(boundary);

  async function loadTests() {
    const ticket = testsLatest.begin();
    try { const result = await api.modelTests(); if (ticket.isLatest()) setTests(result.items); } catch { /* the log is informational */ }
  }

  async function loadReadiness() {
    const ticket = readinessLatest.begin();
    try {
      const result = readinessItems(await api.ownerReadiness());
      if (!ticket.isLatest()) return;
      setReadiness(new Map(result.flatMap(item => [[`${item.tier}:${item.model}`, item], [item.model, item]])));
    } catch { /* readiness is supplementary to the connections page */ }
  }

  async function clearHealth(model: string) {
    try {
      await api.clearModelHealth(model);
      if (boundary.isCurrent()) await loadReadiness();
    } catch { /* keep the degraded state visible when the action fails */ }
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

  useEffect(() => { void load(); void loadTests(); void loadReadiness(); void loadOverhead(); }, []);

  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Owner models" description="Connect an OmniRoute API key per tier. Kips loads the models that key may use from OmniRoute's /v1/models." />
      {error && <Notice variant="error">{error}</Notice>}
      {loadError && <Notice variant="error">{loadError}</Notice>}
      {loading && !overview && <p role="status">Loading connections…</p>}
      {overview && !overview.available && <Notice variant="warning">Key storage is not configured on this server. Set <code>KIPS_UPSTREAM_SECRET</code> (32+ characters) and restart.</Notice>}
      {overview?.envOverride && <Notice variant="warning">The server was started with a fixed OmniRoute model from environment variables. Customers use that model, not the tier connections below, until it is restarted without <code>KIPS_LOCAL_MODEL_MODE=omniroute</code>.</Notice>}
      {overview?.duplicates?.length ? <Notice variant="warning">Same public name for more than one upstream model — not offered: {overview.duplicates.join(', ')}</Notice> : null}
      {overview?.available && (['regular', 'premium', 'unrestricted'] as const).map(tier => <TierCard key={tier} tier={tier} boundary={boundary} connection={overview.tiers.find(item => item.tier === tier)?.connection ?? null} prices={prices} duplicates={new Set(overview.duplicates ?? [])} readiness={readiness} overhead={overhead} onOverheadChanged={() => { void loadOverhead(); }} onTested={() => { void loadTests(); void loadReadiness(); void loadOverhead(); }} onHealthCleared={model => { void clearHealth(model); }}
        onChanged={next => { setOverview(current => {
          if (!current) return current;
          const tiers = current.tiers.map(item => item.tier === tier ? { ...item, connection: next } : item);
          const duplicates = new Set<string>();
          for (const item of tiers) {
            const seen = new Set<string>();
            for (const upstreamId of item.connection?.models ?? []) { const model = `kips/${{ regular: 'reg', premium: 'pre', unrestricted: 'unc' }[item.tier]}/${upstreamId.split('/').pop()}`; if (seen.has(model)) duplicates.add(model); else seen.add(model); }
          }
          return { ...current, tiers, duplicates: [...duplicates].sort() };
        }); void loadPrices(); }} />)}
      {overview?.available && <TestLog items={tests} />}
    </div>
  </main>;
}
