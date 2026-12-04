import { isPortalRoute } from '../../apps/web/src/routes.js';
import assert from 'node:assert/strict';
import { request as httpRequest, createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { test } from 'node:test';
import { chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { createAuth } from '../../apps/api/src/auth/auth.js';
import { createApp } from '../../apps/api/src/app.js';

import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';
type Fixture = Awaited<ReturnType<typeof setupFixture>>;

test('real backend customer portal flow stays private across accounts', { timeout: 55_000 }, async () => {
  const fixture = await setupFixture();
  const staticRoot = fileURLToPath(new URL('../../dist/web/', import.meta.url));
  let uiServer: Server | undefined;
  let app: ReturnType<typeof createApp> | undefined;
  let apiTarget: string | undefined;
  let contextA: BrowserContext | undefined;
  let contextB: BrowserContext | undefined;
  let ownerContext: BrowserContext | undefined;

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch();
    // The UI server owns the browser origin. API requests are proxied through it,
    // so Better Auth, cookies, and all portal fetches remain same-origin.
    const ui = await startUiServer(staticRoot, () => apiTarget);
    uiServer = ui.server;
    const uiOrigin = ui.origin;
    const auth = createAuth(
      fixture.database,
      uiOrigin,
      'local-test-secret-at-least-thirty-two-characters-long',
      { clientId: 'fixture', clientSecret: 'fixture' },
      { async send(to, subject, url) { fixture.messages.push({ to, subject, url }); } },
    );

    const owner = await auth.api.signUpEmail({ body: { name: 'Owner', email: 'owner@example.test', password: 'fixture-password-123' } });
    const ownerToken = new URL((await waitForMail(fixture, 'owner@example.test')).url).searchParams.get('token')!;
    await auth.api.verifyEmail({ query: { token: ownerToken } });
    app = createApp({ ownerAccountId: owner.user.id,
      auth,
      database: fixture.database,
      baseURL: uiOrigin,
      payments: {
        minIdr: 10,
        maxIdr: 100,
        creditsPerIdr: 1_000_000n,
        presets: [10],
        manualShopeePay: { staticPayload: SYNTHETIC_MERCHANT_QRIS },
      },
      streamSource: async function* (_outputCap, signal) {
        yield 'Hello';
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      },
    });
    apiTarget = await app.listen({ host: '127.0.0.1', port: 0 });

    contextA = await browser.newContext({ viewport: { width: 375, height: 812 } });
    contextB = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    await registerAndSignIn(pageA, uiOrigin, fixture, 'a@example.test');
    const aUserId = await userId(fixture, 'a@example.test');
    await fixture.database.query("INSERT INTO billing_price (model,multiplier,owner_id) VALUES ('fixture-enabled',1000000,$1)", [aUserId]);
    await registerAndSignIn(pageB, uiOrigin, fixture, 'b@example.test');

    // A creates a real order through the portal and sees the backend-generated QR.
    await navigate(pageA, 'Top up');
    await expect(pageA.getByRole('heading', { name: 'Top up' })).toBeVisible();
    await pageA.getByRole('button', { name: 'Rp 10', exact: true }).click();
    await expect(pageA.getByText('You get 10 Regular tokens')).toBeVisible();
    await pageA.getByRole('button', { name: 'Pay Rp 10', exact: true }).click();
    const orderCard = pageA.locator('[data-order-id]');
    await expect(orderCard).toHaveAttribute('data-order-status', 'pending');
    const orderId = await orderCard.getAttribute('data-order-id');
    assert.ok(orderId, 'portal did not render an order id');
    await expect(pageA.getByText(new RegExp(`^Payment ${escapeRegExp(orderId)}: pending`))).toBeAttached();
    await expect(pageA.locator('svg[role="img"]')).toBeVisible();

    // "I've paid" is not settlement. The owner matches the unique amount separately.
    const payable = (await pageA.getByTestId('payable-amount').innerText()).trim();
    assert.match(payable, /^Rp [0-9,]+$/);
    await pageA.getByRole('button', { name: "I've paid" }).click();
    await expect(pageA.getByText(/^Thanks! We will add the tokens/)).toBeVisible();
    await expect(pageA.getByText(/^Regular tokens: 0$/)).toBeVisible();
    await expect(pageA.locator('svg[role="img"]')).toHaveCount(0);
    ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await signIn(ownerPage, uiOrigin, 'owner@example.test');
    await ownerPage.goto(`${uiOrigin}/owner/payments`);
    const claim = ownerPage.getByTestId(`order-${orderId}`);
    await expect(claim.getByTestId('order-amount')).toHaveText(payable);
    await claim.getByRole('button', { name: `Approve ${payable}` }).click();
    await expect(claim).toHaveCount(0);
    await pageA.getByRole('button', { name: 'Refresh payment', exact: true }).click();
    await expect(pageA.getByText(new RegExp(`^Payment ${escapeRegExp(orderId)}: paid`))).toBeAttached();
    await expect(pageA.getByText(/^Regular tokens: 10$/)).toBeVisible();

    // Key creation is real; the secret is then used against the real gateway in this context.
    await navigate(pageA, 'API keys');
    const keysSectionA = section(pageA, 'API keys');
    await keysSectionA.getByRole('button', { name: 'Create key', exact: true }).click();
    const createDialog = pageA.getByRole('dialog', { name: 'Create API key', exact: true });
    await expect(createDialog).toBeVisible();
    await createDialog.getByRole('button', { name: 'Create key', exact: true }).click();
    const secret = await keysSectionA.locator('[role="status"]').filter({ hasText: 'New key (shown once)' }).locator('code').textContent();
    assert.ok(secret);
    assert.match(secret, /^kips_[A-Za-z0-9_-]{43}$/);
    const keyId = await keysSectionA.getByTestId(/^key-/).filter({ visible: true }).locator('code').first().textContent();
    assert.ok(keyId, 'created key was not listed');

    const completed = await pageA.evaluate(async (key) => {
      const response = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'hello' }] }),
      });
      return { status: response.status, body: await response.json() as { usage?: { total_tokens?: number } } };
    }, secret);
    assert.equal(completed.status, 200);
    assert.equal(completed.body.usage?.total_tokens, 5);

    await navigate(pageA, 'Overview');
    await pageA.reload();
    await expect(pageA.getByText(/^Regular tokens: 5$/)).toBeVisible();
    await navigate(pageA, 'Usage');
    await expect(pageA.getByTestId(/^call-/).filter({ visible: true })).toHaveCount(1);

    const interrupted = await pageA.evaluate(async (key) => {
      const controller = new AbortController();
      const response = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'fixture-enabled', messages: [{ role: 'user', content: 'interrupt' }], stream: true }),
        signal: controller.signal,
      });
      if (!response.body) throw new Error('stream body missing');
      const reader = response.body.getReader();
      const first = await reader.read();
      controller.abort();
      try { await reader.cancel(); } catch { /* the browser may report the abort while cancelling */ }
      return { status: response.status, firstDone: first.done };
    }, secret);
    assert.equal(interrupted.status, 200);
    assert.equal(interrupted.firstDone, false);

    await expect.poll(async () => pageA.evaluate(async () => {
      const response = await fetch('/api/history/calls?limit=20');
      const body = await response.json() as { items?: { status?: string }[] };
      return body.items?.[0]?.status ?? null;
    }), { timeout: 10_000 }).toBe('interrupted');

    await navigate(pageA, 'Overview');
    await expect(pageA.getByText(/^Regular tokens: 5$/)).toBeVisible();
    await navigate(pageA, 'Usage');
    await pageA.reload();
    const recordsA = pageA.getByTestId(/^call-/).filter({ visible: true });
    await expect(recordsA).toHaveCount(2);
    const interruptedRecord = recordsA.filter({ hasText: 'interrupted' }).first();
    const completedRecord = recordsA.filter({ hasText: 'completed' }).first();
    await expect(interruptedRecord.locator('[data-cell=debit]')).toHaveText('0');
    await expect(interruptedRecord.locator('[data-cell=ledger]')).toHaveText('Unavailable');
    await expect(completedRecord.locator('[data-cell=debit]')).toHaveText('5');

    const completedRequestId = await completedRecord.locator('[data-cell=request] code').textContent();
    assert.ok(completedRequestId);
    const ledger = await fixture.database.query('SELECT id,kind,amount FROM billing_ledger WHERE user_id=$1 ORDER BY amount DESC', [aUserId]);
    assert.deepEqual(ledger.rows.map(row => [row.kind, row.amount]), [['funding', '10000000'], ['charge', '-5000000']]);
    assert.equal(await completedRecord.locator('[data-cell=ledger]').textContent(), ledger.rows[1].id);

    // Reload B after A's records exist so a broken global list cannot pass from an early empty load.
    await pageB.reload();
    await expect(pageB.getByText(/^Regular tokens: 0$/)).toBeVisible();
    // B is isolated both in a separate browser context and when A's page switches accounts.
    await navigate(pageB, 'Top up');
    await expect(pageB.getByText('No top-ups yet.')).toBeVisible();
    await expect(pageB.getByTestId(/^payment-/)).toHaveCount(0);
    await expect(pageB.getByText(orderId, { exact: false })).toHaveCount(0);
    await navigate(pageB, 'Usage');
    const historySectionB = section(pageB, 'Call history');
    await expect(pageB.getByText('No calls yet')).toBeVisible();
    await expect(historySectionB.getByTestId(/^call-/)).toHaveCount(0);
    await expect(pageB.getByText(completedRequestId, { exact: true })).toHaveCount(0);
    await navigate(pageB, 'API keys');
    await expect(pageB.getByText('No API keys')).toBeVisible();
    await expect(section(pageB, 'API keys').getByTestId(/^key-/)).toHaveCount(0);
    await expect(pageB.getByText(keyId, { exact: true })).toHaveCount(0);

    await pageA.getByRole('button', { name: 'Open navigation' }).click();
    await pageA.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(pageA.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
    await signIn(pageA, uiOrigin, 'b@example.test');
    await pageA.getByRole('button', { name: 'Open navigation' }).click();
    await expect(pageA.locator('.app-sidebar').getByText('b@example.test', { exact: true })).toBeVisible();
    await pageA.getByRole('button', { name: 'Open navigation' }).click();
    await expect(pageA.getByText(/^Regular tokens: 0$/)).toBeVisible();
    await navigate(pageA, 'Top up');
    await expect(pageA.getByText('No top-ups yet.')).toBeVisible();
    await expect(pageA.getByTestId(/^payment-/)).toHaveCount(0);
    await expect(pageA.getByText(orderId, { exact: false })).toHaveCount(0);
    await navigate(pageA, 'Usage');
    await expect(pageA.getByText('No calls yet')).toBeVisible();
    await expect(section(pageA, 'Call history').getByTestId(/^call-/)).toHaveCount(0);
    await expect(pageA.getByText(completedRequestId, { exact: true })).toHaveCount(0);
    await navigate(pageA, 'API keys');
    await expect(pageA.getByText('No API keys')).toBeVisible();
    await expect(section(pageA, 'API keys').getByTestId(/^key-/)).toHaveCount(0);
    await expect(pageA.getByText(keyId, { exact: true })).toHaveCount(0);
  } finally {
    await ownerContext?.close();
    await contextA?.close();
    await contextB?.close();
    await browser?.close();
    await app?.close();
    if (uiServer) await closeServer(uiServer);
    await fixture.database.end();
  }
});

