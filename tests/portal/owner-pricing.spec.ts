import { test, expect } from './fixture.js';

for (const scenario of ['models', 'empty', 'forbidden'] as const) {
  test(`owner pricing ${scenario}`, async ({ page }) => {
    let posted: unknown;
    await page.setViewportSize({ width: 375, height: 800 });
    await page.route('**/api/**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
      if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: scenario !== 'forbidden', models: scenario === 'empty' ? [] : ['model-a', 'model-b'].map(id => ({ id, tier: 'regular' })) } });
      if (path === '/api/owner/prices') {
        if (scenario === 'forbidden') return route.fulfill({ status: 403 });
        if (request.method() === 'POST') { posted = request.postDataJSON(); return route.fulfill({ json: { version: '1', effectiveAt: '2025-01-01T00:00:00Z' } }); }
        return route.fulfill({ json: [] });
      }
      return route.fulfill({ status: 404 });
    });
    await page.goto('/owner/pricing');
    if (scenario === 'models') {
      const select = page.getByRole('combobox', { name: 'Model' });
      await expect(select).toHaveText('model-a · Regular');
      await select.click();
      const listbox = page.getByRole('listbox');
      const bounds = await listbox.boundingBox();
      expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 375).toBe(true);
      await page.getByRole('option', { name: 'model-b · Regular' }).click();
      await expect(select).toHaveText('model-b · Regular');
      await page.getByLabel('Multiplier').fill('2.5');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(() => posted).toEqual({ model: 'model-b', multiplier: '2.5' });
      await expect(page.getByRole('status')).toHaveText('Price saved.');
    } else if (scenario === 'empty') {
      await expect(page.getByText('No models are available.')).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Model' })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    } else {
      await expect(page.getByRole('status')).toHaveText('A verified owner session is required.');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('401 with a valid session revalidates without a remount loop', async ({ page }) => {
  let checks = 0, prices = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') { checks++; return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } }); }
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [{ id: 'model', tier: 'regular' }] } });
    if (path === '/api/owner/prices') { prices++; return route.fulfill({ status: 401 }); }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  await page.waitForTimeout(1500);
  expect(checks).toBeLessThanOrEqual(2);
  expect(prices).toBe(1);
  await expect(page.getByRole('status')).toHaveText('A verified owner session is required.');
});

test('pricing 401 clears an expired session', async ({ page }) => {
  let checks = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: ++checks === 1 ? { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } : null });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [] } });
    if (path === '/api/owner/prices') return route.fulfill({ status: 401 });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('.app-sidebar')).toHaveCount(0);
  expect(checks).toBe(2);
});

test('owner sees and saves the top-up rate with a single flight', async ({ page }) => {
  let posts = 0;
  let body: unknown;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const rate = { version: '1', idrPerMillionTokens: 15000, effectiveAt: '2025-01-01T00:00:00Z', ownerAccountId: 'owner-1' };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', isOwner: true, models: [{ id: 'model', tier: 'regular' }] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/topup-rate') {
      if (route.request().method() === 'POST') {
        posts++; body = route.request().postDataJSON();
        await gate;
        return route.fulfill({ json: rate });
      }
      return route.fulfill({ json: { tiers: { regular: { current: rate, history: [rate] }, premium: { current: null, history: [] }, unrestricted: { current: null, history: [] } }, current: rate, history: [rate], defaultIdrPerMillionTokens: null } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  await expect(page.getByText(/Regular: Rp 15,000 per 1M tokens/)).toBeVisible();
  await expect(page.getByTestId('rate-1').filter({ visible: true })).toContainText('owner-1');
  await page.getByLabel('Tier', { exact: true }).click();
  await page.getByRole('option', { name: 'Premium' }).click();
  await page.getByLabel('Rp per 1M tokens').fill('15000');
  await expect(page.getByText('Rp 50,000 buys 3,333,333 tokens')).toBeVisible();
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  expect(posts).toBe(1);
  expect(body).toEqual({ tier: 'premium', idrPerMillionTokens: 15000 });
  release();
  await expect(page.getByText('Rate saved.')).toBeVisible();
});

test('rate save reports a forbidden response', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', isOwner: true, models: [{ id: 'model', tier: 'regular' }] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/topup-rate' && route.request().method() === 'GET') return route.fulfill({ json: { tiers: { regular: { current: null, history: [] }, premium: { current: null, history: [] }, unrestricted: { current: null, history: [] } }, current: null, history: [], defaultIdrPerMillionTokens: 15000 } });
    return route.fulfill({ status: 403 });
  });
  await page.goto('/owner/pricing');
  await expect(page.getByText('Regular: Rp 15,000 per 1M tokens (server default)')).toBeVisible();
  await expect(page.getByText('Premium: Rp 15,000 per 1M tokens (server default)')).toBeVisible();
  await expect(page.getByText('Unrestricted: Rp 15,000 per 1M tokens (server default)')).toBeVisible();
  await page.getByLabel('Rp per 1M tokens').fill('15000');
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect(page.getByText('Could not save the rate. Check the value and owner session.')).toBeVisible();
});

test('open model list uses a dark surface and closes during session revalidation', async ({ page }) => {
  let checks = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.addInitScript(() => localStorage.setItem('kips-ai-theme', 'dark'));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') {
      if (++checks > 1) await gate;
      return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    }
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', isOwner: true, models: [{ id: 'model-a', tier: 'regular' }, { id: 'model-b', tier: 'regular' }] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  await page.getByRole('combobox', { name: 'Model' }).click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const background = await listbox.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(background).toBe('rgb(23, 23, 23)');
  await page.evaluate(() => window.dispatchEvent(new Event('portal:unauthorized')));
  await expect(listbox).toHaveCount(0);
  release();
  await expect(page.getByRole('combobox', { name: 'Model' })).toBeVisible();
});

test('account switch removes an open model list', async ({ page }) => {
  let account = 'owner';
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: account, email: `${account}@example.test` }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: account, isOwner: true, models: [{ id: 'model-a', tier: 'regular' }, { id: 'model-b', tier: 'regular' }] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  await page.getByRole('combobox', { name: 'Model' }).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  account = 'other';
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'portal:session-change' })));
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Model' })).toBeVisible();
});
