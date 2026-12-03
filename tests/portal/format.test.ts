import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatIdr, formatInteger, formatCredits, formatDate, formatDateTitle, truncateMiddle } from '../../apps/web/src/format.js';
test('formatIdr groups rupiah', () => {
  for (const [value, expected] of [[0,'Rp 0'],[10,'Rp 10'],[10000,'Rp 10,000'],[50000,'Rp 50,000'],[1234567,'Rp 1,234,567']] as const) assert.equal(formatIdr(value), expected);
});
test('formatCredits preserves exact decimal strings', () => {
  for (const [value, expected] of [['0','0'],['10','10'],['123456','123,456'],['-1234.5','-1,234.5'],['12345678901234567890.123456','12,345,678,901,234,567,890.123456'],['0.000001','0.000001'],['invalid','invalid']] as const) assert.equal(formatCredits(value), expected);
});
test('invalid dates and middle truncation', () => {
  assert.equal(formatDate('invalid'), 'Unavailable'); assert.equal(formatDateTitle('invalid'), 'Unavailable');
  assert.equal(truncateMiddle('short', 10), 'short'); assert.equal(truncateMiddle('abcdefghij', 7), 'abc…hij');
});

test('formatCredits rejects non-fixed-point strings without altering them', () => {
  for (const value of ['1.', '.5', '+5', ' 1000', '1000 ', '1000\n']) {
    assert.equal(formatCredits(value), value);
  }
  assert.equal(formatCredits('-0.5'), '-0.5');
  assert.equal(formatCredits('-1234'), '-1,234');
});

test('formats valid local dates', () => {
  const localDate = new Date(2026, 11, 2, 7, 33);
  const iso = localDate.toISOString();
  assert.equal(formatDate(iso), 'Dec 2, 07:33');
  assert.equal(formatDateTitle(iso), localDate.toLocaleString());
});

test('truncateMiddle handles the length boundary', () => {
  assert.equal(truncateMiddle('abcdefg', 7), 'abcdefg');
  assert.equal(truncateMiddle('abcdefgh', 7), 'abc…fgh');
});


test('countdown expiration survives effect replay and resets for a new deadline', async () => {
  const { shouldExpire } = await import('../../apps/web/src/ui/countdown-expiration.js');
  const state = { deadline: '2026-01-01T00:00:00Z', fired: false };
  const now = Date.parse('2027-01-01T00:00:00Z');
  assert.equal(shouldExpire(state, state.deadline, now), true);
  assert.equal(shouldExpire(state, state.deadline, now), false);
  assert.equal(shouldExpire(state, '2026-02-01T00:00:00Z', now), true);
  assert.equal(shouldExpire(state, 'invalid', now), false);
});

test('formatInteger groups token counts', () => {
  assert.equal(formatInteger(1200), '1,200');
  assert.equal(formatInteger(0), '0');
});
