import { tierLabel, tiers, type Tier } from '../api.js';
import { formatCredits } from '../format.js';

export function BalanceStat({ balance }: { balance?: Record<Tier, string> }) {
  return <div className="grid gap-2 sm:grid-cols-3">{tiers.map(tier => {
    const value = balance?.[tier];
    const negative = value != null && /^-/.test(value) && /[1-9]/.test(value);
    return <p key={tier} data-testid={`balance-${tier}`} className="min-w-0 rounded-md border p-3"><span className="text-sm text-muted-foreground">{tierLabel(tier)} tokens: </span><span className={`text-xl font-bold break-words${negative ? ' text-red-600' : ''}`}>{value == null ? 'Unavailable' : formatCredits(value)}</span>{negative && <span className="block text-sm text-red-600">Top up to continue using this tier</span>}</p>;
  })}</div>;
}
