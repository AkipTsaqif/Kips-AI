import { expect, test } from '@playwright/test';

// Diagnostic only: the dev fixture has one model; the mocked Firefox spec verifies selection changes.
test('Firefox model select remains interactive', async ({ page }) => {
  const password = process.env.LOCAL_PRICING_PASSWORD;
  if (!password) throw new Error('Disposable pricing password missing');
  await page.goto('/');
  await page.getByLabel('Email').fill('owner@local.invalid');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your workspace' })).toBeVisible();
  await page.goto('/owner/pricing');
  const select = page.getByLabel('Model', { exact: true });
  await expect(select.locator('option')).toHaveCount(1, { timeout: 5000 });
  await expect(select).toHaveValue('fixture-enabled');
  let sessions = 0;
  page.on('request', request => { if (request.url().includes('/api/auth/get-session')) sessions++; });
  await select.evaluate(element => {
    const state = { element, hidden: 0, events: [] as string[] };
    (window as any).__selectTest = state;
    new MutationObserver(records => {
      for (const record of records) {
        const target = record.target as HTMLElement;
        if (target.contains(element) && (target.inert || getComputedStyle(target).visibility === 'hidden' || target.getAttribute('aria-busy') === 'true')) state.hidden++;
      }
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['inert', 'aria-busy', 'style'] });
    window.addEventListener('focus', () => state.events.push('focus'));
    window.addEventListener('blur', () => state.events.push('blur'));
    document.addEventListener('visibilitychange', () => state.events.push(document.visibilityState));
  });
  await select.click();
  await select.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(select).toHaveValue('fixture-enabled');
  const state = await select.evaluate(element => {
    const state = (window as any).__selectTest;
    return { same: state.element === element, hidden: state.hidden, events: state.events };
  });
  console.log('Firefox select diagnostics:', JSON.stringify({ ...state, sessions }));
  expect(state.same).toBe(true);
  expect(state.hidden).toBe(0);
  expect(sessions).toBe(0);
});
