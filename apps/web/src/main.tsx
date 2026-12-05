import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/pt-sans/latin-400.css';
import '@fontsource/pt-sans/latin-700.css';
import '@fontsource/pt-sans/latin-400-italic.css';
import '@fontsource/pt-sans-narrow/latin-400.css';
import '@fontsource/pt-sans-narrow/latin-700.css';
import './globals.css';

import { OwnerPricing } from './pages/OwnerPricing.js';
import { OwnerPayments } from './pages/OwnerPayments.js';
import { OwnerModels } from './pages/OwnerModels.js';
import { OwnerAlerts } from './pages/OwnerAlerts.js';
import { Playground } from './pages/Playground.js';
import { Models } from './pages/Models.js';
import { Docs } from './pages/Docs.js';
import { usePortalSession } from './usePortalSession.js';
import { Overview } from './pages/Overview.js';
import { Usage } from './pages/Usage.js';
import { Activity } from './pages/Activity.js';
import { Keys } from './pages/Keys.js';
import { TopUp } from './pages/TopUp.js';
import { Auth } from './pages/Auth.js';
import { Button } from './ui/button.js';
import { Workspace } from './Workspace.js';

import { isPortalRoute } from './routes.js';
function App() {
  const portal = usePortalSession();
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const sync = () => setPath(location.pathname);
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function navigate(event: React.MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const a = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(a instanceof HTMLAnchorElement) || a.hasAttribute('download') || (a.target && a.target !== '_self')) return;
    const url = new URL(a.href);
    if (url.origin !== location.origin || (!isPortalRoute(url.pathname) || url.pathname === '/reset') || url.search || url.hash) return;
    event.preventDefault();
    if (location.href === url.href) return;
    history.pushState(null, '', url.pathname);
    setPath(url.pathname);
    window.scrollTo(0, 0);
  }
  const reset = location.pathname === '/reset' && new URLSearchParams(location.search).has('token');
  if (!portal.session || reset) {
    const onLogin = () => { setPath(location.pathname); localStorage.setItem('portal:session-change', String(Date.now())); void portal.refresh(); };
    return <div className="workspace__content guest-layout">{portal.session === undefined && !reset
      ? <main className="grid min-h-dvh place-items-center bg-background p-6"><div role="status">{portal.error || 'Checking session...'}{portal.error && <Button className="ml-3" onClick={portal.refresh}>Retry</Button>}</div></main>
      : <Auth onLogin={onLogin} />}</div>;
  }
  const account = { ...portal, session: portal.session };
  return <div onClick={navigate}><Workspace key={account.session.user.id} path={path} {...account}>
    {path === '/owner/pricing' ? <OwnerPricing {...account} />
      : path === '/owner/payments' ? <OwnerPayments {...account} />
      : path === '/owner/models' ? <OwnerModels {...account} />
      : path === '/owner/alerts' ? <OwnerAlerts {...account} />
      : path === '/playground' ? <Playground {...account} />
    : path === '/models' ? <Models {...account} />
      : path === '/docs' ? <Docs {...account} />
      : path === '/top-up' ? <TopUp {...account} /> : path === '/keys' ? <Keys {...account} /> : path === '/usage' ? <Usage {...account} /> : path === '/activity' ? <Activity {...account} /> : <Overview {...account} />}
  </Workspace></div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
