import { tierLabel, tiers, type Tier } from '../api.js';
import { formatCredits } from '../format.js';

export function BalanceStat({ balance }: { balance?: Record<Tier, string> }) {
  return <div className="grid gap-2 sm:grid-cols-3">{tiers.map(tier => <p key={tier} data-testid={`balance-${tier}`} className="min-w-0 rounded-md border p-3"><span className="text-sm text-muted-foreground">{tierLabel(tier)} tokens: </span><span className="text-xl font-bold break-words">{balance?.[tier] == null ? 'Unavailable' : formatCredits(balance[tier])}</span></p>)}</div>;
}
