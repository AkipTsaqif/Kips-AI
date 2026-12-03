import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, tierLabel, type Tier } from '../api.js';
import type { KeyAccount } from '../api-keys.js';
import { apiKeys, type ApiKey, type KeyLimit, type KeyPeriod, type KeySettings } from '../api-keys.js';
import { formatCredits, formatDate, formatDateTitle, truncateMiddle } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useLatest } from '../hooks/useLatest.js';
import { useMounted } from '../hooks/useMounted.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../ui/alert-dialog.js';
import { Badge, Button, buttonVariants, CopyButton, DataTable, EmptyState, Field, Label, Notice, PageHeader, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge, type DataTableColumn } from '../ui/index.js';

const keyTiers: readonly Tier[] = ['regular', 'premium', 'unrestricted'];
const keyPeriods: readonly KeyPeriod[] = ['daily', 'weekly', 'monthly', 'lifetime'];
const MAX_KEY_TOKENS = 1_000_000_000_000;

type DraftLimit = { tier: Tier; tokens: string; period: KeyPeriod };
type DialogMode = 'create' | 'edit';

type KeyDialogProps = {
  open: boolean;
  mode: DialogMode;
  keyData: ApiKey | null;
  models: KeyAccount['models'];
  pending: boolean;
  error: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (settings: KeySettings) => void;
};

function errorText(error: unknown) {
  if (error instanceof ApiError && (error.serverError || error.code)) return error.serverError || error.code!;
  return error instanceof Error ? error.message : 'Request failed.';
}

function relativeTime(value: string | null) {
  if (!value) return 'Never';
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return 'Unavailable';
  const seconds = Math.round((date - Date.now()) / 1000);
  const absolute = Math.abs(seconds);
  const [amount, unit] = absolute < 60 ? [seconds, 'second'] : absolute < 3600 ? [Math.round(seconds / 60), 'minute'] : absolute < 86400 ? [Math.round(seconds / 3600), 'hour'] : [Math.round(seconds / 86400), 'day'];
  return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(amount, unit as Intl.RelativeTimeFormatUnit);
}

function usagePercent(used: string, tokens: number) {
  const value = Number(used);
  if (!Number.isFinite(value) || value <= 0 || tokens <= 0) return 0;
  return Math.min(100, Math.max(0, (value / tokens) * 100));
}

function periodLabel(period: KeyPeriod) {
  return period === 'lifetime' ? 'lifetime' : period;
}

function emptyDraft(mode: DialogMode, key: ApiKey | null): { name: string; models: string[] | null; limits: DraftLimit[] } {
  if (mode === 'edit' && key) {
    return {
      name: key.name ?? '',
      models: key.allowed_models ? [...key.allowed_models] : null,
      limits: key.limits.map(limit => ({ tier: limit.tier, tokens: String(limit.tokens), period: limit.period })),
    };
  }
  return { name: '', models: null, limits: [] };
}

