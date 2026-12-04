import { test, expect } from './fixture.js';

const session = { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };

type FixtureAlert = {
  id: string;
  kind: 'model_degraded' | 'upstream_unreachable' | 'payment_waiting' | 'negative_balance' | 'overage_spike' | 'test_failed' | 'payment_fee_shortfall';
  dedupe_key: string;
  payload: Record<string, unknown>;
  created_at: string;
  acknowledged_at: string | null;
  telegram_sent_at: string | null;
  telegram_attempts: number;
};

const alerts: FixtureAlert[] = [
  {
    id: 'alert-new', kind: 'model_degraded', dedupe_key: 'gpt-mini:premium',
    payload: { model: 'gpt-mini', tier: 'premium', consecutiveFailures: 5, error: 'connection timeout' },
    created_at: '2025-01-02T00:00:00Z', acknowledged_at: null, telegram_sent_at: null, telegram_attempts: 0,
  },
  {
    id: 'alert-payment', kind: 'payment_waiting', dedupe_key: 'KP-ORDER001',
    payload: { orderReference: 'KP-ORDER001', amountIdr: 10137, customerEmailMasked: 'c***@e***.test' },
    created_at: '2025-01-01T00:00:00Z', acknowledged_at: null, telegram_sent_at: null, telegram_attempts: 0,
  },
  {
    id: 'alert-old', kind: 'upstream_unreachable', dedupe_key: 'regular',
    payload: { tier: 'regular', error: 'upstream unavailable' },
    created_at: '2024-12-31T00:00:00Z', acknowledged_at: '2025-01-01T01:00:00Z', telegram_sent_at: null, telegram_attempts: 0,
  },
];

function ownerAccount() {
  return { id: 'owner', email: 'owner@example.test', isOwner: true, models: [] };
}

function cloneAlerts() {
  return alerts.map(alert => ({ ...alert, payload: { ...alert.payload } }));
}

