import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../../apps/web/src/api.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('history and payment cursors remain opaque and account comes from the cookie', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({ items: [], nextCursor: null }); };
  await api.calls('next/+?'); await api.orders('next/+?');
  assert.deepEqual(requests.map(r => r.url), ['/api/history/calls?limit=20&cursor=next%2F%2B%3F', '/api/payments/orders?limit=20&cursor=next%2F%2B%3F']);
  assert.ok(requests.every(r => r.init?.credentials === 'same-origin' && r.init.cache === 'no-store'));
});

test('manual ShopeePay contracts: claim has no reference, approval sends amount and optional merchant id', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({ status: 'paid' }); };
  await api.claimOrder('order-1');
  await api.approveOwnerOrder('order-1', 10137, 'merchant-record-1');
  await api.approveOwnerOrder('order-2', 10042);
  assert.equal(requests[0].url, '/api/payments/orders/order-1/claim');
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {});
  assert.equal(requests[1].url, '/api/owner/payments/orders/order-1/approve');
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), { amountIdr: 10137, transactionRef: 'merchant-record-1' });
  assert.deepEqual(JSON.parse(String(requests[2].init?.body)), { amountIdr: 10042 });
});

test('quotes and orders use server contracts and fail on unavailable payments', async () => {
  const bodies: unknown[] = [];
  globalThis.fetch = async (_input, init) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({ quoteId: 'q1', amountIdr: 10000, credits: '5', expiresAt: '2030-01-01T00:15:00Z' }); };
  const quote = await api.quote(10000);
  assert.equal(quote.expiresAt, '2030-01-01T00:15:00Z');
  await api.createOrder(quote.quoteId);
  assert.deepEqual(bodies, [{ amountIdr: 10000 }, { quoteId: 'q1' }]);
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await assert.rejects(api.options(), /503/);
});

test('new account, pricing and Google endpoints use their contracts', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({}); };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://example.test' } });
  try {
    await api.account(); await api.prices(); await api.setPrice('model', '1.5'); await api.linkGoogle();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else Reflect.deleteProperty(globalThis, 'location');
  }
  assert.deepEqual(requests.map(r => [r.url, r.init?.method]), [
    ['/api/account', 'GET'], ['/api/owner/prices', 'GET'], ['/api/owner/prices', 'POST'], ['/api/auth/link-social', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(String(requests[2].init?.body)), { model: 'model', multiplier: '1.5' });
  assert.deepEqual(JSON.parse(String(requests[3].init?.body)), { provider: 'google', callbackURL: 'https://example.test' });
});

test('ApiError exposes status and optional server error without changing its message', async () => {
  const { ApiError } = await import('../../apps/web/src/api.js');
  for (const status of [400, 401, 403]) {
    globalThis.fetch = async () => Response.json({ error: 'detail' }, { status });
    await assert.rejects(api.account(), error => error instanceof ApiError && error.status === status && error.serverError === 'detail' && error.message === `Request failed (${status}). Please try again.`);
  }
  globalThis.fetch = async () => new Response('not json', { status: 500 });
  await assert.rejects(api.account(), error => error instanceof ApiError && error.serverError === undefined);
});

test('top-up rate endpoints use the owner contracts', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({}); };
  await api.topupRate(); await api.setTopupRate('premium', 15000); await api.options();
  assert.deepEqual(requests.map(r => [r.url, r.init?.method]), [['/api/owner/topup-rate', 'GET'], ['/api/owner/topup-rate', 'POST'], ['/api/payments/options', 'GET']]);
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), { tier: 'premium', idrPerMillionTokens: 15000 });
});

test('merchant QRIS endpoints use the owner contracts', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({}); };
  await api.merchantQris(); await api.setMerchantQris('static-payload');
  assert.deepEqual(requests.map(r => [r.url, r.init?.method]), [['/api/owner/merchant-qris', 'GET'], ['/api/owner/merchant-qris', 'POST']]);
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), { payload: 'static-payload' });
});

test('owner provider orders use the opaque cursor and return the provider page', async () => {
  const urls: string[] = [];
  const response = { orders: [], nextCursor: 'next' };
  globalThis.fetch = async input => { urls.push(String(input)); return Response.json(response); };
  assert.deepEqual(await api.ownerProviderOrders(), response);
  assert.deepEqual(await api.ownerProviderOrders('next/+?'), response);
  assert.deepEqual(urls, ['/api/owner/payments/provider-orders', '/api/owner/payments/provider-orders?cursor=next%2F%2B%3F']);
});
