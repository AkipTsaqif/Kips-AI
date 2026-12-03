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
  assert.deepEqual(config.limits, { requestsPerMinute: 60, concurrency: 4 });
  assert.equal(config.payments.creditsPerIdr, 1000n);
  assert.throws(() => loadConfig({ ...valid, NODE_ENV: 'production' }), /SMTP/);
});
