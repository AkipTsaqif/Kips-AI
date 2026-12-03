import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError, tierLabel, type ChatMessage, type Tier } from '../api.js';
import { formatCredits, formatInteger } from '../format.js';
import { useAccount } from '../hooks/useAccount.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useLatest } from '../hooks/useLatest.js';
import { useMounted } from '../hooks/useMounted.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { BalanceStat } from '../ui/balance-stat.js';
import { Badge, Button, Card, CopyButton, Label, Notice, PageHeader, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/index.js';

type Turn = ChatMessage & { meta?: { tier: Tier | null; inputTokens: number; outputTokens: number; latencyMs: number; finishReason: string } };

const playgroundErrors: Record<number, string> = {
  402: 'Not enough tokens in this model\'s tier. Top up that tier and try again.',
  404: 'This model is no longer offered. Pick another model.',
  429: 'Too many requests right now. Wait a moment and try again.',
  503: 'This model is not available right now (it may have no price yet).',
};

function errorText(error: unknown) {
  if (error instanceof ApiError) {
    if (playgroundErrors[error.status]) return playgroundErrors[error.status];
    if (error.serverError) return error.serverError;
  }
  return error instanceof Error ? error.message : 'Request failed.';
}

/** Copy-as-code: the same request against the public API with a placeholder key. */
export function codeSnippets(baseURL: string, model: string, messages: ChatMessage[]) {
  const body = JSON.stringify({ model, messages }, null, 2);
  const curl = `curl ${baseURL}/v1/chat/completions \\\n  -H "Authorization: Bearer $KIPS_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${body.replace(/'/g, `'\\''`)}'`;
  const python = `from openai import OpenAI\n\nclient = OpenAI(base_url="${baseURL}/v1", api_key=os.environ["KIPS_API_KEY"])\nreply = client.chat.completions.create(\n    model=${JSON.stringify(model)},\n    messages=${JSON.stringify(messages, null, 4).replace(/\n/g, '\n    ')},\n)\nprint(reply.choices[0].message.content)`;
  const node = `import OpenAI from 'openai';\n\nconst client = new OpenAI({ baseURL: '${baseURL}/v1', apiKey: process.env.KIPS_API_KEY });\nconst reply = await client.chat.completions.create({\n  model: ${JSON.stringify(model)},\n  messages: ${JSON.stringify(messages, null, 2).replace(/\n/g, '\n  ')},\n});\nconsole.log(reply.choices[0].message.content);`;
  return { curl, python: `import os\n${python}`, node };
}

function CodePanel({ model, messages }: { model: string; messages: ChatMessage[] }) {
  const [lang, setLang] = useState<'curl' | 'python' | 'node'>('curl');
  const snippets = useMemo(() => codeSnippets(location.origin, model, messages), [model, messages]);
  const code = snippets[lang];
  return <Card className="min-w-0 space-y-3 p-4" data-testid="code-panel">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-bold">Use this in code</h2>
      <div role="group" aria-label="Code language" className="flex gap-1">
        {(['curl', 'python', 'node'] as const).map(item => <Button key={item} type="button" size="sm" variant={lang === item ? 'primary' : 'outline'} aria-pressed={lang === item} onClick={() => setLang(item)}>{item === 'curl' ? 'curl' : item === 'python' ? 'Python' : 'Node.js'}</Button>)}
      </div>
    </div>
    <p className="text-sm text-muted-foreground">Replace <code>KIPS_API_KEY</code> with a key from <a className="underline" href="/keys">API keys</a>. API calls use the same tokens as the playground.</p>
    <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs leading-5"><code data-testid="code-snippet">{code}</code></pre>
    <CopyButton value={code} label="Copy code" />
  </Card>;
}

export function Playground({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const { account, loading: modelsLoading } = useAccount(boundary);
  const models = account?.models ?? [];
  const [model, setModel] = useState('');
  const [selectOpen, setSelectOpen] = useState(false);
  const [system, setSystem] = useState('');
  const [prompt, setPrompt] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [failure, setFailure] = useState('');
  const [balance, setBalance] = useState<Record<Tier, string>>();
  const action = useGuardedAction(boundary);
  const latest = useLatest(boundary);
  const mounted = useMounted();

  useEffect(() => { if (models.length && !models.some(item => item.id === model)) setModel(models[0].id); }, [models, model]);
  useEffect(() => { if (checking) setSelectOpen(false); }, [checking]);

  async function loadBalance() {
    const ticket = latest.begin();
    try { const result = await api.balance(); if (ticket.isLatest()) setBalance(result.balances); } catch { /* balance is informational here */ }
  }
  useEffect(() => { void loadBalance(); }, []);

  const selectedModel = models.find(item => item.id === model);
  const selectedTier = selectedModel?.tier;
  const overhead = selectedModel?.inputOverheadTokens ?? 0;
  const streamOverhead = selectedModel?.streamInputOverheadTokens ?? 0;
  const history: ChatMessage[] = [...(system.trim() ? [{ role: 'system' as const, content: system.trim() }] : []), ...turns.map(({ role, content }) => ({ role, content }))];
  const pending: ChatMessage[] = prompt.trim() ? [...history, { role: 'user', content: prompt.trim() }] : history;

  function send(event: FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || !model) return;
    const messages: ChatMessage[] = [...history, { role: 'user', content: text }];
    setFailure('');
    void action.run(async () => {
      try {
        const reply = await api.playground(model, messages);
        if (!mounted() || !boundary.isCurrent()) return;
        const choice = reply.choices[0];
        setTurns(current => [...current, { role: 'user', content: text }, { role: 'assistant', content: choice.message.content, meta: { tier: reply.kips.tier, inputTokens: reply.usage.prompt_tokens, outputTokens: reply.usage.completion_tokens, latencyMs: reply.kips.latencyMs, finishReason: choice.finish_reason } }]);
        setPrompt('');
        void loadBalance();
      } catch (error) {
        if (mounted() && boundary.isCurrent()) setFailure(errorText(error));
      }
    });
  }

  return <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
    <div className="min-w-0 space-y-6">
      <PageHeader title="Playground" description="Try a model before you write code. Each reply uses tokens from the model's tier, like an API call." actions={turns.length > 0 ? <Button variant="outline" disabled={action.pending} onClick={() => { setTurns([]); setFailure(''); }}>Clear chat</Button> : undefined} />
      {sessionError && <Notice variant="error">{sessionError}</Notice>}
      <BalanceStat balance={balance} />
      {!modelsLoading && models.length === 0 && <Notice variant="warning">No models are available yet.</Notice>}

      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <Card className="min-w-0 space-y-4 p-4">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div data-slot="field" className="min-w-0 space-y-1">
              <Label htmlFor="playground-model">Model</Label>
              <Select value={model} onValueChange={value => { setModel(value); setFailure(''); }} open={selectOpen && !checking} onOpenChange={setSelectOpen} disabled={models.length === 0}>
                <SelectTrigger id="playground-model"><SelectValue /></SelectTrigger>
                <SelectContent>{models.map(item => <SelectItem key={item.id} value={item.id}>{item.id} · {tierLabel(item.tier)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {selectedTier && <p className="text-sm" data-testid="selected-tier">Uses <strong>{tierLabel(selectedTier)}</strong> tokens{balance ? ` (${formatCredits(balance[selectedTier])} left)` : ''}</p>}
          </div>
          {(overhead > 0 || streamOverhead > 0) && <p data-testid="model-overhead" className="text-sm text-muted-foreground">Estimated extra input: {overhead.toLocaleString()} tokens per call; {streamOverhead.toLocaleString()} when streaming. Provider-added instructions or other processing may contribute. Estimates can vary; zero can mean no estimate is available. All provider-reported input tokens are charged like your own tokens.</p>}
          <div data-slot="field" className="space-y-1">
            <Label htmlFor="playground-system">System prompt (optional)</Label>
            <textarea id="playground-system" rows={2} value={system} onChange={event => setSystem(event.target.value)} className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="You are a helpful assistant." />
          </div>

          <ol className="space-y-3" aria-label="Conversation">
            {turns.length === 0 && <li className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">Send a message to start. The conversation stays in this tab only.</li>}
            {turns.map((turn, index) => <li key={index} data-testid={`turn-${turn.role}`} className={`min-w-0 rounded-md p-3 text-sm ${turn.role === 'user' ? 'bg-muted' : 'border'}`}>
              <p className="mb-1 text-xs font-bold text-muted-foreground">{turn.role === 'user' ? 'You' : model}</p>
              <p className="whitespace-pre-wrap break-words">{turn.content}</p>
              {turn.meta && <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="reply-usage">
                {turn.meta.tier && <Badge variant="blue">{tierLabel(turn.meta.tier)}</Badge>}
                <span>{formatInteger(turn.meta.inputTokens)} in · {formatInteger(turn.meta.outputTokens)} out · {formatInteger(turn.meta.inputTokens + turn.meta.outputTokens)} tokens processed</span>
                <span>{(turn.meta.latencyMs / 1000).toFixed(1)} s</span>
                {turn.meta.finishReason === 'length' && <Badge variant="amber">Cut off at the output limit</Badge>}
              </p>}
            </li>)}
          </ol>

          {failure && <Notice variant="error">{failure}</Notice>}
          <form onSubmit={send} className="space-y-2" aria-busy={action.pending}>
            <Label htmlFor="playground-prompt">Message</Label>
            <textarea id="playground-prompt" rows={4} value={prompt} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="Ask something…" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">Ctrl+Enter to send. Tokens charged = tokens processed × the model's multiplier.</p>
              <Button type="submit" disabled={action.pending || !prompt.trim() || !model}>{action.pending ? 'Waiting for reply…' : 'Send'}</Button>
            </div>
          </form>
        </Card>
        {model && <CodePanel model={model} messages={pending.length ? pending : [{ role: 'user', content: 'Hello!' }]} />}
      </div>
    </div>
  </main>;
}
