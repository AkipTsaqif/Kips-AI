import { Badge } from './badge.js';
export function StatusBadge({ status }: { status: string }) {
  const variants = { pending: 'amber', claimed: 'blue', paid: 'green', completed: 'green', active: 'green', expired: 'neutral', revoked: 'neutral', failed: 'red', interrupted: 'red', error: 'red' } as const;
  return <Badge data-slot="status-badge" variant={Object.hasOwn(variants, status.toLowerCase()) ? variants[status.toLowerCase() as keyof typeof variants] : 'neutral'}>{status}</Badge>;
}
