import { test, expect } from '@playwright/test';

test('owner price survives reload and customer cannot edit', async ({ browser }) => {
  const password = process.env.LOCAL_PRICING_PASSWORD;
  if (!password) throw new Error('Disposable pricing password missing');
  const owner = await browser.newContext();
  const customer = await browser.newContext();
  try {
    const ownerPage = await owner.newPage();
    await ownerPage.goto('/owner/pricing');
    await ownerPage.getByLabel('Email').fill('owner@local.invalid');
    await ownerPage.getByLabel('Password').fill(password);
    await ownerPage.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(ownerPage.getByRole('status')).toHaveText('');
    await ownerPage.getByLabel('Tier', { exact: true }).click();
    await ownerPage.getByRole('option', { name: 'Premium' }).click();
    await ownerPage.getByLabel('Rp per 1M tokens').fill('30000');
    await ownerPage.getByRole('button', { name: 'Save rate' }).click();
    await expect(ownerPage.getByText('Rate saved.')).toBeVisible();
    await ownerPage.getByLabel('Multiplier').fill('7.125');
    await ownerPage.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(ownerPage.getByRole('status')).toHaveText('Price saved.');
    await ownerPage.reload();
    await expect(ownerPage.getByRole('row').filter({ hasText: 'fixture-enabled' }).filter({ hasText: '7.125' })).toBeVisible();

    const customerPage = await customer.newPage();
    await customerPage.goto('/owner/pricing');
    await customerPage.getByLabel('Email').fill('customer@local.invalid');
    await customerPage.getByLabel('Password').fill(password);
    await customerPage.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(customerPage.getByRole('status')).toHaveText('A verified owner session is required.');
    await customerPage.getByLabel('Multiplier').fill('9.25');
    await customerPage.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(customerPage.getByRole('status')).toHaveText('Could not save price. Check the multiplier and owner session.');
    await ownerPage.reload();
    await expect(ownerPage.getByRole('row').filter({ hasText: 'fixture-enabled' }).filter({ hasText: '7.125' })).toBeVisible();
    await expect(ownerPage.getByRole('row').filter({ hasText: 'fixture-enabled' }).filter({ hasText: '9.25' })).toHaveCount(0);
    await customerPage.goto('/top-up');
    await customerPage.getByRole('button', { name: 'Premium', exact: true }).click();
    await customerPage.getByLabel('Amount (IDR)').fill('15000');
    await expect(customerPage.getByText('You get 500,000 Premium tokens')).toBeVisible();
  } finally {
    await owner.close();
    await customer.close();
  }
});
