import { test, expect } from './fixture.js';

const session = { user: { id: 'c', email: 'c@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const totals = { requests: 2, inputTokens: 20, outputTokens: 10, tokensCharged: { regular: '30', premium: '0', unrestricted: '0' }, avgLatencyMs: 42, avgTtftMs: 10, tokensPerSecond: 5, errorRate: 0 };
const data = { totals, series: [{ bucket: '2025-01-01', requests: 2, inputTokens: 20, outputTokens: 10, tokensCharged: '30', tokensChargedByTier: totals.tokensCharged }], byModel: [{ model: 'test-model', tier: 'regular', requests: 2, inputTokens: 20, outputTokens: 10, tokensCharged: '30' }], byKey: [{ keyId: 'key1', name: 'My key', requests: 2, tokensCharged: '30' }] };
const log = { id: 'r1', generationId: 'gen-r1', createdAt: '2025-01-01T00:00:00Z', model: 'test-model', tier: 'regular', endpoint: 'chat', source: 'api', keyId: 'key1', keyName: 'My key', status: 'completed', inputTokens: 20, outputTokens: 10, cachedTokens: 0, reasoningTokens: 0, multiplier: '1', tokensCharged: '30', overage: '0', estimated: false, streamed: false, cancelled: false, finishReason: 'stop', nativeFinishReason: 'stop', errorCode: null, latencyMs: 42, ttftMs: null, tokensPerSecond: null };

test('activity ranges, cards, tables and empty state fit mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const ranges: string[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/get-session') return route.fulfill({ json: session });
    if (url.pathname === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models: [] } });
    if (url.pathname === '/api/stats/activity') { const range = url.searchParams.get('range')!; ranges.push(range); return route.fulfill({ json: range === '1d' ? { ...data, totals: { ...totals, requests: 0 } } : data }); }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/activity');
  await expect(page.getByText('Average latency')).toBeVisible();
  await expect(page.getByText('test-model').last()).toBeVisible();
  await expect(page.getByText('My key').last()).toBeVisible();
  expect(ranges).toContain('7d');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '1D' }).click();
  await expect(page.getByText('No activity yet')).toBeVisible();
  expect(ranges).toContain('1d');
  await page.getByRole('button', { name: '30D' }).click();
  await expect.poll(() => ranges.includes('30d')).toBe(true);
});

test('usage filters, details, pagination and CSV fit mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const queries: string[] = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/get-session') return route.fulfill({ json: session });
    if (url.pathname === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models: [] } });
    if (url.pathname === '/api/stats/requests') { queries.push(url.search); return route.fulfill({ json: { items: [url.searchParams.has('cursor') ? { ...log, id: 'r2' } : log], nextCursor: url.searchParams.has('cursor') ? null : 'next' } }); }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/usage');
  await page.locator('input[type="text"]').fill('test-model');
  await page.locator('label').filter({ hasText: 'status' }).locator('select').selectOption('completed');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByTestId('call-r1').last()).toBeVisible();
  expect(new URLSearchParams(queries[0]).get('model')).toBe('test-model');
  expect(new URLSearchParams(queries[0]).get('status')).toBe('completed');
  await expect(page.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', /model=test-model.*status=completed/);
  await page.getByTestId('call-r1').last().getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('gen-r1');
  await expect(page.getByRole('button', { name: 'Copy generation ID' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Load more calls' }).click();
  await expect(page.getByTestId('call-r2').last()).toBeVisible();
  expect(new URLSearchParams(queries[1]).get('cursor')).toBe('next');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
