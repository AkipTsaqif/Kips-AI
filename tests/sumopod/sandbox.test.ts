import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from './sandbox.js';

test('sandbox check skips without an API key and does not call fetch', async () => {
  let calls = 0;
  const messages: string[] = [];
  const ran = await main({}, async () => {
    calls += 1;
    throw new Error('fetch must not be called');
  }, message => messages.push(message));
  assert.equal(ran, false);
  assert.equal(calls, 0);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /KIPS_SUMOPOD_SANDBOX_API_KEY/);
});
