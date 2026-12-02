import { formatCredits } from '../format.js';

export function BalanceStat({ balance }: { balance?: string }) {
  return <p><span className="text-sm text-muted-foreground">Available credits: </span><span className="text-2xl font-bold">{balance == null ? 'Unavailable' : formatCredits(balance)}</span></p>;
}
