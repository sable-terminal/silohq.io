// Test harness: a fresh cell and directory database per test file, bootstrapped and
// migrated exactly as a real cell is, plus a login per database role so tests act
// as the services do. Needs the local container (npm run db:up).

import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { bootstrapDatabase, DEFAULT_ADMIN_URL, urlFor } from '../../src/db/scripts/bootstrapLocal.script.ts';
import { migrate } from '../../src/db/scripts/migrate.script.ts';
import { connectionDefaults } from '../../src/infra/postgres.infra.ts';

const ADMIN_URL = process.env['TEST_PG_ADMIN_URL'] ?? DEFAULT_ADMIN_URL;
const PASSWORD = 'test';

// Login role -> group roles it belongs to. Mirrors how a deployment gives each
// service its own login.
export const LOGINS = {
  test_migrate: ['silo_migrate'],
  test_app: ['silo_app'],
  test_auth: ['silo_auth', 'silo_app'],
  test_audit: ['silo_audit_writer'],
  // The audit service as deployed: the ledger writer, and silo_app to read scopes, grants and the unwrap ledger.
  test_audit_service: ['silo_audit_writer', 'silo_app'],
  test_report: ['silo_report'],
  test_relay: ['silo_outbox_relay'],
  test_credential: ['silo_credential', 'silo_app'],
  test_billing: ['silo_billing', 'silo_app'],
  test_model_gateway: ['silo_audit_writer', 'silo_app'],
  test_dir_migrate: ['directory_migrate'],
  test_dir_writer: ['directory_writer'],
  test_dir_reader: ['directory_reader'],
  test_status: ['status_writer'],
  test_fleet: ['fleet_writer'],
} as const satisfies Record<string, readonly string[]>;

export type Login = keyof typeof LOGINS;

export interface Harness {
  cell: string;
  directory: string;
  /** Kept databases opened again (createHarness keep): migrated and filled by an earlier run, so nothing is to be made. */
  reused: boolean;
  /** Kept databases whose schema had changed, carried over to the new one (npm run try): what was copied. */
  carried?: CarryReport;
  connect(login: Login, database?: 'cell' | 'directory'): Promise<pg.Client>;
  migrateUrl(database: 'cell' | 'directory'): string;
  /** A login's connection URL, for a service process under test. */
  url(login: Login, database?: 'cell' | 'directory'): string;
  close(): Promise<void>;
}

async function ensureLogins(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    for (const [login, groups] of Object.entries(LOGINS)) {
      const { rowCount } = await admin.query('select 1 from pg_roles where rolname = $1', [login]);
      if (!rowCount) {
        try {
          await admin.query(`create role ${login} login password '${PASSWORD}'`);
        } catch (error) {
          if ((error as { code?: string }).code !== '42710') throw error; // created concurrently
        }
      }
      for (const group of groups) await admin.query(`grant ${group} to ${login}`);
    }
  } finally {
    await admin.end();
  }
}

/**
 * Kept databases made by an earlier version of the schema: the one migration has been edited since
 * (it is edited in place until release), so they cannot be brought up to date (npm run try --fresh).
 */
export class SchemaChangedError extends Error {}

async function withAdmin<T>(fn: (admin: pg.Client) => Promise<T>): Promise<T> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    return await fn(admin);
  } finally {
    await admin.end();
  }
}

const dropDatabases = (names: string[]) => withAdmin(async (admin) => {
  for (const db of names) {
    await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()', [db]);
    await admin.query(`drop database if exists ${db}`);
  }
});

/**
 * npm run try never drops its kept databases to start again (Tommy, 4 December 2026): it renames them, `<from>_cell` to
 * `<to>_cell` and `<from>_dir` to `<to>_dir`, so a fresh start can be undone by renaming them back. A database that is
 * not there is skipped. If a target name is already taken, nothing is renamed. Returns how many were renamed.
 */
