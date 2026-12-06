// The server's SQLite database: opened at its path (the folder made if missing), each migration in src/db/migrations
// applied once, in name order, inside a transaction.

import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = path.resolve(import.meta.dirname, '../db/migrations');

export type Database = DatabaseSync;

export function openDatabase(file: string): Database {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;');
  db.exec('create table if not exists schema_migrations (name text primary key, applied_at text not null)');
  const applied = new Set(db.prepare('select name from schema_migrations').all().map((r) => String(r['name'])));
  for (const name of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.migration.sql')).sort()) {
    if (applied.has(name)) continue;
    db.exec('begin');
    try {
      db.exec(readFileSync(path.join(MIGRATIONS, name), 'utf8'));
      db.prepare('insert into schema_migrations (name, applied_at) values (?, ?)').run(name, new Date().toISOString());
      db.exec('commit');
    } catch (error) {
      db.exec('rollback');
      throw error;
    }
  }
  return db;
}
