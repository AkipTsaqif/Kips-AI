import React, { useEffect, useState } from 'react';
import {
  CreditCard,
  LayoutDashboard,
  Menu,
  Moon,
  Monitor,
  PanelLeft,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';

type ThemeMode = 'system' | 'light' | 'dark';

const THEME_STORAGE_KEY = 'kips-ai-theme';

const navigation = [
  {
    href: '/',
    label: 'Customer portal',
    description: 'Credits, keys, and activity',
    icon: LayoutDashboard,
  },
  {
    href: '/owner/payments',
    label: 'Owner payments',
    description: 'Review manual claims',
    icon: CreditCard,
  },
  {
    href: '/owner/pricing',
    label: 'Owner pricing',
    description: 'Manage model rates',
    icon: SlidersHorizontal,
  },
] as const;

const normalizePath = (path: string) => {
  const pathname = path.split('?')[0] || '/';
  if (pathname === '/') return pathname;
  return pathname.replace(/\/+$/, '') || '/';
};

const routeForPath = (path: string) => {
  const normalized = normalizePath(path);
  return navigation.find(item => item.href !== '/' && normalized.startsWith(item.href))
    ?? navigation[0];
};

const readTheme = (): ThemeMode => {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    // Private browsing and locked-down storage should not block the workspace.
  }
  return 'system';
};

function useNarrowScreen() {
  const [isNarrow, setIsNarrow] = useState(false);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    const update = () => setIsNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return isNarrow;
}

function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(readTheme);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      const root = document.documentElement;
      root.dataset.theme = dark ? 'dark' : 'light';
      root.dataset.themePreference = theme;
      root.classList.toggle('dark', dark);
      root.style.colorScheme = dark ? 'dark' : 'light';
    };

    apply();
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // The selected theme still applies for this session when storage is unavailable.
    }

    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  return [theme, setTheme] as const;
}

function ThemeToggle({ theme, onChange }: { theme: ThemeMode; onChange: (theme: ThemeMode) => void }) {
  const options = [
    { value: 'light' as const, label: 'Light', hint: 'Use the light theme', icon: Sun },
    { value: 'dark' as const, label: 'Dark', hint: 'Use the dark theme', icon: Moon },
    { value: 'system' as const, label: 'System', hint: 'Follow system theme', icon: Monitor },
  ];

  return (
    <div className="theme-toggle" role="group" aria-label="Theme preference">
      {options.map(option => {
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            className="theme-option"
            type="button"
            aria-pressed={theme === option.value}
            aria-label={option.label}
            title={option.hint}
            onClick={() => onChange(option.value)}
          >
            <Icon aria-hidden="true" size={15} strokeWidth={1.8} />
            <span className="theme-option__label">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Navigation({ path, onNavigate }: { path: string; onNavigate: () => void }) {
  const normalized = normalizePath(path);

  return (
    <nav id="primary-navigation" className="sidebar__navigation" aria-label="Primary navigation">
      <p className="sidebar__section-label">Workspace</p>
      <ul className="sidebar__nav-list">
        {navigation.map(item => {
          const Icon = item.icon;
          const active = item.href === '/'
            ? normalized === '/' || normalized === '/reset'
            : normalized === item.href || normalized.startsWith(`${item.href}/`);

          return (
            <li key={item.href}>
              <a
                className="sidebar__link"
                href={item.href}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                onClick={onNavigate}
              >
                <span className="sidebar__link-icon" aria-hidden="true">
                  <Icon size={18} strokeWidth={1.8} />
                </span>
                <span className="sidebar__link-copy">
                  <span className="sidebar__link-label">{item.label}</span>
                  <span className="sidebar__link-description">{item.description}</span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function Workspace({ children, path }: { children: React.ReactNode; path: string }) {
  const isNarrow = useNarrowScreen();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const normalizedPath = normalizePath(path);
  const currentRoute = routeForPath(normalizedPath);

  useEffect(() => {
    if (!isNarrow || !mobileNavOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [isNarrow, mobileNavOpen]);

  return (
    <div className="app-frame" data-route={normalizedPath}>
      <a className="skip-link" href="#workspace-content">Skip to workspace</a>

      {isNarrow && mobileNavOpen && (
        <button
          className="sidebar__backdrop"
          type="button"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      <aside
        className={`app-sidebar ${mobileNavOpen ? 'is-mobile-open' : 'is-mobile-collapsed'}`}
        aria-label="Application navigation"
      >
        <div className="sidebar__sheet-head">
          <span className="sidebar__sheet-grab" aria-hidden="true" />
          <button
            className="sidebar__sheet-toggle"
            type="button"
            aria-controls="primary-navigation"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(open => !open)}
          >
            {mobileNavOpen ? <X aria-hidden="true" size={17} /> : <Menu aria-hidden="true" size={17} />}
            <span>{mobileNavOpen ? 'Close navigation' : 'Open navigation'}</span>
          </button>
        </div>

        <div className="sidebar__body">
          <div className="sidebar__brand">
            <span className="sidebar__brand-mark" aria-hidden="true">
              <PanelLeft size={19} strokeWidth={1.8} />
            </span>
            <span className="sidebar__brand-copy">
              <span className="sidebar__brand-name">Kips AI</span>
              <span className="sidebar__brand-caption">API console</span>
            </span>
          </div>

          <Navigation path={normalizedPath} onNavigate={() => setMobileNavOpen(false)} />

          <div className="sidebar__spacer" />
          <div className="sidebar__footer">
            <p className="sidebar__footer-label">Kips AI console</p>
            <p className="sidebar__footer-note">Prepaid access · QRIS payments</p>
          </div>
        </div>
      </aside>

      <section className="workspace" aria-label={`${currentRoute.label} workspace`}>
        <header className="workspace__topbar">
          <button
            className="mobile-menu-button"
            type="button"
            aria-controls="primary-navigation"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(open => !open)}
          >
            {mobileNavOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
            <span className="sr-only">{mobileNavOpen ? 'Close navigation' : 'Open navigation'}</span>
          </button>
          <div className="workspace__context">
            <p className="eyebrow">Kips AI workspace</p>
            <p className="workspace__route-title" id="workspace-route-title">{currentRoute.label}</p>
          </div>
          <div className="workspace__actions">
            <span className="workspace__route-path" aria-hidden="true">{normalizedPath}</span>
            <ThemeToggle theme={theme} onChange={setTheme} />
          </div>
        </header>

        <div className="workspace__content" id="workspace-content" tabIndex={-1}>
          {children}
        </div>
      </section>
    </div>
  );
}
