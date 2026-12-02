import { test, expect } from './fixture.js';

test('desktop workspace navigation, theme and browser history retain one document', async ({ page }) => {
  await page.setViewportSize({width: 1440,height: 900});
  let documents = 0;
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++; });
  await page.route('**/api/auth/get-session', r => r.fulfill({json:{user:{id:'a',email:'demo@example.test'},session:{expiresAt:'2099-01-01T00:00:00Z'}}}));
  await page.route('**/api/owner/prices', r => r.fulfill({status:401,json:{}}));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Your workspace'})).toBeVisible();
  await page.getByRole('button',{name:'Dark',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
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
  await page.goto('/'); const amount=page.getByLabel('Amount (IDR)'); await amount.fill('1234');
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
