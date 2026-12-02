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

test('owner can decode an uploaded QR image and save its text', async ({ page }) => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { QRCodeSVG } = await import('qrcode.react');
  const text = 'REAL MERCHANT QRIS';
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value: text, size: 256, marginSize: 4 }));
  await page.goto('data:text/html,' + encodeURIComponent(svg));
  const image = await page.locator('svg').screenshot();
  let saved = false;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/merchant-qris') {
      if (request.method() === 'POST') {
        expect(request.postDataJSON()).toEqual({ payload: text });
        saved = true;
        return route.fulfill({ status: 201, json: { version: '1', merchantName: 'Real Store', effectiveAt: '2025-01-01T00:00:00Z' } });
      }
      const current = saved ? { version: '1', merchantName: 'Real Store', merchantCity: 'Jakarta', effectiveAt: '2025-01-01T00:00:00Z', ownerAccountId: 'owner', payload: text } : null;
      return route.fulfill({ json: { current, history: current ? [current] : [], usingDemo: !saved } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByText('Demo QR in use.', { exact: false })).toBeVisible();
  await page.getByLabel('Upload QR image').setInputFiles({ name: 'qris.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByLabel('QRIS text')).toHaveValue(text);
  await page.getByRole('button', { name: 'Save QR code' }).click();
  await expect(page.getByText('Real Store').first()).toBeVisible();
});

test('owner pastes a QRIS and saving is single-flight', async ({ page }) => {
  let posts = 0; let saved = false; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/merchant-qris') {
      if (req.method() === 'POST') { posts++; expect(req.postDataJSON()).toEqual({ payload: 'static text' }); await gate; saved = true; return route.fulfill({ status: 201, json: {} }); }
      const current = saved ? { version: '1', merchantName: 'Paste Store', merchantCity: 'Bandung', effectiveAt: '2025-01-01T00:00:00Z', ownerAccountId: 'owner', payload: 'static text' } : null;
      return route.fulfill({ json: { current, history: current ? [current] : [], usingDemo: !saved } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByText('Demo QR in use.', { exact: false })).toBeVisible();
  await page.getByLabel('QRIS text').fill('static text');
  await page.getByRole('button', { name: 'Save QR code' }).click();
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await page.locator('form').filter({ has: page.getByLabel('QRIS text') }).evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(posts).toBe(1); release();
  await expect(page.getByText('Paste Store').first()).toBeVisible();
  await expect(page.getByText('Demo QR in use.', { exact: false })).toHaveCount(0);
});

test('owner sees server validation and no-QR image errors', async ({ page }) => {
  await page.route('**/api/**', route => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/merchant-qris') return req.method() === 'POST' ? route.fulfill({ status: 400, json: { error: 'Invalid QRIS: bad CRC' } }) : route.fulfill({ json: { current: null, history: [], usingDemo: true } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await page.getByLabel('QRIS text').fill('invalid');
  await page.getByRole('button', { name: 'Save QR code' }).click();
  await expect(page.getByText('Invalid QRIS: bad CRC')).toBeVisible();
  const image = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 64; c.height = 64; const ctx = c.getContext('2d')!; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 64, 64); return c.toDataURL().split(',')[1]; });
  await page.getByLabel('Upload QR image').setInputFiles({ name: 'blank.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
  await expect(page.getByText('No QR code found in this image.')).toBeVisible();
});

test('stale configuration reads cannot overwrite a save', async ({ page }) => {
  let release!: () => void; let started!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const initial = new Promise<void>(r => { started = r; });
  let reads = 0;
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/merchant-qris') {
      if (req.method() === 'POST') return route.fulfill({ status: 201, json: {} });
      if (++reads === 1) { started(); await gate; return route.fulfill({ json: { current: null, history: [], usingDemo: true } }); }
      return route.fulfill({ json: { current: { version: '1', merchantName: 'New Store', merchantCity: 'City', effectiveAt: '2025-01-01T00:00:00Z' }, history: [], usingDemo: false } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments'); await initial;
  await page.getByLabel('QRIS text').fill('new'); await page.getByRole('button', { name: 'Save QR code' }).click();
  await expect(page.getByText('New Store', { exact: false })).toBeVisible(); release();
  await page.waitForTimeout(200); await expect(page.getByText('Demo QR in use.', { exact: false })).toHaveCount(0);
});

test('large images are bounded and stale image decoding is ignored', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.createImageBitmap;
    let count = 0;
    window.createImageBitmap = (async (image: ImageBitmapSource) => {
      if (++count === 1) await new Promise(resolve => setTimeout(resolve, 800));
      return original(image);
    }) as typeof createImageBitmap;
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/claims') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/merchant-qris') return route.fulfill({ json: { current: null, history: [], usingDemo: true } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  const input = page.getByLabel('Upload QR image');
  const image = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 10; return c.toDataURL().split(',')[1]; });
  await input.setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
  await input.setInputFiles({ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(page.getByText('Image must be 10 MB or smaller.')).toBeVisible();
  await page.waitForTimeout(1000); await expect(page.getByText('Image must be 10 MB or smaller.')).toBeVisible();
});
