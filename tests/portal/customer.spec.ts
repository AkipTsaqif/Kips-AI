import { test, expect } from './fixture.js';

test('mobile portal shows unknown usage and only shows a valid pending QR', async ({ page }) => {
  let status = 'pending'; let payload: string | null = 'synthetic-qris'; let expiry = '2099-01-01T00:00:00Z';
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data: unknown;
    switch (url.pathname) {
      case '/api/auth/get-session': data = { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'alice', email: 'alice@example.test' } }; break;
      case '/api/keys': data = []; break;
      case '/api/balance': data = { availableCredits: '0' }; break;
      case '/api/payments/options': data = { presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 100000 }; break;
      case '/api/payments/quote': data = { quoteId: 'q', amountIdr: 10000, credits: '5', expiresAt: expiry }; break;
      case '/api/payments/orders': data = route.request().method() === 'POST' ? { id: 'o', status, amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: payload } : { items: [], nextCursor: null }; break;
      case '/api/payments/orders/o': data = { id: 'o', status, amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: payload }; break;
      case '/api/history/calls': data = { items: [{ requestId: 'r', createdAt: expiry, model: 'model-a', status: 'completed', inputTokens: null, outputTokens: 0, multiplier: null, creditsDeducted: '0', ledgerEntryId: null }], nextCursor: null }; break;
      default: return route.fulfill({ status: 404 });
    }
    await route.fulfill({ json: data });
  });
  await page.goto('/');
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('alice@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  await page.goto('/usage');
  const usage = page.getByTestId('call-r').filter({ visible: true });
  await expect(usage.locator('[data-cell=input]')).toHaveText('Unavailable');
  await expect(usage.locator('[data-cell=output]')).toHaveText('0');
  await page.goto('/');
  await page.getByRole('button', { name: '10,000 IDR' }).click();
  await page.getByRole('button', { name: 'Get quote' }).click();
  await page.getByRole('button', { name: 'Create payment' }).click();
  await expect(page.locator('svg[role="img"]')).toBeVisible();
  status = 'paid'; await page.getByRole('button', { name: 'Refresh payment' }).click(); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
  status = 'pending'; payload = null; await page.getByRole('button', { name: 'Refresh payment' }).click(); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
  payload = 'synthetic-qris'; expiry = '2000-01-01T00:00:00Z'; await page.getByRole('button', { name: 'Refresh payment' }).click(); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('session revalidation removes the previous account and its revealed key', async ({ page }) => {
  let user: string | null = 'alice';
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: user ? { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: user, email: `${user}@example.test` } } : null });
    if (path === '/api/keys') return route.fulfill({ json: route.request().method() === 'POST' ? { id: 'key-a', key: 'secret-a' } : [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: user === 'alice' ? '123' : '456' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/payments/orders' || path === '/api/history/calls') return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/keys'); await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.getByText('secret-a')).toBeVisible();
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('bob@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  await expect(page.getByText('secret-a')).toHaveCount(0);
  user = null; await page.evaluate(() => window.dispatchEvent(new Event('portal:unauthorized')));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('bob@example.test', { exact: false })).toHaveCount(0);
});

test('session revalidation replaces the previous account balance on Overview', async ({ page }) => {
  let user = 'alice';
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: user, email: `${user}@example.test` } } });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: user === 'alice' ? '123' : '456' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/');
  await expect(page.getByText('Available credits: 123')).toBeVisible();
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Available credits: 456')).toBeVisible();
  await expect(page.getByText('Available credits: 123')).toHaveCount(0);
});

test('reset token takes precedence over a signed-in session', async ({ page }) => {
  let resets = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/auth/reset-password') { resets++; return route.fulfill({ json: {} }); }
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/reset?token=synthetic');
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('Password').fill('new-password'); await page.getByRole('button', { name: 'Reset password' }).click();
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('a@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click(); expect(resets).toBe(1);
});

test('pending history reopens the selected order and owner navigation works', async ({ page }) => {
  const expiry = '2099-01-01T00:00:00Z';
  const order = { id: 'pending-1', status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic' };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'a', email: 'a@example.test', isOwner: true, models: ['fixture-enabled'] } });
    if (path === '/api/keys' || path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [order], nextCursor: null } });
    if (path === '/api/payments/orders/pending-1') return route.fulfill({ json: order });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await page.getByRole('button', { name: 'Open payment' }).click();
  await expect(page.getByText('Payment pending-1:', { exact: false })).toBeVisible();
  await expect(page.locator('svg[role="img"]')).toBeVisible();
  await page.locator('.mobile-menu-button').click();
  await page.getByRole('link', { name: 'Owner pricing' }).click();
  await expect(page.getByRole('heading', { name: 'Owner pricing' })).toBeVisible();
});