export async function renameKept(from: string, to: string): Promise<number> {
  for (const n of [from, to]) if (!/^[a-z][a-z0-9_]{0,57}$/.test(n)) throw new Error(`not a kept database name: ${n}`);
  return withAdmin(async (admin) => {
    const pairs = (['cell', 'dir'] as const).map((s) => [`${from}_${s}`, `${to}_${s}`] as const);
    const taken = await admin.query('select datname from pg_database where datname = any($1)', [pairs.map((p) => p[1])]);
    if ((taken.rowCount ?? 0) > 0) throw new Error(`a database named ${String(taken.rows[0]?.datname)} is already there`);
    const there = new Set((await admin.query<{ datname: string }>('select datname from pg_database where datname = any($1)', [pairs.map((p) => p[0])])).rows.map((r) => r.datname));
    let renamed = 0;
    for (const [a, b] of pairs) {
      if (!there.has(a)) continue;
      await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()', [a]);
      await admin.query(`alter database ${a} rename to ${b}`);
      renamed += 1;
    }
    return renamed;
  });
}

export interface CarryReport { tables: number; rows: number }

/**
 * Kept data carried to a changed schema (npm run try): the kept databases are set aside, made again from the migration as it
 * now is, and every row copied into the columns of the same name that are still there; then the set-aside ones are removed.
 * A table that cannot take its rows (a new required column with no default) stops it: the new databases are removed and the
 * kept ones put back exactly as they were, and SchemaChangedError says which table. Triggers and foreign keys are not run for
 * the copy (session_replication_role replica): the rows were checked when first written.
 */
async function carryOver(names: [string, string], cause: string): Promise<CarryReport> {
  const [cell, directory] = names;
  const setAside = names.map((n) => `${n}_prev`);
  await dropDatabases(setAside);
  await withAdmin(async (admin) => {
    for (const [i, n] of names.entries()) {
      await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()', [n]);
      await admin.query(`alter database ${n} rename to ${setAside[i]}`);
    }
  });
  const putBack = async () => {
    await dropDatabases(names);
    await withAdmin(async (admin) => {
      for (const [i, n] of names.entries()) await admin.query(`alter database ${setAside[i]} rename to ${n}`);
    });
  };
  const report: CarryReport = { tables: 0, rows: 0 };
  try {
    await bootstrapDatabase(ADMIN_URL, cell, 'cell');
    await bootstrapDatabase(ADMIN_URL, directory, 'directory');
    const quiet = (): void => undefined;
    await migrate('cell', urlFor(ADMIN_URL, cell, 'test_migrate', PASSWORD), quiet);
    await migrate('directory', urlFor(ADMIN_URL, directory, 'test_dir_migrate', PASSWORD), quiet);
    for (const [i, n] of names.entries()) {
      const copied = await copyRows(setAside[i]!, n);
      report.tables += copied.tables;
      report.rows += copied.rows;
    }
  } catch (error) {
    await putBack();
    throw new SchemaChangedError(`${cause}; carrying the kept data over failed: ${(error as Error).message}`);
  }
  await dropDatabases(setAside);
  return report;
}

/**
 * Values the schema no longer allows, mapped to the value that replaced them, for kept data carried over: a column's old
 * value is written as its new one. Each entry names the change that made it; anything else unallowed still stops the carry.
 */
const CARRY_VALUES: Record<string, Record<string, Record<string, string>>> = {
  // ENG-744: self-serve plans are paid yearly only, and the self-serve seat tier is self_serve.
  'billing.subscriptions': { term: { monthly: 'annual' } },
  'iam.signups': { term: { monthly: 'annual' } },
  'billing.seats': { plan_tier: { business: 'self_serve' } },
  'billing.seat_allocations': { plan_tier: { business: 'self_serve' } },
};

