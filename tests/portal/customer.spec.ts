import { test, expect } from './fixture.js';

test('mobile portal shows unknown usage and only shows a valid pending QR', async ({ page }) => {
  let status = 'pending'; let payload: string | null = 'synthetic-qris'; let expiry = '2099-01-01T00:00:00Z';
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data: unknown;
    switch (url.pathname) {
      case '/api/auth/get-session': data = { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'alice', email: 'alice@example.test' } }; break;
      case '/api/keys': data = []; break;
      case '/api/balance': data = { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' }; break;
      case '/api/payments/options': data = { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 100000 }; break;
      case '/api/payments/quote': data = { quoteId: 'q', amountIdr: 10000, credits: '5', expiresAt: expiry }; break;
      case '/api/payments/orders': data = route.request().method() === 'POST' ? { id: 'o', status, amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: payload } : { items: [], nextCursor: null }; break;
      case '/api/payments/orders/o': data = { id: 'o', status, amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: payload }; break;
      case '/api/history/calls': data = { items: [{ requestId: 'r', createdAt: expiry, model: 'model-a', tier: 'premium', status: 'completed', inputTokens: null, outputTokens: 0, multiplier: null, creditsDeducted: '0', ledgerEntryId: null }], nextCursor: null }; break;
      default: return route.fulfill({ status: 404 });
    }
    await route.fulfill({ json: data });
  });
  await page.goto('/');
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('alice@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click();
  await page.goto('/usage');
  const usage = page.getByTestId('call-r').filter({ visible: true });
  await expect(usage.locator('[data-cell=tier]')).toHaveText('Premium');
  await expect(usage.locator('[data-cell=input]')).toHaveText('Unavailable');
  await expect(usage.locator('[data-cell=output]')).toHaveText('0');
  await page.goto('/top-up');
  await page.getByRole('button', { name: 'Rp 10,000' }).click();

  await page.getByRole('button', { name: 'Pay Rp 10,000' }).click();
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
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: user === 'alice' ? '123' : '456', premium: '0', unrestricted: '0' }, availableCredits: user === 'alice' ? '123' : '456' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/payments/orders' || path === '/api/history/calls') return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/keys'); await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.getByText('secret-a')).toBeVisible();
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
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
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: user === 'alice' ? '123' : '456', premium: '0', unrestricted: '0' }, availableCredits: user === 'alice' ? '123' : '456' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/');
  await expect(page.getByText('Regular tokens: 123')).toBeVisible();
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Regular tokens: 456')).toBeVisible();
  await expect(page.getByText('Regular tokens: 123')).toHaveCount(0);
});

test('reset token takes precedence over a signed-in session', async ({ page }) => {
  let resets = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/auth/reset-password') { resets++; return route.fulfill({ json: {} }); }
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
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
    if (path === '/api/account') return route.fulfill({ json: { id: 'a', email: 'a@example.test', isOwner: true, models: [{ id: 'fixture-enabled', tier: 'regular' }] } });
    if (path === '/api/keys' || path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/topup-rate') return route.fulfill({ json: { tiers: { regular: { current: null, history: [] }, premium: { current: null, history: [] }, unrestricted: { current: null, history: [] } }, current: null, history: [], defaultIdrPerMillionTokens: null } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [order], nextCursor: null } });
    if (path === '/api/payments/orders/pending-1') return route.fulfill({ json: order });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Open payment' }).click();
  await expect(page.getByText('Payment pending-1:', { exact: false })).toBeAttached();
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
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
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
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Load more payments' }).click(); await expect.poll(() => seen.length).toBe(2); expect(seen).toEqual([cursor, cursor]);
  await page.goto('/usage');
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('bob-first').filter({ visible: true }).first()).toBeVisible(); await expect(page.getByText('alice-first')).toHaveCount(0); await expect(page.getByRole('button', { name: /Load more/ })).toHaveCount(0);
});