async function setupFixture() {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('TEST_DATABASE_URL must point to a fresh disposable database');
  const database = new pg.Pool({ connectionString });
  try {
    const existing = await database.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
    if (existing.rowCount) throw new Error('Test database is not empty');
    for (const name of ['001_identity.sql', '002_billing.sql', '003_gateway.sql', '004_payments.sql', '005_payment_reconciliation_identity.sql', '006_manual_shopeepay.sql', '007_topup_rate.sql', '008_merchant_qris.sql', '009_manual_unique_amount.sql', '010_upstream_tiers.sql', '011_tier_balances.sql', '012_playground.sql', '013_production_gateway.sql', '014_model_test_kind.sql', '015_key_usage_index.sql', '016_responses_routing.sql', '017_alert_settings.sql', '018_model_overhead.sql', '019_sumopod.sql', '020_sumopod_transitions.sql', '021_payment_fee_shortfall.sql', '022_reconciliation_review.sql']) {
      await database.query(await readFile(new URL(`../../db/migrations/${name}`, import.meta.url), 'utf8'));
    }
    return { database, messages: [] as { to: string; subject: string; url: string }[] };
  } catch (error) {
    await database.end();
    throw error;
  }
}

async function navigate(page: Page, linkName: string) {
  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: linkName, exact: true }).click();
  await expect(page.getByRole('heading', { name: linkName === 'Overview' ? 'Your workspace' : linkName === 'Usage' ? 'Call history' : linkName, exact: true })).toBeVisible();
}

