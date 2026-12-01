import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { parseUnits, formatUnits, tokenCharge } from '../../apps/api/src/billing/fixed.js';

test('fixed-point decimal values round-trip without floating point', () => {
  assert.equal(parseUnits('123.000001'), 123000001n);
  assert.equal(formatUnits(123000001n), '123.000001');
  assert.equal(formatUnits(1000000n), '1');
});

test('fixed-point values reject excess precision, malformed values, and overflow', () => {
  for (const value of ['-1', '1e3', '1.0000001', '', '9223372036854.775808']) {
    assert.throws(() => parseUnits(value));
  }
});

test('token charges use scaled integer multipliers and reject overflow', () => {
  assert.equal(tokenCharge(3n, 2n, parseUnits('1.25')), 6250000n);
  assert.throws(() => tokenCharge(9223372036854775807n, 1n, 1n));
  assert.throws(() => tokenCharge(1n, 0n, 9223372036854775808n));
});
