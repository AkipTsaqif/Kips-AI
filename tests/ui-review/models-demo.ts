// One-off visual check of the Owner models page against the REAL backend and DB.
// A fake OmniRoute runs on a loopback port owned by this script. Everything this
// script starts is closed through its own handles. Needs TEST_DATABASE_URL (empty DB)
// and a built portal (npm run build). Writes screenshots to UI_REVIEW_OUT.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from '@playwright/test';
import pg from 'pg';
import { startLocalPortal } from '../../scripts/local/portal.js';

const out = process.env.UI_REVIEW_OUT ?? 'test-results/models-demo';
const KEY = 'sk-demo-regular-key-4242';
const fake = createServer((request, response) => {
  if (request.headers.authorization !== `Bearer ${KEY}`) { response.writeHead(401).end(); return; }
  if (request.url?.startsWith('/v1/models')) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: ['gpt-5-mini', 'claude-haiku-4.5', 'gemini-2.5-flash', 'combo/regular-fast'].map(id => ({ id, object: 'model' })) }));
    return;
  }
  response.writeHead(404).end();
});
fake.listen({ host: '127.0.0.1', port: 0 });
await once(fake, 'listening');
const fakePort = (fake.address() as { port: number }).port;

const databaseURL = process.env.TEST_DATABASE_URL!;
const db = new URL(databaseURL);
const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
const port = (probe.address() as { port: number }).port; await new Promise(r => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const password = 'demo-password-12345';
const portal = await startLocalPortal({ databaseURL: `postgres://${db.username}:${db.password}@127.0.0.1:${db.port}${db.pathname}`, origin, host: '127.0.0.1', port, password, authSecret: 'demo-auth-secret-that-is-at-least-32-chars' });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill('owner@local.invalid');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Owner models' }).click();
  await page.getByLabel('OmniRoute base URL').fill(`http://127.0.0.1:${fakePort}/v1`);
  await page.getByLabel('OmniRoute API key').fill(KEY);
  await page.screenshot({ path: `${out}/1-before.png`, fullPage: true });
  await page.getByRole('button', { name: 'Connect and load models' }).click();
  await page.getByTestId('tier-message').filter({ hasText: 'Saved.' }).waitFor();
  await page.screenshot({ path: `${out}/2-connected.png`, fullPage: true });
  console.log('status:', await page.getByTestId('tier-message').textContent());
  console.log('models:', await page.getByRole('list', { name: 'Regular tier models' }).getByRole('listitem').allTextContents());
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Owner pricing' }).click();
  await page.getByRole('combobox', { name: 'Model' }).click();
  console.log('pricing options:', await page.getByRole('option').allTextContents());
  await page.screenshot({ path: `${out}/3-pricing-select.png`, fullPage: true });
  await page.keyboard.press('Escape');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Owner models' }).click();
  await page.getByTestId('tier-regular').waitFor();
  await page.screenshot({ path: `${out}/4-dark.png`, fullPage: true });
  const pool = new pg.Pool({ connectionString: databaseURL });
  const row = (await pool.query('SELECT api_key_ciphertext, api_key_last4 FROM upstream_tier')).rows[0];
  console.log('stored ciphertext contains key:', row.api_key_ciphertext.includes(KEY), 'last4:', row.api_key_last4);
  await pool.end();
} finally {
  await browser.close();
  await portal.close();
  await new Promise(r => fake.close(r));
}
