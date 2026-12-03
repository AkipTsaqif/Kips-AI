import type { Route } from '@playwright/test';
import { test, expect } from './fixture.js';

const account = (name: string) => ({ session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: name, email: `${name}@example.test` } });
const key = (id: string, revokedAt: string | null = null) => ({ id, created_at: '2025-01-01T00:00:00Z', revoked_at: revokedAt });

async function fulfillPortalShell(route: Route) {
  const path = new URL(route.request().url()).pathname;
  if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
  if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
  if (path === '/api/payments/orders' || path === '/api/history/calls') return route.fulfill({ json: { items: [], nextCursor: null } });
  return route.fulfill({ status: 404 });
}

test('coalesces rapid create clicks and allows a failed create to be retried', async ({ page }) => {
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstCreate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const secondCreate = new Promise<void>(resolve => { releaseSecond = resolve; });
  let createRequests = 0;
  const secret = 'secret-a';

  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: account('alice') });
    if (path === '/api/keys' && request.method() === 'GET') return route.fulfill({ json: [] });
    if (path === '/api/keys' && request.method() === 'POST') {
      createRequests++;
      if (createRequests === 1) {
        await firstCreate;
        return route.fulfill({ status: 503, json: { error: 'synthetic create failure' } });
      }
      await secondCreate;
      return route.fulfill({ status: 201, json: { id: 'key-a', key: secret } });
    }
    return fulfillPortalShell(route);
  });

  await page.goto('/keys');
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('alice@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  const keysSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'API keys', exact: true }) });
  const create = keysSection.getByRole('button', { name: 'Create key', exact: true });

  await create.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); button.click(); });
  await expect.poll(() => createRequests).toBe(1);
  await expect(create).toBeDisabled();
  await expect(page.getByText(secret, { exact: true })).toHaveCount(0);

  releaseFirst();
  await expect(keysSection.getByRole('alert')).toContainText('Request failed');
  await expect(create).toBeEnabled();

  await create.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => createRequests).toBe(2);
  await expect(create).toBeDisabled();
  await expect(page.getByText(secret, { exact: true })).toHaveCount(0);

  releaseSecond();
  await expect(page.getByText(secret, { exact: true })).toHaveCount(1);
  await expect(page.getByRole('status').filter({ hasText: 'New key (shown once)' }).locator('code')).toHaveText(secret);
  expect(createRequests).toBe(2);

  await page.getByRole('button', { name: 'Dismiss key', exact: true }).click();
  await expect(page.getByText(secret, { exact: true })).toHaveCount(0);
});

test('coalesces rapid revoke clicks and allows a failed revoke to be retried', async ({ page }) => {
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstRevoke = new Promise<void>(resolve => { releaseFirst = resolve; });
  const secondRevoke = new Promise<void>(resolve => { releaseSecond = resolve; });
  let revokeRequests = 0;
  let revoked = false;

  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: account('alice') });
    if (path === '/api/keys' && request.method() === 'GET') return route.fulfill({ json: [key('key-a', revoked ? '2025-01-02T00:00:00Z' : null)] });
    if (path === '/api/keys/key-a' && request.method() === 'DELETE') {
      revokeRequests++;
      if (revokeRequests === 1) {
        await firstRevoke;
        return route.fulfill({ status: 503, json: { error: 'synthetic revoke failure' } });
      }
      await secondRevoke;
      revoked = true;
      return route.fulfill({ status: 204 });
    }
    return fulfillPortalShell(route);
  });

  await page.goto('/keys');
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('alice@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  const keysSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'API keys', exact: true }) });
  const row = keysSection.getByTestId('key-key-a').filter({ visible: true });
  await expect(row).toContainText('Active');
  const revoke = row.getByRole('button', { name: 'Revoke', exact: true });

  await revoke.click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(revokeRequests).toBe(0);
  await revoke.click();
  await page.getByRole('button', { name: 'Revoke key' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); button.click(); });
  await expect.poll(() => revokeRequests).toBe(1);
  await expect(revoke).toBeDisabled();

  releaseFirst();
  await expect(keysSection.getByRole('alert')).toContainText('Request failed');
  await expect(revoke).toBeEnabled();

  await revoke.click();
  await page.getByRole('button', { name: 'Revoke key' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => revokeRequests).toBe(2);
  await expect(revoke).toBeDisabled();

  releaseSecond();
  await expect(row).toContainText('Revoked');
  await expect(row.getByRole('button', { name: 'Revoke', exact: true })).toHaveCount(0);
  await expect(row).not.toContainText('Action:');
  expect(revokeRequests).toBe(2);
});

test('does not reveal a late create response from the previous account', async ({ page }) => {
  let user = 'alice';
  let releaseCreate!: () => void;
  const createGate = new Promise<void>(resolve => { releaseCreate = resolve; });
  let createRequests = 0;

  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const requestedAccount = user;
    if (path === '/api/auth/get-session') return route.fulfill({ json: account(requestedAccount) });
    if (path === '/api/keys' && request.method() === 'GET') {
      return route.fulfill({ json: requestedAccount === 'alice' ? [] : [key('bob-key')] });
    }
    if (path === '/api/keys' && request.method() === 'POST') {
      createRequests++;
      await createGate;
      return route.fulfill({ status: 201, json: { id: `${requestedAccount}-key`, key: `${requestedAccount}-secret` } });
    }
    return fulfillPortalShell(route);
  });

  await page.goto('/keys');
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('alice@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  await page.getByRole('button', { name: 'Create key', exact: true }).click();
  await expect.poll(() => createRequests).toBe(1);

  const lateCreate = page.waitForResponse(response => response.url().endsWith('/api/keys') && response.request().method() === 'POST');
  user = 'bob';
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('bob@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  await expect(page.getByText('bob-key', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText('alice-secret', { exact: true })).toHaveCount(0);

  releaseCreate();
  await (await lateCreate).finished();
  await expect(page.getByText('alice-secret', { exact: true })).toHaveCount(0);
  await expect(page.getByText('bob-secret', { exact: true })).toHaveCount(0);
  await expect(page.getByText('bob-key', { exact: true }).filter({ visible: true })).toBeVisible();
  expect(createRequests).toBe(1);
});


test('long key IDs do not overflow on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: account('alice') });
    if (path === '/api/keys') return route.fulfill({ json: [key('key-' + 'x'.repeat(250))] });
    return fulfillPortalShell(route);
  });
  await page.goto('/keys');
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
  await expect(page.getByTestId(/^key-/).filter({ visible: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
