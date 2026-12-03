import { test, expect } from './fixture.js';

test('desktop workspace navigation, theme and browser history retain one document', async ({ page }) => {
  await page.setViewportSize({width: 1440,height: 900});
  let documents = 0;
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++; });
  await page.route('**/api/auth/get-session', r => r.fulfill({json:{user:{id:'a',email:'demo@example.test'},session:{expiresAt:'2099-01-01T00:00:00Z'}}}));
  await page.route('**/api/account', r => r.fulfill({json:{id:'a',email:'demo@example.test',isOwner:true,models: [{ id: 'fixture-enabled', tier: 'regular' }]}}));
  await page.route('**/api/owner/prices', r => r.fulfill({json:[{version:'1',model:'fixture-enabled',multiplier:'1',ownerAccountId:'a',effectiveAt:'2025-01-01T00:00:00Z'}]}));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Your workspace'})).toBeVisible();
  await page.getByRole('button',{name:'Dark',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  const darkColors = await page.evaluate(() => {
    const rgb = (color: string) => color.match(/\d+/g)!.slice(0, 3).map(Number);
    const primary = document.createElement('span');
    primary.style.color = 'var(--primary)';
    document.body.append(primary);
    const result = { sidebar: rgb(getComputedStyle(document.querySelector('.app-sidebar')!).backgroundColor), body: rgb(getComputedStyle(document.body).backgroundColor), primary: rgb(getComputedStyle(primary).color) };
    primary.remove();
    return result;
  });
  const luminance = (rgb: number[]) => rgb.map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  expect(luminance(darkColors.sidebar)).toBeLessThan(0.4);
  expect(darkColors.body.reduce((a, b) => a + b, 0)).toBeLessThan(200);
  expect(luminance(darkColors.primary)).toBeLessThan(0.4);
  await page.getByRole('link',{name:'Owner pricing'}).click();
  await expect(page.getByRole('heading',{name:'Owner pricing'})).toBeVisible();
  await page.goBack(); await expect(page.getByRole('heading',{name:'Your workspace'})).toBeVisible();
  await page.goForward(); await expect(page.getByRole('link',{name:'Owner pricing'})).toHaveAttribute('aria-current','page');
  expect(documents).toBe(1);
  await page.evaluate(() => document.fonts.ready); expect(await page.evaluate(()=>document.fonts.check('16px "PT Sans"'))).toBe(true);
});

test('switching back to the same account preserves an unfinished top-up without reading it again', async ({page}) => {
  let sessionChecks=0,balanceReads=0;
  await page.route('**/api/**',r=>{
    const path=new URL(r.request().url()).pathname;
    if(path==='/api/auth/get-session'){sessionChecks++;return r.fulfill({json:{user:{id:'a',email:'a@example.test'},session:{expiresAt:'2099-01-01T00:00:00Z'}}});}
    if(path==='/api/balance'){balanceReads++;return r.fulfill({json:{balances: { regular: '12', premium: '0', unrestricted: '0' }, availableCredits: '12'}});}
    if(path==='/api/payments/options')return r.fulfill({json:{minAmountIdr:1,maxAmountIdr:10000,presetAmountsIdr:[500]}});
    return r.fulfill({json:path==='/api/keys'?[]:{items:[],nextCursor:null}});
  });
  await page.goto('/top-up'); const amount=page.getByLabel('Amount (IDR)'); await amount.fill('1234');
  const before=sessionChecks, reads=balanceReads;
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>sessionChecks).toBeGreaterThan(before);
  await expect(amount).toBeVisible();await expect(amount).toHaveValue('1234');expect(balanceReads).toBe(reads);
});

for (const path of ['/', '/owner/payments', '/owner/pricing']) {
  test(`guest gets no workspace navigation on ${path}`, async ({page}) => {
    let release!: () => void;
    const pending = new Promise<void>(r => { release = r; });
    await page.route('**/api/auth/get-session', async r => { await pending; await r.fulfill({json:null}); });
    await page.goto(path);
    await expect(page.getByRole('status')).toContainText('Checking session');
    await expect(page.locator('.app-sidebar')).toHaveCount(0);
    release();
    await expect(page.getByRole('heading',{name:'Sign in'})).toBeVisible();
    await expect(page.locator('.app-sidebar,.mobile-menu-button')).toHaveCount(0);
    await expect(page.getByRole('link',{name:'Owner payments'})).toHaveCount(0);
  });
}

