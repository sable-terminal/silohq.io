// Background work asked for from code (ENG-732, D-34; docs/siloDeveloperMode.doc.md 2.6), in a test cell with a service of
// the test's own whose worker runs a job a step at a time: each step checks a permission as the person, and may charge.
// - It outlives its 15-minute access token: it runs in a work session auth opened for it, of the same credential and
//   scopes, whose token nobody holds, and goes on after the access token has ended.
// - It stops when its credential is revoked, when its person loses the Developer role or is suspended, and at the
//   organisation's longest job time (Settings, Developer Mode), each saying why.
// - It is held to the budgets as it runs: a charge that would pass a budget that refuses stops it.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { createDeveloperCredential, DEVELOPER_SCOPES, revokeDeveloperCredential } from '../../src/contracts/auth/developerCredential.contract.ts';
import { readDeveloperPolicy, updateDeveloperPolicy, type DeveloperPolicyChange } from '../../src/contracts/auth/developerPolicy.contract.ts';
import { charge } from '../../src/contracts/metering/charge.contract.ts';
import { grantRole, revokeRole, suspendMember } from '../../src/contracts/policy/admin.contract.ts';
import { authorise } from '../../src/contracts/policy/decision.contract.ts';
import type { RequestContext } from '../../src/infra/postgres.infra.ts';
import { defineService } from '../../src/infra/service.infra.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { createMeteringService } from '../../src/routes/metering/index.route.ts';
import { enqueueJob, jobWorker, type JobHandler } from '../../src/services/jobs/jobs.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import type { Signed } from './connect.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

let r: RecognitionCell;
let base = '';

const ALL = DEVELOPER_SCOPES as unknown as string[];
const DEFAULTS: Omit<DeveloperPolicyChange, 'version'> = {
  requestsPerMinute: { organisation: null, person: null, credential: null },
  concurrent: { person: null, credential: null },
  budget: { period: 'period', personTokens: null, credentialTokens: null, personSimulations: null, credentialSimulations: null, atLimit: 'alert' },
  scopes: { credential: ALL as never, application: ALL as never, firstParty: ALL as never, registered: ALL as never },
  lifetime: { maxCredentialDays: 365, maxGrantDays: 365, rotationDays: null, maxJobMinutes: 360 },
  ipAllow: [],
};

/** What each run of the test job saw, by job: the session each step ran in, and whether developer.use was allowed. */
const seen = new Map<string, { sessionId: string | undefined; allowed: boolean }[]>();

/** A job a step at a time until it is stopped: each step checks a permission as its person and, if asked, charges. */
const stepper = (services: ServiceClient): JobHandler => ({
  kind: 'test_from_code', notify: false,
  async run({ job, ctx, signal, stage }) {
    for (let step = 1; ; step += 1) {
      if (signal.aborted) throw signal.reason;
      const decision = await services.call(authorise, { body: { permission: 'developer.use' } }, { request: ctx.request, correlationId: ctx.correlationId });
      seen.set(job.id, [...(seen.get(job.id) ?? []), { sessionId: ctx.request.sessionId, allowed: decision.decision === 'allow' }]);
      if ((job.subject as { charge?: boolean }).charge === true) {
        await services.call(charge, { body: { operation: 'compile', correlationId: uuidv7() } }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: uuidv7() });
      }
      await stage(`step_${step}`);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  },
});

async function exchange(clientId: string, clientSecret: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1/developer/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: r.cell.org, clientId, clientSecret }),
  });
  return { status: res.status, body: await res.json() };
}

let admin: Signed;
let dev: Signed;

/**
 * A member of engineering whom its Admin gave the Developer role, with the assignment. Each member is invited by root, whose
 * sign-ins are limited, so the tests share the Admin and a developer where they can.
 */
async function developerNamed(email: string): Promise<{ who: Signed; admin: Signed; assignment: string }> {
  const who = await r.cell.member(email, 'Member', 'engineering');
  const assignment = (await r.gateway.call(grantRole, {
    body: { membershipId: who.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! },
  }, r.cell.as(admin))).id;
  return { who, admin, assignment };
}

