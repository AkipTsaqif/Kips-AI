import { test as base } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';

// Serve only the built bundle, on an OS-assigned port. Keep the server handle
// in the worker that created it; never discover or stop a listener by port.
export const test = base.extend<{}, { portalURL: string }>({
  portalURL: [async ({}, use) => {
    const root = new URL('../../dist/web/', import.meta.url);
    const assets = new Map<string, { bytes: Buffer; type: string }>();
    for (const name of await readdir(new URL('assets/', root))) {
      assets.set('/assets/' + name, { bytes: await readFile(new URL('assets/' + name, root)), type: name.endsWith('.woff2') ? 'font/woff2' : name.endsWith('.woff') ? 'font/woff' : name.endsWith('.js') ? 'text/javascript' : 'text/css' });
    }
    const html = await readFile(new URL('index.html', root));
    const server = createServer((req, res) => {
      const path = new URL(req.url!, 'http://localhost').pathname;
      const asset = assets.get(path);
      if (asset) { res.setHeader('content-type', asset.type); res.end(asset.bytes); }
      else if (path === '/' || path === '/reset' || path === '/owner/pricing' || path === '/owner/payments') { res.setHeader('content-type', 'text/html'); res.end(html); }
      else { res.writeHead(404); res.end(); }
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No local test address');
      await use(`http://127.0.0.1:${address.port}`);
    } finally { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); }
  }, { scope: 'worker' }],
  baseURL: async ({ portalURL }, use) => { await use(portalURL); },
});
export { expect } from '@playwright/test';
