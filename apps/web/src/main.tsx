import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { OwnerPricing } from './pages/OwnerPricing.js';
import { CustomerPortal } from './pages/CustomerPortal.js';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{location.pathname === '/owner/pricing' ? <OwnerPricing /> : <CustomerPortal />}</React.StrictMode>,
);