/** Every row of every table (a partitioned table through its parent) copied into the columns of the same name. */
async function copyRows(from: string, to: string): Promise<CarryReport> {
  // Every value read as Postgres writes it, and given back as that text: nothing parsed, nothing shifted (dates, times,
  // numbers, json, arrays, bytes all round-trip exactly).
  const source = new pg.Client({ connectionString: urlFor(ADMIN_URL, from), types: { getTypeParser: () => (value: string) => value } });
  const target = new pg.Client({ connectionString: urlFor(ADMIN_URL, to) });
  await source.connect();
  await target.connect();
  try {
    await target.query("set session_replication_role = 'replica'");
    const tablesOf = async (db: pg.Client) => (await db.query<{ schema: string; name: string }>(
      `select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p') and not c.relispartition and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
          and c.relname <> 'schema_migrations'`)).rows;
    const columnsOf = async (db: pg.Client, schema: string, name: string) => (await db.query<{ name: string; generated: string; identity: string; type: string }>(
      `select a.attname as name, a.attgenerated as generated, a.attidentity as identity, format_type(a.atttypid, null) as type from pg_attribute a
         join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relname = $2 and a.attnum > 0 and not a.attisdropped`, [schema, name])).rows;
    const present = new Set((await tablesOf(target)).map((t) => `${t.schema}.${t.name}`));
    const report: CarryReport = { tables: 0, rows: 0 };
    for (const t of await tablesOf(source)) {
      const key = `${t.schema}.${t.name}`;
      if (!present.has(key)) continue;
      const had = new Set((await columnsOf(source, t.schema, t.name)).map((c) => c.name));
      const shared = (await columnsOf(target, t.schema, t.name)).filter((c) => c.generated === '' && had.has(c.name));
      if (shared.length === 0) continue;
      const list = shared.map((c) => `"${c.name}"`).join(', ');
      const overriding = shared.some((c) => c.identity === 'a') ? ' overriding system value' : '';
      const { rows } = await source.query(`select ${list} from "${t.schema}"."${t.name}"`);
      if (rows.length === 0) continue;
      for (const [column, replaced] of Object.entries(CARRY_VALUES[key] ?? {})) {
        for (const row of rows as Record<string, unknown>[]) {
          const now = replaced[String(row[column])];
          if (now !== undefined) row[column] = now;
        }
      }
      try {
        for (let at = 0; at < rows.length; at += 200) {
          const values: unknown[] = [];
          const tuples = rows.slice(at, at + 200).map((row: Record<string, unknown>) => `(${shared.map((c) => {
            values.push(row[c.name]);
            return `$${values.length}`;
          }).join(', ')})`);
          await target.query(`insert into "${t.schema}"."${t.name}" (${list})${overriding} values ${tuples.join(', ')} on conflict do nothing`, values);
        }
      } catch (error) {
        throw new Error(`${key} could not take its rows (${(error as Error).message})`);
      }
      report.tables += 1;
      report.rows += rows.length;
    }
    // Sequences carry on from the copied rows.
    const sequences = (await target.query<{ schema: string; seq: string; tab: string; col: string }>(
      `select n.nspname as schema, s.relname as seq, t.relname as tab, a.attname as col from pg_depend d
         join pg_class s on s.oid = d.objid and s.relkind = 'S' join pg_class t on t.oid = d.refobjid
         join pg_namespace n on n.oid = t.relnamespace join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
        where d.deptype in ('a', 'i')`)).rows;
    for (const q of sequences) {
      await target.query(`select setval('"${q.schema}"."${q.seq}"', greatest((select coalesce(max("${q.col}"), 0) from "${q.schema}"."${q.tab}"), 1))`);
    }
    // Each organisation's system roles given what their definitions now hold (a permission added since: skills, 8 Dec 2026).
    if ((await target.query<{ there: string | null }>("select to_regproc('iam.top_up_system_roles')::text as there")).rows[0]?.there != null) {
      await target.query('select iam.top_up_system_roles()');
    }
    return report;
  } finally {
    await source.end();
    await target.end();
  }
}

/**
 * keep (npm run try): databases under a fixed name that outlive the run, so the next one carries
 * on where it stopped. reuse opens them again where both are there; otherwise they are made afresh
 * (any left by an earlier run dropped first). A test's own databases go with it.
 */
