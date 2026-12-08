// Enquiries kept in Postgres, as the hosted server keeps them: the migrations applied once (twice opened, once applied),
// and each of the store's reads and writes as SQLite's. Run against a database made for the test and dropped after, on
// the Postgres at TEST_PG_ADMIN_URL (the app's local one by default); skipped where none answers.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { openPostgres, type Pool } from '../../src/infra/postgres.infra.ts';
import { createPostgresEnquiryRepo, type EnquiryRepo } from '../../src/repos/enquiry.repo.ts';

const ADMIN = process.env['TEST_PG_ADMIN_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:55432/postgres';
const name = `website_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
let reachable = false;
let pool: Pool;
let repo: EnquiryRepo;

const admin = async (sql: string) => {
  const c = new pg.Client({ connectionString: ADMIN, connectionTimeoutMillis: 3_000 });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
};

before(async () => {
  try {
    await admin(`create database ${name}`);
    reachable = true;
  } catch {
    return;
  }
  const url = new URL(ADMIN);
  url.pathname = `/${name}`;
  pool = await openPostgres(url.toString());
  // A second instance starting finds them applied.
  await (await openPostgres(url.toString())).end();
  repo = createPostgresEnquiryRepo(pool);
});

after(async () => {
  if (!reachable) return;
  await pool?.end();
  await admin(`drop database if exists ${name}`);
});

test('kept, found, counted by address, pending until told, then told', async (t) => {
  if (!reachable) return t.skip('no Postgres to test against');
  const id = randomUUID();
  await repo.insert({ id, receivedAt: '2026-12-08T10:00:00.000Z', name: 'Sam Patel', email: 'Sam@Harbour.example', company: 'Harbour Engineering', role: null, interest: 'pilot', message: 'Hello', industry: 'manufacturing' });
  const kept = await repo.find(id);
  assert.deepEqual([kept?.name, kept?.role, kept?.interest, kept?.industry, kept?.notifyAttempts, kept?.notifiedAt], ['Sam Patel', null, 'pilot', 'manufacturing', 0, null]);
  assert.equal(await repo.countFromEmailSince('sam@harbour.example', '2026-12-08T09:00:00.000Z'), 1, 'an address counted whatever its case');
  assert.equal(await repo.countFromEmailSince('sam@harbour.example', '2026-12-08T11:00:00.000Z'), 0);
  assert.deepEqual((await repo.pendingNotification(20, '2026-12-08T10:05:00.000Z', 10)).map((e) => e.id), [id]);
  await repo.markFailed(id, 'Error');
  assert.deepEqual([(await repo.find(id))?.notifyAttempts, (await repo.find(id))?.lastError], [1, 'Error']);
  await repo.markNotified(id, '2026-12-08T10:06:00.000Z');
  assert.deepEqual((await repo.pendingNotification(20, '2026-12-08T10:10:00.000Z', 10)), []);
  assert.deepEqual((await repo.recent(5)).map((e) => [e.id, e.notifiedAt, e.notifyAttempts]), [[id, '2026-12-08T10:06:00.000Z', 2]]);
  const { rows } = await pool.query('select count(*)::int as n from schema_migrations');
  assert.equal(rows[0].n, 2, 'each migration applied once');
});
