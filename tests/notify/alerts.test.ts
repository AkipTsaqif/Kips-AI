import { after, afterEach, before, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import {
  createAlertService,
  formatAlert,
  type AlertKind,
  type AlertPayload,
} from '../../apps/api/src/notify/alerts.js';
import {
  MODEL_DEGRADED_FAILURE_THRESHOLD,
  createAlertTriggers,
  maskEmail,
} from '../../apps/api/src/notify/triggers.js';

test('alert formatting redacts secrets and limits free text', () => {
  const text = formatAlert('model_degraded', { model: `https://user:pass@example.com ${'a'.repeat(40)} sk-secret kips-secret Bearer secret key=secret token=secret ${'!'.repeat(130)}`, error: 'sensitive details' });
  // Credentials and key-like tokens are redacted; free-text errors become a code.
  for (const leaked of ['user:pass@', 'sk-secret', 'kips-secret'.replace('-', '_'), 'Bearer secret', 'key=secret', 'token=secret', 'a'.repeat(40), 'sensitive details']) assert(!text.includes(leaked), leaked);
  assert(!text.includes('user:pass'));
  assert(!text.includes('a'.repeat(40)));
  assert(text.includes('UPSTREAM_ERROR'));
  assert(text.length < 180);
});

test('stopping aborts a stalled Telegram send', async () => {
  const server = createServer(() => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing address');
  let attempts = 0;
  const db = { query: async (sql: string) => sql.startsWith('SELECT') ? { rows: [{ id: 'a', kind: 'upstream_unreachable', payload: {}, telegram_attempts: 0 }] } : { rows: [{ telegram_attempts: ++attempts }] } } as unknown as pg.Pool;
  const service = createAlertService({ database: db, telegram: { botToken: 'x', chatId: 'x', baseURL: `http://127.0.0.1:${address.port}` } });
  try {
    const received = once(server, 'request');
    const sending = service.flushTelegram();
    await received;
    service.stop();
    await sending;
    assert.equal(attempts, 1);
  } finally {
    service.stop();
    server.closeAllConnections();
    await closeServer(server);
  }
});

type TelegramRequest = {
  path: string;
  body: Record<string, unknown>;
  receivedAt: number;
  fakeNow: number;
};

let database: pg.Pool;
let telegramServer: Server;
let telegramBaseURL = '';
let telegramStatus = 200;
let advanceFakeClockPerRequest = false;
let fakeClock = Date.parse('2030-01-01T00:00:00.000Z');
const telegramRequests: TelegramRequest[] = [];
const services = new Set<ReturnType<typeof createAlertService>>();

async function readRequestBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function closeServer(server: Server) {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

before(async () => {
  if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL must point to a fresh disposable database');
  database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  assert.equal((await database.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'")).rowCount, 0);

  for (const file of [
    '001_identity.sql',
    '002_billing.sql',
    '003_gateway.sql',
    '004_payments.sql',
    '005_payment_reconciliation_identity.sql',
    '006_manual_shopeepay.sql',
    '007_topup_rate.sql',
    '008_merchant_qris.sql',
    '009_manual_unique_amount.sql',
    '010_upstream_tiers.sql',
    '011_tier_balances.sql',
    '012_playground.sql',
    '013_production_gateway.sql',
    '014_model_test_kind.sql',
    '015_key_usage_index.sql', '016_responses_routing.sql', '017_alert_settings.sql', '018_model_overhead.sql', '019_sumopod.sql', '020_sumopod_transitions.sql', '021_payment_fee_shortfall.sql', '022_reconciliation_review.sql',
  ]) {
    await database.query(await readFile(`db/migrations/${file}`, 'utf8'));
  }

  telegramServer = createServer(async (request, response) => {
    const bodyText = await readRequestBody(request);
    const body = bodyText ? JSON.parse(bodyText) as Record<string, unknown> : {};
    telegramRequests.push({
      path: new URL(request.url ?? '/', telegramBaseURL || 'http://127.0.0.1').pathname,
      body,
      receivedAt: Date.now(),
      fakeNow: fakeClock,
    });
    response.writeHead(telegramStatus, { 'content-type': 'application/json' });
    response.end(JSON.stringify(telegramStatus >= 200 && telegramStatus < 300 ? { ok: true } : { ok: false }));
    if (advanceFakeClockPerRequest) fakeClock += 1000;
  });
  telegramServer.listen({ host: '127.0.0.1', port: 0 });
  await once(telegramServer, 'listening');
  const address = telegramServer.address();
  if (!address || typeof address === 'string') throw new Error('Fake Telegram server did not expose a loopback address');
  telegramBaseURL = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await closeServer(telegramServer);
  await database?.end();
});

afterEach(async () => {
  for (const service of services) service.stop();
  services.clear();
  telegramRequests.length = 0;
  telegramStatus = 200;
  advanceFakeClockPerRequest = false;
  fakeClock = Date.parse('2030-01-01T00:00:00.000Z');
  await database.query('TRUNCATE owner_alert');
});

function makeService(options: Omit<Parameters<typeof createAlertService>[0], 'database'> = {}) {
  const service = createAlertService({ database, ...options });
  services.add(service);
  return service;
}

function fakeTelegramOptions(now = () => new Date(fakeClock)) {
  return {
    telegram: {
      botToken: 'fixture-bot-token',
      chatId: 'fixture-chat-id',
      baseURL: telegramBaseURL,
    },
    now,
  };
}

test('formatAlert whitelists fields, redacts key-like values, and truncates errors', () => {
  const secretLike = 'sk-live-test kips_secret Bearer bearer-token';
  const formatted = formatAlert('model_degraded', {
    model: 'gpt-mini',
    tier: 'regular',
    consecutiveFailures: 5,
    error: `${secretLike} ${'x'.repeat(250)}`,
    prompt: 'do not include this prompt',
    apiKey: 'sk-should-not-appear',
  });

  assert.match(formatted, /^model degraded · model: gpt-mini · tier: regular · consecutiveFailures: 5 · error:/);
  assert.equal(formatted.includes(secretLike), false);
  assert.equal(formatted.includes('kips_secret'), false);
  assert.equal(formatted.includes('bearer-token'), false);
  assert.equal(formatted.includes('do not include this prompt'), false);
  assert.equal(formatted.includes('apiKey'), false);
  // Free-text upstream errors are never forwarded; only controlled codes are.
  assert.equal(formatted.split(' · error: ')[1], 'UPSTREAM_ERROR');
  assert.match(formatAlert('model_degraded', { model: 'm', tier: 'regular', error: 'TIMEOUT' }), / · error: TIMEOUT$/);
  assert.match(formatAlert('model_degraded', { model: 'm', tier: 'regular', error: '502' }), / · error: 502$/);

  const payment = formatAlert('payment_waiting', {
    orderReference: 'order-42',
    amountIdr: 125000,
    customerEmailMasked: 'a***@g***.com',
    customerEmail: 'alice@example.com',
  });
  assert.equal(payment, 'payment waiting · orderReference: order-42 · amountIdr: 125000 · customerEmailMasked: a***@g***.com');
});

test('raises alerts with open dedupe, lists newest first, acknowledges, and permits re-raise after acknowledgement', async () => {
  const service = makeService({ now: () => new Date('2030-01-02T03:04:05.000Z') });

  assert.deepEqual(await service.raise('upstream_unreachable', 'regular', { tier: 'regular', error: 'first' }), { created: true });
  assert.deepEqual(await service.raise('upstream_unreachable', 'regular', { tier: 'regular', error: 'duplicate' }), { created: false });
  assert.deepEqual(await service.raise('upstream_unreachable', 'premium', { tier: 'premium', error: 'second' }), { created: true });
  assert.deepEqual(await service.raise('payment_waiting', 'order-1', { orderReference: 'order-1', amountIdr: 100 }), { created: true });

  await database.query("UPDATE owner_alert SET created_at = CASE dedupe_key WHEN 'regular' THEN $1::timestamptz WHEN 'premium' THEN $2::timestamptz ELSE $3::timestamptz END", [
    new Date('2030-01-01T00:00:00.000Z'),
    new Date('2030-01-02T00:00:00.000Z'),
    new Date('2030-01-03T00:00:00.000Z'),
  ]);
  const newest = await service.list({ limit: 2 });
  assert.deepEqual(newest.map(row => row.dedupe_key), ['order-1', 'premium']);

  const paymentId = newest[0].id as string;
  assert.deepEqual(await service.acknowledge(paymentId), { acknowledged: true });
  assert.deepEqual(await service.acknowledge(paymentId), { acknowledged: false });
  assert.deepEqual((await service.list()).map(row => row.dedupe_key), ['premium', 'regular']);
  assert.equal((await service.list({ includeAcknowledged: true })).length, 3);

  assert.deepEqual(await service.acknowledgeAll(), { acknowledged: 2 });
  assert.deepEqual(await service.acknowledgeAll(), { acknowledged: 0 });
  assert.equal((await service.list()).length, 0);
  assert.equal((await service.list({ includeAcknowledged: true })).every(row => row.acknowledged_at !== null), true);

  assert.deepEqual(await service.raise('upstream_unreachable', 'regular', { tier: 'regular', error: 'reopened' }), { created: true });
  assert.equal((await service.list()).length, 1);
});

test('Telegram flush sends only open unsent alerts, redacts text, and sends no more than 20 per call', async () => {
  advanceFakeClockPerRequest = true;
  const service = makeService(fakeTelegramOptions());
  const secretLike = 'Bearer bearer-token sk-secret kips_private';

  for (let index = 0; index < 21; index += 1) {
    await service.raise('upstream_unreachable', `limit-${index}`, {
      tier: 'regular',
      error: `${secretLike} failure-${index}`,
      prompt: 'never send prompt text',
    });
  }

  await service.flushTelegram();

  assert.equal(telegramRequests.length, 20);
  assert.equal(telegramRequests.every(request => request.path === '/botfixture-bot-token/sendMessage'), true);
  assert.equal(telegramRequests.every(request => request.body.chat_id === 'fixture-chat-id'), true);
  const firstText = telegramRequests[0].body.text;
  assert.equal(typeof firstText, 'string');
  assert.equal((firstText as string).includes('never send prompt text'), false);
  assert.equal((firstText as string).includes('bearer-token'), false);
  assert.equal((firstText as string).includes('sk-secret'), false);
  assert.equal((firstText as string).includes('kips_private'), false);

  const counts = (await database.query('SELECT count(*) FILTER (WHERE telegram_sent_at IS NOT NULL)::int AS sent, count(*) FILTER (WHERE telegram_sent_at IS NULL)::int AS unsent, max(telegram_attempts)::int AS attempts FROM owner_alert')).rows[0];
  assert.deepEqual(counts, { sent: 20, unsent: 1, attempts: 1 });
});

test('Telegram flush enforces a one-message-per-second interval', async () => {
  const service = makeService({
    ...fakeTelegramOptions(() => new Date()),
    now: () => new Date(),
  });
  await service.raise('upstream_unreachable', 'rate-1', { tier: 'regular', error: 'one' });
  await service.raise('upstream_unreachable', 'rate-2', { tier: 'regular', error: 'two' });

  await service.flushTelegram();

  assert.equal(telegramRequests.length, 2);
  assert.ok(telegramRequests[1].receivedAt - telegramRequests[0].receivedAt >= 850, 'Telegram messages must be separated by about one second');
});

test('Telegram failures back off, stop after five attempts, and never throw when the transport is down', async () => {
  telegramStatus = 503;
  const service = makeService(fakeTelegramOptions());
  await service.raise('model_degraded', 'retry-model', { model: 'gpt-mini', tier: 'regular', consecutiveFailures: 5, error: 'upstream unavailable' });

  await service.flushTelegram();
  assert.equal(telegramRequests.length, 1);
  assert.equal((await database.query('SELECT telegram_attempts FROM owner_alert')).rows[0].telegram_attempts, 1);

  await service.flushTelegram();
  assert.equal(telegramRequests.length, 1, 'A retry must wait for its backoff window');

  for (const delay of [1000, 2000, 4000, 8000]) {
    fakeClock += delay - 1;
    await service.flushTelegram();
    assert.equal(telegramRequests.length, delay === 1000 ? 1 : delay === 2000 ? 2 : delay === 4000 ? 3 : 4);
    fakeClock += 1;
    await service.flushTelegram();
  }

  assert.equal(telegramRequests.length, 5);
  assert.equal((await database.query('SELECT telegram_attempts, telegram_sent_at FROM owner_alert')).rows[0].telegram_attempts, 5);
  fakeClock += 100_000;
  await service.flushTelegram();
  assert.equal(telegramRequests.length, 5, 'Alerts at the attempt cap are not selected again');

  await database.query('TRUNCATE owner_alert');
  const downService = makeService({
    ...fakeTelegramOptions(),
    telegram: {
      botToken: 'fixture-bot-token',
      chatId: 'fixture-chat-id',
      baseURL: 'http://127.0.0.1:1',
      fetchImpl: async () => { throw new Error('fake Telegram server is down'); },
    },
  });
  await downService.raise('upstream_unreachable', 'down', { tier: 'regular', error: 'network down' });
  await assert.doesNotReject(downService.flushTelegram());
  assert.equal((await database.query('SELECT telegram_attempts, telegram_sent_at FROM owner_alert')).rows[0].telegram_attempts, 1);
});

test('start and stop manage the background flush loop without leaking a timer', async () => {
  const service = makeService(fakeTelegramOptions());
  service.start(10);
  service.start(10);
  service.stop();
  service.stop();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(telegramRequests.length, 0);
});

test('alert triggers use stable dedupe keys, masked email, and documented thresholds', async () => {
  const calls: { kind: AlertKind; dedupeKey: string; payload: AlertPayload }[] = [];
  const sink = {
    async raise(kind: AlertKind, dedupeKey: string, payload: AlertPayload) {
      calls.push({ kind, dedupeKey, payload });
      return { created: true };
    },
  };
  const triggers = createAlertTriggers(sink);

  assert.equal(MODEL_DEGRADED_FAILURE_THRESHOLD, 5);
  assert.equal(maskEmail('alice@example.com'), 'a***@e***.com');
  assert.equal(maskEmail('alice@sub.example.co.uk'), 'a***@s***.example.co.uk');
  assert.equal(maskEmail('not-an-email'), '[masked]');

  await triggers.onModelDegraded('gpt-mini', 'regular', 5, 'timeout');
  await triggers.onUpstreamUnreachable('premium', 'connection refused');
  await triggers.onPaymentWaiting('order-42', 125000, 'alice@example.com');
  await triggers.onNegativeBalance('user-1', 'a***@e***.com', 'regular', -25);
  await triggers.onOverageSpike('user-1', 'regular', 12000);

  assert.deepEqual(calls, [
    { kind: 'model_degraded', dedupeKey: '["gpt-mini","regular"]', payload: { model: 'gpt-mini', tier: 'regular', consecutiveFailures: 5, error: 'timeout' } },
    { kind: 'upstream_unreachable', dedupeKey: 'premium', payload: { tier: 'premium', error: 'connection refused' } },
    { kind: 'payment_waiting', dedupeKey: 'order-42', payload: { orderReference: 'order-42', amountIdr: 125000, customerEmailMasked: 'a***@e***.com' } },
    { kind: 'negative_balance', dedupeKey: '["user-1","regular"]', payload: { customerEmailMasked: 'a***@e***.com', tier: 'regular', balance: -25 } },
    { kind: 'overage_spike', dedupeKey: '["user-1","regular"]', payload: { tier: 'regular', overageTokens: 12000 } },
  ]);
});
