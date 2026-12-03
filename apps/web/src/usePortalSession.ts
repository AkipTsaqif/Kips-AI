import { useEffect, useRef, useState } from 'react';
import { api, advanceSessionGeneration, isCurrentSessionGeneration, type Session } from './api.js';

export const AWAY_THRESHOLD_MS = 1000;

// A focus check hides private content without throwing away same-account drafts.
// Explicit changes (logout, expiry, storage) immediately invalidate them.
// A 401 revalidates while private content remains hidden; a changed or expired session invalidates it.
export function usePortalSession() {
  const [session, setSession] = useState<Session | undefined>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const active = useRef<Session | undefined>(undefined), epoch = useRef(0), request = useRef(0);
  function invalidate() { ++epoch.current; ++request.current; advanceSessionGeneration(); }
  function clear() { invalidate(); active.current = undefined; setSession(undefined); setChecking(false); }
  async function refresh(soft = false) {
    const previous = active.current;
    if (!soft || previous === undefined) { invalidate(); if (previous !== null) { active.current = undefined; setSession(undefined); } }
    setChecking(soft && !!previous); setError('');
    const version = ++request.current;
    try {
      const result = await api.session();
      if (version !== request.current) return;
      const next = result && Date.parse(result.session?.expiresAt ?? '') > Date.now() ? result : null;
      if (previous?.user.id !== next?.user.id) invalidate();
      active.current = next; setSession(next); setChecking(false);
    } catch (e) {
      if (version !== request.current) return;
      if (previous !== null) clear(); else setChecking(false);
      setError(e instanceof Error ? e.message : 'Session check failed.');
    }
  }
  useEffect(() => {
    void refresh();
    let awaySince: number | undefined;
    const away = () => { awaySince ??= Date.now(); };
    const focus = () => {
      if (awaySince === undefined) return;
      const elapsed = Date.now() - awaySince;
      awaySince = undefined;
      if (elapsed >= AWAY_THRESHOLD_MS) void refresh(true);
    };
    const visible = () => { if (document.visibilityState === 'hidden') away(); else if (document.visibilityState === 'visible') focus(); };
    const storage = (e: StorageEvent) => { if (e.key === 'portal:session-change') void refresh(); };
    const unauthorized = (e: Event) => { const id = (e as CustomEvent<number>).detail; if (id === undefined || isCurrentSessionGeneration(id)) void refresh(true); };
    window.addEventListener('blur',away); window.addEventListener('focus',focus); document.addEventListener('visibilitychange',visible); window.addEventListener('storage',storage); window.addEventListener('portal:unauthorized',unauthorized);
    return () => { invalidate(); window.removeEventListener('blur',away); window.removeEventListener('focus',focus); document.removeEventListener('visibilitychange',visible); window.removeEventListener('storage',storage); window.removeEventListener('portal:unauthorized',unauthorized); };
  }, []);
  useEffect(() => {
    if (!session) return;
    const expiry = Date.parse(session.session!.expiresAt); let timer: number;
    function schedule() { const ms = expiry - Date.now(); if (ms > 0) timer = window.setTimeout(schedule, Math.min(ms, 0x7fffffff)); else void refresh(); }
    schedule(); return () => window.clearTimeout(timer);
  }, [session]);
  const id = epoch.current;
  return { session, checking, error, setError, refresh: () => refresh(), clear, boundary: { isCurrent: () => epoch.current === id } };
}

export type VerifiedPortal = ReturnType<typeof usePortalSession> & { session: NonNullable<Session> };
