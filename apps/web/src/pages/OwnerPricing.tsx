import { useEffect, useRef, useState, type FormEvent } from 'react';

type Price = { version: string; model: string; multiplier: string; effectiveAt: string };
type AccessState = 'checking' | 'required' | 'verified';

const MODEL = 'fixture-enabled';

function formatDate(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export function OwnerPricing() {
  const [prices, setPrices] = useState<Price[]>([]);
  const [multiplier, setMultiplier] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [access, setAccess] = useState<AccessState>('checking');
  const [loading, setLoading] = useState(true);
  const [authPending, setAuthPending] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const sequence = useRef(0);

  async function load() {
    const current = ++sequence.current;
    setLoading(true);
    try {
      const response = await fetch('/api/owner/prices', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        if (current === sequence.current) {
          setPrices([]);
          setAccess('required');
          setMessage('A verified owner session is required.');
        }
        return;
      }
      const result = await response.json() as Price[];
      if (current === sequence.current) {
        setPrices(result);
        setAccess('verified');
        setMessage('');
      }
    } catch {
      if (current === sequence.current) {
        setPrices([]);
        setAccess('required');
        setMessage('A verified owner session is required.');
      }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    return () => { sequence.current++; };
  }, []);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (authPending) return;
    setAuthPending(true);
    setMessage('');
    try {
      const response = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        setMessage('Sign-in failed.');
        return;
      }
      setPassword('');
      await load();
    } catch {
      setMessage('Sign-in failed.');
    } finally {
      setAuthPending(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (savePending) return;
    setSavePending(true);
    setMessage('');
    try {
      const response = await fetch('/api/owner/prices', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, multiplier }),
      });
      if (!response.ok) {
        setMessage('Could not save price. Check the multiplier and owner session.');
        return;
      }
      await load();
      setMessage('Price saved.');
    } catch {
      setMessage('Could not save price. Check the multiplier and owner session.');
    } finally {
      setSavePending(false);
    }
  }

  const accessLabel = access === 'checking' ? 'Checking owner access' : access === 'verified' ? 'Owner access verified' : 'Owner access required';

  return <main className="shell mx-auto w-full max-w-6xl space-y-5 p-4 text-neutral-950 dark:text-neutral-50 sm:p-6 lg:p-8">
    <div className="workspace-header flex flex-col gap-3 border-b border-neutral-200 pb-4 dark:border-neutral-800 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <p className="eyebrow mb-1 text-xs font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Owner workspace / pricing</p>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Owner pricing</h1>
        <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">Set the multiplier used when enabled models reserve and settle customer credits.</p>
      </div>
      <span className="w-fit rounded-full border border-neutral-300 bg-neutral-100 px-2.5 py-1 text-xs font-semibold text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">{accessLabel}</span>
    </div>

    <section className="workspace-card rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none sm:p-5">
      <div className="mb-4">
        <p className="eyebrow mb-1 text-xs font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Access</p>
        <h2 className="text-lg font-bold">Owner sign-in</h2>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">A verified owner account is required to read or publish pricing versions.</p>
      </div>
      <form onSubmit={signIn} className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end" aria-busy={authPending}>
        <label className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Email<input aria-label="Email" className="mt-1 border-neutral-300 bg-white text-neutral-950 placeholder:text-neutral-400 focus-visible:ring-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus-visible:ring-neutral-200" type="email" value={email} onChange={event => setEmail(event.target.value)} required autoComplete="email" /></label>
        <label className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Password<input aria-label="Password" className="mt-1 border-neutral-300 bg-white text-neutral-950 placeholder:text-neutral-400 focus-visible:ring-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus-visible:ring-neutral-200" type="password" value={password} onChange={event => setPassword(event.target.value)} required autoComplete="current-password" /></label>
        <button className="md:mb-0" type="submit" disabled={authPending}>{authPending ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <p role="status" aria-live="polite" className={`mt-3 min-h-5 text-sm ${message ? 'text-neutral-700 dark:text-neutral-300' : 'text-transparent'}`}>{message}</p>
    </section>

    <section className="workspace-card rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none sm:p-5">
      <div className="mb-4">
        <p className="eyebrow mb-1 text-xs font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Publish configuration</p>
        <h2 className="text-lg font-bold">Set multiplier</h2>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">Fixture model multiplier in credits per token, up to six decimal places.</p>
      </div>
      <form onSubmit={save} className="grid gap-3 sm:grid-cols-[minmax(0,20rem)_auto] sm:items-end" aria-busy={savePending}>
        <label className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Multiplier<input aria-label="Multiplier" className="mt-1 border-neutral-300 bg-white text-neutral-950 placeholder:text-neutral-400 focus-visible:ring-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-50 dark:placeholder:text-neutral-500 dark:focus-visible:ring-neutral-200" value={multiplier} onChange={event => setMultiplier(event.target.value)} required inputMode="decimal" placeholder="e.g. 1.000000" /></label>
        <button type="submit" disabled={savePending}>{savePending ? 'Saving…' : 'Save'}</button>
      </form>
    </section>

    <section className="workspace-card rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none sm:p-5" aria-busy={loading}>
      <div className="workspace-header mb-4 flex flex-col gap-3 border-b border-neutral-200 pb-4 dark:border-neutral-800 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="eyebrow mb-1 text-xs font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">Configuration history</p>
          <h2 className="text-lg font-bold">Price versions</h2>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">New prices are append-only. The newest version is used for subsequent requests.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-neutral-500 dark:text-neutral-400">{prices.length} version{prices.length === 1 ? '' : 's'}</span>
          <button type="button" onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh versions'}</button>
        </div>
      </div>
      {loading && prices.length === 0 && <p className="text-sm text-neutral-500 dark:text-neutral-400">Loading price versions…</p>}
      {!loading && prices.length === 0 && <p className="text-sm text-neutral-500 dark:text-neutral-400">No price versions are available for this owner session.</p>}
      {prices.length > 0 && <ul className="stack" aria-label="Price versions">{prices.map((price, index) => <li className="record rounded-md border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950" key={price.version}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="eyebrow mb-1 text-[11px] font-bold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">{index === 0 ? 'Current version' : 'Published version'}</p>
            <h3 className="break-words text-sm font-bold text-neutral-950 dark:text-neutral-50">{price.model}: {price.multiplier} —</h3>
            <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">Effective {formatDate(price.effectiveAt)}</p>
          </div>
          <span className="shrink-0 font-mono text-xs text-neutral-500 dark:text-neutral-400">Version {price.version}</span>
        </div>
      </li>)}</ul>}
    </section>
  </main>;
}