test('owner saves alert settings and cannot save a negative threshold', async ({ page }) => {
  const defaults = { overageSpikeTokens: 100000, overageAlertsEnabled: true, negativeBalanceAlertsEnabled: true };
  const posts: unknown[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: ownerAccount() });
    if (path === '/api/owner/alerts') return route.fulfill({ json: { alerts: [] } });
    if (path === '/api/owner/alert-settings') {
      if (request.method() === 'POST') {
        posts.push(request.postDataJSON());
        return route.fulfill({ status: 201, json: { current: request.postDataJSON() } });
      }
      return route.fulfill({ json: { current: null, defaults } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/alerts');
  const threshold = page.getByLabel('Overage alert threshold (tokens charged)');
  await expect(threshold).toHaveValue('100000');
  await expect(page.getByLabel('Large overage alerts')).toBeChecked();
  await expect(page.getByLabel('Negative balance alerts')).toBeChecked();
  await page.getByLabel('Large overage alerts').uncheck();
  await page.getByLabel('Negative balance alerts').uncheck();
  await threshold.fill('250');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Alert settings saved.')).toBeVisible();
  expect(posts).toEqual([{ overageSpikeTokens: 250, overageAlertsEnabled: false, negativeBalanceAlertsEnabled: false }]);
  await threshold.fill('-1');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Enter a whole number from 0 to 1000000000000.')).toBeVisible();
  expect(posts).toHaveLength(1);
});

test('owner reviews, acknowledges, and filters alerts', async ({ page }) => {
  const state = cloneAlerts();
  const requests: { method: string; path: string }[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    requests.push({ method: request.method(), path: `${path}${url.search}` });
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: ownerAccount() });
    if (path === '/api/owner/alerts' && request.method() === 'GET') {
      const includeAcknowledged = url.searchParams.get('include') === 'all';
      return route.fulfill({ json: { alerts: state.filter(alert => includeAcknowledged || alert.acknowledged_at === null) } });
    }
    if (path.startsWith('/api/owner/alerts/') && path.endsWith('/ack') && request.method() === 'POST') {
      const id = path.split('/').at(-2)!;
      const alert = state.find(item => item.id === id);
      if (alert && !alert.acknowledged_at) alert.acknowledged_at = '2025-01-02T01:00:00Z';
      return route.fulfill({ json: { acknowledged: !!alert } });
    }
    if (path === '/api/owner/alerts/ack-all' && request.method() === 'POST') {
      let count = 0;
      for (const alert of state) if (!alert.acknowledged_at) { alert.acknowledged_at = '2025-01-02T01:00:00Z'; count++; }
      return route.fulfill({ json: { acknowledged: count } });
    }
    if (path === '/api/auth/sign-out') return route.fulfill({ json: {} });
    return route.fulfill({ status: 404 });
  });

  await page.goto('/owner/alerts');
  await expect(page.getByRole('heading', { name: 'Owner alerts' })).toBeVisible();
  await expect(page.getByTestId('alert-alert-new')).toBeVisible();
  await expect(page.getByTestId('alert-alert-payment')).toBeVisible();
  await expect(page.getByTestId('alert-alert-old')).toHaveCount(0);
  await expect(page.getByTestId('alert-alert-new')).toContainText('model degraded');
  await expect(page.getByTestId('alert-alert-new')).toContainText('gpt-mini');
  await expect(page.getByTestId('alert-alert-new')).toContainText('connection timeout');
  await expect(page.getByTestId('alert-alert-payment')).toContainText('amountIdr: 10137');

  await page.getByTestId('alert-alert-new').getByRole('button', { name: 'Acknowledge' }).click();
  await expect(page.getByTestId('alert-alert-new')).toHaveCount(0);
  expect(requests).toContainEqual({ method: 'POST', path: '/api/owner/alerts/alert-new/ack' });

  await page.getByRole('button', { name: 'Acknowledge all' }).click();
  await expect(page.getByText('No open alerts')).toBeVisible();
  expect(requests).toContainEqual({ method: 'POST', path: '/api/owner/alerts/ack-all' });

  await page.getByLabel('Show acknowledged').check();
  await expect(page.getByTestId('alert-alert-new')).toBeVisible();
  await expect(page.getByTestId('alert-alert-payment')).toBeVisible();
  await expect(page.getByTestId('alert-alert-old')).toBeVisible();
  await expect(page.getByTestId('alert-alert-new')).toContainText('Acknowledged');
  expect(requests).toContainEqual({ method: 'GET', path: '/api/owner/alerts?include=all' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('owner displays payment fee shortfall details', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: session });
    if (path === '/api/account') return route.fulfill({ json: ownerAccount() });
    if (path === '/api/owner/alerts') return route.fulfill({ json: { alerts: [{
      id: 'alert-fee-shortfall', kind: 'payment_fee_shortfall', dedupe_key: 'KP-ABCD1234',
      payload: { orderReference: 'KP-ABCD1234', feeIdr: 300, surchargeIdr: 200 },
      created_at: '2025-01-02T00:00:00Z', acknowledged_at: null, telegram_sent_at: null, telegram_attempts: 0,
    }] } });
    if (path === '/api/owner/alert-settings') return route.fulfill({ json: { current: null, defaults: { overageSpikeTokens: 100000, overageAlertsEnabled: true, negativeBalanceAlertsEnabled: true } } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/alerts');
  const alert = page.getByTestId('alert-alert-fee-shortfall');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('payment fee shortfall');
  await expect(alert).toContainText('KP-ABCD1234');
  await expect(alert).toContainText('feeIdr: 300');
  await expect(alert).toContainText('surchargeIdr: 200');
});

test('owner alerts disappear when the session changes during revalidation', async ({ page }) => {
  let signedIn = true;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: signedIn ? session : null });
    if (path === '/api/account') return route.fulfill({ json: ownerAccount() });
    if (path === '/api/owner/alerts') return route.fulfill({ json: { alerts: [alerts[0]] } });
    return route.fulfill({ status: 404 });
  });

  await page.goto('/owner/alerts');
  await expect(page.getByText('gpt-mini')).toBeVisible();
  signedIn = false;
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(1050);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('gpt-mini')).toHaveCount(0);
});
