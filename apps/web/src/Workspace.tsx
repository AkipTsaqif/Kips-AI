import React, { useEffect, useRef, useState } from 'react';
import { Bell, CreditCard, KeyRound, LayoutDashboard, Menu, Moon, Monitor, SlidersHorizontal, Sun, Wallet, ChartNoAxesCombined, ChartColumn, Boxes, MessageSquareText, BookOpen } from 'lucide-react';
import { api, currentSessionGeneration } from './api.js';
import { useAccount } from './hooks/useAccount.js';
import type { VerifiedPortal } from './usePortalSession.js';

type ThemeMode = 'light' | 'dark' | 'system';
const links = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/top-up', label: 'Top up', icon: Wallet },
  { href: '/keys', label: 'API keys', icon: KeyRound },
  { href: '/usage', label: 'Usage', icon: ChartNoAxesCombined },
  { href: '/activity', label: 'Activity', icon: ChartColumn },
  { href: '/playground', label: 'Playground', icon: MessageSquareText },
  { href: '/models', label: 'Models', icon: Boxes },
  { href: '/docs', label: 'Docs', icon: BookOpen },
];
const ownerLinks = [
  { href: '/owner/payments', label: 'Owner payments', icon: CreditCard },
  { href: '/owner/pricing', label: 'Owner pricing', icon: SlidersHorizontal },
  { href: '/owner/models', label: 'Owner models', icon: Boxes },
  { href: '/owner/alerts', label: 'Owner alerts', icon: Bell },
];
const options = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

export function Workspace({ children, path, session, clear, refresh, checking, boundary, setError }: VerifiedPortal & { children: React.ReactNode; path: string }) {
  const { isOwner } = useAccount(boundary);
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const linkBusy = useRef(false);
  const signOutBusy = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const value = localStorage.getItem('kips-ai-theme');
      return value === 'light' || value === 'dark' ? value : 'system';
    } catch { return 'system'; }
  });
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      const root = document.documentElement;
      root.dataset.theme = dark ? 'dark' : 'light';
      root.dataset.themePreference = theme;
      root.classList.toggle('dark', dark);
      root.style.colorScheme = dark ? 'dark' : 'light';
    };
    apply();
    try { localStorage.setItem('kips-ai-theme', theme); } catch { /* Storage is optional. */ }
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
  useEffect(() => {
    if (!open) return;
    sidebar.current?.querySelector<HTMLElement>('a, button')?.focus();
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('keydown', close); menuButton.current?.focus(); };
  }, [open]);
  const report = (error: unknown) => setError(error instanceof Error ? error.message : 'Request failed.');
  const linkGoogle = async () => {
    if (linkBusy.current || !boundary.isCurrent()) return;
    linkBusy.current = true;
    try {
      const result = await api.linkGoogle();
      if (mounted.current && boundary.isCurrent()) location.assign(result.url);
    } catch (error) {
      if (mounted.current && boundary.isCurrent()) report(error);
    } finally { linkBusy.current = false; }
  };
  const signOut = async () => {
    if (signOutBusy.current || !boundary.isCurrent()) return;
    signOutBusy.current = true;
    clear();
    const generation = currentSessionGeneration();
    try {
      await api.auth('sign-out', {});
      if (generation !== currentSessionGeneration()) return;
      localStorage.setItem('portal:session-change', String(Date.now()));
      void refresh();
    } catch (error) {
      if (generation !== currentSessionGeneration()) return;
      report(error);
      void refresh();
    } finally { signOutBusy.current = false; }
  };
  const privateProps = { inert: checking, 'aria-busy': checking, style: checking ? { visibility: 'hidden' as const } : undefined };
  const navigation = (items: typeof links) => items.map(({ href, label, icon: Icon }) => (
    <a key={href} href={href} aria-current={path === href ? 'page' : undefined} onClick={() => setOpen(false)} className={`flex items-center gap-3 rounded px-4 py-2 hover:bg-white/10 ${path === href ? 'bg-panel-selected hover:brightness-110' : ''}`}>
      <Icon size={18} aria-hidden="true" />{label}
    </a>
  ));
  return (
    <div className="min-h-dvh md:flex">
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="flex items-center justify-between bg-panel px-4 py-3 text-white md:hidden">
        <strong>Kips AI</strong>
        <button ref={menuButton} className="mobile-menu-button relative z-50 rounded p-2 hover:bg-white/10" type="button" aria-label="Open navigation" aria-expanded={open} aria-controls="primary-navigation" onClick={() => setOpen(!open)}><Menu aria-hidden="true" /></button>
      </header>
      {open && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setOpen(false)} aria-hidden="true" />}
      <aside ref={sidebar} id="primary-navigation" aria-label="Application navigation" className={`app-sidebar fixed inset-y-0 left-0 z-40 h-dvh w-72 max-w-[85vw] overflow-y-auto bg-panel text-white md:sticky md:top-0 md:flex md:h-dvh md:w-72 md:shrink-0 md:flex-col ${open ? 'flex flex-col' : 'hidden'}`}>
        <div className="hidden p-4 text-xl font-bold md:block">Kips AI</div>
        <nav aria-label="Primary navigation" className="p-2" {...privateProps}>
          {navigation(links)}
          {isOwner && <><p className="px-4 pt-4 pb-1 text-sm text-white/60">Owner</p>{navigation(ownerLinks)}</>}
        </nav>
        <div className="mt-auto space-y-3 border-t border-white/10 p-4">
          <div {...privateProps}>
          <p className="break-all text-sm text-white/85">{session.user.email}</p>
          <div className="flex flex-wrap gap-2">
            <button className="rounded bg-white/10 px-3 py-2 text-sm hover:bg-white/15" type="button" onClick={linkGoogle}>Link Google</button>
            <button className="rounded bg-white/10 px-3 py-2 text-sm hover:bg-white/15" type="button" onClick={signOut}>Sign out</button>
          </div>
          </div>
          <div role="group" aria-label="Theme preference" className="flex gap-1">
            {options.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-label={label} title={label} aria-pressed={theme === value} onClick={() => setTheme(value)} className={`rounded p-2 hover:bg-white/10 ${theme === value ? 'bg-white/15' : 'text-white/60'}`}><Icon size={16} aria-hidden="true" /></button>)}
          </div>
        </div>
      </aside>
      <main id="main" tabIndex={-1} className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-6xl p-4 sm:p-6" {...privateProps}>{children}</div>
      </main>
    </div>
  );
}
