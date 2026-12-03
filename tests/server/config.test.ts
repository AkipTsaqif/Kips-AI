import { test } from 'node:test';
import assert from 'node:assert/strict';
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
