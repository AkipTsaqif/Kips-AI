import { test, expect } from './fixture.js';

const ITEM = { orderId: 'order-1', reference: 'KP-ORDER001', userId: 'customer-1', email: 'customer@example.test', amountIdr: 10137, uniqueCodeIdr: 137, baseAmountIdr: 10000, credits: '5', createdAt: '2025-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', claimedAt: '2025-01-01T00:01:00Z', payerReference: null, reviewRequired: false };

test('owner approves an open top-up by its unique amount; merchant ID is optional', async ({ page }) => {
  const approvals: unknown[] = [];
  let contact: unknown;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/orders' && request.method() === 'GET') return route.fulfill({ json: { items: [ITEM, { ...ITEM, orderId: 'order-2', reference: 'KP-ORDER002', amountIdr: 10042, uniqueCodeIdr: 42, claimedAt: null }], nextCursor: null } });
    if (path.startsWith('/api/owner/payments/orders/') && path.endsWith('/approve')) { approvals.push([path, request.postDataJSON()]); return route.fulfill({ json: { status: 'paid' } }); }
    if (path === '/api/owner/payment-contact' && request.method() === 'GET') return route.fulfill({ json: { whatsappNumber: null } });
    if (path === '/api/owner/payment-contact') { contact = request.postDataJSON(); return route.fulfill({ status: 201, json: { whatsappNumber: '6281234567890' } }); }
    if (path === '/api/auth/sign-out') return route.fulfill({ json: {} });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByRole('heading', { name: 'Open top-ups' })).toBeVisible();
  await expect(page.getByText('1 marked paid · 2 open')).toBeVisible();
  const row = page.getByTestId('order-order-1');
  await expect(row.getByTestId('order-amount')).toHaveText('Rp 10,137');
  await expect(row).toContainText('Rp 10,000 + Rp 137 unique code');
  await expect(row).toContainText('customer@example.test');
  await expect(row).toContainText('claimed');
  await row.getByLabel('Merchant transaction ID for KP-ORDER001').fill('merchant-record-1');
  await row.getByRole('button', { name: 'Approve Rp 10,137' }).click();
  await expect(page.getByTestId('order-order-1')).toHaveCount(0);
  const second = page.getByTestId('order-order-2');
  await expect(second).toContainText('Not yet');
  await second.getByRole('button', { name: 'Approve Rp 10,042' }).click();
  await expect(page.getByTestId('order-order-2')).toHaveCount(0);
  expect(approvals).toEqual([
    ['/api/owner/payments/orders/order-1/approve', { amountIdr: 10137, transactionRef: 'merchant-record-1' }],
    ['/api/owner/payments/orders/order-2/approve', { amountIdr: 10042 }],
  ]);
  await expect(page.getByText('No WhatsApp number set.')).toBeVisible();
  await page.getByLabel('WhatsApp number').fill('0812 3456 7890');
  await page.getByRole('button', { name: 'Save number' }).click();
  await expect.poll(() => contact).toEqual({ whatsappNumber: '0812 3456 7890' });
  await expect(page.getByLabel('WhatsApp number')).toHaveValue('6281234567890');
});

test('owner approval errors are explained', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [ITEM], nextCursor: null } });
    if (path === '/api/owner/payments/orders/order-1/approve') return route.fulfill({ status: 409, json: { error: 'transaction_reference_used' } });
    if (path === '/api/owner/payment-contact') return route.fulfill({ json: { whatsappNumber: '6281234567890' } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  const row = page.getByTestId('order-order-1');
  await row.getByLabel('Merchant transaction ID for KP-ORDER001').fill('dup');
  await row.getByRole('button', { name: 'Approve Rp 10,137' }).click();
  await expect(row).toContainText('already used for another order');
  await expect(page.getByTestId('order-order-1')).toHaveCount(1);
});

test('owner orders do not remain visible after stale session revalidation', async ({ page }) => {
  let signedIn = true;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: signedIn ? { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } : null });
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [{ ...ITEM, orderId: 'private-order', email: 'private-customer@example.test' }], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByText('private-customer@example.test')).toBeVisible();
  signedIn = false;
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('private-customer@example.test')).toHaveCount(0);
});

test('mobile order details and approval form stack without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [ITEM], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  const claim = page.getByTestId('order-order-1');
  await expect(claim).toContainText('customer@example.test');
  const details = await claim.getByTestId('order-details').boundingBox();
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
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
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
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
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
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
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
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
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
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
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

test('a late WhatsApp number load does not overwrite what the owner typed', async ({ page }) => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let saved: unknown;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/payment-contact' && request.method() === 'GET') { await gate; return route.fulfill({ json: { whatsappNumber: null } }); }
    if (path === '/api/owner/payment-contact') { saved = request.postDataJSON(); return route.fulfill({ status: 201, json: { whatsappNumber: '6281234567890' } }); }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await page.getByLabel('WhatsApp number').fill('081234567890');
  const late = page.waitForResponse(response => response.url().endsWith('/api/owner/payment-contact') && response.request().method() === 'GET');
  release(); await (await late).finished();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.getByLabel('WhatsApp number')).toHaveValue('081234567890');
  await page.getByRole('button', { name: 'Save number' }).click();
  await expect.poll(() => saved).toEqual({ whatsappNumber: '081234567890' });
});
