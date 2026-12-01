import { useEffect, useState } from 'react';

type Price = { version: string; model: string; multiplier: string; effectiveAt: string };

export function OwnerPricing() {
  const [prices, setPrices] = useState<Price[]>([]);
  const [multiplier, setMultiplier] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  async function load() {
    const response = await fetch('/api/owner/prices');
    if (!response.ok) { setPrices([]); setMessage('A verified owner session is required.'); return; }
    setPrices(await response.json() as Price[]);
    setMessage('');
  }
  useEffect(() => { void load(); }, []);
  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    if (!response.ok) { setMessage('Sign-in failed.'); return; }
    setPassword('');
    await load();
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch('/api/owner/prices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture-enabled', multiplier }) });
    if (!response.ok) { setMessage('Could not save price. Check the multiplier and owner session.'); return; }
    await load();
    setMessage('Price saved.');
  }
  return <main className="p-8"><nav aria-label="Portal navigation"><a href="/">Customer portal</a> · <a href="/owner/payments">Owner payments</a> · <a href="/owner/pricing" aria-current="page">Owner pricing</a></nav><h1 className="text-2xl font-bold">Owner pricing</h1><form onSubmit={signIn} className="my-4 flex gap-2"><label>Email <input className="border p-2" type="email" value={email} onChange={event => setEmail(event.target.value)} required /></label><label>Password <input className="border p-2" type="password" value={password} onChange={event => setPassword(event.target.value)} required /></label><button className="border p-2" type="submit">Sign in</button></form><p>Fixture model multiplier (credits per token, up to six decimal places).</p><form onSubmit={save} className="my-4 flex gap-2"><label>Multiplier <input className="border p-2" value={multiplier} onChange={event => setMultiplier(event.target.value)} required /></label><button className="border p-2" type="submit">Save</button></form><p role="status">{message}</p><ul>{prices.map(price => <li key={price.version}>{price.model}: {price.multiplier} — {price.effectiveAt} (version {price.version})</li>)}</ul></main>;
}