for (const status of [200, 500]) {
  test(`account ${status} hides owner navigation without blocking customer`, async ({ page }) => {
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/get-session') return route.fulfill({json:{user:{id:'a',email:'a@example.test'},session:{expiresAt:'2099-01-01T00:00:00Z'}}});
      if (path === '/api/account') return route.fulfill({status,json:{id:'a',email:'a@example.test',isOwner:false,models:[]}});
      if (path === '/api/keys') return route.fulfill({json:[]});
      if (path === '/api/balance') return route.fulfill({json:{balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0'}});
      if (path === '/api/payments/options') return route.fulfill({json:{presetAmountsIdr:[], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null },minAmountIdr:1,maxAmountIdr:10}});
      return route.fulfill({json:{items:[],nextCursor:null}});
    });
    await page.goto('/');
    await expect(page.getByRole('heading',{name:'Your workspace'})).toBeVisible();
    await expect(page.getByRole('link',{name:'Owner pricing'})).toHaveCount(0);
    await expect(page.getByRole('link',{name:'Owner payments'})).toHaveCount(0);
  });
}
test('mobile navigation opens once and closes after navigation', async ({page}) => {
  await page.setViewportSize({width:375,height:800});
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({json:{user:{id:'a',email:'a@example.test'},session:{expiresAt:'2099-01-01T00:00:00Z'}}});
    if (path === '/api/account') return route.fulfill({json:{id:'a',email:'a@example.test',isOwner:false,models:[]}});
    if (path === '/api/keys') return route.fulfill({json:[]});
    if (path === '/api/balance') return route.fulfill({json:{balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0'}});
    if (path === '/api/payments/options') return route.fulfill({json:{presetAmountsIdr:[], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null },minAmountIdr:1,maxAmountIdr:10}});
    return route.fulfill({json:{items:[],nextCursor:null}});
  });
  await page.goto('/');
  await expect(page.locator('.mobile-menu-button')).toHaveCount(1);
  const top = await page.locator('main#main').evaluate(el => el.getBoundingClientRect().top);
  await page.locator('.mobile-menu-button').click();
  expect(await page.locator('.app-sidebar').evaluate(el => getComputedStyle(el).position)).toBe('fixed');
  expect(await page.locator('main#main').evaluate(el => el.getBoundingClientRect().top)).toBe(top);
  await expect(page.getByRole('link', {name:'Overview'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mobile-menu-button')).toBeFocused();
  await expect(page.locator('.mobile-menu-button')).toHaveAttribute('aria-expanded','false');
  await page.locator('.mobile-menu-button').click();
  await page.locator('.app-sidebar').getByRole('link',{name:'Top up'}).click();
  await expect(page).toHaveURL(/\/top-up$/);
  await expect(page.locator('.mobile-menu-button')).toHaveAttribute('aria-expanded','false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('pending same-account revalidation conceals and blocks private sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let checks = 0; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') { if (++checks > 1) await gate; return route.fulfill({ json: { user: { id: 'a', email: 'a@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } }); }
    if (path === '/api/keys') return route.fulfill({ json: [] });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/');
  const email = page.getByText('a@example.test', { exact: true });
  await expect(email).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => checks).toBeGreaterThan(1);
  await expect(email).toBeHidden();
  for (const name of ['Link Google', 'Sign out']) {
    const button = page.getByRole('button', { name, includeHidden: true });
    await expect(button).toBeHidden();
    expect(await button.evaluate(el => !!el.closest('[inert][aria-busy="true"]'))).toBe(true);
  }
  await expect(page.locator('nav[aria-label="Primary navigation"]')).toHaveAttribute('inert', '');
  release(); await expect(email).toBeVisible();
});

for (const action of ['link-social', 'sign-out'] as const) {
  test(`late ${action} completion cannot affect a new account`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let user = 'alice', requests = 0, checks = 0; let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/get-session') { checks++; return route.fulfill({ json: { user: { id: user, email: `${user}@example.test` }, session: { expiresAt: '2099-01-01T00:00:00Z' } } }); }
      if (path === `/api/auth/${action}`) { requests++; await gate; return action === 'link-social' ? route.fulfill({ json: { url: '/stale-redirect' } }) : route.fulfill({ status: 500, json: {} }); }
      if (path === '/api/keys') return route.fulfill({ json: [] });
      if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
      if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], tokensRates: { regular: { idrPerMillionTokens: 15000 }, premium: { idrPerMillionTokens: 30000 }, unrestricted: null }, minAmountIdr: 1, maxAmountIdr: 10 } });
      return route.fulfill({ json: { items: [], nextCursor: null } });
    });
    await page.goto('/');
    await page.getByRole('button', { name: action === 'link-social' ? 'Link Google' : 'Sign out' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect.poll(() => requests).toBe(1);
    user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('bob@example.test', { exact: true })).toBeVisible();
    const before = checks;
    const response = page.waitForResponse(r => r.url().endsWith(`/api/auth/${action}`));
    release(); await (await response).finished(); await page.waitForTimeout(100);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText('Request failed (500). Please try again.')).toHaveCount(0);
    expect(checks).toBe(before);
  });
}