/** A credential of the person's, exchanged for an access token: the credential, and the session the token is. */
async function fromCode(who: Signed): Promise<{ credentialId: string; sessionId: string; token: string }> {
  const { credential, secret } = await r.gateway.call(createDeveloperCredential, {
    body: { acceptTerms: true, name: `Long work ${uuidv7().slice(-6)}`, scopes: ['workspace:read', 'model:read'] as never,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  }, r.cell.as(who));
  const issued = await exchange(credential.id, secret);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const { rows } = await r.cell.migrate.query('select id from iam.sessions where developer_credential_id = $1 and background_job_id is null', [credential.id]);
  return { credentialId: credential.id, sessionId: rows[0].id, token: issued.body.accessToken };
}

const requestOf = (who: Signed, sessionId: string): RequestContext => ({ organisationId: r.cell.org, membershipId: who.membershipId, sessionId });

/** Asks for the job as a route would, in the access session it was asked in. */
const ask = (who: Signed, sessionId: string, subject: Record<string, boolean> = {}) =>
  inTx(r.cell.app, { orgId: r.cell.org }, () => enqueueJob(r.cell.app, requestOf(who, sessionId), { kind: 'test_from_code', service: 'studio', subject }));

async function until<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
interface JobState { status: string; stage: string | null; failureCode: string | null; failureMessage: string | null; finishedAt: string | null }
const read = async (jobId: string): Promise<JobState> => (await r.cell.migrate.query(
  `select status, stage, failure_code as "failureCode", failure_message as "failureMessage", finished_at as "finishedAt"
     from platform.background_jobs where id = $1`, [jobId])).rows[0];
const stepOf = (job: JobState) => Number(/^step_(\d+)$/.exec(job.stage ?? '')?.[1] ?? 0);
const reached = (jobId: string, step: number) => until(`job ${jobId} to reach step ${step}`, async () => {
  const job = await read(jobId);
  return stepOf(job) >= step || job.finishedAt !== null ? job : undefined;
});
const settled = (jobId: string) => until(`job ${jobId} to finish`, async () => {
  const job = await read(jobId);
  return job.finishedAt === null ? undefined : job;
});

async function setPolicy(change: Partial<Omit<DeveloperPolicyChange, 'version'>> = {}) {
  const { policy } = await r.gateway.call(readDeveloperPolicy, {}, r.cell.as(r.root));
  await r.gateway.call(updateDeveloperPolicy, { body: { ...DEFAULTS, ...change, version: policy.version } }, r.cell.as(r.root));
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  // Metering started after notify, so that a budget's warnings can be told; then the test's own service, which knows both.
  await r.cell.start(createMeteringService(), 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl });
  await r.cell.start(defineService({
    name: 'studio',
    needs: { postgres: ['control'] },
    async create(deps) {
      const jobs = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger },
        { service: 'studio', handlers: [stepper(deps.services)], pollMs: 50, heartbeatMs: 100 });
      return { routes: [], workers: [jobs] };
    },
  }), 'studio', 'test_app');
  admin = await r.cell.member('eng.admin@acme.example', 'Admin', 'engineering');
  dev = (await developerNamed('long@acme.example')).who;
});

after(async () => {
  await r?.close();
});

