import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { formatCredits } from '../format.js';
import type { VerifiedPortal } from '../usePortalSession.js';

export function CustomerPortal({ session, error, checking, boundary }: VerifiedPortal) {
  const [balance, setBalance] = useState<string>();
  useEffect(() => {
    let mounted = true;
    void api.balance().then(result => { if (mounted && boundary.isCurrent()) setBalance(result.availableCredits); }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  return <main key={session.user.id} inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined} className="legacy-content shell customer-workspace">
    <header className="workspace-header"><h1>Your workspace</h1><p role="alert">{error}</p></header>
    <p>Available credits: <span>{balance === undefined ? 'Unavailable' : formatCredits(balance)}</span></p>
  </main>;
}