test('opaque pagination and interrupted usage stay within the active account', async ({ page }) => {
  let user = 'alice'; const seen: string[] = []; const cursor = 'opaque+/= &?';
  const call = (id: string) => ({ requestId: id, createdAt: '2025-01-01T00:00:00Z', model: id, status: 'interrupted', inputTokens: null, outputTokens: 0, multiplier: null, creditsDeducted: '0', ledgerEntryId: null });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()); const path = url.pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: user, email: `${user}@example.test` } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/history/calls' || path === '/api/payments/orders') {
      const next = url.searchParams.get('cursor'); if (next) seen.push(next);
      const item = path.endsWith('calls') ? [call(`${user}-${next ? 'second' : 'first'}`)] : [];
      return route.fulfill({ json: { items: item, nextCursor: user === 'alice' && !next ? cursor : null } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/usage'); const record = page.getByTestId('call-alice-first').filter({ visible: true });
  await expect(record).toContainText('interrupted'); await expect(record.locator('[data-cell=input]')).toHaveText('Unavailable');
  await expect(record.locator('[data-cell=output]')).toHaveText('0'); await expect(record.locator('[data-cell=debit]')).toHaveText('0');
  await page.getByRole('button', { name: 'Load more calls' }).click(); await expect(page.getByText('alice-second').filter({ visible: true }).first()).toBeVisible();
  await page.goto('/'); await page.getByRole('button', { name: 'Load more payments' }).click(); await expect.poll(() => seen.length).toBe(2); expect(seen).toEqual([cursor, cursor]);
  await page.goto('/usage');
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('bob-first').filter({ visible: true }).first()).toBeVisible(); await expect(page.getByText('alice-first')).toHaveCount(0); await expect(page.getByRole('button', { name: /Load more/ })).toHaveCount(0);
});

test('quote and payment expire as the browser clock advances', async ({ page }) => {
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  const expiry = '2025-01-01T00:00:05Z';
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'q', amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') return route.fulfill({ json: { id: 'o', status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic' } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await page.getByRole('button', { name: '10,000 IDR' }).click(); await page.getByRole('button', { name: 'Get quote' }).click();
  await page.getByRole('button', { name: 'Create payment' }).click(); await expect(page.locator('svg[role="img"]')).toBeVisible();
  await page.getByRole('button', { name: 'Get quote' }).click(); await expect(page.getByRole('button', { name: 'Create payment' })).toBeEnabled();
  await page.clock.fastForward(6000); await expect(page.getByRole('button', { name: 'Create payment' })).toBeDisabled(); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
});

