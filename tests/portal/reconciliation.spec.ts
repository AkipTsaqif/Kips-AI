import { test, expect } from './fixture.js';
import type { Page } from '@playwright/test';

const base = { provider: 'sumopod', orderId: 'o', amountIdr: 10000, currency: 'IDR', createdAt: '2025-01-01T00:00:00Z', order: { status: 'expired', tier: 'regular', credits: '100', amountIdr: 10000, userId: 'u', email: 'customer@example.test' }, resolution: null };
const items = [
  { ...base, id: 'mismatch', orderReference: 'REF-M', reason: 'mismatch', canCredit: false },
  { ...base, id: 'late', orderReference: 'REF-L', reason: 'late', canCredit: true },
  { ...base, id: 'overflow', orderReference: 'REF-B', reason: 'balance_overflow', canCredit: true },
];
const extra = [
  { ...items[1], id: 'extra-1', orderReference: 'REF-X1' },
  { ...items[1], id: 'extra-2', orderReference: 'REF-X2' },
];
type Options = { conflict?: string; hold?: Promise<void>; failRefresh?: boolean };
async function setup(page: Page, options: Options = {}) {
  const posts: { path: string; body: unknown }[] = [];
  const queries: string[] = [];
  let open = [...items];
  let openRequests = 0;
  await page.route('**/api/**', async route => {
    const req = route.request(); const url = new URL(req.url()); const path = url.pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/payments/options') return route.fulfill({ status: 404 });
    if (path === '/api/owner/payments/reconciliation') {
      queries.push(url.search);
      if (url.searchParams.get('state') === 'resolved') return route.fulfill({ json: { items: [{ ...items[0], resolution: { action: 'dismissed', note: 'refunded', resolvedBy: 'owner@example.test', resolvedAt: '2025-01-02T00:00:00Z', ledgerId: null } }], nextCursor: null } });
      openRequests++;
      if (options.failRefresh && openRequests === 2) return route.fulfill({ status: 500, json: { error: 'server_error' } });
      const cursor = url.searchParams.get('cursor');
      if (cursor) return cursor === open.at(-1)?.id ? route.fulfill({ json: { items: extra, nextCursor: null } }) : route.fulfill({ status: 400 });
      return route.fulfill({ json: { items: open, nextCursor: open.at(-1)?.id ?? null } });
    }
    if (path.startsWith('/api/owner/payments/reconciliation/')) {
      posts.push({ path, body: req.postDataJSON() });
      if (options.hold) await options.hold;
      if (options.conflict) return route.fulfill({ status: 409, json: { error: options.conflict } });
      const id = path.split('/').at(-2); open = open.filter(item => item.id !== id);
      return route.fulfill({ json: {} });
    }
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/payments/provider-orders') return route.fulfill({ json: { orders: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByText('REF-L')).toBeVisible();
  return { posts, queries };
}
const card = (page: Page, ref: string) => page.locator('li').filter({ hasText: ref });
const dialog = (page: Page) => page.getByRole('alertdialog');
async function credit(page: Page, ref = 'REF-L') {
  await card(page, ref).getByRole('button', { name: 'Credit tokens' }).click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
}

test('credit and dismiss remove cards and validate trimmed note', async ({ page }) => {
  const { posts } = await setup(page);
  await expect(card(page, 'REF-M').getByRole('button', { name: 'Credit tokens' })).toHaveCount(0);
  await credit(page);
  await expect(page.getByText('Tokens credited.')).toBeVisible();
  await expect(page.locator('section ul > li')).toHaveCount(2);
  await expect(page.getByText('REF-L')).toHaveCount(0);
  await card(page, 'REF-M').getByRole('button', { name: 'Dismiss' }).click();
  const note = dialog(page).getByLabel('Note'); const save = dialog(page).getByRole('button', { name: 'Save' });
  await note.fill('   '); await expect(save).toBeDisabled();
  await note.fill('x'.repeat(501)); await expect(save).toBeDisabled();
  await note.fill(` ${'x'.repeat(500)} `); await expect(save).toBeEnabled(); await save.click();
  await expect(page.getByText('Dismissed.', { exact: true })).toBeVisible();
  await expect(page.locator('section ul > li')).toHaveCount(1);
  await expect(page.getByText('REF-M')).toHaveCount(0);
  expect(posts[1]).toEqual({ path: '/api/owner/payments/reconciliation/mismatch/dismiss', body: { note: 'x'.repeat(500) } });
});

for (const [code, message] of Object.entries({
  already_resolved: 'Someone already resolved this item. Refresh the list.',
  not_creditable: 'This item cannot be credited. Dismiss it instead.',
  order_already_paid: 'This order is already paid. Dismiss this item.',
  balance_overflow: 'The customer balance is too large to add these tokens right now.',
})) test(`credit conflict ${code} keeps item`, async ({ page }) => {
  await setup(page, { conflict: code }); await credit(page);
  await expect(dialog(page).getByText(message, { exact: true })).toBeVisible();
  await expect(card(page, 'REF-L')).toBeVisible();
});

test('reload after resolving cursor item uses new cursor and appends two items', async ({ page }) => {
  const { queries } = await setup(page);
  await credit(page, 'REF-B');
  await expect(page.getByText('REF-B')).toHaveCount(0);
  await expect(page.getByText('Tokens credited.')).toBeVisible();
  await page.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(page.getByText('REF-X1')).toBeVisible(); await expect(page.getByText('REF-X2')).toBeVisible();
  await expect(page.getByText('REF-M')).toBeVisible(); await expect(page.getByText('REF-L')).toBeVisible();
  expect(queries.some(q => new URLSearchParams(q).get('cursor') === 'late')).toBe(true);
});

test('pending credit blocks cancel, Escape and duplicate submit', async ({ page }) => {
  let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
  const { posts } = await setup(page, { hold });
  try {
    await credit(page); await expect.poll(() => posts.length).toBe(1);
    await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await expect(dialog(page).getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await page.keyboard.press('Escape'); await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Confirm' }).evaluate(button => (button as HTMLButtonElement).click());
    expect(posts).toHaveLength(1);
  } finally { release(); }
  await expect(page.getByText('Tokens credited.')).toBeVisible();
});

test('late credit result does not affect resolved view', async ({ page }) => {
  let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
  const { posts } = await setup(page, { hold });
  const response = page.waitForResponse(response => response.url().endsWith('/late/credit'));
  try {
    await credit(page); await expect.poll(() => posts.length).toBe(1);
    await page.locator('button').filter({ hasText: /^Resolved$/ }).evaluate(button => (button as HTMLButtonElement).click());
    await expect(page.getByText('refunded')).toBeVisible();
  } finally { release(); }
  await response;
  await expect(page.getByText('Tokens credited.')).toHaveCount(0);
  await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: /Needs review/ }) }).getByText(/Could not load review items|Request failed/)).toHaveCount(0);
  await expect(page.getByText('refunded')).toBeVisible();
});

test('refresh requests open again and handles load failure', async ({ page }) => {
  const { queries } = await setup(page, { failRefresh: true });
  const refresh = page.locator('section').filter({ has: page.getByRole('heading', { name: /Needs review/ }) }).getByRole('button', { name: 'Refresh', exact: true });
  await refresh.click();
  await expect(page.getByText(/Could not load review items/)).toBeVisible();
  expect(queries.filter(q => new URLSearchParams(q).get('state') === 'open')).toHaveLength(2);
  await refresh.click();
  await expect(page.getByText('REF-L')).toBeVisible();
});

test('resolved details and mobile layout', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 }); await setup(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await expect(page.getByText('refunded')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dismiss', exact: true })).toHaveCount(0);
});