describe('background work asked for from code (ENG-732)', () => {
  test('it outlives its access token: it runs in a work session of the same credential and scopes, whose token nobody holds', async () => {
    const who = dev;
    const asked = await fromCode(who);
    const job = await ask(who, asked.sessionId);
    await reached(job.id, 3);

    const work = await r.cell.migrate.query(
      `select s.id, s.developer_credential_id as credential, s.scopes, s.expires_at, j.work_session_id as job_work
         from iam.sessions s join platform.background_jobs j on j.id = s.background_job_id where s.background_job_id = $1`, [job.id]);
    assert.equal(work.rows.length, 1, 'one work session for the job');
    const w = work.rows[0];
    assert.notEqual(w.id, asked.sessionId);
    assert.deepEqual([w.credential, [...w.scopes].sort(), w.job_work], [asked.credentialId, ['model:read', 'workspace:read'], w.id]);
    const hours = (Date.parse(w.expires_at) - Date.now()) / 3_600_000;
    assert.ok(hours > 5.9 && hours <= 6, 'it lasts the organisation\'s longest job time: six hours unless set');
    assert.ok(seen.get(job.id)!.every((s) => s.sessionId === w.id && s.allowed), 'each step ran in the work session, allowed as the person');

    // The access token ends, as it does after 15 minutes; the work goes on.
    await r.cell.migrate.query(`update iam.sessions set expires_at = issued_at + interval '1 millisecond' where id = $1`, [asked.sessionId]);
    const res = await fetch(`${base}/api/v1/background-jobs`, { headers: { authorization: `Bearer ${asked.token}` } });
    assert.equal(res.status, 401, 'the token has ended');
    const now = stepOf(await read(job.id));
    const later = await reached(job.id, now + 5);
    assert.equal(later.finishedAt, null, 'still running after its token ended');
    await r.cell.migrate.query('update platform.background_jobs set cancel_requested = true where id = $1', [job.id]);
    assert.equal((await settled(job.id)).status, 'cancelled');
  });

  test('revoking its credential stops it, and says why', async () => {
    const who = dev;
    const asked = await fromCode(who);
    const job = await ask(who, asked.sessionId);
    await reached(job.id, 2);
    await r.gateway.call(revokeDeveloperCredential, { params: { credentialId: asked.credentialId } }, r.cell.as(who));
    const done = await settled(job.id);
    assert.deepEqual([done.status, done.failureCode], ['failed', 'jobs.developer_access_ended']);
    // Never started again: a credential revoked before its work starts refuses it.
    const late = await ask(who, asked.sessionId);
    assert.deepEqual([(await settled(late.id)).failureCode], ['jobs.developer_access_ended']);
  });

  test('its person losing the Developer role, or being suspended, stops it', async () => {
    const lost = await developerNamed('no.longer@acme.example');
    const first = await fromCode(lost.who);
    const job = await ask(lost.who, first.sessionId);
    await reached(job.id, 2);
    await r.gateway.call(revokeRole, { params: { assignmentId: lost.assignment } }, r.cell.as(lost.admin));
    assert.equal((await settled(job.id)).failureCode, 'jobs.developer_access_ended');

    const suspended = await developerNamed('suspended@acme.example');
    const second = await fromCode(suspended.who);
    const other = await ask(suspended.who, second.sessionId);
    await reached(other.id, 2);
    await r.gateway.call(suspendMember, { params: { membershipId: suspended.who.membershipId } }, r.cell.as(suspended.admin));
    const ended = await settled(other.id);
    assert.deepEqual([ended.status, ended.failureCode], ['failed', 'jobs.developer_access_ended']);
  });

  test('it stops at the organisation\'s longest job time, whatever its credential', async () => {
    await setPolicy({ lifetime: { ...DEFAULTS.lifetime, maxJobMinutes: 5 } });
    const who = dev;
    const asked = await fromCode(who);
    const job = await ask(who, asked.sessionId);
    await reached(job.id, 2);
    const { rows } = await r.cell.migrate.query('select expires_at from iam.sessions where background_job_id = $1', [job.id]);
    const minutes = (Date.parse(rows[0].expires_at) - Date.now()) / 60_000;
    assert.ok(minutes > 4.5 && minutes <= 5, 'five minutes, as set');
    // Its five minutes pass.
    await r.cell.migrate.query(`update iam.sessions set expires_at = issued_at + interval '1 millisecond' where background_job_id = $1`, [job.id]);
    const done = await settled(job.id);
    assert.deepEqual([done.status, done.failureCode], ['failed', 'jobs.time_limit']);
    assert.match(done.failureMessage ?? '', /Settings, Developer Mode/);
    await setPolicy();
  });

  test('it is held to the budgets as it runs: a charge past a budget that refuses stops it', async () => {
    const who = dev;
    await r.cell.migrate.query(
      `insert into billing.token_balances (id, organisation_id, membership_id, purchased_remaining) values ($1, $2, $3, 100000)
       on conflict (organisation_id, membership_id) do update set purchased_remaining = 100000`, [uuidv7(), r.cell.org, who.membershipId]);
    await setPolicy({ budget: { ...DEFAULTS.budget, credentialTokens: 3, atLimit: 'refuse' } });
    const asked = await fromCode(who);
    // Its token ends before the work does: the budget still holds.
    await r.cell.migrate.query(`update iam.sessions set expires_at = issued_at + interval '1 millisecond' where id = $1`, [asked.sessionId]);
    const job = await ask(who, asked.sessionId, { charge: true });
    const done = await settled(job.id);
    assert.deepEqual([done.status, done.failureCode], ['failed', 'metering.developer_budget_reached']);
    const ledger = await r.cell.migrate.query(
      'select count(*)::int as n from billing.token_transactions where organisation_id = $1 and developer_credential_id = $2', [r.cell.org, asked.credentialId]);
    assert.equal(ledger.rows[0].n, 3, 'three charges, each naming the credential; the fourth refused');
    await setPolicy();
  });
});