test('quote and payment expire as the browser clock advances', async ({ page }) => {
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  const expiry = '2025-01-01T00:00:05Z';
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'q', amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') return route.fulfill({ json: { id: 'o', status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic' } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Rp 10,000' }).click();
  await page.getByRole('button', { name: 'Pay Rp 10,000' }).click(); await expect(page.locator('svg[role="img"]')).toBeVisible();
  await page.clock.fastForward(6000); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
});

test('late quote and order responses cannot override newer input or selection', async ({ page }) => {
  let releaseQuote!: () => void; const quoteGate = new Promise<void>(resolve => { releaseQuote = resolve; });
  let releaseOrder!: () => void; const orderGate = new Promise<void>(resolve => { releaseOrder = resolve; });
  let quoteRequests = 0; let orderRequests = 0; let createdQuote = ''; const expiry = '2099-01-01T00:00:00Z';
  const order = (id: string) => ({ id, status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic' });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000, 20000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 20000 } });
    if (path === '/api/payments/quote') { const amountIdr = route.request().postDataJSON().amountIdr; quoteRequests++; if (amountIdr === 10000) await quoteGate; return route.fulfill({ json: { quoteId: `q${amountIdr}`, amountIdr, credits: amountIdr === 10000 ? '5' : '10', expiresAt: expiry } }); }
    if (path === '/api/payments/orders') { if (route.request().method() === 'POST') { orderRequests++; createdQuote = route.request().postDataJSON().quoteId; await orderGate; return route.fulfill({ json: order('old') }); } return route.fulfill({ json: { items: [order('new')], nextCursor: null } }); }
    if (path === '/api/payments/orders/new') return route.fulfill({ json: order('new') });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Rp 10,000' }).click();
  await expect.poll(() => quoteRequests).toBe(1);
  await page.getByLabel('Amount (IDR)').fill('20000');
  await expect(page.getByRole('button', { name: 'Pay Rp 20,000' })).toBeDisabled();
  await expect(page.getByText('You get 10 Regular tokens')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay Rp 20,000' })).toBeEnabled();
  const lateQuote = page.waitForResponse(response => response.url().endsWith('/api/payments/quote') && response.request().postDataJSON().amountIdr === 10000);
  releaseQuote(); await (await lateQuote).finished(); await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('You get 10 Regular tokens')).toBeVisible();
  await page.getByRole('button', { name: 'Pay Rp 20,000' }).click(); await expect.poll(() => orderRequests).toBe(1);
  expect(createdQuote).toBe('q20000');
  await page.getByRole('button', { name: 'Open payment' }).click(); await expect(page.getByText('Payment new:', { exact: false })).toBeAttached();
  const lateOrder = page.waitForResponse(response => response.url().endsWith('/api/payments/orders') && response.request().method() === 'POST');
  releaseOrder(); await (await lateOrder).finished(); await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('Payment old:', { exact: false })).toHaveCount(0);
});

test('late history pages from a previous session do not appear in the new session', async ({ page }) => {
  let user = 'alice'; let release!: () => void; let requested = false; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()); const path = url.pathname; const account = user;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: account, email: `${account}@example.test` } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    if (path === '/api/history/calls') {
      if (url.searchParams.has('cursor')) { requested = true; await gate; }
      return route.fulfill({ json: { items: [{ requestId: `${account}-call`, model: `${account}-model`, createdAt: '2025-01-01T00:00:00Z', status: 'interrupted', inputTokens: null, outputTokens: 0, multiplier: null, creditsDeducted: '0', ledgerEntryId: null }], nextCursor: account === 'alice' && !url.searchParams.has('cursor') ? 'next' : null } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/usage'); await page.getByRole('button', { name: 'Load more calls' }).click(); await expect.poll(() => requested).toBe(true);
  user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await expect(page.getByText('bob-model').filter({ visible: true })).toBeVisible();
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
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'synthetic-quote', amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') { creates++; await createGate; return route.fulfill({ json: order('pending') }); }
    if (path === '/api/payments/orders/synthetic-order') { refreshes++; if (refreshes === 1) { await refreshGate; return route.fulfill({ json: order('pending') }); } return route.fulfill({ json: order('paid') }); }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Rp 10,000' }).click();
  const create = page.getByRole('button', { name: 'Pay Rp 10,000' });
  await expect(create).toBeEnabled();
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
    if (path === '/api/balance') { balanceRequests.push(account); return route.fulfill({ json: { balances: { regular: account === 'alice' ? '111' : '222', premium: '0', unrestricted: '0' }, availableCredits: account === 'alice' ? '111' : '222' } }); }
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'alice-quote', amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') { creates++; await gate; return route.fulfill({ json: { id: 'alice-order', status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'alice-synthetic-qr' } }); }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Rp 10,000' }).click();  await page.getByRole('button', { name: 'Pay Rp 10,000' }).click();
  await expect.poll(() => creates).toBe(1); user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.mobile-menu-button').click(); await expect(page.locator('.app-sidebar').getByText('bob@example.test', { exact: true })).toBeVisible(); await page.locator('.mobile-menu-button').click(); await expect(page.getByText('Regular tokens: 222')).toBeVisible();
  const bobBalanceRequests = balanceRequests.filter(account => account === 'bob').length;
  const lateResponse = page.waitForResponse(response => response.url().endsWith('/api/payments/orders') && response.request().method() === 'POST');
  release(); await (await lateResponse).finished(); await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('Payment alice-order:', { exact: false })).toHaveCount(0); await expect(page.locator('svg[role="img"]')).toHaveCount(0);
  await expect(page.getByText('Regular tokens: 222')).toBeVisible();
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

test('top-up validates amounts, re-quotes expired quotes, and keeps the QR white on mobile dark mode', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
  let quotes = 0; let creates = 0; let releaseRenewal!: () => void; const renewalGate = new Promise<void>(resolve => { releaseRenewal = resolve; });
  const expiry = '2025-01-01T01:00:00Z';
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 20000 } });
    if (path === '/api/payments/quote') { quotes++; if (quotes === 3) await renewalGate; return route.fulfill({ json: { quoteId: `q${quotes}`, amountIdr: 10000, credits: '5', expiresAt: quotes < 3 ? '2025-01-01T00:00:05Z' : expiry } }); }
    if (path === '/api/payments/orders' && route.request().method() === 'POST') {
      creates++; expect(route.request().postDataJSON().quoteId).toBe('q3');
      return route.fulfill({ json: { id: 'order', status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic', manualReview: true } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.addInitScript(() => localStorage.setItem('kips-ai-theme', 'dark'));
  await page.goto('/top-up');
  const preset = page.getByRole('button', { name: 'Rp 10,000', exact: true });
  await preset.click();
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('You get 5 Regular tokens')).toBeVisible();
  await page.getByLabel('Amount (IDR)').fill('1');
  await expect(preset).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Enter an amount between Rp 10,000 and Rp 20,000.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose an amount' })).toBeDisabled();
  await page.getByLabel('Amount (IDR)').fill('010000');
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  await preset.click();
  await expect.poll(() => quotes).toBe(2);
  // The second selection has a valid quote; advance beyond it and demand a fresh quote.
  await page.clock.fastForward(6000);
  const pay = page.getByRole('button', { name: 'Pay Rp 10,000' });
  await pay.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => quotes).toBe(3); await expect(pay).toBeDisabled();
  expect(creates).toBe(0); releaseRenewal();
  const qr = page.locator('svg[role=img]');
  await expect(qr).toBeVisible(); expect(creates).toBe(1);
  await expect(qr.locator('..')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('same amount after paid creates another order with a fresh quote', async ({ page }) => {
  let quotes = 0; const created: string[] = []; const expiry = '2099-01-01T00:00:00Z';
  const order = (id: string, status = 'pending') => ({ id, status, amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic' });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: expiry }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: `q${++quotes}`, amountIdr: 10000, credits: '5', expiresAt: expiry } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') { created.push(route.request().postDataJSON().quoteId); return route.fulfill({ json: order(`o${created.length}`) }); }
    if (path === '/api/payments/orders/o1') return route.fulfill({ json: order('o1', 'paid') });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up'); await page.getByRole('button', { name: 'Rp 10,000' }).click();
  const pay = page.getByRole('button', { name: 'Pay Rp 10,000' }); await pay.click();
  await expect(page.getByText('Payment o1: pending')).toBeAttached();
  await page.getByRole('button', { name: 'Refresh payment' }).click(); await expect(page.getByText('Payment o1: paid')).toBeAttached();
  await pay.click(); await expect(page.getByText('Payment o2: pending')).toBeAttached();
  expect(created).toEqual(['q1', 'q2']); expect(quotes).toBe(2);
});

test('claim is single-flight and opening another order beats a late refresh', async ({ page }) => {
  const expiry = '2099-01-01T00:00:00Z'; let claims = 0; let refreshes = 0;
  let releaseClaim!: () => void; const claimGate = new Promise<void>(resolve => { releaseClaim = resolve; });
  let releaseRefresh!: () => void; const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
  const order = (id: string) => ({ id, status: 'pending', amountIdr: 10000, credits: '5', createdAt: expiry, expiresAt: expiry, qrisPayload: 'synthetic', manualReview: true });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: expiry }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10000 } });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [order('one'), order('two')], nextCursor: null } });
    if (path === '/api/payments/orders/one/claim') { claims++; await claimGate; return route.fulfill({ json: {} }); }
    if (path === '/api/payments/orders/one') { refreshes++; if (refreshes === 2) await refreshGate; return route.fulfill({ json: order('one') }); }
    if (path === '/api/payments/orders/two') return route.fulfill({ json: order('two') });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/top-up');
  await page.getByTestId('payment-one').filter({ visible: true }).getByRole('button', { name: 'Open payment' }).click();
  await page.getByRole('button', { name: "I've paid" }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => claims).toBe(1);
  await page.getByRole('button', { name: 'Refresh payment' }).click(); await expect.poll(() => refreshes).toBe(2);
  await page.getByTestId('payment-two').filter({ visible: true }).getByRole('button', { name: 'Open payment' }).click();
  await expect(page.getByText('Payment two: pending')).toBeAttached();
  const late = page.waitForResponse(response => response.url().endsWith('/api/payments/orders/one') && response.request().method() === 'GET');
  releaseRefresh(); await (await late).finished(); releaseClaim();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('Payment two: pending')).toBeAttached(); expect(claims).toBe(1);
});

