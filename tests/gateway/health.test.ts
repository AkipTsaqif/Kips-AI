import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { createModelHealth, UPSTREAM_FAILURE_CODES } from '../../apps/api/src/gateway/health.js';

type TestSetup = Awaited<ReturnType<typeof setup>>;
let f: TestSetup;

before(async () => {
  f = await setup();
});

after(async () => {
  await f.database.end();
});

test('tracks upstream failures, degrades at the threshold, and alerts only once', async () => {
  const alerts: { model: string; tier: string; failures: number; error: string }[] = [];
  const health = createModelHealth(f.database, {
    failureThreshold: 3,
    onDegraded: async (model, tier, failures, error) => {
      alerts.push({ model, tier, failures, error });
    },
  });

  await health.recordFailure('threshold-model', 'regular', 'upstream_error');
  await health.recordFailure('threshold-model', 'regular', 'timeout');
  let row = await health.get('threshold-model');
  assert.equal(row?.consecutive_failures, 2);
  assert.equal(row?.degraded_since, null);
  assert.equal(row?.last_error, 'timeout');
  assert.deepEqual(alerts, []);

  await health.recordFailure('threshold-model', 'regular', 'missing_usage');
  row = await health.get('threshold-model');
  assert.equal(row?.consecutive_failures, 3);
  assert.ok(row?.degraded_since instanceof Date);
  assert.ok(row?.last_failure_at instanceof Date);
  assert.deepEqual(alerts, [{ model: 'threshold-model', tier: 'regular', failures: 3, error: 'missing_usage' }]);

  // Further upstream failures keep the model degraded but do not create another alert.
  await health.recordFailure('threshold-model', 'regular', 'upstream_auth_error');
  row = await health.get('threshold-model');
  assert.equal(row?.consecutive_failures, 4);
  assert.equal(row?.last_error, 'upstream_auth_error');
  assert.deepEqual(alerts, [{ model: 'threshold-model', tier: 'regular', failures: 3, error: 'missing_usage' }]);
});

test('success resets degradation and permits a new alert after the next threshold', async () => {
  const alerts: string[] = [];
  const health = createModelHealth(f.database, {
    failureThreshold: 2,
    onDegraded: async model => {
      alerts.push(model);
    },
  });

  await health.recordFailure('reset-model', 'premium', 'timeout');
  await health.recordFailure('reset-model', 'premium', 'upstream_error');
  const degraded = await health.get('reset-model');
  assert.equal(degraded?.consecutive_failures, 2);
  assert.ok(degraded?.degraded_since instanceof Date);
  assert.deepEqual(alerts, ['reset-model']);

  await health.recordSuccess('reset-model', 'premium');
  const recovered = await health.get('reset-model');
  assert.equal(recovered?.consecutive_failures, 0);
  assert.equal(recovered?.last_error, null);
  assert.equal(recovered?.degraded_since, null);
  assert.ok(recovered?.last_success_at instanceof Date);

  // A success resets the consecutive count, so one failure is not enough to degrade again.
  await health.recordFailure('reset-model', 'premium', 'upstream_error');
  let row = await health.get('reset-model');
  assert.equal(row?.consecutive_failures, 1);
  assert.equal(row?.degraded_since, null);
  assert.deepEqual(alerts, ['reset-model']);

  await health.recordFailure('reset-model', 'premium', 'upstream_auth_error');
  row = await health.get('reset-model');
  assert.equal(row?.consecutive_failures, 2);
  assert.ok(row?.degraded_since instanceof Date);
  assert.deepEqual(alerts, ['reset-model', 'reset-model']);
});

test('clear removes the model health row and ignored error codes do not create one', async () => {
  const alerts: string[] = [];
  const health = createModelHealth(f.database, {
    failureThreshold: 1,
    onDegraded: async model => {
      alerts.push(model);
    },
  });

  await health.recordFailure('clear-model', 'unrestricted', 'upstream_error');
  assert.ok(await health.get('clear-model'));
  assert.deepEqual(alerts, ['clear-model']);

  await health.clear('clear-model');
  assert.equal(await health.get('clear-model'), null);
  assert.equal((await health.list()).some(row => row.model === 'clear-model'), false);

  const ignoredModel = 'ignored-model';
  for (const code of ['client_cancelled', 'validation_error', 'insufficient_balance', 'unknown_error']) {
    await health.recordFailure(ignoredModel, 'regular', code);
  }
  assert.equal(await health.get(ignoredModel), null);
  assert.equal((await health.list()).some(row => row.model === ignoredModel), false);
  assert.deepEqual(alerts, ['clear-model']);
  assert.deepEqual([...UPSTREAM_FAILURE_CODES].sort(), ['missing_usage', 'timeout', 'upstream_auth_error', 'upstream_error']);
});
