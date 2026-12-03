import { test, expect } from './fixture.js';
import { docSections } from '../../apps/web/src/docs/content.js';

const session = { user: { id: 'c', email: 'c@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models: [] } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
});

test('docs render, filter and fit mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto('/docs');
  for (const section of docSections) await expect(page.getByRole('heading', { level: 2, name: section.title, exact: true })).toBeVisible();
  await expect(page.locator('#main')).toContainText(new URL(page.url()).origin);
  await expect(page.locator('#main')).not.toContainText('{{BASE_URL}}');
  await expect(page.getByRole('button', { name: 'Copy code' }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByLabel('Search docs').fill('insufficient_balance');
  await expect(page.getByRole('heading', { level: 2, name: 'Errors' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Quick start' })).toHaveCount(0);
});

test('Docs navigation is client-side', async ({ page }) => {
  let documents = 0;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Docs' }).click();
  await expect(page.getByRole('heading', { name: 'Docs', exact: true })).toBeVisible();
  expect(documents).toBe(1);
});
