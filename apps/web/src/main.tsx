import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/pt-sans/latin-400.css';
import '@fontsource/pt-sans/latin-700.css';
import '@fontsource/pt-sans/latin-400-italic.css';
import '@fontsource/pt-sans-narrow/latin-400.css';
import '@fontsource/pt-sans-narrow/latin-700.css';
import './styles.css';
import { OwnerPricing } from './pages/OwnerPricing.js';
import { OwnerPayments } from './pages/OwnerPayments.js';
import { CustomerPortal } from './pages/CustomerPortal.js';
import { Workspace } from './Workspace.js';

const routes = new Set(['/', '/owner/pricing', '/owner/payments']);
function App() {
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
    if (url.origin !== location.origin || !routes.has(url.pathname) || url.search || url.hash) return;
    event.preventDefault();
    if (location.href === url.href) return;
    history.pushState(null, '', url.pathname);
    setPath(url.pathname);
    window.scrollTo(0, 0);
  }
  return <div onClick={navigate}><Workspace path={path}>{path === '/owner/pricing' ? <OwnerPricing /> : path === '/owner/payments' ? <OwnerPayments /> : <CustomerPortal key={path} />}</Workspace></div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
