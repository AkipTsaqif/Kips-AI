import { test, expect } from './fixture.js';

test('owner manually verifies a ShopeePay claim without prefilled merchant fields', async ({ page }) => {
  let approvedBody: unknown;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/claims' && request.method() === 'GET') return route.fulfill({ json: { items: [{ orderId: 'order-1', userId: 'customer-1', amountIdr: 10000, credits: '5', claimedAt: '2025-01-01T00:00:00Z', payerReference: 'payer-receipt-1' }], nextCursor: null } });
    if (path === '/api/owner/payments/claims/order-1/approve') {
      approvedBody = request.postDataJSON();
      return route.fulfill({ json: { id: 'order-1', status: 'paid', amountIdr: 10000, credits: '5', createdAt: '2025-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', qrisPayload: null, manualReview: true } });
    }
    if (path === '/api/auth/sign-out') return route.fulfill({ json: {} });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByRole('heading', { name: 'Manual ShopeePay claims' })).toBeVisible();
  const row = page.getByTestId('claim-order-1');
  await expect(row).toContainText('payer-receipt-1');
  await expect(row.getByLabel('Merchant transaction reference for order-1')).toHaveValue('');
  await expect(row.getByLabel('Verified merchant amount for order-1')).toHaveValue('');
  await expect(row).toContainText('not evidence of settlement');
  await row.getByLabel('Merchant transaction reference for order-1').fill('merchant-record-1');
  await row.getByLabel('Verified merchant amount for order-1').fill('10000');
  await row.getByRole('button', { name: 'Approve verified payment' }).click();
  await expect.poll(() => approvedBody).toEqual({ transactionRef: 'merchant-record-1', amountIdr: 10000 });
  await expect(page.getByTestId('claim-order-1')).toHaveCount(0);
});

test('owner claims do not remain visible after stale session revalidation', async ({ page }) => {
  let signedIn = true;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: signedIn ? { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } : null });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [{ orderId: 'private-order', userId: 'private-customer', amountIdr: 10000, credits: '5', claimedAt: '2025-01-01T00:00:00Z', payerReference: 'private-receipt' }], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByText('private-receipt')).toBeVisible();
  signedIn = false;
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('private-receipt')).toHaveCount(0);
});

test('mobile claim details and warning stack without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [{ orderId: 'order-1', userId: 'customer-1', amountIdr: 10000, credits: '5', claimedAt: '2025-01-01T00:00:00Z', payerReference: 'payer-receipt-1' }], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  const claim = page.getByTestId('claim-order-1');
  await expect(claim).toContainText('payer-receipt-1');
  const details = await claim.getByTestId('claim-details').boundingBox();
  const form = await claim.locator('form').boundingBox();
  expect(details).not.toBeNull(); expect(form).not.toBeNull();
  expect(form!.y).toBeGreaterThanOrEqual(details!.y + details!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
