import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><main className="p-8"><h1 className="text-2xl font-bold">Kips AI</h1></main></React.StrictMode>,
);
