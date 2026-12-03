import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import type { Pool } from 'pg';

const directory = new URL('../../../db/migrations/', import.meta.url);

export async function runMigrations(pool: Pool): Promise<void> {
  const files = (await readdir(directory)).filter(name => /^\d{3}_[\w-]+\.sql$/.test(name)).sort();
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended('kips-schema-migrations', 0))");
    locked = true;
    await client.query('BEGIN');
    try {
      const markers = await client.query("SELECT to_regclass('public.schema_migrations') AS migrations, to_regclass('public.kips_local_rehearsal') AS rehearsal");
      if (!markers.rows[0].migrations) {
        if (!markers.rows[0].rehearsal) {
          const objects = await client.query("SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace LIMIT 1");
          if (objects.rowCount) throw new Error('Refusing a non-empty database without a migration or rehearsal marker');
        }
        await client.query('CREATE TABLE schema_migrations(version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
        if (markers.rows[0].rehearsal) {
          const result = await client.query('SELECT version FROM kips_local_rehearsal');
          if (result.rows.length !== 1 || !Number.isInteger(result.rows[0].version) || result.rows[0].version < 1 || result.rows[0].version > files.length) throw new Error('Unsupported rehearsal database version');
          for (const file of files.slice(0, result.rows[0].version)) await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [file]);
        }
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    for (const file of files) {
      if ((await client.query('SELECT 1 FROM schema_migrations WHERE version=$1', [file])).rowCount) continue;
      await client.query('BEGIN');
      try {
        await client.query(await readFile(new URL(file, directory), 'utf8'));
        await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
    }
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended('kips-schema-migrations', 0))").catch(() => {});
    client.release();
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try { await runMigrations(pool); } finally { await pool.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error('Migration failed:', error instanceof Error ? error.message : 'unknown error'); process.exitCode = 1; });
