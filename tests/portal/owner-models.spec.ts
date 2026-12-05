import { test, expect } from './fixture.js';

const session = { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const KEY = 'sk-regular-secret-9876';
const connection = (models: string[], extra: Record<string, unknown> = {}) => ({
  tier: 'regular', baseURL: 'https://omni.example.test/v1', apiKeyLast4: '9876', allowInsecureHttp: false, inputBound: 16000, outputBound: 4000,
  models, modelsRefreshedAt: '2025-01-01T00:00:00Z', lastError: null, lastCheckedAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z', ...extra,
});

test('owner connects the regular tier, sees loaded models and which need a price', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  let current: ReturnType<typeof connection> | null = null;
  const puts: unknown[] = [];
  let refreshes = 0;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: (current?.models ?? ['fixture-enabled']).map(id => ({ id: `kips/reg/${id}`, tier: 'regular' })) } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [{ version: '2', model: 'kips/reg/gpt-mini', multiplier: '1.5', ownerAccountId: 'owner', effectiveAt: '2025-01-01T00:00:00Z' }] });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: true, envOverride: false, customerTier: 'regular', tiers: [{ tier: 'regular', connection: current }, { tier: 'premium', connection: null }, { tier: 'unrestricted', connection: null }] } });
    if (path === '/api/owner/upstreams/regular' && request.method() === 'PUT') {
      const body = request.postDataJSON();
      puts.push(body);
      if (body.apiKey === 'sk-wrong-key') return route.fulfill({ status: 502, json: { error: 'OmniRoute rejected the API key (HTTP 401).', code: 'rejected' } });
      current = connection(['claude-lite', 'gpt-mini']);
      return route.fulfill({ json: current });
    }
    if (path === '/api/owner/upstreams/regular/refresh') { refreshes++; current = connection(['claude-lite', 'gpt-mini', 'qwen-small']); return route.fulfill({ json: current }); }
    return route.fulfill({ status: 404 });
  });

  await page.goto('/owner/models');
  await expect(page.getByRole('heading', { name: 'Owner models' })).toBeVisible();
  const card = page.getByTestId('tier-regular');
  await expect(card.getByText('Not connected')).toBeVisible();
  await expect(page.getByTestId('tier-premium')).toBeVisible();
  await expect(page.getByTestId('tier-unrestricted')).toBeVisible();

  // Plain HTTP to a LAN host is blocked until the owner consents.
  await card.getByLabel('OmniRoute base URL').fill('http://192.168.1.10:20128/v1');
  await card.getByLabel('OmniRoute API key').fill('sk-wrong-key');
  const connect = card.getByRole('button', { name: 'Connect and load models' });
  await expect(page.getByText('travel unencrypted')).toBeVisible();
  await expect(connect).toBeDisabled();

  // HTTPS with a wrong key shows the upstream reason and keeps the form.
  await card.getByLabel('OmniRoute base URL').fill('https://omni.example.test/v1');
  await expect(page.getByText('travel unencrypted')).toHaveCount(0);
  await connect.click();
  await expect(card.getByRole('alert')).toContainText('rejected the API key');
  await expect(card.getByLabel('OmniRoute API key')).toHaveValue('sk-wrong-key');

  // Correct key: models load, the key field is cleared and never echoed.
  await card.getByLabel('OmniRoute API key').fill(KEY);
  await connect.click();
  await expect(card.getByTestId('tier-message')).toHaveText('Saved. OmniRoute returned 2 models.');
  await expect(card.getByText('Connected')).toBeVisible();
  await expect(card.getByLabel('OmniRoute API key')).toHaveValue('');
  await expect(card.getByLabel('OmniRoute API key')).toHaveAttribute('placeholder', 'Saved key ends in 9876');
  expect(puts.at(-1)).toEqual({ baseURL: 'https://omni.example.test/v1', apiKey: KEY, allowInsecureHttp: false, inputBound: 16000, outputBound: 4000 });
  expect(await page.content()).not.toContain(KEY);
  const list = page.getByRole('list', { name: 'Regular tier models' });
  await expect(list.locator(':scope > li')).toHaveCount(2);
  await expect(page.getByTestId('model-kips/reg/gpt-mini')).toContainText('× 1.5');
  await expect(page.getByTestId('model-kips/reg/claude-lite')).toContainText('No price');
  await expect(card.getByText('1 model has no price')).toBeVisible();

  // Reload calls the refresh endpoint and shows the new list.
  await page.getByRole('button', { name: 'Reload models', exact: true }).click();
  await expect(card.getByTestId('tier-message')).toHaveText('Reloaded. OmniRoute returned 3 models.');
  await expect(list.locator(':scope > li')).toHaveCount(3);
  expect(refreshes).toBe(1);

  // Saving again without a key sends no apiKey field.
  await card.getByLabel('Output token limit').fill('2000');
  await page.getByRole('button', { name: 'Save and reload models' }).click();
  await expect(card.getByTestId('tier-message')).toContainText('Saved.');
  expect(puts.at(-1)).toEqual({ baseURL: 'https://omni.example.test/v1', allowInsecureHttp: false, inputBound: 16000, outputBound: 2000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('loopback plain HTTP needs no consent, LAN HTTP sends consent', async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: true, envOverride: false, customerTier: 'regular', tiers: [{ tier: 'regular', connection: null }] } });
    if (path === '/api/owner/upstreams/regular') { puts.push(request.postDataJSON()); return route.fulfill({ json: connection([]) }); }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/models');
  const card = page.getByTestId('tier-regular');
  await card.getByLabel('OmniRoute base URL').fill('http://localhost:20128');
  await card.getByLabel('OmniRoute API key').fill(KEY);
  await expect(page.getByText('travel unencrypted')).toHaveCount(0);
  await card.getByRole('button', { name: 'Connect and load models' }).click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].allowInsecureHttp).toBe(false);
  await expect(page.getByText('OmniRoute returned no models for this key')).toBeVisible();
});

