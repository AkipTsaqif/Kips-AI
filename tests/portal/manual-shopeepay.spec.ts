import { test, expect } from './fixture.js';

test("customer pays the unique amount, taps I've paid, and stays pending until owner approval", async ({ page }) => {
  let status: 'pending' | 'claimed' | 'paid' = 'pending';
  let claimBody: unknown;
  const order = () => ({ id: 'manual-1', reference: 'KP-MANUAL01', status, amountIdr: 10137, uniqueCodeIdr: 137, baseAmountIdr: 10000, credits: '5', createdAt: '2025-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', qrisPayload: status === 'pending' ? 'synthetic:qr' : null, manualReview: true });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'customer', email: 'customer@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/contact') return route.fulfill({ json: { whatsappNumber: '6281234567890' } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'quote-1', amountIdr: 10000, credits: '5', expiresAt: '2099-01-01T00:00:00Z' } });
    if (path === '/api/payments/orders' && request.method() === 'POST') return route.fulfill({ json: order() });
    if (path === '/api/payments/orders/manual-1/claim') { claimBody = request.postDataJSON(); status = 'claimed'; return route.fulfill({ status: 201, json: { claimId: 'c1', orderId: 'manual-1' } }); }
    if (path === '/api/payments/orders/manual-1') return route.fulfill({ json: order() });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/history/calls') return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/top-up');
  await page.getByRole('button', { name: 'Rp 10,000' }).click();
  await page.getByRole('button', { name: 'Pay Rp 10,000' }).click();
  await expect(page.getByRole('heading', { name: 'Pay with ShopeePay' })).toBeVisible();
  await expect(page.locator('svg[role="img"]')).toHaveCount(1);
  await expect(page.getByTestId('payable-amount')).toHaveText('Rp 10,137');
  await expect(page.getByText('Rp 10,000 + Rp 137 unique code')).toBeVisible();
  await expect(page.getByText('KP-MANUAL01')).toBeVisible();
  await expect(page.getByLabel(/receipt/i)).toHaveCount(0);
  await page.getByRole('button', { name: "I've paid" }).click();
  await expect.poll(() => claimBody).toEqual({});
  await expect(page.getByText(/^Thanks! We will add the tokens after we see your payment/)).toBeVisible();
  await expect(page.getByText('Regular tokens: 0')).toBeVisible();
  const whatsapp = page.getByRole('link', { name: 'Confirm via WhatsApp' });
  const href = await whatsapp.getAttribute('href');
  expect(href).toMatch(/^https:\/\/wa\.me\/6281234567890\?text=/);
  const text = new URL(href!).searchParams.get('text');
  expect(text).toContain('Rp 10,137');
  expect(text).toContain('KP-MANUAL01');
});

test('without an owner WhatsApp number there is no WhatsApp button', async ({ page }) => {
  const order = { id: 'manual-2', reference: 'KP-MANUAL02', status: 'claimed', amountIdr: 10042, uniqueCodeIdr: 42, baseAmountIdr: 10000, credits: '5', createdAt: '2025-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', qrisPayload: null, manualReview: true };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'customer', email: 'customer@example.test' } } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10000 } });
    if (path === '/api/payments/contact') return route.fulfill({ json: { whatsappNumber: null } });
    if (path === '/api/payments/orders') return route.fulfill({ json: { items: [order], nextCursor: null } });
    if (path === '/api/payments/orders/manual-2') return route.fulfill({ json: order });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/top-up');
  await page.getByTestId('payment-manual-2').filter({ visible: true }).getByRole('button', { name: 'Open payment' }).click();
  await expect(page.getByText(/^Thanks! We will add the tokens/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Confirm via WhatsApp' })).toHaveCount(0);
});
