import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeCsvCell } from '../../apps/api/src/routes/stats.js';

test('CSV strings neutralize formula prefixes before quoting, but numbers remain numeric', () => {
  for (const prefix of ['=', '+', '-', '@', '\t', '\r']) {
    const value = `${prefix}test`;
    const expected = prefix === '\r' ? `"'${value}"` : `'${value}`;
    assert.equal(escapeCsvCell(value), expected);
  }
  assert.equal(escapeCsvCell('=a,"b"'), `"'=a,""b"""`);
  assert.equal(escapeCsvCell('-123.5', true), '-123.5');
});