function section(page: Page, heading: string) {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
}

async function registerAndSignIn(page: Page, origin: string, fixture: Fixture, email: string) {
  await page.goto(`${origin}/`);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(email);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('fixture-password-123');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
  const mail = await waitForMail(fixture, email);
  const verification = new URL(mail.url);
  const verificationResponse = await page.request.get(`${origin}${verification.pathname}${verification.search}`, { maxRedirects: 0 });
  assert.ok(verificationResponse.ok() || verificationResponse.status() === 302);
  await signIn(page, origin, email);
}

async function signIn(page: Page, origin: string, email: string) {
  await page.goto(`${origin}/`);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('fixture-password-123');
  await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click();
  const menu = page.getByRole('button', { name: 'Open navigation' });
  await expect(page.locator('.app-sidebar').getByText(email, { exact: true })).toHaveCount(1);
  if (await menu.isVisible()) await menu.click();
  await expect(page.locator('.app-sidebar').getByText(email, { exact: true })).toBeVisible();
  if (await menu.isVisible()) await menu.click();
}

async function waitForMail(fixture: Fixture, email: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const mail = fixture.messages.find(item => item.to === email);
    if (mail) return mail;
    await delay(10);
  }
  throw new Error(`verification mail was not sent to ${email}`);
}

async function userId(fixture: Fixture, email: string) {
  const result = await fixture.database.query('SELECT id FROM "user" WHERE email=$1', [email]);
  assert.equal(result.rowCount, 1);
  return result.rows[0].id as string;
}

