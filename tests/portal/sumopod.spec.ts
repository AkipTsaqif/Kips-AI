import { test, expect } from './fixture.js';

test('SumoPod quote shows the payment fee and rejects an insecure link', async ({ page }) => {
  let body: unknown;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'customer', email: 'customer@example.test' } } });
    if (path === '/api/payments/options') return route.fulfill({ json: { provider: 'sumopod', presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 100000, tokensRates: { regular: { idrPerMillionTokens: 10000 } } } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'quote-1', amountIdr: 10000, surchargeIdr: 500, credits: '1000000', expiresAt: '2099-01-01T00:00:00Z' } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') { body = route.request().postDataJSON(); return route.fulfill({ json: { id: 'order-1', provider: 'sumopod', status: 'pending', paymentUrl: 'http://insecure.test', amountIdr: 10500, credits: '1000000', expiresAt: '2099-01-01T00:00:00Z' } }); }
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0' } } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/top-up');
  await page.getByRole('button', { name: 'Rp 10,000', exact: true }).click();
  await expect(page.getByText('Payment fee Rp 500')).toBeVisible();
  await expect(page.getByText('Total Rp 10,500')).toBeVisible();
  await page.getByRole('button', { name: 'Pay Rp 10,500' }).click();
  await expect(page.getByText('Invalid payment link: HTTPS is required.')).toBeVisible();
  await expect(page.getByText('Total Rp 10,500')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay Rp 10,500' })).toBeEnabled();
  expect(body).toEqual({ quoteId: 'quote-1' });
});

const order = { id: 'order-1', reference: 'REF-1', provider: 'sumopod', status: 'pending', tier: 'regular', paymentUrl: 'https://pay.example.test/pay', amountIdr: 10500, surchargeIdr: 500, credits: '1000000', createdAt: '2025-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z' };

async function mockSumopod(page: import('@playwright/test').Page, status: () => string = () => 'pending') {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'customer', email: 'customer@example.test', role: 'owner' } } });
    if (path === '/api/payments/options') return route.fulfill({ json: { provider: 'sumopod', presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 100000, tokensRates: { regular: { idrPerMillionTokens: 10000 } } } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'quote-1', amountIdr: 10000, surchargeIdr: 500, credits: '1000000', expiresAt: '2099-01-01T00:00:00Z' } });
    if (path === '/api/payments/orders' && route.request().method() === 'POST') return route.fulfill({ json: order });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [order], nextCursor: null } });
    if (path === '/api/payments/orders/order-1') return route.fulfill({ json: { ...order, status: status() } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0' } } });
    if (path === '/api/owner/payments/provider-orders') return route.fulfill({ json: { orders: [{ ...order, id: url.searchParams.has('cursor') ? 'order-2' : 'order-1', providerFeeIdr: 700, providerNetIdr: 9800, feeShortfall: true }], nextCursor: url.searchParams.has('cursor') ? null : 'next' } });
    return route.fulfill({ status: 404 });
  });
}

test('SumoPod checkout redirects in the same tab and history continues payment', async ({ page }) => {
  await mockSumopod(page);
  let posted: unknown;
  await page.route('**/api/payments/orders', async (route, request) => {
    if (request.method() === 'POST') { posted = request.postDataJSON(); return route.fulfill({ json: order }); }
    return route.fallback();
  });
  await page.route('https://pay.example.test/**', route => route.fulfill({ contentType: 'text/html', body: 'payment page' }));
  await page.goto('/top-up');
  await expect(page.getByRole('link', { name: 'Continue payment' })).toHaveAttribute('href', order.paymentUrl);
  await page.getByRole('button', { name: 'Rp 10,000', exact: true }).click();
  await expect(page.getByText('Amount Rp 10,000')).toBeVisible();
  await expect(page.getByText('Payment fee Rp 500')).toBeVisible();
  await expect(page.getByText('Total Rp 10,500')).toBeVisible();
  await page.getByRole('button', { name: 'Pay Rp 10,500' }).click();
  await expect(page).toHaveURL(order.paymentUrl);
  expect(posted).toEqual({ quoteId: 'quote-1' });
});

