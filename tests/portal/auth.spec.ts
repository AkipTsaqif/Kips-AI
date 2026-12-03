import { test, expect } from './fixture.js';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/get-session', route => route.fulfill({ json: null }));
});

for (const theme of ['light', 'dark']) {
  test(`account links contrast with the card in ${theme} mode`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('theme', value), theme);
    await page.goto('/');
    await page.evaluate(value => document.documentElement.classList.toggle('dark', value === 'dark'), theme);
    for (const name of ['Create account', 'Forgot password']) {
      const link = page.getByRole('button', { name, exact: true });
      await expect(link).toBeVisible();
      const difference = await link.evaluate(element => {
        const card = element.closest('[data-slot="card"]')!;
        const luminance = (color: string) => {
          const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
        };
        return Math.abs(luminance(getComputedStyle(element).color) - luminance(getComputedStyle(card).backgroundColor));
      });
      expect(difference).toBeGreaterThan(0.3);
    }
  });
}

for (const unverified of [true, false]) {
  test(`sign-in ${unverified ? 'unverified' : 'generic'} error`, async ({ page }) => {
    await page.route('**/api/auth/sign-in/email', route => route.fulfill({ status: 403, json: unverified ? { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' } : { code: 'OTHER' } }));
    await page.goto('/');
    const resend = page.getByRole('button', { name: 'Resend verification email' });
    await expect(resend).toHaveCount(0);
    await page.getByLabel('Email').fill('user@example.test');
    await page.getByLabel('Password').fill('password123');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText(unverified ? 'Verify your email before signing in.' : 'Request failed (403). Please try again.');
    if (unverified) await expect(resend).toBeVisible();
    else await expect(resend).toHaveCount(0);
  });
}

test('mode switches preserve email', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('user@example.test');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByLabel('Email')).toHaveValue('user@example.test');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Forgot password', exact: true }).click();
  await expect(page.getByLabel('Email')).toHaveValue('user@example.test');
});
