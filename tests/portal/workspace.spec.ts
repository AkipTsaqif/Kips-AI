import { test, expect } from './fixture.js';

test('desktop workspace navigation, theme and browser history retain one document', async ({ page }) => {
  await page.setViewportSize({width: 1440,height: 900});
  let documents = 0;
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++; });
  await page.route('**/api/auth/get-session', r => r.fulfill({json:{user:{id:'a',email:'demo@example.test'},session:{expiresAt:'2099-01-01T00:00:00Z'}}}));
  await page.route('**/api/account', r => r.fulfill({json:{id:'a',email:'demo@example.test',isOwner:true,models:['fixture-enabled']}}));
  await page.route('**/api/owner/prices', r => r.fulfill({status:401,json:{}}));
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
    if(path==='/api/balance'){balanceReads++;return r.fulfill({json:{availableCredits:'12'}});}
    if(path==='/api/payments/options')return r.fulfill({json:{minAmountIdr:1,maxAmountIdr:10000,presetAmountsIdr:[500]}});
    return r.fulfill({json:path==='/api/keys'?[]:{items:[],nextCursor:null}});
  });
  await page.goto('/top-up'); const amount=page.getByLabel('Amount (IDR)'); await amount.fill('1234');
  const before=sessionChecks, reads=balanceReads;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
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
      if (path === '/api/balance') return route.fulfill({json:{availableCredits:'0'}});
      if (path === '/api/payments/options') return route.fulfill({json:{presetAmountsIdr:[],minAmountIdr:1,maxAmountIdr:10}});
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
    if (path === '/api/balance') return route.fulfill({json:{availableCredits:'0'}});
    if (path === '/api/payments/options') return route.fulfill({json:{presetAmountsIdr:[],minAmountIdr:1,maxAmountIdr:10}});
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
  await page.getByRole('link',{name:'Top up'}).click();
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
    if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
    if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/');
  const email = page.getByText('a@example.test', { exact: true });
  await expect(email).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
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
      if (path === '/api/balance') return route.fulfill({ json: { availableCredits: '0' } });
      if (path === '/api/payments/options') return route.fulfill({ json: { presetAmountsIdr: [], minAmountIdr: 1, maxAmountIdr: 10 } });
      return route.fulfill({ json: { items: [], nextCursor: null } });
    });
    await page.goto('/');
    await page.getByRole('button', { name: action === 'link-social' ? 'Link Google' : 'Sign out' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect.poll(() => requests).toBe(1);
    user = 'bob'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('bob@example.test', { exact: true })).toBeVisible();
    const before = checks;
    const response = page.waitForResponse(r => r.url().endsWith(`/api/auth/${action}`));
    release(); await (await response).finished(); await page.waitForTimeout(100);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText('Request failed (500). Please try again.')).toHaveCount(0);
    expect(checks).toBe(before);
  });
}
