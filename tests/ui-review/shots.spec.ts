import { test } from '../portal/fixture.js';

const session = { user: { id: 'a', email: 'demo@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const out = process.env.UI_REVIEW_OUT ?? 'docs/restructure/baseline';
const now = Date.now();
const iso = (m: number) => new Date(now + m * 60000).toISOString();
const orders = [
  { id: 'ord_01JABCDEF123456', tier: 'premium', status: 'claimed', amountIdr: 50000, credits: '50000', createdAt: iso(-30), expiresAt: iso(30), manualReview: true },
  { id: 'ord_01JABCDEF999999', status: 'paid', amountIdr: 100000, credits: '100000', createdAt: iso(-3000), expiresAt: iso(-2900), manualReview: true },
  { id: 'ord_01JABCDEF777777', status: 'expired', amountIdr: 25000, credits: '25000', createdAt: iso(-9000), expiresAt: iso(-8900), manualReview: true },
];
const pending = { id: 'ord_01JNEW', reference: 'KP-01JNEW00', status: 'pending', amountIdr: 50137, uniqueCodeIdr: 137, baseAmountIdr: 50000, credits: '50000', createdAt: iso(0), expiresAt: iso(15), manualReview: true, qrisPayload: '00020101021226670016COM.NOBUBANK.WWW01189360050300000898240214KIPS5204481253033605802ID5909KIPS AI6007JAKARTA6304ABCD' };
const calls = Array.from({ length: 3 }, (_, i) => ({ requestId: `req_${i}abcdef0123456789`, model: 'fixture-enabled', tier: i === 1 ? 'premium' : 'regular', status: i === 2 ? 'interrupted' : i === 1 ? 'failed' : 'completed', createdAt: iso(-i * 60), inputTokens: 1200 + i, outputTokens: i === 2 ? null : 340, multiplier: '1.000000', creditsDeducted: '1540', ledgerEntryId: i === 2 ? null : `led_${i}xyz` }));

async function mock(page: any, configured = false) {
  await page.route('**/api/**', (r: any) => {
    const url = new URL(r.request().url()); const p = url.pathname;
    if (p === '/api/auth/get-session') return r.fulfill({ json: session });
    if (p === '/api/account') return r.fulfill({ json: { id: 'a', email: 'demo@example.test', isOwner: true, models: [{ id: 'fixture-enabled', tier: 'regular' }, { id: 'model-b', tier: 'premium' }] } });
    if (p === '/api/balance') return r.fulfill({ json: { balances: { regular: '123456', premium: '45678', unrestricted: '1234' }, availableCredits: '123456' } });
    if (p === '/api/payments/options') return r.fulfill({ json: { provider: 'manual', minAmountIdr: 10000, maxAmountIdr: 1000000, presetAmountsIdr: [25000, 50000, 100000, 250000], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, tokensRate: { idrPerMillionTokens: 15000 } } });
    if (p === '/api/payments/quote' || p.endsWith('/quote')) return r.fulfill({ json: { quoteId: 'q1', amountIdr: 50000, credits: '50000', expiresAt: iso(10) } });
    if (/\/api\/payments\/orders?\/[^/]+$/.test(p) || /orders\/ord_/.test(p)) return r.fulfill({ json: pending });
    if (p.includes('orders') && r.request().method() === 'POST') return r.fulfill({ json: pending });
    if (p === '/api/owner/payments/orders') return r.fulfill({ json: { items: [{ orderId: 'ord_01JABCDEF123456', reference: 'KP-01JABCDE', userId: 'usr_9f8e7d6c5b4a', email: 'customer@example.test', amountIdr: 50137, uniqueCodeIdr: 137, baseAmountIdr: 50000, credits: '50000', createdAt: iso(-10), expiresAt: iso(5), claimedAt: iso(-5), payerReference: null, reviewRequired: false }], nextCursor: null } });
    if (p.endsWith('/payment-contact') || p === '/api/payments/contact') return r.fulfill({ json: { whatsappNumber: '6281234567890' } });
    if (p.includes('orders')) return r.fulfill({ json: { items: [pending, ...orders], nextCursor: 'x' } });
    if (p === '/api/keys') return r.fulfill({ json: [{ id: 'key_01JA1', created_at: iso(-500), revoked_at: null }, { id: 'key_01JA0', created_at: iso(-9000), revoked_at: iso(-600) }] });
    if (p.includes('calls')) return r.fulfill({ json: { items: calls, nextCursor: 'y' } });
    if (p === '/api/owner/merchant-qris') { const current = configured ? { version: '1', merchantName: 'Example Store', merchantCity: 'Bandung', ownerAccountId: 'owner-1', effectiveAt: iso(-10), payload: 'example' } : null; return r.fulfill({ json: { current, history: current ? [current] : [], usingDemo: !configured } }); }
    if (p === '/api/owner/topup-rate') { const rate = { version: '1', idrPerMillionTokens: 15000, ownerAccountId: 'owner-1', effectiveAt: iso(-10) }; return r.fulfill({ json: { tiers: { regular: { current: rate, history: [rate] }, premium: { current: null, history: [] }, unrestricted: { current: null, history: [] } }, current: rate, history: [rate], defaultIdrPerMillionTokens: null } }); }
    if (p === '/api/owner/upstreams') { const connection = (tier: string) => ({ tier, baseURL: 'https://omni.example.test/v1', apiKeyLast4: '1234', allowInsecureHttp: false, inputBound: 16000, outputBound: 4000, models: [tier + '-model', 'shared-model'], modelsRefreshedAt: iso(-10), lastError: null, lastCheckedAt: iso(-10), updatedAt: iso(-10) }); return r.fulfill({ json: { available: true, envOverride: false, duplicates: ['shared-model'], tiers: [{ tier: 'regular', connection: connection('regular') }, { tier: 'premium', connection: connection('premium') }, { tier: 'unrestricted', connection: null }] } }); }
    if (p === '/api/owner/prices') return r.fulfill({ json: [{ version: '3', model: 'fixture-enabled', multiplier: '1.250000', ownerAccountId: 'owner-1', effectiveAt: iso(-10) }, { version: '2', model: 'fixture-enabled', multiplier: '1.000000', ownerAccountId: 'owner-1', effectiveAt: iso(-9000) }] });
    return r.fulfill({ json: { items: [], nextCursor: null } });
  });
}

for (const [name, w, h] of [['desktop', 1440, 900], ['mobile', 390, 844]] as const) {
  test(`shots ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await mock(page);
    await page.goto('/');
    await page.getByText('123,456', { exact: true }).waitFor();
    await page.screenshot({ path: `${out}/${name}-customer.png`, fullPage: true });
    await page.goto('/top-up');
    await page.getByRole('button', { name: 'Rp 50,000' }).waitFor();
    await page.screenshot({ path: `${out}/${name}-top-up.png`, fullPage: true });
    await page.getByRole('button', { name: 'Rp 50,000' }).click();
    await page.getByRole('button', { name: 'Pay Rp 50,000' }).click();
    await page.locator('[data-order-id]').waitFor();
    await page.screenshot({ path: `${out}/${name}-top-up-order.png`, fullPage: true });
    await page.goto('/keys');
    await page.getByText('key_01JA1', { exact: true }).filter({ visible: true }).waitFor();
    await page.screenshot({ path: `${out}/${name}-keys.png`, fullPage: true });
    await page.goto('/usage');
    await page.getByTestId('call-req_0abcdef0123456789').filter({ visible: true }).waitFor();
    await page.screenshot({ path: `${out}/${name}-usage.png`, fullPage: true });
    await page.goto('/owner/payments'); await page.waitForTimeout(600);
    await page.getByText('Demo QR in use.', { exact: false }).waitFor();
    await page.screenshot({ path: `${out}/${name}-owner-payments-demo.png`, fullPage: true });
    await page.unroute('**/api/**'); await mock(page, true); await page.reload();
    await page.getByText('Example Store').first().waitFor();
    await page.screenshot({ path: `${out}/${name}-owner-payments-configured.png`, fullPage: true });
    await page.goto('/owner/models'); await page.getByText('Listed by more than one tier', { exact: false }).waitFor();
    await page.screenshot({ path: `${out}/${name}-owner-models.png`, fullPage: true });
    await page.goto('/owner/pricing'); await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/${name}-owner-pricing.png`, fullPage: true });
    if (name === 'desktop') {
      await page.getByRole('combobox', { name: 'Model' }).click();
      await page.getByRole('option', { name: 'model-b' }).waitFor();
      await page.screenshot({ path: `${out}/desktop-owner-pricing-select-open.png`, fullPage: true });
    }
    await page.evaluate(() => localStorage.setItem('kips-ai-theme', 'dark'));
    await page.goto('/'); await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/${name}-customer-dark.png`, fullPage: true });
  });
  test(`auth ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.route('**/api/auth/get-session', (r: any) => r.fulfill({ json: null }));
    await page.goto('/'); await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-auth.png`, fullPage: true });
    await page.goto('/reset?token=synthetic-token');
    await page.getByRole('heading', { name: 'Choose a new password' }).waitFor();
    await page.screenshot({ path: `${out}/${name}-reset.png`, fullPage: true });
  });
}

for (const [name, width] of [['desktop', 1440], ['mobile', 375]] as const) {
  test(`SumoPod shots ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mock(page);
    const sumo = { id: 'sumo-1', reference: 'KP-SUMO', provider: 'sumopod', status: 'pending', tier: 'regular', amountIdr: 50500, surchargeIdr: 500, credits: '3333333', createdAt: iso(-1), expiresAt: iso(15), paymentUrl: 'https://pay.example.test/' };
    await page.route('**/api/**', async (route: any) => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/api/payments/options') return route.fulfill({ json: { provider: 'sumopod', minAmountIdr: 10000, maxAmountIdr: 1000000, presetAmountsIdr: [50000], tokensRates: { regular: { idrPerMillionTokens: 15000 } } } });
      if (p === '/api/payments/quote') return route.fulfill({ json: { quoteId: 'q1', amountIdr: 50000, surchargeIdr: 500, credits: '3333333', expiresAt: iso(10) } });
      if (p === '/api/payments/orders/sumo-1') return route.fulfill({ json: sumo });
      if (p === '/api/owner/payments/provider-orders') return route.fulfill({ json: { orders: [{ ...sumo, providerFeeIdr: 700, providerNetIdr: 49800, feeShortfall: true }], nextCursor: null } });
      return route.fallback();
    });
    await page.goto('/top-up');
    await page.getByRole('button', { name: 'Rp 50,000', exact: true }).click();
    await page.getByText('Payment fee Rp 500').waitFor();
    await page.screenshot({ path: `${out}/${name}-sumopod-breakdown.png`, fullPage: true });
    await page.goto('/top-up?order=sumo-1');
    await page.getByText('Waiting for payment confirmation…').waitFor();
    await page.screenshot({ path: `${out}/${name}-sumopod-waiting.png`, fullPage: true });
    await page.goto('/owner/payments');
    await page.getByText('Fee shortfall').filter({ visible: true }).first().waitFor();
    await page.screenshot({ path: `${out}/${name}-sumopod-owner.png`, fullPage: true });
  });
}
