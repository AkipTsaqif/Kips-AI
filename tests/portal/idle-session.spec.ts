import { test, expect } from './fixture.js';

test('session expiry clears private data without focus and ignores late responses', async ({ page }) => {
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  let sessionRequests = 0;
  let releaseLateKeys!: () => void;
  const lateKeys = new Promise<void>(resolve => { releaseLateKeys = resolve; });
  let releaseLateBalance!: () => void;
  const lateBalance = new Promise<void>(resolve => { releaseLateBalance = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') {
      sessionRequests++;
      return route.fulfill({ json: sessionRequests === 1 ? {
        user: { id: 'alice', email: 'alice@example.test' },
        session: { expiresAt: '2025-01-01T00:00:05Z' },
      } : null });
    }
    if (path === '/api/keys') {
      if (route.request().method() === 'POST') return route.fulfill({ json: { id: 'key-a', key: 'revealed-secret' } });
      await lateKeys;
      return route.fulfill({ json: [{ id: 'old-key', created_at: '2025-01-01T00:00:00Z', revoked_at: null }] });
    }
    if (path === '/api/balance') {
      await lateBalance;
      return route.fulfill({ json: { balances: { regular: '123', premium: '0', unrestricted: '0' }, availableCredits: '123' } });
    }
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/payments/orders' || path === '/api/history/calls') return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });

  await page.goto('/top-up');
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('alice@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  await page.locator('.mobile-menu-button').click();
  await page.getByRole('link', { name: 'API keys' }).click();
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.getByText('revealed-secret', { exact: true })).toBeVisible();

  await page.clock.fastForward(5000);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('alice@example.test', { exact: false })).toHaveCount(0);
  await expect(page.getByText('revealed-secret', { exact: true })).toHaveCount(0);
  await expect(page.getByText('old-key', { exact: true })).toHaveCount(0);
  await expect(page.getByText('123', { exact: true })).toHaveCount(0);

  releaseLateKeys();
  releaseLateBalance();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('old-key', { exact: true })).toHaveCount(0);
  await expect(page.getByText('123', { exact: true })).toHaveCount(0);
});

test('session expiry ignores a late balance response while Overview remains mounted', async ({ page }) => {
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  let requests = 0; let balanceRequested = false; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: ++requests === 1 ? { user: { id: 'alice', email: 'alice@example.test' }, session: { expiresAt: '2025-01-01T00:00:05Z' } } : null });
    if (path === '/api/balance') { balanceRequested = true; await gate; return route.fulfill({ json: { balances: { regular: '123', premium: '0', unrestricted: '0' }, availableCredits: '123' } }); }
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await expect.poll(() => balanceRequested).toBe(true);
  await page.clock.fastForward(5000);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  const response = page.waitForResponse(r => r.url().endsWith('/api/balance'));
  release(); await (await response).finished();
  await expect(page.getByText('Regular tokens: 123')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

for (const expiry of [null, 'invalid', '2000-01-01T00:00:00Z']) {
  test(`does not render private data for unusable expiry: ${expiry}`, async ({ page }) => {
    let requests = 0;
    await page.route('**/api/auth/get-session', route => {
      requests++;
      return route.fulfill({ json: { user: { id: 'alice', email: 'alice@example.test' }, session: { expiresAt: expiry } } });
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByText('alice@example.test', { exact: false })).toHaveCount(0);
    expect(requests).toBe(1);
  });
}
