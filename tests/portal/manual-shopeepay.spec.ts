import { test, expect } from './fixture.js';

test('customer submits a ShopeePay receipt reference and stays pending until owner approval', async ({ page }) => {
  let status: 'pending' | 'claimed' | 'paid' = 'pending';
  let claimBody: unknown;
  const order = () => ({ id: 'manual-1', status, amountIdr: 10000, credits: '5', createdAt: '2025-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', qrisPayload: status === 'pending' ? 'synthetic:qr' : null, manualReview: true });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'customer', email: 'customer@example.test' } } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [10000], minAmountIdr: 10000, maxAmountIdr: 10000 } });
    if (path === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'quote-1', amountIdr: 10000, credits: '5', expiresAt: '2099-01-01T00:00:00Z' } });
    if (path === '/api/payments/orders' && request.method() === 'POST') return route.fulfill({ json: order() });
    if (path === '/api/payments/orders/manual-1/claim') { claimBody = request.postDataJSON(); status = 'claimed'; return route.fulfill({ json: order() }); }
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
  await page.getByLabel('ShopeePay receipt transaction reference').fill('payer-receipt-1');
  await page.getByRole('button', { name: 'Submit receipt reference' }).click();
  await expect.poll(() => claimBody).toEqual({ payerReference: 'payer-receipt-1' });
  await expect(page.getByText('Receipt reference submitted. We will add the credits after we confirm the payment. This order remains pending until then.')).toBeVisible();
  await expect(page.getByText('Available credits: 0')).toBeVisible();
});
