// Background work (docs/siloBackgroundWork.doc.md; 4 Dec 2026), against a migrated database: a job is recorded and run by
// its owning service's worker as the person who asked, says how far it has got, and finishes once, telling its asker.
// Cancelled before it starts it never runs; cancelled while running it stops at its next safe point. A job whose session
// has ended stops and says why. A failure says Silo's own words for what the asker can act on. A worker that goes quiet
// loses its job to another once; lost twice, the job is interrupted. Another member's job is not found.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, afterEach, before, describe, test } from 'node:test';
import type pg from 'pg';
import { loadConfig, type Config } from '../../src/config/index.config.ts';
import { createLogger } from '../../src/infra/logger.infra.ts';
import { inTransaction, openDatabases, type Databases, type RequestContext } from '../../src/infra/postgres.infra.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { backgroundJobRepo } from '../../src/repos/platform/backgroundJob.repo.ts';
import {
  cancelMyJob, enqueueJob, jobWorker, listMyJobs, readMyJob, type JobEnd, type JobHandler, type JobWorker,
} from '../../src/services/jobs/jobs.service.ts';
import { AppError } from '../../src/utils/errors.util.ts';
import { CELL_ID, createLocalCell, createMembership, createOrganisation, createUser } from '../db/fixtures.helper.ts';
import { createHarness, inTx, uuidv7, type Harness } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';

const quiet = createLogger({ service: 'test', cell: CELL_ID, release: 'test', level: 'error', write: () => undefined });
const env = (service: string, url: string): Config => loadConfig({
  SILO_ENV: 'test', SILO_SERVICE: service, SILO_CELL_ID: CELL_ID, SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk', SILO_HOSTING: 'gke',
  SILO_BUILD_TARGET: 'commercial', HTTP_HOST: '127.0.0.1', HTTP_PORT: '0', HTTP_DRAIN_SECONDS: '0', PG_CONTROL_URL: url,
  REDIS_SESSION_URL: `${LOCAL.redisUrl}/0`, REDIS_DATA_URL: `${LOCAL.redisUrl}/1`,
});

async function until<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let h: Harness;
let migrate: pg.Client;
let app: pg.Client;
let auth: pg.Client;
let databases: Databases;
let org: string;
let asker: RequestContext;
let other: RequestContext;
const notified: unknown[] = [];
const services = {
  async call(_contract: unknown, input: { body: unknown }) {
    notified.push(input.body);
    return { notification: {}, created: true };
  },
} as unknown as ServiceClient;

/** A session for a user in the organisation, as auth writes one. */
async function session(userId: string, membershipId: string): Promise<string> {
  const id = uuidv7();
  await inTx(auth, { userId }, () => auth.query(
    `insert into iam.sessions (id, token_hash, user_id, organisation_id, active_membership_id, expires_at, auth_method)
     values ($1, $2, $3, $4, $5, now() + interval '1 day', 'password')`, [id, randomBytes(32), userId, org, membershipId]));
  return id;
}

let worker: { w: JobWorker; stop: AbortController; done: Promise<void> } | undefined;
function start(handlers: JobHandler[], options: { lostAfterMs?: number } = {}): JobWorker {
  const w = jobWorker({ databases, services, logger: quiet }, { service: 'workspace', handlers, pollMs: 40, heartbeatMs: 40, lostAfterMs: options.lostAfterMs ?? 2_000, drainMs: 1_000 });
  const stop = new AbortController();
  worker = { w, stop, done: w.run(stop.signal) };
  return w;
}

const enqueue = (kind: string, as: RequestContext = asker) =>
  inTransaction(databases.pool('control'), as, (db) => enqueueJob(db, as, { kind, service: 'workspace', subject: { thing: 'a', sequence: 1 } }));
const statusOf = (id: string, as: RequestContext = asker) => readMyJob({ databases }, { request: as }, id);
const settled = (id: string) => until(`job ${id} to finish`, async () => {
  const j = await statusOf(id);
  return j.finishedAt === null ? undefined : j;
});

