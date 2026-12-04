import { test, expect } from './fixture.js';
import type { Page } from '@playwright/test';

const base = { provider: 'sumopod', orderId: 'o', amountIdr: 10000, currency: 'IDR', createdAt: '2025-01-01T00:00:00Z', order: { status: 'expired', tier: 'regular', credits: '100', amountIdr: 10000, userId: 'u', email: 'customer@example.test' }, resolution: null };
const items = [
  { ...base, id: 'mismatch', orderReference: 'REF-M', reason: 'mismatch', canCredit: false },
  { ...base, id: 'late', orderReference: 'REF-L', reason: 'late', canCredit: true },
  { ...base, id: 'overflow', orderReference: 'REF-B', reason: 'balance_overflow', canCredit: true },
];
async function setup(page: Page, provider: 'manual' | 'sumopod' = 'manual', failCredit = false) {
  const posts: { path: string; body: unknown }[] = [];
  const queries: string[] = [];
  await page.route('**/api/**', async route => {
    const req = route.request(); const url = new URL(req.url()); const path = url.pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { session: { expiresAt: '2099-01-01T00:00:00Z' }, user: { id: 'owner', email: 'owner@example.test' } } });
    if (path === '/api/payments/options') return provider === 'manual' ? route.fulfill({ status: 404 }) : route.fulfill({ json: { provider } });
    if (path === '/api/owner/payments/reconciliation') {
      queries.push(url.search);
      if (url.searchParams.get('state') === 'resolved') return route.fulfill({ json: { items: [{ ...items[0], resolution: { action: 'dismissed', note: 'refunded', resolvedBy: 'owner@example.test', resolvedAt: '2025-01-02T00:00:00Z', ledgerId: null } }], nextCursor: null } });
      return route.fulfill({ json: { items: url.searchParams.has('cursor') ? [] : items, nextCursor: url.searchParams.has('cursor') ? null : 'cursor-1' } });
    }
    if (path.startsWith('/api/owner/payments/reconciliation/')) { posts.push({ path, body: req.postDataJSON() }); if (failCredit && path.endsWith('/credit')) return route.fulfill({ status: 409, json: { error: 'balance_overflow' } }); return route.fulfill({ json: {} }); }
    if (path === '/api/owner/payments/orders') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === '/api/owner/payments/provider-orders') return route.fulfill({ json: { orders: [], nextCursor: null } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/payments');
  await expect(page.getByRole('heading', { name: /Needs review/ })).toBeVisible();
  return { posts, queries };
}

test('open review, credit, dismiss and paging', async ({ page }) => {
  const { posts, queries } = await setup(page);
  await expect(page.getByText('The payment did not match this order. It cannot be credited here; refund or contact the customer, then dismiss.')).toBeVisible();
  await expect(page.getByText('Paid after the order expired.')).toBeVisible(); await expect(page.getByText('Crediting would exceed the balance limit.')).toBeVisible();
  const mismatch = page.locator('li').filter({ hasText: 'REF-M' }); await expect(mismatch.getByRole('button', { name: 'Credit tokens' })).toHaveCount(0);
  await page.locator('li').filter({ hasText: 'REF-L' }).getByRole('button', { name: 'Credit tokens' }).click();
  const dialog = page.getByRole('alertdialog'); await expect(dialog).toContainText('Credit 100 tokens to customer@example.test?');
  await dialog.getByRole('button', { name: 'Confirm' }).evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(page.getByText('Tokens credited.')).toBeVisible(); expect(posts.filter(p => p.path.endsWith('/credit'))).toEqual([{ path: '/api/owner/payments/reconciliation/late/credit', body: {} }]);
  await mismatch.getByRole('button', { name: 'Dismiss' }).click(); const note = dialog.getByLabel('Note'); const save = dialog.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled(); await note.fill('   '); await expect(save).toBeDisabled(); await note.fill('x'.repeat(501)); await expect(save).toBeDisabled(); await note.fill(' refunded '); await save.click();
  await expect(page.getByText('Dismissed.', { exact: true })).toBeVisible(); expect(posts[1]).toEqual({ path: '/api/owner/payments/reconciliation/mismatch/dismiss', body: { note: 'refunded' } });
  await page.getByRole('button', { name: 'Load more', exact: true }).click(); await expect.poll(() => queries.some(q => q.includes('cursor=cursor-1'))).toBe(true);
});

test('credit conflict keeps item; resolved view shows details', async ({ page }) => {
  const { queries } = await setup(page, 'sumopod', true);
  await page.locator('li').filter({ hasText: 'REF-B' }).getByRole('button', { name: 'Credit tokens' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('The customer balance is too large to add these tokens right now.')).toBeVisible();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click(); await expect(page.getByText('REF-B')).toBeVisible();
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await expect(page.getByText('refunded')).toBeVisible(); await expect(page.getByText('owner@example.test', { exact: true }).last()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dismiss', exact: true })).toHaveCount(0); expect(queries.some(q => q.includes('state=resolved'))).toBe(true);
});

test('review cards fit on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 }); await setup(page);
  await expect(page.getByText('REF-M')).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
