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
    });
    await page.waitForTimeout(1050);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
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

test('brief focus transitions do not revalidate; long away keeps the draft mounted', async ({ page }) => {
  let checks = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') {
      if (++checks > 1) await pending;
      return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    }
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [{ id: 'model', tier: 'regular' }] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  const multiplier = page.getByLabel('Multiplier');
  await multiplier.fill('2.5');
  await page.clock.install();
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('blur')); });
  await page.clock.fastForward(500);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(checks).toBe(1);
  await expect(multiplier).toBeVisible();
  expect(await multiplier.evaluate(el => !!el.closest('[inert]'))).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.clock.fastForward(1000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => checks).toBe(2);
  await expect(multiplier).toBeHidden();
  expect(await multiplier.evaluate(el => !!el.closest('[inert]'))).toBe(true);
  release();
  await expect(multiplier).toBeVisible();
  await expect(multiplier).toHaveValue('2.5');
});
