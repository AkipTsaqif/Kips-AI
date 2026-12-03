// Visual check of the Playground and owner model tests against the REAL backend
// and DB. A fake OmniRoute runs on a loopback port owned by this script; all
// handles are closed here. Needs TEST_DATABASE_URL (empty DB) and npm run build.
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { chromium } from '@playwright/test';
import pg from 'pg';
import { startLocalPortal } from '../../scripts/local/portal.js';

const out = process.env.UI_REVIEW_OUT ?? 'test-results/playground-demo';
const KEY = 'sk-demo-premium-key-7777';
const read = async (r: IncomingMessage) => { const c: Buffer[] = []; for await (const x of r) c.push(Buffer.from(x)); return JSON.parse(Buffer.concat(c).toString() || '{}'); };
const fake = createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${KEY}`) { response.writeHead(401).end(); return; }
  if (request.url?.startsWith('/v1/models')) { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'claude-sonnet-4.5' }, { id: 'gpt-5' }] })); return; }
  const body = await read(request);
  const last = body.messages.at(-1).content as string;
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: `(${body.model}) You said: "${last}". Here is a short answer with two lines.\nSecond line.` }, finish_reason: 'stop' }], usage: { prompt_tokens: 24, completion_tokens: 18, total_tokens: 42 } }));
});
fake.listen({ host: '127.0.0.1', port: 0 }); await once(fake, 'listening');
const fakePort = (fake.address() as { port: number }).port;
const databaseURL = process.env.TEST_DATABASE_URL!;
const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
const port = (probe.address() as { port: number }).port; await new Promise(r => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const password = 'demo-password-12345';
const portal = await startLocalPortal({ databaseURL, origin, host: '127.0.0.1', port, password, authSecret: 'demo-auth-secret-that-is-at-least-32-chars' });
const browser = await chromium.launch();
const pool = new pg.Pool({ connectionString: databaseURL });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const signIn = async (email: string) => { await page.goto(origin); await page.getByLabel('Email', { exact: true }).fill(email); await page.getByLabel('Password', { exact: true }).fill(password); await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click(); await page.getByRole('navigation', { name: 'Primary navigation' }).waitFor(); };
  const nav = (name: string) => page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name }).click();
  await signIn('owner@local.invalid');
  await nav('Owner models');
  const premium = page.getByTestId('tier-premium');
  await premium.getByLabel('OmniRoute base URL').fill(`http://127.0.0.1:${fakePort}/v1`);
  await premium.getByLabel('OmniRoute API key').fill(KEY);
  await premium.getByRole('button', { name: 'Connect and load models' }).click();
  await premium.getByTestId('tier-message').filter({ hasText: 'Saved.' }).waitFor();
  await page.getByRole('button', { name: 'Test gpt-5' }).click();
  await page.getByTestId('test-result-gpt-5').waitFor();
  await page.screenshot({ path: `${out}/1-owner-test.png`, fullPage: true });
  console.log('owner test:', await page.getByTestId('test-result-gpt-5').textContent());
  for (const model of ['claude-sonnet-4.5', 'gpt-5']) await page.request.post(`${origin}/api/owner/prices`, { headers: { origin }, data: { model, multiplier: '1.5' } });
  await page.getByRole('button', { name: 'Sign out' }).click();
  const customer = (await pool.query("SELECT id FROM \"user\" WHERE email='customer@local.invalid'")).rows[0].id;
  await pool.query("UPDATE customer_tier_balance SET credits = 50000000000 WHERE user_id=$1 AND tier='premium'", [customer]);
  await signIn('customer@local.invalid');
  await nav('Playground');
  await page.getByLabel('System prompt (optional)').fill('Answer briefly.');
  await page.getByLabel('Message').fill('What is QRIS?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByTestId('reply-usage').waitFor();
  await page.getByLabel('Message').fill('And how do I top up?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByTestId('reply-usage').nth(1).waitFor();
  await page.screenshot({ path: `${out}/2-playground.png`, fullPage: true });
  console.log('usage:', await page.getByTestId('reply-usage').allTextContents());
  console.log('premium left:', await page.getByTestId('selected-tier').textContent());
  await nav('Usage');
  await page.getByText('Playground').first().waitFor();
  await page.screenshot({ path: `${out}/3-usage.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/playground`);
  await page.getByRole('heading', { name: 'Playground' }).waitFor();
  await page.screenshot({ path: `${out}/4-mobile-dark.png`, fullPage: true });
  console.log('mobile overflow ok:', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const tests = (await pool.query('SELECT model, ok FROM owner_model_test')).rows;
  console.log('owner_model_test rows:', JSON.stringify(tests));
} finally {
  await pool.end();
  await browser.close();
  await portal.close();
  await new Promise(r => fake.close(r));
}
