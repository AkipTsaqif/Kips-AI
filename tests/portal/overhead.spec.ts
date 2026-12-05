import { test, expect } from './fixture.js';

test('owner edits and resets overhead for a prefixed model', async ({ page }) => {
  const model = 'kips/reg/mini';
  const upstreamModel = 'provider/mini';
  let items = [{ model, inputOverheadTokens: 2000, streamInputOverheadTokens: 4000, source: 'measured' }];
  const writes: unknown[] = [];
  let deletes = 0;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: true, envOverride: false, duplicates: [], tiers: [{ tier: 'regular', connection: { tier: 'regular', baseURL: 'https://upstream.example.test/v1', apiKeyLast4: '0001', inputBound: 16000, outputBound: 4000, models: [upstreamModel] } }] } });
    if (path === '/api/owner/model-overhead') return route.fulfill({ json: { items } });
    if (path === `/api/owner/model-overhead/${model}` && request.method() === 'PUT') {
      const body = request.postDataJSON();
      writes.push(body);
      items = [{ model, ...body, source: 'manual' }];
      return route.fulfill({ json: { ok: true } });
    }
    if (path === `/api/owner/model-overhead/${model}` && request.method() === 'DELETE') {
      deletes++;
      items = [];
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/owner/models');
  const row = page.getByTestId(`model-${model}`);
  await expect(row).toContainText('Upstream: provider/mini');
  await expect(row).toContainText('Hidden input ≈ 2,000 tokens (stream ≈ 4,000) · measured');
  await row.getByRole('button', { name: 'Edit hidden input' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByLabel('Input overhead tokens', { exact: true })).toHaveValue('2000');
  await dialog.getByLabel('Input overhead tokens', { exact: true }).fill('-1');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await dialog.getByLabel('Input overhead tokens', { exact: true }).fill('1234');
  await dialog.getByLabel('Streaming input overhead tokens').fill('2345');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([{ inputOverheadTokens: 1234, streamInputOverheadTokens: 2345 }]);
  await expect(row).toContainText('Hidden input ≈ 1,234 tokens (stream ≈ 2,345) · manual');
  await row.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(row.getByText(/Hidden input ≈/)).toHaveCount(0);
  expect(deletes).toBe(1);
  await expect(row.getByRole('button', { name: 'Edit hidden input' })).toBeVisible();
});

test('playground discloses mode estimates and clears them when switching models', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'customer', email: 'c@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'customer', email: 'c@example.test', isOwner: false, models: [
      { id: 'mini', tier: 'regular', inputOverheadTokens: 2000, streamInputOverheadTokens: 4000 },
      { id: 'unknown', tier: 'regular' },
      { id: 'zero', tier: 'regular', inputOverheadTokens: 0, streamInputOverheadTokens: 0 },
    ] } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '10000', premium: '0', unrestricted: '0' }, availableCredits: '10000' } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/playground');
  const notice = page.getByTestId('model-overhead');
  await expect(notice).toContainText('Estimated extra input: 2,000 tokens per call; 4,000 when streaming.');
  await expect(notice).toContainText('All provider-reported input tokens are charged');
  for (const model of ['unknown', 'zero']) {
    await page.getByRole('combobox', { name: 'Model', exact: true }).click();
    await page.getByRole('option', { name: `${model} · Regular`, exact: true }).click();
    await expect(notice).toHaveCount(0);
  }
  await page.getByRole('combobox', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: 'mini · Regular', exact: true }).click();
  await expect(notice).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
