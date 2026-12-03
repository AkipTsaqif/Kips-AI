import { readFile, readdir } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { PORTAL_ROUTES } from '../../web/src/routes.js';

const types: Record<string, string> = { js: 'application/javascript', css: 'text/css', woff: 'font/woff', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon' };
export async function registerPortalStatic(app: FastifyInstance, web = new URL('../../../dist/web/', import.meta.url)): Promise<void> {
  const html = await readFile(new URL('index.html', web));
  for (const path of PORTAL_ROUTES) app.get(path, (_request, reply) => reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(html));
  for (const name of await readdir(new URL('assets/', web))) {
    if (!/^[\w.-]+\.(js|css|woff2?|svg|png|ico)$/.test(name)) continue;
    const bytes = await readFile(new URL(`assets/${name}`, web));
    const extension = name.split('.').pop()!;
    app.get(`/assets/${name}`, (_request, reply) => reply.header('cache-control', 'public, max-age=31536000, immutable').type(types[extension]).send(bytes));
  }
}