function KeySettingsDialog({ open, mode, keyData, models, pending, error, onOpenChange, onSubmit }: KeyDialogProps) {
  const initial = emptyDraft(mode, keyData);
  const [name, setName] = useState(initial.name);
  const [allowedModels, setAllowedModels] = useState<string[] | null>(initial.models);
  const [limits, setLimits] = useState<DraftLimit[]>(initial.limits);
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    if (!open) return;
    const next = emptyDraft(mode, keyData);
    setName(next.name);
    setAllowedModels(next.models);
    setLimits(next.limits);
    setValidationError('');
  }, [open, mode, keyData?.id]);

  function toggleModel(model: string) {
    setAllowedModels(current => {
      if (current === null) return [model];
      const next = current.includes(model) ? current.filter(item => item !== model) : [...current, model];
      return next.length === 0 ? null : next;
    });
  }

  function addLimit() {
    const tier = keyTiers.find(item => !limits.some(limit => limit.tier === item));
    if (!tier) return;
    setLimits(current => [...current, { tier, tokens: '', period: 'daily' }]);
  }

  function updateLimit(index: number, change: Partial<DraftLimit>) {
    setLimits(current => current.map((limit, currentIndex) => currentIndex === index ? { ...limit, ...change } : limit));
  }

  function removeLimit(index: number) {
    setLimits(current => current.filter((_, currentIndex) => currentIndex !== index));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length > 60) {
      setValidationError('Name must be 60 characters or fewer.');
      return;
    }
    const seen = new Set<Tier>();
    const parsedLimits: KeyLimit[] = [];
    for (const limit of limits) {
      const tokens = Number(limit.tokens);
      if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > MAX_KEY_TOKENS) {
        setValidationError('Each token cap must be a whole number from 1 to 1,000,000,000,000.');
        return;
      }
      if (seen.has(limit.tier)) {
        setValidationError('A key can have one cap per tier.');
        return;
      }
      seen.add(limit.tier);
      parsedLimits.push({ tier: limit.tier, tokens, period: limit.period, used: '0' });
    }
    setValidationError('');
    const settings: KeySettings = {};
    if (trimmedName) settings.name = trimmedName;
    if (mode === 'edit' || allowedModels !== null) settings.allowedModels = allowedModels;
    if (mode === 'edit' || parsedLimits.length > 0) settings.limits = parsedLimits.map(({ tier, tokens, period }) => ({ tier, tokens, period }));
    onSubmit(settings);
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent role="dialog" className="max-h-[calc(100dvh-2rem)] overflow-y-auto" aria-describedby="key-dialog-description">
        <AlertDialogHeader>
          <AlertDialogTitle>{mode === 'create' ? 'Create API key' : 'Edit API key'}</AlertDialogTitle>
          <AlertDialogDescription id="key-dialog-description">Give this key a name, restrict its models, or set a token cap. Caps count tokens charged, including model multipliers.</AlertDialogDescription>
        </AlertDialogHeader>
        <form className="mt-5 space-y-5" onSubmit={submit} aria-busy={pending}>
          <Field label="Key name" value={name} maxLength={60} onChange={event => setName(event.target.value)} placeholder="e.g. Production app" autoComplete="off" hint="Optional. Use a unique name of up to 60 characters." />

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Model access</legend>
            <p className="text-sm text-muted-foreground">{allowedModels === null ? 'All available models can use this key.' : `${allowedModels.length} model${allowedModels.length === 1 ? '' : 's'} selected.`}</p>
            <div className="flex min-w-0 flex-wrap gap-2" role="group" aria-label="Allowed models">
              {models.map(model => {
                const selected = allowedModels?.includes(model.id) ?? false;
                return <button key={model.id} type="button" aria-pressed={selected} aria-label={`${selected ? 'Remove' : 'Allow'} ${model.id}`} data-testid={`model-chip-${model.id}`} onClick={() => toggleModel(model.id)} className={`max-w-full rounded-full border px-3 py-1.5 text-left text-sm ${selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-muted'}`}><span className="break-all">{model.id}</span><span className="ml-1 opacity-75">· {tierLabel(model.tier)}</span></button>;
              })}
              {models.length === 0 && <span className="text-sm text-muted-foreground">No models are available yet.</span>}
            </div>
            {allowedModels !== null && <Button type="button" variant="link" size="sm" className="px-0" onClick={() => setAllowedModels(null)}>Allow all models</Button>}
          </fieldset>

          <fieldset className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <legend className="text-sm font-medium">Token caps</legend>
              <Button type="button" variant="outline" size="sm" disabled={limits.length >= keyTiers.length} onClick={addLimit}>Add limit</Button>
            </div>
            <p className="text-sm text-muted-foreground">Optional caps apply per tier and period. Usage includes held and settled tokens charged to this key.</p>
            {limits.length === 0 && <p className="text-sm text-muted-foreground">No caps. This key can use the account balance.</p>}
            {limits.map((limit, index) => <div key={`${limit.tier}-${index}`} className="grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" data-testid={`key-limit-${index}`}>
              <div data-slot="field" className="min-w-0 space-y-1">
                <Label htmlFor={`key-limit-tier-${index}`}>Tier</Label>
                <Select value={limit.tier} onValueChange={value => updateLimit(index, { tier: value as Tier })}>
                  <SelectTrigger id={`key-limit-tier-${index}`}><SelectValue /></SelectTrigger>
                  <SelectContent>{keyTiers.filter(tier => tier === limit.tier || !limits.some(item => item.tier === tier)).map(tier => <SelectItem key={tier} value={tier}>{tierLabel(tier)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <Field label="Tokens" type="number" inputMode="numeric" min={1} max={MAX_KEY_TOKENS} step={1} value={limit.tokens} onChange={event => updateLimit(index, { tokens: event.target.value })} required />
              <div data-slot="field" className="min-w-0 space-y-1">
                <Label htmlFor={`key-limit-period-${index}`}>Period</Label>
                <Select value={limit.period} onValueChange={value => updateLimit(index, { period: value as KeyPeriod })}>
                  <SelectTrigger id={`key-limit-period-${index}`}><SelectValue /></SelectTrigger>
                  <SelectContent>{keyPeriods.map(period => <SelectItem key={period} value={period}>{periodLabel(period)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <Button type="button" variant="ghost" className="text-destructive sm:mb-0.5" onClick={() => removeLimit(index)}>Remove</Button>
            </div>)}
          </fieldset>
          {(validationError || error) && <Notice variant="error">{validationError || error}</Notice>}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            <Button type="submit" disabled={pending}>{pending ? 'Saving…' : mode === 'create' ? 'Create key' : 'Save changes'}</Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ModelCell({ keyData }: { keyData: ApiKey }) {
  if (!keyData.allowed_models || keyData.allowed_models.length === 0) return <Badge variant="neutral">All</Badge>;
  const count = keyData.allowed_models.length;
  return <span title={keyData.allowed_models.join(', ')}>{count} model{count === 1 ? '' : 's'}</span>;
}

function LimitsCell({ keyData }: { keyData: ApiKey }) {
  if (keyData.limits.length === 0) return <span className="text-muted-foreground">None</span>;
  return <div className="min-w-0 space-y-2">
    {keyData.limits.map(limit => {
      const percent = usagePercent(limit.used, limit.tokens);
      return <div key={limit.tier} className="min-w-0 space-y-1" data-testid={`usage-${keyData.id}-${limit.tier}`} title={`${tierLabel(limit.tier)}: ${formatCredits(limit.used)} / ${limit.tokens.toLocaleString('en-US')} tokens (${periodLabel(limit.period)})`}>
        <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs"><span className="truncate">{tierLabel(limit.tier)} · {periodLabel(limit.period)}</span><span className="shrink-0 tabular-nums">{formatCredits(limit.used)} / {limit.tokens.toLocaleString('en-US')}</span></div>
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={`${tierLabel(limit.tier)} token usage`} aria-valuemin={0} aria-valuemax={limit.tokens} aria-valuenow={Math.min(limit.tokens, Math.max(0, Number(limit.used) || 0))}>
          <div className={`h-full rounded-full ${percent >= 90 ? 'bg-destructive' : percent >= 70 ? 'bg-amber-500' : 'bg-primary'}`} style={{ width: `${percent}%` }} data-testid={`usage-bar-${keyData.id}-${limit.tier}`} />
        </div>
      </div>;
    })}
  </div>;
}

export function Keys({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [models, setModels] = useState<KeyAccount['models']>([]);
  const [accountAvailable, setAccountAvailable] = useState<boolean | null>(null);
  const [secret, setSecret] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<DialogMode>('create');
  const [editingKey, setEditingKey] = useState<ApiKey | null>(null);
  const [dialogError, setDialogError] = useState('');
  const latest = useLatest(boundary);
  const accountLatest = useLatest(boundary);
  const mounted = useMounted();
  const action = useGuardedAction(boundary);
  const live = () => mounted() && boundary.isCurrent();

  async function load() {
    const ticket = latest.begin();
    setLoading(true);
    setLoadError('');
    try {
      const result = await apiKeys.list();
      if (ticket.isLatest()) setKeys(result);
    } catch (error) {
      if (ticket.isLatest()) setLoadError(errorText(error));
    } finally {
      if (ticket.isLatest()) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const ticket = accountLatest.begin();
    void apiKeys.account().then(result => {
      if (!ticket.isLatest()) return;
      setModels(result.models ?? []);
      setAccountAvailable(true);
    }).catch(() => {
      // The account endpoint was added with API keys v2. Keep the old quick-create
      // flow available when this page is served by an older API.
      if (ticket.isLatest()) setAccountAvailable(false);
    });
    return () => accountLatest.invalidate();
  }, []);

  useEffect(() => {
    if (checking) setDialogOpen(false);
  }, [checking]);

  function createLegacy() {
    void action.run(async () => {
      setSecret('');
      const created = await apiKeys.create();
      if (!live()) return;
      setSecret(created.key);
      await load();
    });
  }

  function openCreate() {
    setSecret('');
    setDialogError('');
    action.setError('');
    // Keep the one-click behaviour for an older API which does not expose
    // /api/account yet. The v2 API opens the settings dialog instead.
    if (accountAvailable === false) {
      createLegacy();
      return;
    }
    setDialogMode('create');
    setEditingKey(null);
    setDialogOpen(true);
  }

  function openEdit(key: ApiKey) {
    setSecret('');
    setDialogError('');
    action.setError('');
    setDialogMode('edit');
    setEditingKey(key);
    setDialogOpen(true);
  }

  function saveSettings(settings: KeySettings) {
    setDialogError('');
    void action.run(async () => {
      try {
        if (dialogMode === 'create') {
          const created = await apiKeys.create(settings);
          if (!live()) return;
          setSecret(created.key);
        } else if (editingKey) {
          await apiKeys.update(editingKey.id, settings);
          if (!live()) return;
        }
        if (!live()) return;
        setDialogOpen(false);
        await load();
      } catch (error) {
        if (!live()) return;
        const message = errorText(error);
        setDialogError(message);
      }
    });
  }

  function revoke(id: string) {
    void action.run(async () => {
      await apiKeys.revoke(id);
      if (live()) await load();
    });
  }

  const columns: DataTableColumn<ApiKey>[] = [
    { key: 'name', header: 'Name', mobileHeader: true, cell: key => <span className="break-words">{key.name ?? <span className="text-muted-foreground">Unnamed key</span>}</span> },
    { key: 'id', header: 'Key ID', cell: key => <div className="flex min-w-0 items-center gap-1"><code className="min-w-0 flex-1 truncate" title={key.id}>{truncateMiddle(key.id, 24)}</code><CopyButton value={key.id} label="Copy key ID" iconOnly /></div> },
    { key: 'created', header: 'Created', cell: key => <time title={formatDateTitle(key.created_at)}>{formatDate(key.created_at)}</time> },
    { key: 'last-used', header: 'Last used', cell: key => <time title={key.last_used_at ? formatDateTitle(key.last_used_at) : undefined}>{relativeTime(key.last_used_at)}</time> },
    { key: 'status', header: 'Status', mobileHeader: true, cell: key => <StatusBadge status={key.revoked_at ? 'Revoked' : 'Active'} /> },
    { key: 'models', header: 'Models', cell: key => <ModelCell keyData={key} /> },
    { key: 'limits', header: 'Limits', cell: key => <LimitsCell keyData={key} /> },
    { key: 'action', header: 'Action', cell: key => key.revoked_at ? null : <div className="flex flex-wrap justify-end gap-1 md:justify-start"><Button variant="ghost" disabled={action.pending} onClick={() => openEdit(key)}>Edit</Button><AlertDialog>
      <AlertDialogTrigger asChild><Button variant="ghost" className="text-destructive" disabled={action.pending}>Revoke</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke this key?</AlertDialogTitle>
          <AlertDialogDescription>This key will no longer work.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className={buttonVariants({ variant: 'destructive' })} onClick={() => revoke(key.id)}>Revoke key</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog></div> },
  ];

  return (
    <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
      <section className="min-w-0 space-y-6">
        <PageHeader title="API keys" description="Use a key as a Bearer token. Each key is shown only once." actions={<Button disabled={action.pending} onClick={openCreate}>Create key</Button>} />
        {secret && <Notice><p>New key (shown once)</p><code className="block break-all">{secret}</code><div className="mt-3 flex flex-wrap gap-2"><CopyButton value={secret} label="Copy key" /><Button variant="outline" onClick={() => setSecret('')}>Dismiss key</Button></div></Notice>}
        {(sessionError || loadError || action.error) && <Notice variant="error">{sessionError || action.error || loadError}</Notice>}
        {loading ? <p role="status">Loading keys...</p> : keys.length === 0 ? <EmptyState title="No API keys" description="Create a key to access the API." /> : <DataTable columns={columns} rows={keys} getRowKey={key => key.id} rowProps={key => ({ 'data-testid': `key-${key.id}` })} />}
        <KeySettingsDialog open={dialogOpen} mode={dialogMode} keyData={editingKey} models={models} pending={action.pending} error={dialogError} onOpenChange={setDialogOpen} onSubmit={saveSettings} />
      </section>
    </main>
  );
}
