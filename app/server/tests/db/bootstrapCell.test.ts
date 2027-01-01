// ENG-866: a cell that keeps its own Postgres (the pilot host) bootstraps it with each login's own password: the login
// can sign in with it and no other, holds only its roles, and a second run sets the passwords again rather than
// failing. Against the local Postgres, with logins and a database of this test's own, so the logins the local
// Silos use (password 'local') are never touched.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import pg from 'pg';
import { bootstrapCell, CELL_LOGINS } from '../../src/db/scripts/bootstrapCell.script.ts';
import { DEFAULT_ADMIN_URL, LOCAL_SERVICE_LOGINS, urlFor } from '../../src/db/scripts/bootstrapLocal.script.ts';

const adminUrl = process.env['LOCAL_ADMIN_URL'] ?? DEFAULT_ADMIN_URL;
const DATABASE = 'silo_bootstrap_cell_test';
const LOGINS = { test_cell_app: ['silo_app'], test_cell_audit: ['silo_audit_writer', 'silo_app'] } as const;
const password = (login: string, round: number) => `${login}-${round}-${'x'.repeat(24)}`;

async function canSignIn(login: string, secret: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: urlFor(adminUrl, DATABASE, login, secret) });
  try {
    await client.connect();
    await client.query('select 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function admin<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}

after(async () => {
  await admin(async (client) => {
    await client.query(`drop database if exists ${DATABASE} with (force)`);
    for (const login of Object.keys(LOGINS)) await client.query(`drop role if exists ${login}`);
  });
});

describe('bootstrapping a cell\'s own Postgres (ENG-866)', () => {
  test('the cell\'s logins are the local ones less the global tier\'s', () => {
    assert.deepEqual(Object.keys(CELL_LOGINS).sort(), Object.keys(LOCAL_SERVICE_LOGINS).filter((l) => !['svc_directory', 'svc_status', 'svc_fleet_control'].includes(l)).sort());
  });

  test('each login signs in with its own password, holds only its roles, and a second run sets the passwords again', async () => {
    const first = Object.fromEntries(Object.keys(LOGINS).map((l) => [l, password(l, 1)]));
    assert.deepEqual(await bootstrapCell(adminUrl, first, DATABASE, LOGINS), Object.keys(LOGINS));
    for (const login of Object.keys(LOGINS)) {
      assert.equal(await canSignIn(login, first[login]!), true, `${login} signs in`);
      assert.equal(await canSignIn(login, 'local'), false, `${login} refuses another password`);
    }
    const roles = await admin(async (client) => (await client.query<{ role: string }>(
      `select r.rolname as role from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles u on u.oid = m.member where u.rolname = 'test_cell_app'`,
    )).rows.map((r) => r.role));
    assert.deepEqual(roles, ['silo_app']);

    const second = Object.fromEntries(Object.keys(LOGINS).map((l) => [l, password(l, 2)]));
    await bootstrapCell(adminUrl, second, DATABASE, LOGINS);
    assert.equal(await canSignIn('test_cell_app', second['test_cell_app']!), true);
    assert.equal(await canSignIn('test_cell_app', first['test_cell_app']!), false);
  });

  test('refuses a login with no password, or a short one, before changing anything', async () => {
    await assert.rejects(bootstrapCell(adminUrl, { test_cell_app: 'short' }, DATABASE, LOGINS), /test_cell_app, test_cell_audit/);
  });
});
