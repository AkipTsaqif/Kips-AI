import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { runMigrations } from '../../apps/api/src/migrate.js';
import { prepare } from '../../scripts/local/portal.js';

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
test('migration runner applies migrations once, adopts rehearsal, and refuses unknown databases', async () => {
  try {
    await runMigrations(pool);
    assert.equal((await pool.query('SELECT * FROM schema_migrations')).rowCount, 14);
    await runMigrations(pool);
    assert.equal((await pool.query('SELECT * FROM schema_migrations')).rowCount, 14);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await prepare(pool);
    await runMigrations(pool);
    assert.equal((await pool.query('SELECT * FROM schema_migrations')).rowCount, 14);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public; CREATE TABLE unknown_table(id int)');
    await assert.rejects(runMigrations(pool), /non-empty database/);
  } finally { await pool.end(); }
});