test('consent checkbox enables LAN HTTP', async ({ page }) => {
  const puts: Record<string, unknown>[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: true, envOverride: false, customerTier: 'regular', tiers: [{ tier: 'regular', connection: null }] } });
    if (path === '/api/owner/upstreams/regular') { puts.push(request.postDataJSON()); return route.fulfill({ json: connection(['m']) }); }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/models');
  const card = page.getByTestId('tier-regular');
  await card.getByLabel('OmniRoute base URL').fill('http://192.168.1.10:20128/v1');
  await card.getByLabel('OmniRoute API key').fill(KEY);
  await page.getByLabel('I understand. Allow plain HTTP for this connection.').check();
  await card.getByRole('button', { name: 'Connect and load models' }).click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].allowInsecureHttp).toBe(true);
});

test('server without a key secret explains how to enable the page', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [] } });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: false, envOverride: false, customerTier: 'regular', tiers: [] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/models');
  await expect(page.getByText('KIPS_UPSTREAM_SECRET')).toBeVisible();
  await expect(page.getByTestId('tier-regular')).toHaveCount(0);
});

test('customers do not see the owner models link', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'c', email: 'c@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models: [] } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Overview' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Owner models' })).toHaveCount(0);
});

test('shows all tier cards and warns about duplicate models', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', isOwner: true, models: [] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [{ version: '1', model: 'kips/reg/shared', multiplier: '2', ownerAccountId: 'owner', effectiveAt: '2025-01-01T00:00:00Z' }] });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: true, envOverride: false, duplicates: ['kips/reg/shared'], tiers: [{ tier: 'regular', connection: connection(['wz/shared', 'wz/cx/shared', 'regular-unpriced']) }, { tier: 'premium', connection: connection(['premium-unpriced'], { tier: 'premium' }) }, { tier: 'unrestricted', connection: null }] } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/models');
  for (const tier of ['regular', 'premium', 'unrestricted']) await expect(page.getByTestId(`tier-${tier}`)).toBeVisible();
  await expect(page.getByText('Same public name for more than one upstream model — not offered: kips/reg/shared')).toBeVisible();
  for (const tier of ['regular', 'premium']) {
    const card = page.getByTestId(`tier-${tier}`);
    await expect(card.getByText('1 model has no price')).toBeVisible();
  }
  const rows = page.getByTestId('tier-regular').getByTestId('model-kips/reg/shared');
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) await expect(row.getByText('Not offered')).toBeVisible();
});
