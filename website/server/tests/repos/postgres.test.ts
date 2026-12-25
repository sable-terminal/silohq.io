// Enquiries kept in Postgres, as the hosted server keeps them: the migrations applied once (twice opened, once applied),
// and each of the store's reads and writes as SQLite's. Run against a database made for the test and dropped after, on
// the Postgres at TEST_PG_ADMIN_URL (the app's local one by default); skipped where none answers.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { openPostgres, type Pool } from '../../src/infra/postgres.infra.ts';
import { createPostgresConsultationRepo } from '../../src/repos/consultation.repo.ts';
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
  assert.equal(rows[0].n, 3, 'each migration applied once');
});

test('consultations: one per address at a time, whatever its case; cancelled frees it; moved by its new booking', async (t) => {
  if (!reachable) return t.skip('no Postgres to test against');
  const consultations = createPostgresConsultationRepo(pool);
  const at = '2026-12-08T10:00:00.000Z';
  const one = (id: string, email: string) => ({ id, receivedAt: at, name: 'Sam Patel', email, company: 'Harbour', jobTitle: 'Director', topic: 'other',
    message: 'Hello', industry: null, originPage: '/consultation', campaign: null, marketingConsent: true, attendeeTimeZone: 'Europe/London', startAt: '2026-12-14T10:00:00.000Z' });
  const first = randomUUID();
  assert.equal(await consultations.reserve(one(first, 'sam@harbour.example')), true);
  assert.equal(await consultations.reserve(one(randomUUID(), 'SAM@Harbour.example')), false, 'the same address, held');
  await consultations.confirm(first, { providerUid: 'uid-1', hostKey: 'chris', startAt: '2026-12-14T10:00:00.000Z', endAt: '2026-12-14T10:30:00.000Z', status: 'booked', hostName: 'Chris', hostEmail: 'chris@silo.example', at });
  assert.equal((await consultations.find(first))?.marketingConsent, true);
  assert.equal(await consultations.rescheduleByUid('uid-1', 'uid-2', '2026-12-15T10:00:00.000Z', '2026-12-15T10:30:00.000Z', at), true);
  assert.deepEqual([(await consultations.findByUid('uid-2'))?.status, (await consultations.findByUid('uid-2'))?.startAt], ['rescheduled', '2026-12-15T10:00:00.000Z']);
  assert.deepEqual((await consultations.pendingNotification(20, at, 10)).map((c) => c.id), [first]);
  assert.equal(await consultations.cancelByUid('uid-2', at), true);
  assert.equal(await consultations.reserve(one(randomUUID(), 'sam@harbour.example')), true, 'cancelled, the address may book again');
  const held = randomUUID();
  assert.equal(await consultations.reserve(one(held, 'kim@harbour.example')), true);
  await consultations.release(held);
  assert.equal(await consultations.find(held), undefined, 'a hold the provider did not take is let go');
});

test('the privacy notice\'s retention deletes in Postgres as in SQLite (ENG-582)', async (t) => {
  if (!reachable) return t.skip('no Postgres to test against');
  const old = randomUUID();
  await repo.insert({ id: old, receivedAt: '2020-01-01T10:00:00.000Z', name: 'Old Enquirer', email: 'old@example.com', company: 'Old', role: null, interest: 'pilot', message: null, industry: null });
  const kept = await repo.recent(100);
  assert.ok(kept.some((e) => e.id === old));
  assert.equal(await repo.deleteReceivedBefore('2021-01-01T00:00:00.000Z'), 1);
  assert.equal(await repo.find(old), undefined);
  assert.ok((await repo.recent(100)).length === kept.length - 1, 'only that one');
  const consultations = createPostgresConsultationRepo(pool);
  const id = randomUUID();
  assert.ok(await consultations.reserve({ id, receivedAt: '2020-01-01T10:00:00.000Z', name: 'Jo Wren', email: 'jo@wren-old.example', company: 'Wren', jobTitle: 'COO',
    topic: 'pilot', message: 'Hello', industry: null, originPage: null, campaign: null, marketingConsent: false, attendeeTimeZone: 'Europe/London', startAt: '2020-02-01T10:00:00.000Z' }));
  assert.equal(await consultations.deleteLastContactBefore('2021-01-01T00:00:00.000Z'), 0, 'one being reserved is left to its flow');
  await consultations.confirm(id, { providerUid: `uid-${id}`, hostKey: 'tommy', startAt: '2020-02-01T10:00:00.000Z', endAt: '2020-02-01T10:30:00.000Z',
    status: 'booked', hostName: null, hostEmail: null, at: '2020-01-01T10:00:00.000Z' });
  assert.equal(await consultations.deleteLastContactBefore('2021-01-01T00:00:00.000Z'), 1);
  assert.equal(await consultations.find(id), undefined);
});
