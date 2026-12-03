import { test, expect } from './fixture.js';

test('Firefox keyboard selection saves the changed model', async ({ page }) => {
  let sessions = 0, posted: unknown;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') { sessions++; return route.fulfill({ json: { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } }); }
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [{ id: 'model-a', tier: 'regular' }, { id: 'model-b', tier: 'regular' }] } });
    if (path === '/api/owner/prices') {
      if (request.method() === 'POST') { posted = request.postDataJSON(); return route.fulfill({ json: { version: '1', effectiveAt: '2025-01-01T00:00:00Z' } }); }
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/pricing');
  const select = page.getByRole('combobox', { name: 'Model' });
  await expect(select).toHaveText('model-a · Regular');
  await select.evaluate(element => {
    const state = { element, hidden: 0, events: [] as string[] };
    (window as any).__selectTest = state;
    new MutationObserver(records => { for (const record of records) { const target = record.target as HTMLElement; if (target.contains(element) && (target.inert || getComputedStyle(target).visibility === 'hidden')) state.hidden++; } }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['inert', 'aria-busy', 'style'] });
    window.addEventListener('focus', () => state.events.push('focus'));
    window.addEventListener('blur', () => state.events.push('blur'));
    document.addEventListener('visibilitychange', () => state.events.push(document.visibilityState));
  });
  const before = sessions;
  await select.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: 'model-a · Regular' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(select).toHaveText('model-b · Regular');
  await page.getByLabel('Multiplier').fill('2.5');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => posted).toEqual({ model: 'model-b', multiplier: '2.5' });
  const state = await select.evaluate(element => { const state = (window as any).__selectTest; return { same: state.element === element, hidden: state.hidden, events: state.events }; });
  console.log('Firefox select diagnostics:', JSON.stringify({ ...state, sessions: sessions - before }));
  expect(state.same).toBe(true);
  expect(state.hidden).toBe(0);
  expect(sessions).toBe(before);
});

test('Firefox selects a premium token tier', async ({ page }) => {
  let body: any;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'a', email: 'a@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/account') return route.fulfill({ json: { id: 'a', isOwner: false, models: [] } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '1', premium: '2', unrestricted: '3' } } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [15000], minAmountIdr: 15000, maxAmountIdr: 15000, tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null } } });
    if (path === '/api/payments/quote') { body = route.request().postDataJSON(); return route.fulfill({ json: { quoteId: 'q', amountIdr: 15000, credits: '500000', expiresAt: '2099-01-01T00:00:00Z' } }); }
    return route.fulfill({ json: path.includes('contact') ? { whatsappNumber: null } : { items: [], nextCursor: null } });
  });
  await page.goto('/top-up');
  for (const [tier, amount] of [['regular', '1'], ['premium', '2'], ['unrestricted', '3']]) await expect(page.getByTestId(`balance-${tier}`)).toContainText(amount);
  await expect(page.getByText('Token tier', { exact: true })).toBeVisible();
  const group = page.getByRole('group', { name: 'Token tier' });
  await expect(group).toBeVisible();
  const premium = group.getByRole('button', { name: 'Premium', exact: true });
  await premium.focus();
  await page.keyboard.press('Enter');
  await expect(premium).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Rp 30,000 per 1M tokens')).toBeVisible();
  await page.getByRole('button', { name: 'Rp 15,000' }).click();
  await expect(page.getByText('You get 500,000 Premium tokens')).toBeVisible();
  expect(body).toEqual({ amountIdr: 15000, tier: 'premium' });
  await page.getByRole('button', { name: 'Unrestricted', exact: true }).click();
  await expect(page.getByText('No rate set for this tier yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay Rp 15,000' })).toBeDisabled();
});