test('top-up displays the token rate and quote', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'alice', email: 'alice@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [15000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 15000, maxAmountIdr: 100000, tokensRate: { idrPerMillionTokens: 15000 } } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'q', amountIdr: 15000, credits: '1000000', expiresAt: '2099-01-01T00:00:00Z' } });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/top-up');
  await expect(page.getByText('Rp 15,000 per 1M tokens')).toBeVisible();
  await page.getByRole('button', { name: 'Rp 15,000' }).click();
  await expect(page.getByText('You get 1,000,000 Regular tokens')).toBeVisible();
});

test('late quote from a previous tier cannot replace the selected tier quote', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let regularRequested = false;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'a', email: 'a@example.test' } } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' } } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') {
      const { tier } = route.request().postDataJSON();
      if (tier === 'regular') { regularRequested = true; await gate; }
      return route.fulfill({ json: { quoteId: tier, amountIdr: 10000, credits: tier === 'regular' ? '5' : '10', expiresAt: '2099-01-01T00:00:00Z' } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/top-up');
  await page.getByRole('button', { name: 'Rp 10,000' }).click();
  await expect.poll(() => regularRequested).toBe(true);
  await page.getByRole('button', { name: 'Premium', exact: true }).click();
  await expect(page.getByText('You get 10 Premium tokens')).toBeVisible();
  const late = page.waitForResponse(response => response.url().endsWith('/api/payments/quote') && response.request().postDataJSON().tier === 'regular');
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByText('You get 10 Premium tokens')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay Rp 10,000' })).toBeEnabled();
});