test('overview shows balance, recent calls and navigates without a new document', async ({ page }) => {
  let documents = 0, reads = 0, checks = 0;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++; });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') { checks++; return route.fulfill({ json: { user: { id: 'a', email: 'a@test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } }); }
    if (path === '/api/balance') { reads++; return route.fulfill({ json: { balances: { regular: '123456.5', premium: '0', unrestricted: '0' }, availableCredits: '123456.5' } }); }
    if (path.includes('calls')) return route.fulfill({ json: { items: Array.from({ length: 7 }, (_, i) => ({ requestId: `r${i}`, createdAt: '2025-01-01T00:00:00Z', model: 'test', status: 'completed', creditsDeducted: i === 0 ? null : '5' })), nextCursor: null } });
    return route.fulfill({ json: path === '/api/keys' ? [] : { items: [], nextCursor: null } });
  });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/');
  await expect(page.getByText('Regular tokens: 123,456.5')).toBeVisible();
  await expect(page.getByTestId('recent-call-r0').filter({ visible: true })).toContainText('Unavailable');
  await expect(page.getByTestId('recent-call-r5')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const before = checks, balanceReads = reads;
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => checks).toBeGreaterThan(before);
  await expect(page.getByText('Regular tokens: 123,456.5')).toBeVisible();
  expect(reads).toBe(balanceReads);
  await page.getByRole('link', { name: 'Top up', exact: true }).filter({ visible: true }).last().click();
  await expect(page).toHaveURL(/\/top-up$/);
  expect(documents).toBe(1);
});

for (const [status, offset, visible] of [['pending', 60000, true], ['pending', -60000, false], ['paid', 60000, false]] as const) {
  test(`overview payment banner ${status} ${offset}`, async ({ page }) => {
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'a', email: 'a@test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
      if (path.includes('orders')) return route.fulfill({ json: { items: [{ id: 'o', status, amountIdr: 50000, expiresAt: new Date(Date.now() + offset).toISOString() }], nextCursor: null } });
      return route.fulfill({ json: path === '/api/balance' ? { balances: { regular: '1', premium: '0', unrestricted: '0' }, availableCredits: '1' } : { items: [], nextCursor: null } });
    });
    await page.goto('/');
    await expect(page.getByText('Regular tokens: 1')).toBeVisible();
    if (visible) await expect(page.getByRole('link', { name: 'Continue payment' })).toBeVisible();
    else await expect(page.getByRole('link', { name: 'Continue payment' })).toHaveCount(0);
  });
}

test('overview discards a late balance after account switch', async ({ page }) => {
  let account = 'a';
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let firstRead!: () => void;
  const firstStarted = new Promise<void>(resolve => { firstRead = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: account, email: `${account}@test` }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path === '/api/balance') {
      if (account === 'a') { firstRead(); await pending; return route.fulfill({ json: { balances: { regular: '999', premium: '0', unrestricted: '0' }, availableCredits: '999' } }).catch(() => {}); }
      return route.fulfill({ json: { balances: { regular: '12', premium: '0', unrestricted: '0' }, availableCredits: '12' } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/');
  await firstStarted;
  account = 'b';
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(1050); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Regular tokens: 12')).toBeVisible();
  release();
  await expect(page.getByText('Regular tokens: 999')).toHaveCount(0);
  await expect(page.getByText('Regular tokens: 12')).toBeVisible();
});

test('dark overview feedback has dark backgrounds and readable status text', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('kips-ai-theme', 'dark'));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'a', email: 'a@test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } } });
    if (path.includes('orders')) return route.fulfill({ json: { items: [{ id: 'o', status: 'pending', amountIdr: 50000, expiresAt: '2099-01-01T00:00:00Z' }] } });
    if (path.includes('calls')) return route.fulfill({ json: { items: [{ requestId: 'r', createdAt: '2025-01-01T00:00:00Z', model: 'test', status: 'completed', creditsDeducted: '5' }] } });
    return route.fulfill({ json: path === '/api/balance' ? { balances: { regular: '1', premium: '0', unrestricted: '0' }, availableCredits: '1' } : { items: [] } });
  });
  await page.goto('/');
  const notice = page.locator('[data-slot="notice"]').filter({ hasText: 'payment waiting' });
  const badge = page.locator('[data-slot="status-badge"]').filter({ visible: true }).first();
  await expect(notice).toBeVisible();
  await expect(badge).toBeVisible();
  const colors = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const pixel = () => Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    const background = (element: Element) => {
      const ancestors: Element[] = [];
      for (let current: Element | null = element; current; current = current.parentElement) ancestors.unshift(current);
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1, 1);
      for (const ancestor of ancestors) { ctx.fillStyle = getComputedStyle(ancestor).backgroundColor; ctx.fillRect(0, 0, 1, 1); }
      return pixel();
    };
    const warning = document.querySelector('[data-slot="notice"]')!;
    const status = [...document.querySelectorAll('[data-slot="status-badge"]')].find(el => (el as HTMLElement).offsetWidth > 0)!;
    const warningBg = background(warning), statusBg = background(status);
    ctx.fillStyle = getComputedStyle(status).color; ctx.fillRect(0, 0, 1, 1);
    return { warningBg, statusBg, statusText: pixel() };
  });
  const luminance = (rgb: number[]) => rgb.map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  expect(luminance(colors.warningBg)).toBeLessThan(0.1);
  expect((luminance(colors.statusText) + 0.05) / (luminance(colors.statusBg) + 0.05)).toBeGreaterThan(4.5);
});
