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
  expect(body).toEqual({ quoteId: 'quote-1' });
});
