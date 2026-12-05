import assert from 'node:assert/strict';
import { readdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../../apps/api/src/config.js';
import { startServer } from '../../apps/api/src/server.js';
import { defaultPricesPath, loadDefaultPrices } from '../../apps/api/src/billing/default-prices.js';

const databaseURL = process.env.TEST_DATABASE_URL;
if (!databaseURL) throw new Error('TEST_DATABASE_URL must point to a fresh disposable database');

const origin = 'http://127.0.0.1';
const config = loadConfig({
  NODE_ENV: 'test',
  KIPS_PUBLIC_URL: origin,
  KIPS_ALLOW_HTTP_ORIGIN: '1',
  DATABASE_URL: databaseURL,
  KIPS_AUTH_SECRET: 'a'.repeat(32),
  KIPS_UPSTREAM_SECRET: 'b'.repeat(32),
  KIPS_OWNER_EMAIL: 'owner@example.test',
  KIPS_ALLOW_NO_EMAIL: '1',
  KIPS_OWNER_POLL_MS: '100',
  KIPS_PORT: '0',
  KIPS_HOST: '127.0.0.1',
  KIPS_TOPUP_MIN_IDR: '10000',
  KIPS_TOPUP_MAX_IDR: '5000000',
  KIPS_TOPUP_PRESETS: '20000',
});

test('seed configuration requires URL without exposing the key', () => {
  const key = randomUUID();
  assert.throws(() => loadConfig({ KIPS_PUBLIC_URL: origin, KIPS_ALLOW_HTTP_ORIGIN: '1', DATABASE_URL: databaseURL, KIPS_AUTH_SECRET: 'a'.repeat(32), KIPS_UPSTREAM_SECRET: 'b'.repeat(32), KIPS_OWNER_EMAIL: 'owner@example.test', KIPS_SEED_UPSTREAM_REGULAR_KEY: key }), e => e instanceof Error && e.message.includes('KIPS_SEED_UPSTREAM_URL') && !e.message.includes(key));
});

test('invalid default prices stop startup with the file and entry in the error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kips-prices-'));
  const path = join(dir, 'bad.json');
  const previous = process.env.KIPS_DEFAULT_PRICES_FILE;
  const database = new pg.Pool({ connectionString: databaseURL });
  try {
    await writeFile(path, JSON.stringify({ regular: { bad: 'x4' } }));
    process.env.KIPS_DEFAULT_PRICES_FILE = path;
    await assert.rejects(startServer(config, { database }), (error: Error) => error.message.includes(path) && error.message.includes('regular.bad'));
  } finally {
    if (previous === undefined) delete process.env.KIPS_DEFAULT_PRICES_FILE;
    else process.env.KIPS_DEFAULT_PRICES_FILE = previous;
    await database.end();
    await rm(dir, { recursive: true, force: true });
  }
});

