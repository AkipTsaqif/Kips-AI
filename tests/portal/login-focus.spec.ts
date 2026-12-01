import { test, expect } from './fixture.js';

for (const path of ['/', '/owner/payments']) {
  test(`preserves signed-out login fields across alt-tab revalidation on ${path}`, async ({ page }) => {
    let sessionRequests = 0;
    let releaseRevalidation!: () => void;
    const revalidation = new Promise<void>(resolve => { releaseRevalidation = resolve; });

    await page.route('**/api/auth/get-session', async route => {
      sessionRequests++;
      if (sessionRequests === 1) return route.fulfill({ json: null });
      await revalidation;
      return route.fulfill({ json: null });
    });

    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    const email = page.getByLabel('Email');
    const password = page.getByLabel('Password');
    await email.fill('signed-out@example.test');
    await password.fill('password-12345');

    await page.evaluate(() => {
      let visibility: 'hidden' | 'visible' = 'visible';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibility,
      });
      window.dispatchEvent(new Event('blur'));
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });

    await expect.poll(() => sessionRequests).toBeGreaterThan(1);
    await expect(email).toHaveValue('signed-out@example.test');
    await expect(password).toHaveValue('password-12345');

    releaseRevalidation();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(email).toHaveValue('signed-out@example.test');
    await expect(password).toHaveValue('password-12345');
  });
}
