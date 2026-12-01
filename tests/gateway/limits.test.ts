import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createAdmissionLimiter } from '../../apps/api/src/gateway/limits.js';

test('account limits count interruptions and expire over a rolling minute', () => {
  let now = 0;
  const limiter = createAdmissionLimiter({ requestsPerMinute: 2, concurrency: 1 }, () => now);
  const first = limiter.admit('a');
  assert.equal(first.accepted, true);
  assert.deepEqual(limiter.admit('a'), { accepted: false, code: 'concurrency_limit', retryAfter: 1 });
  const other = limiter.admit('b');
  assert.equal(other.accepted, true);
  if (!first.accepted) throw new Error('expected admission');
  first.release(); first.release();
  now = 500;
  const second = limiter.admit('a');
  assert.equal(second.accepted, true);
  assert.deepEqual(limiter.admit('a'), { accepted: false, code: 'rate_limit', retryAfter: 60 });
  if (!second.accepted) throw new Error('expected admission');
  second.release();
  now = 60_000;
  assert.equal(limiter.admit('a').accepted, true);
});

test('invalid limits fail closed', () => {
  assert.throws(() => createAdmissionLimiter({ requestsPerMinute: 0, concurrency: 1 }));
  assert.throws(() => createAdmissionLimiter({ requestsPerMinute: 1, concurrency: Infinity }));
});
