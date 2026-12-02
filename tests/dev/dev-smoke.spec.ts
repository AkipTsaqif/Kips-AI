import { expect, test } from '@playwright/test';

test('owner routes finish loading in StrictMode', async ({ page }) => {
  const password = process.env.LOCAL_PRICING_PASSWORD;
  if (!password) throw new Error('Disposable pricing password missing');
  await page.goto('/');
  await page.getByLabel('Email').fill('owner@local.invalid');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your workspace' })).toBeVisible({ timeout: 5000 });

  const routes = [
    { path: '/', heading: 'Your workspace', content: /Available credits:\s*[\d,]+/ },
    { path: '/top-up', heading: 'Top up', content: /Available credits:\s*[\d,]+/ },
    { path: '/keys', heading: 'API keys', content: /No API keys|Create a key to access the API/ },
    { path: '/usage', heading: 'Call history', content: /No calls yet/ },
    { path: '/owner/payments', heading: 'Payment approvals', content: /Queue is clear|Order ID/ },
    { path: '/owner/pricing', heading: 'Owner pricing', content: /No price versions are available|Effective/ },
  ];
  for (const route of routes) {
    await page.goto(route.path);
    await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible({ timeout: 5000 });
    await expect(page.locator('main').last()).toContainText(route.content, { timeout: 5000 });
    const main = page.locator('main').last();
    await expect(main.getByText(/Loading(?:\s+\w+)*[….]/)).toHaveCount(0, { timeout: 5000 });
    await expect(main.getByRole('alert')).toHaveCount(0);
    if (route.path === '/') await expect(main.getByText('No calls yet. Create a key to start.')).toBeVisible();
    if (route.path === '/top-up') {
      await expect(main.getByLabel('Amount (IDR)')).toBeVisible();
      await expect(main.getByRole('button', { name: /^Rp / }).first()).toBeVisible();
      await expect(main.getByText('No top-ups yet.')).toBeVisible();
    }
    if (route.path === '/owner/pricing') {
      await expect(main.getByRole('heading', { name: 'Price versions' })).toBeVisible();
      await expect(main.getByRole('button', { name: 'Refresh versions' })).toBeEnabled();
      await expect(main.getByText('A verified owner session is required.')).toHaveCount(0);
    }
  }
});
