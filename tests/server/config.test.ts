import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../../apps/api/src/config.js';

const valid = { KIPS_PUBLIC_URL: 'https://kips.example.com', DATABASE_URL: 'postgres://localhost/test', KIPS_AUTH_SECRET: 'a'.repeat(32), KIPS_UPSTREAM_SECRET: 'b'.repeat(32), KIPS_OWNER_EMAIL: 'owner@example.com' };
test('validates required and independent secrets without leaking their values', () => {
  assert.throws(() => loadConfig({ ...valid, KIPS_AUTH_SECRET: '' }), /KIPS_AUTH_SECRET is required/);
  assert.throws(() => loadConfig({ ...valid, KIPS_UPSTREAM_SECRET: 'short' }), /KIPS_UPSTREAM_SECRET must have at least 32/);
  assert.throws(() => loadConfig({ ...valid, KIPS_UPSTREAM_SECRET: valid.KIPS_AUTH_SECRET }), /must differ/);
});
test('requires HTTPS unless explicitly overridden', () => {
  assert.throws(() => loadConfig({ ...valid, KIPS_PUBLIC_URL: 'http://localhost:4178' }), /HTTPS/);
  assert.equal(loadConfig({ ...valid, KIPS_PUBLIC_URL: 'http://localhost:4178', KIPS_ALLOW_HTTP_ORIGIN: '1' }).port, 4178);
});
test('provides production defaults and requires SMTP', () => {
  const config = loadConfig(valid);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.trustProxy, 'loopback,uniquelocal');
  assert.equal(config.ownerPollMs, 30000);
  assert.equal(config.smtp, undefined);
  assert.equal(config.fallbackQris, undefined);
  assert.deepEqual(config.limits, { requestsPerMinute: 60, concurrency: 4 });
  assert.equal(config.payments.creditsPerIdr, 1000n);
  assert.throws(() => loadConfig({ ...valid, NODE_ENV: 'production' }), /SMTP/);
});

test('exposes SMTP and fallback QRIS settings without changing secret values', () => {
  const config = loadConfig({
    ...valid,
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '465',
    SMTP_USER: 'mailer',
    SMTP_PASSWORD: 'smtp-secret',
    SMTP_FROM: 'Kips <no-reply@example.test>',
    SMTP_TLS: 'implicit',
    KIPS_FALLBACK_QRIS: '  qris-template  ',
    KIPS_OWNER_POLL_MS: '100',
  });
  assert.deepEqual(config.smtp, {
    host: 'smtp.example.test',
    port: 465,
    user: 'mailer',
    password: 'smtp-secret',
    from: 'Kips <no-reply@example.test>',
    tls: 'implicit',
  });
  assert.equal(config.fallbackQris, 'qris-template');
  assert.equal(config.ownerPollMs, 100);
});

test('requires complete Telegram settings', () => {
  assert.throws(() => loadConfig({ ...valid, TELEGRAM_BOT_TOKEN: 'token' }), /TELEGRAM/);
  assert.deepEqual(loadConfig({ ...valid, TELEGRAM_BOT_TOKEN: 'token', TELEGRAM_CHAT_ID: 'chat' }).telegram, { botToken: 'token', chatId: 'chat' });
});

test('validates SumoPod provider, exact fees and timeout boundaries', () => {
  const defaults = loadConfig(valid);
  assert.equal(defaults.paymentProvider, 'manual');
  assert.equal(defaults.sumopod.baseUrl, 'https://api-pay-sandbox.sumopod.com');
  assert.equal(defaults.sumopod.feeBps, 130); assert.equal(defaults.sumopod.leewayBps, 50); assert.equal(defaults.sumopod.fixedIdr, 0); assert.equal(defaults.sumopod.timeoutMs, 10000);
  const config = loadConfig({ ...valid, KIPS_SUMOPOD_API_KEY: 'fixture', KIPS_SUMOPOD_WEBHOOK_SECRET: `whsec_${randomBytes(32).toString('base64')}`, KIPS_SUMOPOD_FEE_PCT: '1.30', KIPS_SUMOPOD_LEEWAY_PCT: '0.05', KIPS_SUMOPOD_TIMEOUT_MS: '1' });
  assert.equal(config.paymentProvider, 'sumopod');
  assert.equal(config.sumopod.feeBps, 130); assert.equal(config.sumopod.leewayBps, 5); assert.equal(config.sumopod.timeoutMs, 1);
  assert.equal(loadConfig({ ...valid, KIPS_SUMOPOD_TIMEOUT_MS: '10000' }).sumopod.timeoutMs, 10000);
  assert.throws(() => loadConfig({ ...valid, KIPS_PAYMENT_PROVIDER: 'sumopod' }), /KIPS_SUMOPOD_API_KEY/);
  assert.throws(() => loadConfig({ ...valid, KIPS_SUMOPOD_API_KEY: 'fixture' }), /KIPS_SUMOPOD_WEBHOOK_SECRET/);
  for (const secret of ['', 'whsec_short', 'whsec_not-base64!']) assert.throws(() => loadConfig({ ...valid, KIPS_PAYMENT_PROVIDER: 'sumopod', KIPS_SUMOPOD_API_KEY: 'fixture', KIPS_SUMOPOD_WEBHOOK_SECRET: secret }), /KIPS_SUMOPOD_WEBHOOK_SECRET/);
  assert.equal(loadConfig({ ...valid, KIPS_PAYMENT_PROVIDER: 'sumopod', KIPS_SUMOPOD_API_KEY: 'fixture', KIPS_SUMOPOD_WEBHOOK_SECRET: `whsec_${randomBytes(32).toString('base64')}` }).paymentProvider, 'sumopod');
  for (const value of ['-1', '1.234', '101', '999999999999999999999']) assert.throws(() => loadConfig({ ...valid, KIPS_SUMOPOD_FEE_PCT: value }), /KIPS_SUMOPOD_FEE_PCT/);
  for (const value of ['0', '10001', '-1']) assert.throws(() => loadConfig({ ...valid, KIPS_SUMOPOD_TIMEOUT_MS: value }), /KIPS_SUMOPOD_TIMEOUT_MS/);
});
