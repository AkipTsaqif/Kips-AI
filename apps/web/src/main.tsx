import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { OwnerPricing } from './pages/OwnerPricing.js';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{location.pathname === '/owner/pricing' ? <OwnerPricing /> : <main className="p-8"><h1 className="text-2xl font-bold">Kips AI</h1><a className="underline" href="/owner/pricing">Owner pricing</a></main>}</React.StrictMode>,
);