test('late quote and order responses cannot override newer input or selection', async ({ page }) => {
  let releaseQuote!: () => void; const quoteGate = new Promise<void>(resolve => { releaseQuote = resolve; });
  let releaseOrder!: () => void; const orderGate = new Promise<void>(resolve => { releaseOrder = resolve; });
  let quoteRequests = 0; let orderRequests = 0; const expiry = '2099-01-01T00:00:00Z';
  const order = (id: string) => ({ id, status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic' });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000, 20000], minAmountIdr: 10000, maxAmountIdr: 20000 } });
    if (path === '/api/payments/quote') { quoteRequests++; if (quoteRequests === 1) await quoteGate; return route.fulfill({ json: { quoteId: 'q', amountIdr: 10000, credits: '5', expiresAt: expiry } }); }
    if (path === '/api/payments/orders') { if (route.request().method() === 'POST') { orderRequests++; await orderGate; return route.fulfill({ json: order('old') }); } return route.fulfill({ json: { items: [order('new')], nextCursor: null } }); }
    if (path === '/api/payments/orders/new') return route.fulfill({ json: order('new') });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await page.getByRole('button', { name: '10,000 IDR' }).click(); await page.getByRole('button', { name: 'Get quote' }).click();
  await expect.poll(() => quoteRequests).toBe(1); await page.getByRole('button', { name: '20,000 IDR' }).click(); releaseQuote();
  await expect(page.getByRole('button', { name: 'Create payment' })).toHaveCount(0);
  await page.getByRole('button', { name: '10,000 IDR' }).click(); await expect.poll(async () => { await page.getByRole('button', { name: 'Get quote' }).click(); return quoteRequests; }).toBe(2);
  await page.getByRole('button', { name: 'Create payment' }).click(); await expect.poll(() => orderRequests).toBe(1);
  await page.getByRole('button', { name: 'Open payment' }).click(); await expect(page.getByText('Payment new:', { exact: false })).toBeVisible(); releaseOrder();
  await expect(page.getByText('Payment old:', { exact: false })).toHaveCount(0);
});

test('late history pages from a previous session do not appear in the new session', async ({ page }) => {
  let user = 'alice'; let release!: () => void; let requested = false; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()); const path = url.pathname; const account = user;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: account, email: `${account}@example.test` } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/history/calls') {
      if (url.searchParams.has('cursor')) { requested = true; await gate; }
      return route.fulfill({ json: { items: [{ requestId: `${account}-call`, model: `${account}-model`, createdAt: '2025-01-01T00:00:00Z', status: 'interrupted', inputTokens: null, outputTokens: 0, multiplier: null, creditsDeducted: '0', ledgerEntryId: null }], nextCursor: account === 'alice' && !url.searchParams.has('cursor') ? 'next' : null } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/usage'); await page.getByRole('button', { name: 'Load more calls' }).click(); await expect.poll(() => requested).toBe(true);
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await expect(page.getByText('bob-model').filter({ visible: true })).toBeVisible();
  release(); await expect(page.getByText('alice-model')).toHaveCount(0);
});

test('duplicate submissions and out-of-order responses do not show duplicate or stale payment state', async ({ page }) => {
  let releaseCreate!: () => void; const createGate = new Promise<void>(resolve => { releaseCreate = resolve; });
  let releaseRefresh!: () => void; const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
  let creates = 0; let refreshes = 0; const expiry = '2099-01-01T00:00:00Z';
  const order = (status: string) => ({ id: 'synthetic-order', status, amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic-qr' });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'alice', email: 'alice@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'synthetic-quote', amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') { creates++; await createGate; return route.fulfill({ json: order('pending') }); }
    if (path === '/api/payments/orders/synthetic-order') { refreshes++; if (refreshes === 1) { await refreshGate; return route.fulfill({ json: order('pending') }); } return route.fulfill({ json: order('paid') }); }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await page.getByRole('button', { name: '10,000 IDR' }).click(); await page.getByRole('button', { name: 'Get quote' }).click();
  const create = page.getByRole('button', { name: 'Create payment' });
  await create.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => creates).toBe(1); releaseCreate();
  await expect(page.getByText('Payment synthetic-order: pending', { exact: false })).toHaveCount(1);
  await expect(page.locator('svg[role="img"]')).toHaveCount(1); expect(creates).toBe(1);
  await page.getByRole('button', { name: 'Refresh payment' }).click(); await expect.poll(() => refreshes).toBe(1);
  await page.getByRole('button', { name: 'Refresh payment' }).click();
  await expect(page.getByText('Payment synthetic-order: paid', { exact: false })).toHaveCount(1);
  const lateResponse = page.waitForResponse(response => response.url().endsWith('/api/payments/orders/synthetic-order') && response.request().method() === 'GET');
  releaseRefresh(); await (await lateResponse).finished(); await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('Payment synthetic-order: pending', { exact: false })).toHaveCount(0);
  await expect(page.getByText('Payment synthetic-order: paid', { exact: false })).toHaveCount(1); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
});

test('an order response from the previous account cannot affect the new account', async ({ page }) => {
  let user = 'alice'; let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let creates = 0; const balanceRequests: string[] = []; const expiry = '2099-01-01T00:00:00Z';
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname; const account = user;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: account, email: `${account}@example.test` } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') { balanceRequests.push(account); return route.fulfill({ json: { availableCredits: account === 'alice' ? '111' : '222' } }); }
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'alice-quote', amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') { creates++; await gate; return route.fulfill({ json: { id: 'alice-order', status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'alice-synthetic-qr' } }); }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/'); await page.getByRole('button', { name: '10,000 IDR' }).click(); await page.getByRole('button', { name: 'Get quote' }).click(); await page.getByRole('button', { name: 'Create payment' }).click();
  await expect.poll(() => creates).toBe(1); user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('bob@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click(); await expect(page.getByText('Available credits: 222')).toBeVisible();
  const bobBalanceRequests = balanceRequests.filter(account => account === 'bob').length;
  const lateResponse = page.waitForResponse(response => response.url().endsWith('/api/payments/orders') && response.request().method() === 'POST');
  release(); await (await lateResponse).finished(); await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('Payment alice-order:', { exact: false })).toHaveCount(0); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
  await expect(page.getByText('Available credits: 222')).toBeVisible();
  await expect.poll(() => balanceRequests.filter(account => account === 'bob').length).toBe(bobBalanceRequests);
});

test('usage formats large credits and fits long IDs on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const id = 'request-' + 'a'.repeat(150);
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/history/calls') return route.fulfill({ json: { items: [{ requestId: id, createdAt: '2025-01-01T00:00:00Z', model: 'model', status: 'completed', inputTokens: null, outputTokens: 0, multiplier: null, creditsDeducted: '12345678901234567890.5', ledgerEntryId: null }], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/usage');
  const row = page.getByTestId(`call-${id}`).filter({ visible: true });
  await expect(row.locator('[data-cell=input]')).toHaveText('Unavailable');
  await expect(row.locator('[data-cell=output]')).toHaveText('0');
  await expect(row.locator('[data-cell=debit]')).toHaveText('12,345,678,901,234,567,890.5');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('desktop usage shows and copies the full request ID with grouped tokens', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = 'request-abcdefghijklmnopqrstuvwxyz0123456789';
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/history/calls') return route.fulfill({ json: { items: [{ requestId: id, createdAt: '2025-01-01T00:00:00Z', model: 'model', status: 'completed', inputTokens: 1200, outputTokens: 0, multiplier: null, creditsDeducted: '0', ledgerEntryId: null }], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/usage');
  const row = page.getByTestId(`call-${id}`).filter({ visible: true });
  await expect(row.locator('[data-cell=input]')).toHaveText('1,200');
  await expect(row.locator('[data-cell=output]')).toHaveText('0');
  const code = row.locator('[data-cell=request] code');
  await expect(code).toHaveText(id);
  expect((await code.boundingBox())!.width).toBeGreaterThan(20);
  await row.getByRole('button', { name: 'Copy request ID' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(id);
});
