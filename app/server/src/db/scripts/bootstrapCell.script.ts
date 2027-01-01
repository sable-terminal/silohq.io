// A cell's own Postgres, where the cell keeps its database itself (the pilot host, ENG-866; a self-managed install):
// creates the cell database, runs the bootstrap SQL in it, and gives each service its login, a member of only the
// roles its service uses, as bootstrapLocal does for development but with each login's own password. Run as the
// database's administrator, once at install and again at any later install: a login that exists has its password set
// again, so the passwords are always those the cell's Secrets hold.
//
// Usage: CELL_ADMIN_URL=postgres://postgres:…@postgres:5432/postgres?sslmode=verify-full&sslrootcert=… \
//        LOGIN_PASSWORDS_DIR=/var/run/silo/logins node src/db/scripts/bootstrapCell.script.ts
//   LOGIN_PASSWORDS_DIR holds one file per login, named for it (svc_app, svc_auth, …), holding its password.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { bootstrapDatabase, LOCAL_SERVICE_LOGINS, urlFor } from './bootstrapLocal.script.ts';

// The directory tier's logins belong to the global tier's database, not a cell's.
const GLOBAL_LOGINS = new Set(['svc_directory', 'svc_status', 'svc_fleet_control']);
export const CELL_LOGINS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(LOCAL_SERVICE_LOGINS).filter(([login]) => !GLOBAL_LOGINS.has(login)),
);

export async function bootstrapCell(
  adminUrl: string, passwords: Readonly<Record<string, string>>, database = 'silo_cell', logins: Readonly<Record<string, readonly string[]>> = CELL_LOGINS,
): Promise<string[]> {
  const missing = Object.keys(logins).filter((login) => (passwords[login] ?? '').length < 24);
  if (missing.length > 0) throw new Error(`no password of at least 24 characters for: ${missing.join(', ')}`);
  await bootstrapDatabase(adminUrl, database, 'cell');
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const done: string[] = [];
  try {
    for (const [login, roles] of Object.entries(logins)) {
      const password = admin.escapeLiteral(passwords[login]!);
      const { rowCount } = await admin.query('select 1 from pg_roles where rolname = $1', [login]);
      await admin.query(`${rowCount ? 'alter' : 'create'} role ${admin.escapeIdentifier(login)} login password ${password}`);
      for (const role of roles) await admin.query(`grant ${admin.escapeIdentifier(role)} to ${admin.escapeIdentifier(login)}`);
      done.push(login);
    }
    // Logins reach the cell database only; nobody else may connect to it.
    await admin.query(`revoke connect on database ${admin.escapeIdentifier(database)} from public`);
    for (const login of done) await admin.query(`grant connect on database ${admin.escapeIdentifier(database)} to ${admin.escapeIdentifier(login)}`);
  } finally {
    await admin.end();
  }
  return done;
}

async function main(): Promise<void> {
  const adminUrl = process.env['CELL_ADMIN_URL'];
  const dir = process.env['LOGIN_PASSWORDS_DIR'];
  if (!adminUrl || !dir) throw new Error('CELL_ADMIN_URL and LOGIN_PASSWORDS_DIR are needed');
  const passwords: Record<string, string> = {};
  for (const login of Object.keys(CELL_LOGINS)) {
    passwords[login] = (await readFile(path.join(dir, login), 'utf8').catch(() => '')).trim();
  }
  const logins = await bootstrapCell(adminUrl, passwords);
  console.log(`Bootstrapped ${new URL(urlFor(adminUrl, 'silo_cell')).pathname.slice(1)}; logins: ${logins.join(', ')}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
