// The server's Postgres database, where enquiries are kept when it runs hosted (ENQUIRIES_DATABASE_URL): a container's
// own disk does not survive a restart or a redeploy. Each migration in src/db/migrations applied once, in name order,
// inside a transaction, under an advisory lock so two instances starting together apply it once. The same migrations
// as SQLite's: written in SQL both read alike.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const MIGRATIONS = path.resolve(import.meta.dirname, '../db/migrations');
/** The advisory lock the migrations are applied under: any number, the same in every instance. */
const MIGRATION_LOCK = 4_300_001;

export type Pool = pg.Pool;

export async function openPostgres(url: string): Promise<Pool> {
  const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await client.query('create table if not exists schema_migrations (name text primary key, applied_at text not null)');
    const applied = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));
    for (const name of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.migration.sql')).sort()) {
      if (applied.has(name)) continue;
      await client.query('begin');
      try {
        await client.query(readFileSync(path.join(MIGRATIONS, name), 'utf8'));
        await client.query('insert into schema_migrations (name, applied_at) values ($1, $2)', [name, new Date().toISOString()]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => undefined);
    client.release();
  }
  return pool;
}
