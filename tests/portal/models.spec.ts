import { test, expect } from './fixture.js';

const session = { user: { id: 'c', email: 'c@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const items = [
  { id: 'kips/reg/alpha', tier: 'regular', status: 'available', multiplier: '2', inputOverheadTokens: 0, streamInputOverheadTokens: 0 },
  { id: 'kips/reg/beta', tier: 'regular', status: 'degraded', multiplier: '1', inputOverheadTokens: 0, streamInputOverheadTokens: 0 },
  { id: 'kips/pre/gamma', tier: 'premium', status: 'unavailable', multiplier: null, inputOverheadTokens: 0, streamInputOverheadTokens: 0 },
];

test('models filters, badges, testing and mobile layout', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  let posts = 0;
  await page.route('**/api/**', async route => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models: items } });
    if (path === '/api/models') return route.fulfill({ json: { items } });
    if (path === '/api/models/test') {
      posts++;
      if (posts === 2) return route.fulfill({ status: 402, json: { error: { message: 'Insufficient balance' } } });
      if (posts === 3) return route.fulfill({ status: 429, json: { error: { message: 'Wait' } } });
      await new Promise(resolve => setTimeout(resolve, 200));
      return route.fulfill({ json: { ok: true, latencyMs: 1234, inputTokens: 7, outputTokens: 3, charged: '20', reply: 'OK' } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/models');
  for (const status of ['Available', 'Degraded', 'Unavailable']) await expect(page.getByText(status, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Test kips/pre/gamma' })).toBeDisabled();
  await page.getByLabel('Search models').fill('ALP');
  await expect(page.getByRole('heading', { name: 'kips/reg/alpha' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'kips/reg/beta' })).toHaveCount(0);
  await page.getByLabel('Search models').fill('');
  await page.getByRole('combobox', { name: 'Tier' }).click(); await page.getByRole('option', { name: 'Premium' }).click();
  await expect(page.getByRole('heading', { name: 'kips/pre/gamma' })).toBeVisible(); await expect(page.getByRole('heading', { name: 'kips/reg/alpha' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Tier' }).click(); await page.getByRole('option', { name: 'All' }).click();
  await page.getByRole('combobox', { name: 'Status' }).click(); await page.getByRole('option', { name: 'Degraded' }).click();
  await expect(page.getByRole('heading', { name: 'kips/reg/beta' })).toBeVisible(); await expect(page.getByRole('heading', { name: 'kips/reg/alpha' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Status' }).click(); await page.getByRole('option', { name: 'All' }).click();
  await page.getByRole('button', { name: 'Test kips/reg/alpha' }).dblclick({ force: true });
  await expect(page.getByText('Works · 1.23 s · 7 in / 3 out · 20 tokens charged')).toBeVisible(); expect(posts).toBe(1);
  await page.getByRole('button', { name: 'Test kips/reg/alpha' }).click();
  await expect(page.getByText('Not enough Regular tokens.', { exact: false })).toBeVisible(); await expect(page.getByRole('link', { name: 'Top up' })).toHaveAttribute('href', '/top-up');
  await page.getByRole('button', { name: 'Test kips/reg/alpha' }).click(); await expect(page.getByText('Wait a few seconds')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('loading, empty results, overhead and generic failure', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/models') { await pending; return route.fulfill({ json: { items: [{ ...items[0], inputOverheadTokens: 12, streamInputOverheadTokens: 3 }, items[1]] } }); }
    if (path === '/api/models/test') return route.fulfill({ status: 500, json: { error: { message: 'failure' } } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/models');
  await expect(page.getByText('Loading models...')).toBeVisible();
  release();
  await expect(page.getByText('Estimated extra input: 12 tokens per call;', { exact: false })).toBeVisible();
  await expect(page.getByText('Estimated extra input:', { exact: false })).toHaveCount(1);
  await page.getByRole('button', { name: 'Test kips/reg/alpha' }).click();
  await expect(page.getByText('Failed to test this model.')).toBeVisible();
  await page.getByLabel('Search models').fill('no such model');
  await expect(page.getByText('No models match your search.')).toBeVisible();
});

test('discards a pending test after account switch', async ({ page }) => {
  let account = 'a', secondModels = 0;
  let release!: () => void, started!: () => void, finished!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  const requestFinished = new Promise<void>(resolve => { finished = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: account, email: `${account}@test` }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/models') { if (account === 'b') secondModels++; return route.fulfill({ json: { items } }); }
    if (path === '/api/models/test') { started(); await pending; await route.fulfill({ json: { ok: true, latencyMs: 1234, inputTokens: 7, outputTokens: 3, charged: '20', reply: 'OK' } }).catch(() => {}); finished(); return; }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/models');
  await page.getByRole('button', { name: 'Test kips/reg/alpha' }).click();
  await requestStarted;
  account = 'b';
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => secondModels).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Test kips/reg/alpha' })).toBeVisible();
  const staleResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/models/test');
  release(); await requestFinished; await (await staleResponse).finished();
  // Let the page read the body and run React updates before checking that nothing appeared.
  await page.evaluate(() => new Promise(resolve => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 250)));
  await expect(page.getByText('Works · 1.23 s · 7 in / 3 out · 20 tokens charged')).toHaveCount(0);
});

test('Models sidebar link uses client-side navigation', async ({ page }) => {
  let documents = 0;
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models: items } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await page.getByRole('link', { name: 'Models', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Models', exact: true })).toBeVisible(); expect(documents).toBe(1);
});
