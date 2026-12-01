import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type pg from 'pg';
import { prepareDatabase } from './prerequisite.js';

test('missing configuration and failed ownership never connect', async () => {
  let connections = 0;
  const connect = () => { connections++; throw new Error('unexpected connection'); };
  await assert.rejects(prepareDatabase({}, connect));
  const token = 'a'.repeat(32);
  const env = { TEST_DATABASE_URL: `postgres://postgres:${token}@127.0.0.1:1234/payments_${token}`, PAYMENTS_TEST_CONTAINER: `kips-payments-${token}`, PAYMENTS_TEST_TOKEN: token };
  await assert.rejects(prepareDatabase(env, connect, () => ({ State: { Running: false }, NetworkSettings: { Ports: {} } })));
  assert.equal(connections, 0);
});

test('nonempty schema fails before migration or writes', async () => {
  const token = 'b'.repeat(32);
  const env = { TEST_DATABASE_URL: `postgres://postgres:${token}@127.0.0.1:1234/payments_${token}`, PAYMENTS_TEST_CONTAINER: `kips-payments-${token}`, PAYMENTS_TEST_TOKEN: token };
  const queries: string[] = [];
  let closed = false;
  const db = { query: async (sql: string) => { queries.push(sql); return { rowCount: 1 }; }, end: async () => { closed = true; } } as unknown as pg.Pool;
  const inspect = () => ({ State: { Running: true }, Name: `/${env.PAYMENTS_TEST_CONTAINER}`, NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '1234' }] } }, Config: { Labels: { 'kips.payments.test': token }, Env: [`POSTGRES_DB=payments_${token}`, `POSTGRES_PASSWORD=${token}`] } });
  await assert.rejects(prepareDatabase(env, () => db, inspect), /not empty/);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^SELECT /);
  assert.equal(closed, true);
});

test('failed suite prerequisite prevents every database test from running', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'payments-fixture-'));
  try {
    await writeFile(join(dir, 'docker'), '#!/bin/sh\nprintf "[{\\"State\\":{\\"Running\\":false},\\"NetworkSettings\\":{\\"Ports\\":{}}}]"\n', { mode: 0o755 });
    const token = 'c'.repeat(32);
    const base: NodeJS.ProcessEnv = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    delete base.TEST_DATABASE_URL; delete base.PAYMENTS_TEST_CONTAINER; delete base.PAYMENTS_TEST_TOKEN; delete base.NODE_TEST_CONTEXT;
    for (const env of [base, { ...base, TEST_DATABASE_URL: `postgres://postgres:${token}@127.0.0.1:1234/payments_${token}`, PAYMENTS_TEST_CONTAINER: `kips-payments-${token}`, PAYMENTS_TEST_TOKEN: token }]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'tests/payments/payments.test.ts'], { env, encoding: 'utf8', timeout: 15000 });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stdout, /cancelled 4/);
      assert.match(result.stdout, /pass 0/);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
