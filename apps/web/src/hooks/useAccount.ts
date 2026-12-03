import { useEffect, useState } from 'react';
import { api, type Account } from '../api.js';
import type { Boundary } from './core.js';
import { useLatest } from './useLatest.js';

export function useAccount(boundary: Boundary) {
  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useLatest(boundary);
  useEffect(() => {
    const ticket = latest.begin();
    void api.account().then(result => {
      if (ticket.isLatest()) setAccount(result);
    }).catch(() => {
      if (ticket.isLatest()) setAccount(null);
    }).finally(() => {
      if (ticket.isLatest()) setLoading(false);
    });
    return () => latest.invalidate();
  }, []);
  return { account, isOwner: account?.isOwner ?? false, models: account?.models?.map(model => model.id) ?? [], loading };
}
