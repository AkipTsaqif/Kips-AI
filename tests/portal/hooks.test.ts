import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGuard, createLatest, createPaged } from '../../apps/web/src/hooks/core.js';
import type { Page } from '../../apps/web/src/api.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('guard is single-flight, retries failures and respects boundary', async () => {
  let current = true, calls = 0, error = '', pending = false;
  const guard = createGuard(() => true, () => ({ isCurrent: () => current }), value => { pending = value; }, value => { error = value; });
  const first = deferred<void>();
  const active = guard(() => { calls++; return first.promise; });
  await guard(async () => { calls++; });
  assert.equal(calls, 1); assert.equal(pending, true);
  first.reject(new Error('failed')); await active;
  assert.equal(error, 'failed'); assert.equal(pending, false);
  await guard(async () => { calls++; });
  assert.equal(calls, 2); assert.equal(error, '');
  const late = deferred<void>();
  const waiting = guard(() => late.promise);
  current = false; late.reject(new Error('stale')); await waiting;
  assert.equal(error, '');
  await guard(async () => { calls++; }); assert.equal(calls, 2);
});

test('latest tickets expire on newer work, invalidation, unmount and boundary change', () => {
  let mounted = true, current = true;
  const latest = createLatest(() => mounted, () => ({ isCurrent: () => current }));
  const first = latest.begin(), second = latest.begin();
  assert.equal(first.isLatest(), false); assert.equal(second.isLatest(), true);
  latest.invalidate(); assert.equal(second.isLatest(), false);
  const third = latest.begin(); current = false; assert.equal(third.isLatest(), false);
  current = true; mounted = false; assert.equal(third.isLatest(), false);
});

test('reload invalidates loadMore and passes opaque cursors unchanged', async () => {
  const requests: { cursor?: string; deferred: ReturnType<typeof deferred<Page<string>>> }[] = [];
  let items: string[] = [];
  const pager = createPaged(() => true, () => ({ isCurrent: () => true }), cursor => {
    const request = deferred<Page<string>>(); requests.push({ cursor, deferred: request }); return request.promise;
  }, (page, append) => { items = append ? [...items, ...page.items] : page.items; }, () => {}, () => {});
  const initial = pager.reload(); requests[0].deferred.resolve({ items: ['old'], nextCursor: 'a+/= &?b' }); await initial;
  const more = pager.loadMore(); assert.equal(requests[1].cursor, 'a+/= &?b');
  const reload = pager.reload(); requests[2].deferred.resolve({ items: ['new'], nextCursor: null }); await reload;
  requests[1].deferred.resolve({ items: ['stale'], nextCursor: null }); await more;
  assert.deepEqual(items, ['new']);
});

test('paged reload survives StrictMode effect cleanup and replay', async () => {
  const requests: ReturnType<typeof deferred<Page<string>>>[] = [];
  let items: string[] = [], loading = false;
  const pager = createPaged(() => true, () => ({ isCurrent: () => true }), () => {
    const request = deferred<Page<string>>(); requests.push(request); return request.promise;
  }, page => { items = page.items; }, value => { loading = value; }, () => {});
  const first = pager.reload();
  pager.invalidate();
  const second = pager.reload();
  assert.equal(requests.length, 2);
  requests[0].resolve({ items: ['stale'], nextCursor: null }); await first;
  assert.equal(loading, true);
  requests[1].resolve({ items: ['current'], nextCursor: null }); await second;
  assert.deepEqual(items, ['current']);
  assert.equal(loading, false);
});

test('claims pager retains a failed load-more and clears a failed refresh', async () => {
  const requests: ReturnType<typeof deferred<Page<string>>>[] = [];
  let items: string[] = [], cursor: string | null = null, error = '', failedAppend = false;
  const pager = createPaged(() => true, () => ({ isCurrent: () => true }), () => {
    const request = deferred<Page<string>>(); requests.push(request); return request.promise;
  }, (page, append) => { items = append ? [...items, ...page.items] : page.items; cursor = page.nextCursor; }, () => {}, value => { error = value; }, true, append => { failedAppend = append; });
  const initial = pager.reload(); requests[0].resolve({ items: ['claim'], nextCursor: 'opaque' }); await initial;
  const more = pager.loadMore();
  assert.deepEqual(items, ['claim']); assert.equal(cursor, 'opaque');
  requests[1].reject(new Error('more failed')); await more;
  assert.equal(error, 'more failed'); assert.equal(failedAppend, true);
  assert.deepEqual(items, ['claim']); assert.equal(cursor, 'opaque');
  const refresh = pager.reload();
  assert.deepEqual(items, ['claim']); assert.equal(cursor, 'opaque');
  requests[2].reject(new Error('refresh failed')); await refresh;
  assert.equal(error, 'refresh failed'); assert.equal(failedAppend, false);
  assert.deepEqual(items, []); assert.equal(cursor, null);
  await pager.loadMore(); assert.equal(requests.length, 3);
});