for (const status of ['paid', 'failed', 'expired'] as const) {
  test(`SumoPod return polls until ${status}`, async ({ page }) => {
    let current = 'pending';
    await page.clock.install();
    await mockSumopod(page, () => current);
    await page.goto('/top-up?order=order-1');
    await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
    current = status;
    await page.clock.fastForward(3000);
    await expect(page.getByText(status === 'paid' ? 'Payment received. Your Regular tokens are available.' : status === 'failed' ? 'Payment failed.' : 'Payment link expired.')).toBeVisible();
    if (status !== 'paid') await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
}

test('SumoPod return stops polling after two minutes', async ({ page }) => {
  await page.clock.install();
  await mockSumopod(page);
  let requests = 0;
  await page.route('**/api/payments/orders/order-1', async route => { requests++; await route.fallback(); });
  await page.goto('/top-up?order=order-1');
  await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
  await page.clock.fastForward(120000);
  await expect(page.getByText('We are still waiting for SumoPod. This page updates when you come back.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh payment' })).toBeVisible();
  const stoppedAt = requests;
  await page.clock.fastForward(15000);
  expect(requests).toBe(stoppedAt);
});

test('owner sees SumoPod fee shortfall and more orders', async ({ page }) => {
  await mockSumopod(page);
  await page.goto('/owner/payments');
  await expect(page.getByRole('heading', { name: 'SumoPod payments' })).toBeVisible();
  await expect(page.getByText('Fee shortfall').filter({ visible: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Load more payments' }).click();
  await expect(page.getByText('Fee shortfall').filter({ visible: true })).toHaveCount(2);
  await expect(page.getByRole('heading', { name: 'Payment QR code' })).toHaveCount(0);
});


test('return lookup can be retried', async ({ page }) => {
  await mockSumopod(page);
  let calls = 0;
  await page.route('**/api/payments/orders/order-1', async route => {
    if (++calls === 1) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fallback();
  });
  await page.goto('/top-up?order=order-1');
  await page.getByRole('button', { name: 'Retry payment lookup' }).click();
  await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
});

test('accepted paid poll refreshes balance and history', async ({ page }) => {
  await page.clock.install();
  await mockSumopod(page);
  let paid = false;
  await page.route('**/api/payments/orders/order-1', route => route.fulfill({ json: { ...order, status: paid ? 'paid' : 'pending' } }));
  await page.route(/\/api\/payments\/orders(?:\?.*)?$/, route => route.fulfill({ json: { items: [{ ...order, status: paid ? 'paid' : 'pending' }], nextCursor: null } }));
  await page.route('**/api/balance', route => route.fulfill({ json: { balances: { regular: paid ? '1000000' : '0' } } }));
  await page.goto('/top-up?order=order-1');
  await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
  paid = true;
  await page.clock.fastForward(3000);
  await expect(page.getByText('Payment received. Your Regular tokens are available.')).toBeVisible();
  await expect(page.getByTestId('payment-order-1').filter({ visible: true })).toContainText('paid');
  await expect(page.getByTestId('balance-regular')).toContainText('1,000,000');
});

test('older poll cannot overwrite a refresh', async ({ page }) => {
  await page.clock.install();
  await mockSumopod(page);
  let calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/payments/orders/order-1', async route => {
    calls++;
    if (calls === 2) { await held; return route.fulfill({ json: order }); }
    return route.fulfill({ json: { ...order, status: calls > 2 ? 'paid' : 'pending' } });
  });
  await page.goto('/top-up?order=order-1');
  await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
  await page.clock.fastForward(3000);
  await expect.poll(() => calls).toBe(2);
  await page.getByRole('button', { name: 'Refresh payment' }).click();
  await expect(page.getByText('Payment received. Your Regular tokens are available.')).toBeVisible();
  release();
  await expect(page.getByText('Payment received. Your Regular tokens are available.')).toBeVisible();
});

test('delayed creation is single flight', async ({ page }) => {
  await mockSumopod(page);
  let calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/payments/orders', async (route, request) => {
    if (request.method() !== 'POST') return route.fallback();
    calls++; await held;
    return route.fulfill({ json: { ...order, paymentUrl: 'http://insecure.test' } });
  });
  await page.goto('/top-up');
  await page.getByRole('button', { name: 'Rp 10,000', exact: true }).click();
  const button = page.getByRole('button', { name: 'Pay Rp 10,500' });
  await expect(button).toBeEnabled();
  await button.evaluate((element: HTMLElement) => { element.click(); element.click(); });
  await expect.poll(() => calls).toBe(1);
  release();
  await expect(page.getByText('Invalid payment link: HTTPS is required.')).toBeVisible();
  expect(calls).toBe(1);
});


test('late poll cannot replace a different opened order', async ({ page }) => {
  await page.clock.install();
  await mockSumopod(page);
  let calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/payments/orders/order-1', async route => {
    if (++calls === 2) { await held; return route.fulfill({ json: { ...order, status: 'paid' } }); }
    return route.fulfill({ json: order });
  });
  await page.route('**/api/payments/orders/order-2', route => route.fulfill({ json: { ...order, id: 'order-2', status: 'failed' } }));
  await page.route(/\/api\/payments\/orders(?:\?.*)?$/, route => route.fulfill({ json: { items: [{ ...order, id: 'order-2', status: 'failed' }], nextCursor: null } }));
  await page.goto('/top-up?order=order-1');
  await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
  await page.clock.fastForward(3000);
  await expect.poll(() => calls).toBe(2);
  await page.getByRole('button', { name: 'Open payment' }).filter({ visible: true }).click();
  await expect(page.getByText('Payment failed.')).toBeVisible();
  release();
  await expect(page.getByText('Payment failed.')).toBeVisible();
});


test('late poll is discarded after session changes', async ({ page }) => {
  await page.clock.install();
  await mockSumopod(page);
  let account = 'a', calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/get-session', route => route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: account, email: `${account}@example.test` } } }));
  await page.route('**/api/payments/orders/order-1', async route => {
    if (++calls === 2) { await held; return route.fulfill({ json: { ...order, status: 'paid' } }).catch(() => {}); }
    return route.fulfill({ json: order });
  });
  await page.goto('/top-up?order=order-1');
  await expect(page.getByText('Waiting for payment confirmation…')).toBeVisible();
  await page.clock.fastForward(3000);
  await expect.poll(() => calls).toBe(2);
  account = 'b';
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.clock.fastForward(1100);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => calls).toBeGreaterThan(2);
  release();
  await expect(page.getByText('Payment received. Your Regular tokens are available.')).toHaveCount(0);
});
