import { test, expect } from './fixture.js';

const customerSession = { user: { id: 'c', email: 'c@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const ownerSession = { user: { id: 'owner', email: 'owner@example.test' }, session: { expiresAt: '2099-01-01T00:00:00Z' } };
const models = [{ id: 'mini', tier: 'regular' }, { id: 'big', tier: 'premium' }];

test('customer chats in the playground, sees tier usage and copies code', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  const sent: Record<string, unknown>[] = [];
  let premium = 5000;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: customerSession });
    if (path === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '100', premium: String(premium), unrestricted: '0' }, availableCredits: '100' } });
    if (path === '/api/playground/completions') {
      const body = request.postDataJSON();
      sent.push(body);
      if (body.model === 'mini') return route.fulfill({ status: 402, json: { error: { message: 'Insufficient balance' } } });
      premium -= 20;
      return route.fulfill({ json: { id: 'x', model: body.model, choices: [{ message: { role: 'assistant', content: `reply ${sent.length}` }, finish_reason: sent.length === 3 ? 'length' : 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }, kips: { tier: 'premium', latencyMs: 1234 } } });
    }
    return route.fulfill({ status: 404 });
  });

  await page.goto('/playground');
  await expect(page.getByRole('heading', { name: 'Playground' })).toBeVisible();
  const select = page.getByRole('combobox', { name: 'Model' });
  await expect(select).toContainText('mini');
  await expect(page.getByTestId('selected-tier')).toHaveText('Uses Regular tokens (100 left)');

  // Regular tier short: a clear error, the draft is kept.
  await page.getByLabel('Message').fill('hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('alert')).toContainText("Not enough tokens in this model's tier");
  await expect(page.getByLabel('Message')).toHaveValue('hello');

  // Switch to the premium model; system prompt + multi-turn history are sent.
  await select.click();
  await page.getByRole('option', { name: 'big · Premium' }).click();
  await expect(page.getByTestId('selected-tier')).toHaveText('Uses Premium tokens (5,000 left)');
  await page.getByLabel('System prompt (optional)').fill('be brief');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('turn-assistant')).toHaveCount(1);
  await expect(page.getByTestId('turn-assistant').first()).toContainText('reply 2');
  await expect(page.getByTestId('reply-usage').first()).toContainText('7 in · 3 out · 10 tokens processed');
  await expect(page.getByTestId('reply-usage').first()).toContainText('Premium');
  await expect(page.getByTestId('reply-usage').first()).toContainText('1.2 s');
  await expect(page.getByLabel('Message')).toHaveValue('');
  await expect(page.getByTestId('selected-tier')).toHaveText('Uses Premium tokens (4,980 left)');
  expect(sent.at(-1)).toEqual({ model: 'big', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hello' }] });

  await page.getByLabel('Message').fill('more');
  await page.getByLabel('Message').press('Control+Enter');
  await expect(page.getByTestId('turn-assistant')).toHaveCount(2);
  expect(sent.at(-1)).toEqual({ model: 'big', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hello' }, { role: 'assistant', content: 'reply 2' }, { role: 'user', content: 'more' }] });
  await expect(page.getByText('Cut off at the output limit')).toBeVisible();

  // Copy as code reflects the model and conversation, never contains a real key.
  const snippet = page.getByTestId('code-snippet');
  await expect(snippet).toContainText('/v1/chat/completions');
  await expect(snippet).toContainText('"model": "big"');
  await expect(snippet).toContainText('$KIPS_API_KEY');
  await page.getByRole('button', { name: 'Python' }).click();
  await expect(snippet).toContainText('from openai import OpenAI');
  await expect(snippet).toContainText('model="big"');
  await page.getByRole('button', { name: 'Node.js' }).click();
  await expect(snippet).toContainText("import OpenAI from 'openai'");

  await page.getByRole('button', { name: 'Clear chat' }).click();
  await expect(page.getByTestId('turn-assistant')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('customer sees the Playground link; it is a client-side route', async ({ page }) => {
  let documents = 0;
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: customerSession });
    if (path === '/api/account') return route.fulfill({ json: { id: 'c', email: 'c@example.test', isOwner: false, models } });
    if (path === '/api/balance') return route.fulfill({ json: { balances: { regular: '0', premium: '0', unrestricted: '0' }, availableCredits: '0' } });
    if (path === '/api/keys') return route.fulfill({ json: [] });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Playground' }).click();
  await expect(page.getByRole('heading', { name: 'Playground' })).toBeVisible();
  expect(documents).toBe(1);
});

test('owner tests a model from Owner models and sees the log', async ({ page }) => {
  const tests: Record<string, unknown>[] = [];
  const connection = { tier: 'regular', baseURL: 'https://omni.example.test/v1', apiKeyLast4: '0001', allowInsecureHttp: false, inputBound: 16000, outputBound: 4000, models: ['mini', 'broken'], modelsRefreshedAt: '2025-01-01T00:00:00Z', lastError: null, lastCheckedAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z' };
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/get-session') return route.fulfill({ json: ownerSession });
    if (path === '/api/account') return route.fulfill({ json: { id: 'owner', email: 'owner@example.test', isOwner: true, models: [{ id: 'kips/reg/mini', tier: 'regular' }, { id: 'kips/reg/broken', tier: 'regular' }] } });
    if (path === '/api/owner/prices') return route.fulfill({ json: [] });
    if (path === '/api/owner/upstreams') return route.fulfill({ json: { available: true, envOverride: false, customerTier: 'regular', duplicates: [], tiers: [{ tier: 'regular', connection }, { tier: 'premium', connection: null }, { tier: 'unrestricted', connection: null }] } });
    if (path === '/api/owner/model-tests' && request.method() === 'POST') {
      const { model } = request.postDataJSON();
      const result = model === 'kips/reg/mini'
        ? { id: `t${tests.length}`, tier: 'regular', model, ok: true, latencyMs: 812, inputTokens: 12, outputTokens: 2, finishReason: 'stop', reply: 'OK' }
        : { id: `t${tests.length}`, tier: 'regular', model, ok: false, latencyMs: 30, error: 'OmniRoute returned an error (HTTP 404)' };
      tests.unshift({ ...result, replyPreview: (result as { reply?: string }).reply ?? null, createdAt: '2025-01-01T00:00:00Z' });
      return route.fulfill({ json: result });
    }
    if (path === '/api/owner/model-tests') return route.fulfill({ json: { items: tests } });
    return route.fulfill({ status: 404 });
  });
  await page.goto('/owner/models');
  await page.getByRole('button', { name: 'Test kips/reg/mini' }).click();
  await expect(page.getByTestId('test-result-kips/reg/mini')).toContainText('Works');
  await expect(page.getByTestId('test-result-kips/reg/mini')).toContainText('12 in / 2 out');
  await expect(page.getByTestId('test-result-kips/reg/mini')).toContainText('“OK”');
  await page.getByRole('button', { name: 'Test kips/reg/broken' }).click();
  await expect(page.getByTestId('test-result-kips/reg/broken')).toContainText('Failed');
  await expect(page.getByTestId('test-result-kips/reg/broken')).toContainText('HTTP 404');
  const log = page.getByRole('list', { name: 'Recent model tests' });
  await expect(log.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('not charged to any customer')).toBeVisible();
});