describe('background work (4 Dec 2026)', () => {
  before(async () => {
    h = await createHarness();
    migrate = await h.connect('test_migrate');
    app = await h.connect('test_app');
    auth = await h.connect('test_auth');
    await createLocalCell(migrate);
    org = await createOrganisation(app, 'jobs');
    const user = await createUser(auth, 'asker@jobs.example');
    const membership = await createMembership(app, org, user);
    asker = { organisationId: org, membershipId: membership, userId: user, sessionId: await session(user, membership) };
    const otherUser = await createUser(auth, 'other@jobs.example');
    const otherMembership = await createMembership(app, org, otherUser);
    other = { organisationId: org, membershipId: otherMembership, userId: otherUser, sessionId: await session(otherUser, otherMembership) };
    databases = openDatabases(env('workspace', h.url('test_app')).postgres, 'workspace', ['control']);
  });

  afterEach(async () => {
    if (worker !== undefined) {
      worker.stop.abort();
      await worker.done;
      worker = undefined;
    }
    notified.length = 0;
  });

  after(async () => {
    await databases?.close();
    await h?.close();
  });

  test('a job runs as its asker, says how far it has got, finishes with its result once, and its asker is told', async () => {
    const seen: { request?: RequestContext; stage?: string | null } = {};
    const w = start([{
      kind: 'echo',
      async run(run) {
        seen.request = run.ctx.request;
        await run.stage('working');
        seen.stage = (await statusOf(run.job.id)).stage;
        return { made: 'x' };
      },
    }]);
    const job = await enqueue('echo');
    assert.equal(job.status, 'queued');
    w.wake();
    const done = await settled(job.id);
    assert.equal(done.status, 'succeeded');
    assert.deepEqual(done.result, { made: 'x' });
    assert.deepEqual(done.subject, { thing: 'a', sequence: 1 });
    assert.deepEqual(seen.request, asker, 'run as the person who asked, in their session');
    assert.equal(seen.stage, 'working');
    assert.deepEqual(notified, [{ recipientMembershipId: asker.membershipId, kind: 'job_finished', source: { backgroundJobId: job.id } }]);
    const mine = await listMyJobs({ databases }, { request: asker });
    assert.ok(mine.some((j) => j.id === job.id), 'in the asker\'s list for a day after it finished');
  });

  test('cancelled before it starts, a job ends cancelled and never runs', async () => {
    let ran = 0;
    const job = await enqueue('count');
    const cancelled = await cancelMyJob({ databases }, { request: asker }, job.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.notEqual(cancelled.finishedAt, null);
    start([{ kind: 'count', async run() { ran += 1; return {}; } }]);
    await pause(300);
    assert.equal(ran, 0);
    assert.equal((await statusOf(job.id)).status, 'cancelled');
  });

  test('cancelled while it runs, a job stops at its next safe point, and its record is closed', async () => {
    const ends: JobEnd[] = [];
    let started = false;
    start([{
      kind: 'wait',
      async run(run) {
        started = true;
        await new Promise((_resolve, reject) => run.signal.addEventListener('abort', () => reject(run.signal.reason), { once: true }));
        return {};
      },
      async ended(_job, end) { ends.push(end); },
    }]);
    const job = await enqueue('wait');
    await until('the job to start', async () => (started ? true : undefined));
    const asked = await cancelMyJob({ databases }, { request: asker }, job.id);
    assert.equal(asked.status, 'running');
    assert.equal(asked.cancelRequested, true);
    const done = await settled(job.id);
    assert.equal(done.status, 'cancelled');
    assert.deepEqual(ends, ['cancelled']);
  });

  test('a job whose session has ended stops and says why, and its asker is told', async () => {
    const ends: JobEnd[] = [];
    let ran = 0;
    const ended = { ...asker, sessionId: await session(asker.userId!, asker.membershipId!) };
    await inTx(auth, { userId: asker.userId! }, () => auth.query('update iam.sessions set revoked_at = now() where id = $1', [ended.sessionId]));
    const job = await enqueue('count', ended);
    start([{ kind: 'count', async run() { ran += 1; return {}; }, async ended(_job, end) { ends.push(end); } }]).wake();
    const done = await settled(job.id);
    assert.equal(done.status, 'failed');
    assert.equal(done.failureCode, 'jobs.session_ended');
    assert.equal(done.failureMessage, 'The session it was asked in has ended, so it stopped.');
    assert.equal(ran, 0);
    assert.deepEqual(ends, ['failed']);
    assert.equal(notified.length, 1);
  });

  test('a failure says Silo\'s own words for what the asker can act on, closes its record, and tells the asker', async () => {
    const ends: JobEnd[] = [];
    start([{
      kind: 'refuse',
      async run() { throw new AppError('validation', 'that is not a question Silo can answer', { code: 'ask.not_a_question' }); },
      async ended(_job, end) { ends.push(end); },
    }, {
      kind: 'break',
      async run() { throw new Error('a secret value 4242 in a stack'); },
    }]).wake();
    const refused = await settled((await enqueue('refuse')).id);
    assert.equal(refused.status, 'failed');
    assert.equal(refused.failureCode, 'ask.not_a_question');
    assert.equal(refused.failureMessage, 'that is not a question Silo can answer');
    assert.deepEqual(ends, ['failed']);
    const broken = await settled((await enqueue('break')).id);
    assert.equal(broken.failureCode, 'jobs.failed');
    assert.equal(broken.failureMessage, 'Something went wrong while Silo worked on it.', 'never an internal error\'s own words');
    assert.equal(notified.length, 2);
  });

  test('a job whose worker goes quiet is claimed again once and finished; lost twice, it is interrupted and its asker told', async () => {
    const pool = databases.pool('control');
    const lostAfterMs = 300;
    const lostBefore = () => new Date(Date.now() - lostAfterMs).toISOString();
    // Claimed by a worker that then stops: another claims it, and it finishes.
    const retried = await enqueue('count');
    assert.deepEqual((await inTransaction(pool, {}, (db) => backgroundJobRepo.claim(db, 'workspace', 'ghost-1', lostBefore(), 10))).map((c) => c.id), [retried.id]);
    // Lost twice: claimed by one quiet worker, then by another.
    const lost = await enqueue('count');
    await inTransaction(pool, {}, (db) => backgroundJobRepo.claim(db, 'workspace', 'ghost-2', lostBefore(), 10));
    await pause(lostAfterMs + 100);
    const second = await inTransaction(pool, {}, (db) => backgroundJobRepo.claim(db, 'workspace', 'ghost-3', lostBefore(), 1));
    assert.equal(second.length, 1);
    await pause(lostAfterMs + 100);
    const ends: JobEnd[] = [];
    let ran = 0;
    start([{ kind: 'count', async run() { ran += 1; return { done: true }; }, async ended(_job, end) { ends.push(end); } }], { lostAfterMs }).wake();
    const ids = [retried.id, lost.id];
    const [a, b] = await Promise.all(ids.map((id) => settled(id)));
    const byStatus = new Map([a!, b!].map((j) => [j.status, j]));
    assert.deepEqual([...byStatus.keys()].sort(), ['interrupted', 'succeeded']);
    assert.equal(byStatus.get('interrupted')!.failureCode, 'jobs.interrupted');
    assert.equal(byStatus.get('interrupted')!.failureMessage, 'Silo stopped while working on it. Ask for it again.');
    assert.equal(ran, 1);
    assert.deepEqual(ends, ['interrupted']);
    assert.equal(notified.length, 2);
  });

  test('the service itself may ask, in an organisation: the job runs there as the service, and nobody is told', async () => {
    let seen: RequestContext | undefined;
    start([{ kind: 'weekly', async run(run) { seen = run.ctx.request; return {}; } }]).wake();
    const service = { organisationId: org };
    const job = await inTransaction(databases.pool('control'), service, (db) => enqueueJob(db, service, { kind: 'weekly', service: 'workspace', subject: { connectionId: 'c1' } }));
    assert.equal(job.requestedBy, null);
    await until('it to run', async () => (seen === undefined ? undefined : true));
    assert.deepEqual(seen, { organisationId: org });
    await until('it to finish', async () => {
      const [row] = (await migrate.query('select status from platform.background_jobs where id = $1', [job.id])).rows;
      return row.status === 'succeeded' ? true : undefined;
    });
    assert.deepEqual(notified, [], 'nobody to tell');
  });

  test('another member\'s job is not found, read or cancelled', async () => {
    const job = await enqueue('count');
    await assert.rejects(statusOf(job.id, other), (error: unknown) => error instanceof AppError && error.code === 'jobs.not_found');
    await assert.rejects(cancelMyJob({ databases }, { request: other }, job.id), (error: unknown) => error instanceof AppError && error.code === 'jobs.not_found');
    assert.equal((await listMyJobs({ databases }, { request: other })).some((j) => j.id === job.id), false);
    await cancelMyJob({ databases }, { request: asker }, job.id);
  });
});