test('production server serves the portal, gates Google and resolves the owner lazily', { timeout: 30_000 }, async () => {
  const database = new pg.Pool({ connectionString: databaseURL, max: 20 });
  const messages: { to: string; subject: string; url: string }[] = [];
  const mailer = {
    async send(to: string, subject: string, url: string) {
      messages.push({ to, subject, url });
    },
  };
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    server = await startServer(config, { database, mailer });
    assert.equal(Number((await database.query('SELECT count(*) AS count FROM billing_price')).rows[0].count), 0);
    const root = server.address;
    const jsonHeaders = { 'content-type': 'application/json', origin };
    const post = (path: string, body: object, cookie = '') => fetch(root + path, {
      method: 'POST',
      headers: { ...jsonHeaders, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
      redirect: 'manual',
    });
    const get = (path: string, cookie = '') => fetch(root + path, { headers: cookie ? { cookie } : undefined });

    assert.equal((await get('/healthz')).status, 200);
    assert.deepEqual(await (await get('/healthz')).json(), { status: 'ok' });
    assert.equal((await get('/readyz')).status, 200);

    const portal = await get('/');
    assert.equal(portal.status, 200);
    assert.match(await portal.text(), /<html/i);
    assert.match(portal.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(portal.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(portal.headers.get('x-frame-options'), 'DENY');

    const assets = await readdir(new URL('../../dist/web/assets/', import.meta.url));
    const javascript = assets.find(name => name.endsWith('.js'));
    assert.ok(javascript, 'portal build must contain a JavaScript asset');
    const asset = await get(`/assets/${javascript}`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
    assert.equal(asset.headers.get('content-type')?.split(';')[0], 'application/javascript');
    assert.equal((await get('/nope')).status, 404);

    const social = await post('/api/auth/sign-in/social', { provider: 'google', callbackURL: `${origin}/` });
    assert.equal(social.status, 503);
    assert.deepEqual(await social.json(), { error: 'Google login is not configured' });

    const preOwner = await post('/api/auth/sign-up/email', {
      name: 'Customer',
      email: 'customer@example.test',
      password: 'fixture-password-123',
    });
    assert.equal(preOwner.status, 200);
    const customerVerification = messages.findLast(message => message.to === 'customer@example.test');
    assert.ok(customerVerification);
    const customerVerificationURL = new URL(customerVerification.url);
    assert.ok((await get(`${customerVerificationURL.pathname}${customerVerificationURL.search}`)).status < 400);
    const customerLogin = await post('/api/auth/sign-in/email', {
      email: 'customer@example.test',
      password: 'fixture-password-123',
    });
    assert.equal(customerLogin.status, 200);
    const customerCookie = customerLogin.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
    assert.equal((await get('/api/owner/prices', customerCookie)).status, 403);

    const ownerSignup = await post('/api/auth/sign-up/email', {
      name: 'Owner',
      email: 'owner@example.test',
      password: 'fixture-password-123',
    });
    assert.equal(ownerSignup.status, 200);
    const ownerVerification = messages.findLast(message => message.to === 'owner@example.test');
    assert.ok(ownerVerification);
    const ownerVerificationURL = new URL(ownerVerification.url);
    assert.ok((await get(`${ownerVerificationURL.pathname}${ownerVerificationURL.search}`)).status < 400);
    const ownerLogin = await post('/api/auth/sign-in/email', {
      email: 'owner@example.test',
      password: 'fixture-password-123',
    });
    assert.equal(ownerLogin.status, 200);
    const ownerCookie = ownerLogin.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');

    let account: { isOwner: boolean } | undefined;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      account = await (await get('/api/account', ownerCookie)).json() as { isOwner: boolean };
      if (account.isOwner) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(account?.isOwner, true);
    // Expect every model in the bundled defaults file, so editing the list does not break this test.
    const expectedPrices = (await loadDefaultPrices(defaultPricesPath({}))).length;
    assert.ok(expectedPrices > 0);
    let priceCount = 0;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      priceCount = Number((await database.query('SELECT count(*) AS count FROM billing_price')).rows[0].count);
      if (priceCount === expectedPrices) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(priceCount, expectedPrices);
    assert.equal((await get('/api/owner/alerts', ownerCookie)).status, 200);
    assert.equal((await get('/api/owner/alerts', customerCookie)).status, 403);
    assert.equal((await get('/api/owner/alerts')).status, 401);
    const noOrigin = await fetch(root + '/api/owner/alerts/ack-all', { method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noOrigin.status, 403);
    assert.equal((await post('/api/owner/alerts/ack-all', {}, ownerCookie)).status, 200);

    const quote = await post('/api/payments/quote', { amountIdr: 20000, tier: 'regular' }, customerCookie);
    assert.equal(quote.status, 200);
    const quoteBody = await quote.json() as { quoteId: string };
    const order = await post('/api/payments/orders', { quoteId: quoteBody.quoteId }, customerCookie);
    assert.equal(order.status, 503);
    assert.deepEqual(await order.json(), { error: 'payments_unavailable' });

    await server.close();
    const dir = await mkdtemp(join(tmpdir(), 'kips-existing-owner-'));
    const previous = process.env.KIPS_DEFAULT_PRICES_FILE;
    const key = randomUUID();
    const fake = createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401).end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'startup-seeded' }] }));
    });
    fake.listen({ host: '127.0.0.1', port: 0 });
    await once(fake, 'listening');
    const fakeAddress = fake.address();
    if (!fakeAddress || typeof fakeAddress === 'string') throw new Error('No fake address');
    try {
      const path = join(dir, 'prices.json');
      await writeFile(path, JSON.stringify({ regular: { 'startup-only-model': '1' } }));
      process.env.KIPS_DEFAULT_PRICES_FILE = path;
      server = await startServer({ ...config, seedUpstream: { baseURL: `http://127.0.0.1:${fakeAddress.port}`, keys: { regular: key, premium: randomUUID(), unrestricted: undefined } } }, { database, mailer });
      assert.deepEqual((await database.query('SELECT models FROM upstream_tier WHERE tier=$1', ['regular'])).rows[0].models, ['startup-seeded']);
      assert.equal(Number((await database.query("SELECT count(*) AS count FROM billing_price WHERE model='startup-only-model'")).rows[0].count), 1);
    } finally {
      if (previous === undefined) delete process.env.KIPS_DEFAULT_PRICES_FILE;
      else process.env.KIPS_DEFAULT_PRICES_FILE = previous;
      await rm(dir, { recursive: true, force: true });
      await new Promise<void>((resolve, reject) => fake.close(error => error ? reject(error) : resolve()));
    }
    assert.equal((await fetch(server.address + '/healthz')).status, 200);
  } finally {
    await server?.close();
    await database.end();
  }
});
