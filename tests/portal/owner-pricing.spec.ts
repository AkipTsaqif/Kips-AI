import { test, expect } from './fixture.js';

for (const scenario of ['models', 'empty', 'forbidden'] as const) {
  test(`owner pricing ${scenario}`, async ({ page }) => {
    let posted: unknown;
    await page.setViewportSize({ width: 375, height: 800 });
    await page.route('**/api/**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
      if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: scenario !== 'forbidden', models: scenario === 'empty' ? [] : ['first-model', 'second-model'] } });
      if (path === '/api/owner/prices') {
        if (scenario === 'forbidden') return route.fulfill({ status: 403 });
        if (request.method() === 'POST') { posted = request.postDataJSON(); return route.fulfill({ json: { version: '1', effectiveAt: '2025-01-01T00:00:00Z' } }); }
        return route.fulfill({ json: [] });
      }
      return route.fulfill({ status: 404 });
    });
    await page.goto('/owner/pricing');
    if (scenario === 'models') {
      await expect(page.getByLabel('Model').locator('option')).toHaveText(['first-model', 'second-model']);
      await page.getByLabel('Model').selectOption('second-model');
      await page.getByLabel('Multiplier').fill('2.5');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect.poll(() => posted).toEqual({ model: 'second-model', multiplier: '2.5' });
      await expect(page.getByRole('status')).toHaveText('Price saved.');
    } else if (scenario === 'empty') {
      await expect(page.getByText('No models are available.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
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
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: ['model'] } });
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
