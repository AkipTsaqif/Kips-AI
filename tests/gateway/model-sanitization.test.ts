import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeModels } from '../../apps/api/src/gateway/passthrough.js';

test('sanitizes nested upstream model IDs without interpreting replacement tokens', () => {
  const value = { model: 'wz/alpha', error: { message: 'wz/alpha failed $& $1 $$' }, items: ['wz/alpha'] };
  assert.deepEqual(sanitizeModels(value, 'wz/alpha', 'kips/reg/alpha'), {
    model: 'kips/reg/alpha', error: { message: 'kips/reg/alpha failed $& $1 $$' }, items: ['kips/reg/alpha'],
  });
});