export async function createHarness(options: { keep?: { name: string; reuse: boolean } } = {}): Promise<Harness> {
  const suffix = `${process.pid}_${randomBytes(3).toString('hex')}`;
  const cell = options.keep === undefined ? `silo_test_cell_${suffix}` : `${options.keep.name}_cell`;
  const directory = options.keep === undefined ? `silo_test_dir_${suffix}` : `${options.keep.name}_dir`;

  let reused = false;
  if (options.keep !== undefined) {
    const found = await withAdmin(async (admin) => (await admin.query('select 1 from pg_database where datname = any($1)', [[cell, directory]])).rowCount);
    reused = options.keep.reuse && found === 2;
    if (!reused) await dropDatabases([cell, directory]);
  }
  if (!reused) {
    await bootstrapDatabase(ADMIN_URL, cell, 'cell');
    await bootstrapDatabase(ADMIN_URL, directory, 'directory');
  }
  await ensureLogins();

  const quiet = (): void => undefined;
  let carried: CarryReport | undefined;
  try {
    await migrate('cell', urlFor(ADMIN_URL, cell, 'test_migrate', PASSWORD), quiet);
    await migrate('directory', urlFor(ADMIN_URL, directory, 'test_dir_migrate', PASSWORD), quiet);
  } catch (error) {
    const message = (error as Error).message;
    if (!reused || !/changed after it was applied|recorded as applied but its file is missing/.test(message)) throw error;
    // The schema changed since the kept data was made: it is carried over to the new one, or left exactly as it was.
    carried = await carryOver([cell, directory], message);
  }

  const clients: pg.Client[] = [];

  return {
    cell,
    directory,
    reused,
    ...(carried === undefined ? {} : { carried }),
    migrateUrl(database) {
      return database === 'cell'
        ? urlFor(ADMIN_URL, cell, 'test_migrate', PASSWORD)
        : urlFor(ADMIN_URL, directory, 'test_dir_migrate', PASSWORD);
    },
    url(login, database = 'cell') {
      return urlFor(ADMIN_URL, database === 'cell' ? cell : directory, login, PASSWORD);
    },
    async connect(login, database = 'cell') {
      // Connected as the services connect, so tests see the values the models describe.
      const client = new pg.Client({
        connectionString: urlFor(ADMIN_URL, database === 'cell' ? cell : directory, login, PASSWORD),
        ...connectionDefaults,
      });
      // ENG-822: a connection lost while idle is said on its next query, never the end of the process (npm run try keeps
      // these for its whole life: one dropped connection stopped both local Silos).
      client.on('error', (error: Error) => {
        console.warn(`a ${login} connection to the test database was lost: ${error.message}`);
      });
      await client.connect();
      // The migration logins act as the migration role, as the runner does.
      if (login === 'test_migrate') await client.query('set role silo_migrate');
      if (login === 'test_dir_migrate') await client.query('set role directory_migrate');
      clients.push(client);
      return client;
    },
    async close() {
      await Promise.all(clients.map((c) => c.end().catch(() => undefined)));
      // Kept databases stay for the next run.
      if (options.keep === undefined) await dropDatabases([cell, directory]);
    },
  };
}

export interface Context {
  orgId?: string;
  userId?: string;
}

// Runs fn in one transaction with app.org_id and app.user_id set locally, as every
// service does (build rules: SET LOCAL, never SET). Rolls back on error.
export async function inTx<T>(client: pg.Client, context: Context, fn: () => Promise<T>): Promise<T> {
  await client.query('begin');
  try {
    if (context.orgId) await client.query(`select set_config('app.org_id', $1, true)`, [context.orgId]);
    if (context.userId) await client.query(`select set_config('app.user_id', $1, true)`, [context.userId]);
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  }
}

// Ids come from the same helper services use.
export { uuidv7 } from '../../src/utils/id.util.ts';

export function sha256Bytes(): Buffer {
  return randomBytes(32);
}

export const ARGON2_HASH = '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA';

export { randomUUID };
