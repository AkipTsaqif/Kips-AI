import { test, expect } from './fixture.js';

const session = { user: { id: 'customer', email: 'customer@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const models = [{ id: 'mini', tier: 'regular' }, { id: 'pro', tier: 'premium' }, { id: 'open', tier: 'unrestricted' }];
const initialKey = {
  id: 'key-12345678901234567890', name: 'Production', created_at: '2025-01-01T00:00:00Z', revoked_at: null, last_used_at: '2025-01-02T00:00:00Z', allowed_models: ['mini'],
  limits: [{ tier: 'regular', tokens: 1000, period: 'daily', used: '250' }],
};

function shell(route: import('@playwright/test').Route) {
  const path = new URL(route.request().url()).pathname;
  if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
  if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: null, premium: null, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
  if (path === '/api/payments/orders' || path === '/api/history/calls') return route.fulfill({ json: { items: [], nextCursor: null } });
  return route.fulfill({ status: 404 });
}

test('creates, edits, displays usage and revokes a named key', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  type FixtureKey = Omit<typeof initialKey, 'revoked_at' | 'allowed_models'> & { revoked_at: string | null; allowed_models: string[] | null };
  let keys: FixtureKey[] = [structuredClone(initialKey)];
  const requests: { method: string; path: string; body?: unknown }[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'customer', email: session.user.email, isOwner: false, models } });
    if (path === '/api/keys' && request.method() === 'GET') return route.fulfill({ json: keys });
    if (path === '/api/keys' && request.method() === 'POST') {
      const body = request.postDataJSON(); requests.push({ method: request.method(), path, body });
      keys = [{ ...keys[0], name: body.name, allowed_models: body.allowedModels ?? null, limits: (body.limits ?? []).map((limit: { tier: string; tokens: number; period: string }) => ({ ...limit, used: '0' })) }];
      return route.fulfill({ status: 201, json: { id: 'new-key', key: 'kips_secret_shown_once' } });
    }
    if (path === '/api/keys/key-12345678901234567890' && request.method() === 'PATCH') {
      const body = request.postDataJSON(); requests.push({ method: request.method(), path, body });
      keys = [{ ...keys[0], name: body.name, allowed_models: body.allowedModels as string[], limits: body.limits.map((limit: { tier: string; tokens: number; period: string }) => ({ ...limit, used: '700' })) }];
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/keys/key-12345678901234567890' && request.method() === 'DELETE') {
      requests.push({ method: request.method(), path });
      keys = [{ ...keys[0], revoked_at: '2025-01-03T00:00:00Z' }];
      return route.fulfill({ status: 204 });
    }
    return shell(route);
  });

  await page.goto('/keys');
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
  await expect(page.getByText('Production', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Regular token usage' })).toHaveAttribute('aria-valuenow', '250');
  await expect(page.getByText('1 model', { exact: true }).filter({ visible: true })).toBeVisible();

  await page.getByRole('button', { name: 'Create key' }).click();
  await page.getByLabel('Key name').fill('CLI');
  await page.getByTestId('model-chip-pro').click();
  await page.getByRole('button', { name: 'Add limit' }).click();
  await page.getByTestId('key-limit-0').getByLabel('Tokens').fill('5000');
  await page.getByRole('button', { name: 'Create key', exact: true }).last().click();
  await expect(page.getByText('kips_secret_shown_once', { exact: true })).toBeVisible();
  expect(requests[0]).toEqual({ method: 'POST', path: '/api/keys', body: { name: 'CLI', allowedModels: ['pro'], limits: [{ tier: 'regular', tokens: 5000, period: 'daily' }] } });

  await page.getByRole('button', { name: 'Dismiss key' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Key name').fill('CLI updated');
  await page.getByTestId('model-chip-mini').click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('CLI updated', { exact: true }).filter({ visible: true })).toBeVisible();
  expect(requests[1]).toEqual({ method: 'PATCH', path: '/api/keys/key-12345678901234567890', body: { name: 'CLI updated', allowedModels: ['pro', 'mini'], limits: [{ tier: 'regular', tokens: 5000, period: 'daily' }] } });
  await expect(page.getByRole('progressbar', { name: 'Regular token usage' })).toHaveAttribute('aria-valuenow', '700');

  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await page.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByText('Revoked', { exact: true }).filter({ visible: true })).toBeVisible();
  expect(requests[2]).toEqual({ method: 'DELETE', path: '/api/keys/key-12345678901234567890' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