async function startUiServer(root: string, api: () => string | undefined) {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (path.startsWith('/api/') || path.startsWith('/v1/')) {
      proxyApi(request, response, api());
      return;
    }
    void serveAsset(root, path, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await closeServer(server);
    throw new Error('UI server did not expose a local address');
  }
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

function proxyApi(request: IncomingMessage, response: ServerResponse, targetOrigin: string | undefined) {
  if (!targetOrigin) { response.writeHead(503); response.end(); return; }
  const target = new URL(request.url ?? '/', targetOrigin);
  const headers = { ...request.headers, host: target.host };
  const upstream = httpRequest(target, { method: request.method, headers }, upstreamResponse => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  let upstreamFinished = false;
  upstream.once('close', () => { upstreamFinished = true; });
  response.once('close', () => { if (!upstreamFinished) upstream.destroy(); });
  upstream.once('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
  request.pipe(upstream);
}

async function serveAsset(root: string, path: string, response: ServerResponse) {
  const file = isPortalRoute(path)
    ? join(root, 'index.html')
    : path.startsWith('/assets/') ? join(root, normalize(path.slice(1))) : null;
  if (!file || !normalize(file).startsWith(normalize(root))) { response.writeHead(404); response.end(); return; }
  try {
    const content = await readFile(file);
    const type = file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.woff') ? 'font/woff' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
    response.writeHead(200, { 'content-type': type });
    response.end(content);
  } catch {
    response.writeHead(404);
    response.end();
  }
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
