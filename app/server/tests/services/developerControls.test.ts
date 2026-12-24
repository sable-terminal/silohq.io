// Developer Mode, DM4 (ENG-725, docs/siloDeveloperMode.doc.md 2.6): the controls an organisation's holders of
// developer.manage set, over a real gateway. Each refuses or alerts as set, applies on the next request and can be undone
// (D-32): requests per minute for the organisation, the person and the credential; requests in flight and background jobs;
// credit budgets that tell at 80% and 100% and, if chosen, refuse; the scopes each kind may have, a kind turned off;
// credentials' longest lifetime and rotation; and the addresses credentials may be used from. Changing the controls is
// browser-only and audited; reading them is open to code.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  createDeveloperCredential, DEVELOPER_SCOPES, listDeveloperCredentials, revokeDeveloperCredential, updateDeveloperCredential,
} from '../../src/contracts/auth/developerCredential.contract.ts';
import { readOAuthAuthorisation } from '../../src/contracts/auth/developerOAuth.contract.ts';
import { readDeveloperPolicy, updateDeveloperPolicy, type DeveloperPolicyChange } from '../../src/contracts/auth/developerPolicy.contract.ts';
import { charge } from '../../src/contracts/metering/charge.contract.ts';
import { grantRole } from '../../src/contracts/policy/admin.contract.ts';
import { developerSlotKeys } from '../../src/infra/keyspaces.infra.ts';
import { createLogger } from '../../src/infra/logger.infra.ts';
import { connectRedis, type RedisStore } from '../../src/infra/redis.infra.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { createMeteringService } from '../../src/routes/metering/index.route.ts';
import { enqueueJob } from '../../src/services/jobs/jobs.service.ts';
import { isAppError } from '../../src/utils/errors.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import type { Signed } from './connect.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

let r: RecognitionCell;
let base = '';
let data: RedisStore;

const ALL = DEVELOPER_SCOPES as unknown as string[];
const DEFAULTS: Omit<DeveloperPolicyChange, 'version'> = {
  requestsPerMinute: { organisation: null, person: null, credential: null },
  concurrent: { person: null, credential: null },
  budget: { period: 'period', personTokens: null, credentialTokens: null, personSimulations: null, credentialSimulations: null, atLimit: 'alert' },
  scopes: { credential: ALL as never, application: ALL as never, firstParty: ALL as never, registered: ALL as never },
  lifetime: { maxCredentialDays: 365, maxGrantDays: 365, rotationDays: null, maxJobMinutes: 360 },
  ipAllow: [],
};

const inAWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString();

async function exchange(clientId: string, clientSecret: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1/developer/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: r.cell.org, clientId, clientSecret }),
  });
  return { status: res.status, body: await res.json() };
}

async function call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text), headers: res.headers };
}

const made = (who: Signed, scopes: string[], extra: { ipAllow?: string[] } = {}) =>
  r.gateway.call(createDeveloperCredential, { body: { acceptTerms: true, name: 'Nightly export', scopes: scopes as never, expiresAt: inAWeek(), ...extra } }, r.cell.as(who));

async function tokenFor(who: Signed, scopes: string[] = ['model:read', 'workspace:read', 'admin:read']) {
  const { credential, secret } = await made(who, scopes);
  const issued = await exchange(credential.id, secret);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  return { id: credential.id, secret, token: issued.body.accessToken as string };
}

/** The developer session a credential's token is, as iam.sessions holds it. */
async function sessionOf(credentialId: string): Promise<string> {
  const { rows } = await r.cell.migrate.query(
    'select id from iam.sessions where developer_credential_id = $1 order by issued_at desc limit 1', [credentialId]);
  return rows[0].id;
}

/** The policy as the defaults with these changes, saved by a Super admin at the version it now has. */
async function setPolicy(change: Partial<Omit<DeveloperPolicyChange, 'version'>> = {}) {
  const { policy } = await r.gateway.call(readDeveloperPolicy, {}, r.cell.as(r.root));
  return (await r.gateway.call(updateDeveloperPolicy, { body: { ...DEFAULTS, ...change, version: policy.version } }, r.cell.as(r.root))).policy;
}

async function refused(promise: Promise<unknown>, code: string): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    assert.ok(isAppError(error), `an AppError, not ${String(error)}`);
    assert.equal(error.code, code, error.message);
    return { ...error.details, message: error.message };
  }
  throw new assert.AssertionError({ message: `expected ${code}` });
}

/** A member of engineering whom its Admin gave the Developer role. */
async function developerNamed(email: string): Promise<Signed> {
  const admin = await r.cell.member(`admin.${email}`, 'Admin', 'engineering');
  const who = await r.cell.member(email, 'Member', 'engineering');
  await r.gateway.call(grantRole, {
    body: { membershipId: who.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! },
  }, r.cell.as(admin));
  return who;
}

let developer: Signed;

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  data = await connectRedis('data', {
    session: `${LOCAL.redisUrl}/0`, data: `${LOCAL.redisUrl}/1`, state: `${LOCAL.redisUrl}/1`, persistenceCheck: 'config', commandTimeoutMs: 2_000,
  }, { logger: createLogger({ service: 'test', cell: 'test', release: 'test', level: 'error', write: () => undefined }) });
  // The cell starts metering before notify, so that metering cannot reach it; one started now can, and the budget test's
  // charges go to it (a client made after it is started addresses it).
  await r.cell.start(createMeteringService(), 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl });
  developer = await developerNamed('dev@acme.example');
});

after(async () => {
  await data?.close();
  await r?.close();
});

describe('Developer Mode\'s controls (ENG-725)', () => {
  test('code may read the controls; only a holder of developer.manage changes them, in a browser, and each change is audited', async () => {
    const { token } = await tokenFor(developer);
    const read = await call(token, 'GET', '/developer/policy');
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual([read.body.policy.version, read.body.policy.lifetime.maxCredentialDays, read.body.policy.scopes.credential.length], [0, 365, 26]);
    const changed = await call(token, 'PUT', '/developer/policy', { ...DEFAULTS, version: 0 });
    assert.deepEqual([changed.status, changed.body.error.code], [403, 'developer.browser_only']);
    await refused(r.gateway.call(updateDeveloperPolicy, { body: { ...DEFAULTS, version: 0 } }, r.cell.as(developer)), 'auth.not_permitted');

    const saved = await setPolicy({ requestsPerMinute: { organisation: 1000, person: 500, credential: 100 }, ipAllow: ['127.0.0.1', '10.1.2.3/8'] });
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.ipAllow, ['127.0.0.1/32', '10.0.0.0/8'], 'a range is kept as its network');
    const audited = await r.cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'developer_policy_changed' order by created_at desc limit 1`,
      [r.cell.org]);
    assert.deepEqual(audited.rows[0].payload.detail, {
      requests_per_minute_organisation: 1000, requests_per_minute_person: 500, requests_per_minute_credential: 100, address_ranges: 2, version: 1,
    });
    // Someone else changed it meanwhile; a finer limit above a coarser one; an entry that is not an address.
    await refused(r.gateway.call(updateDeveloperPolicy, { body: { ...DEFAULTS, version: 0 } }, r.cell.as(r.root)), 'developer.policy_changed');
    await refused(setPolicy({ requestsPerMinute: { organisation: 10, person: 20, credential: null } }), 'developer.policy_invalid');
    await refused(setPolicy({ ipAllow: ['example.com'] }), 'developer.address_invalid');
    await setPolicy();
  });

  test('requests per minute hold per credential, per person and for the organisation, and say so in the RateLimit fields', async () => {
    await setPolicy({ requestsPerMinute: { organisation: null, person: null, credential: 3 } });
    const one = await tokenFor(developer);
    const first = await call(one.token, 'GET', '/ontology');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual([first.headers.get('ratelimit-policy'), first.headers.get('ratelimit-remaining')], ['3;w=60', '2']);
    await call(one.token, 'GET', '/ontology');
    await call(one.token, 'GET', '/ontology');
    const fourth = await call(one.token, 'GET', '/ontology');
    assert.deepEqual([fourth.status, fourth.body.error.code, fourth.headers.get('ratelimit-remaining')], [429, 'gateway.rate_limited.developer_credential', '0']);
    assert.ok(Number(fourth.headers.get('retry-after')) >= 1);

    // A person's credentials together.
    const person = await developerNamed('person@acme.example');
    await setPolicy({ requestsPerMinute: { organisation: null, person: 4, credential: 3 } });
    const a = await tokenFor(person);
    const b = await tokenFor(person);
    for (let i = 0; i < 3; i += 1) assert.equal((await call(a.token, 'GET', '/ontology')).status, 200);
    assert.equal((await call(b.token, 'GET', '/ontology')).status, 200);
    const over = await call(b.token, 'GET', '/ontology');
    assert.deepEqual([over.status, over.body.error.code], [429, 'gateway.rate_limited.developer_person']);

    // The organisation's credentials and tools together.
    await setPolicy({ requestsPerMinute: { organisation: 2, person: null, credential: null } });
    const other = await developerNamed('other@acme.example');
    const c = await tokenFor(other);
    assert.equal((await call(c.token, 'GET', '/ontology')).status, 200);
    assert.equal((await call(c.token, 'GET', '/ontology')).status, 200);
    const third = await call(c.token, 'GET', '/ontology');
    assert.deepEqual([third.status, third.body.error.code], [429, 'gateway.rate_limited.developer_organisation']);
    await setPolicy();
    assert.equal((await call(c.token, 'GET', '/ontology')).status, 200, 'undone, it applies from the next request');
  });

  test('requests in flight are bounded per credential, and a slot is given back when the response closes', async () => {
    await setPolicy({ concurrent: { person: null, credential: 1 } });
    const { id, token } = await tokenFor(developer);
    const key = developerSlotKeys.key(r.cell.org, { kind: 'credential', subjectId: id });
    // Another request of this credential's, still being answered.
    const running = uuidv7();
    await data.addScored(developerSlotKeys, key, [{ member: running, score: Date.now() + 60_000 }]);
    const busy = await call(token, 'GET', '/ontology');
    assert.deepEqual([busy.status, busy.body.error.code, busy.body.error.details.limit], [429, 'developer.concurrency_limit', 1]);
    await data.addScored(developerSlotKeys, key, [{ member: running, score: 0 }]);
    await data.removeScoredUpTo(developerSlotKeys, key, 0);
    assert.equal((await call(token, 'GET', '/ontology')).status, 200);
    let left = 1;
    for (let i = 0; i < 20 && left > 0; i += 1) {
      left = await data.countScored(developerSlotKeys, key, 0, Number.POSITIVE_INFINITY);
      if (left > 0) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(left, 0, 'the finished request gave its slot back');
    await setPolicy();
  });

  test('background jobs started from code are bounded per person, counted when one is queued', async () => {
    await setPolicy({ concurrent: { person: 1, credential: null } });
    const { id } = await tokenFor(developer);
    const sessionId = await sessionOf(id);
    const request = { organisationId: r.cell.org, membershipId: developer.membershipId, sessionId };
    const job = { kind: 'test_export', service: 'org-export' as const, subject: {} };
    // One already running, asked for through a credential of the person's.
    const { rows: [running] } = await r.cell.migrate.query(
      `insert into platform.background_jobs (id, organisation_id, kind, service, requested_by, user_id, session_id, status, started_at, heartbeat_at, claimed_by)
       select $1, $2, 'test_export', 'org-export', m.id, m.user_id, $3, 'running', now(), now(), 'test' from iam.memberships m where m.id = $4 returning id`,
      [uuidv7(), r.cell.org, sessionId, developer.membershipId]);
    await refused(inTx(r.cell.app, { orgId: r.cell.org }, () => enqueueJob(r.cell.app, request, job)), 'developer.job_concurrency_limit');
    // A person's own work in the browser is not counted: only work asked for from code.
    await inTx(r.cell.app, { orgId: r.cell.org }, () => enqueueJob(r.cell.app, { ...request, sessionId: developer.sessionId }, job));
    await r.cell.migrate.query(`update platform.background_jobs set status = 'succeeded', result = '{}', finished_at = now() where id = $1`, [running.id]);
    const queued = await inTx(r.cell.app, { orgId: r.cell.org }, () => enqueueJob(r.cell.app, request, job));
    assert.equal(queued.sessionId, sessionId, 'with the running one finished, it is queued');
    await r.cell.migrate.query(`update platform.background_jobs set status = 'cancelled', finished_at = now() where kind = 'test_export' and status = 'queued'`);
    await setPolicy();
  });

  test('a credit budget tells at 80% and 100%, refuses past it where chosen, and the ledger names the credential', async () => {
    await r.cell.migrate.query(
      `insert into billing.token_balances (id, organisation_id, membership_id, purchased_remaining) values ($1, $2, $3, 100000)
       on conflict (organisation_id, membership_id) do update set purchased_remaining = 100000`, [uuidv7(), r.cell.org, developer.membershipId]);
    await setPolicy({ budget: { ...DEFAULTS.budget, personTokens: 100, credentialTokens: 5, atLimit: 'refuse' } });
    const { id } = await tokenFor(developer);
    const sessionId = await sessionOf(id);
    const compile = r.cell.client('compile');
    const charged = () => compile.call(charge, { body: { operation: 'compile', correlationId: uuidv7() } }, {
      request: { organisationId: r.cell.org, membershipId: developer.membershipId, sessionId }, idempotencyKey: uuidv7(),
    });
    for (let i = 0; i < 5; i += 1) assert.equal((await charged()).charged, true);
    const over = await refused(charged(), 'metering.developer_budget_reached');
    assert.deepEqual([over['subject'], over['limit'], over['used']], ['credential', 5, 5]);

    const warnings = await r.cell.migrate.query(
      `select subject_kind, pool, threshold, used::int as used, notified_at is not null as told from billing.developer_budget_warnings
        where organisation_id = $1 and subject_id = $2 order by threshold`, [r.cell.org, id]);
    assert.deepEqual(warnings.rows.map((w) => [w.subject_kind, w.pool, w.threshold, w.used, w.told]),
      [['credential', 'tokens', 80, 4, true], ['credential', 'tokens', 100, 5, true]]);
    const told = await r.cell.migrate.query(
      `select recipient_membership_id, channel from workspace.notifications where organisation_id = $1 and kind = 'developer_budget_reached'
        and recipient_membership_id = $2 order by channel`, [r.cell.org, r.root.membershipId]);
    assert.ok(told.rows.length >= 2, 'the Super admin, who manages Developer Mode, is told in the product and by email');
    // And the credential's owner, who does not manage Developer Mode, told as its owner (D-30).
    const owner = await r.cell.migrate.query(
      `select count(*)::int as n from workspace.notifications where organisation_id = $1 and kind = 'developer_budget_yours' and recipient_membership_id = $2`,
      [r.cell.org, developer.membershipId]);
    assert.equal(owner.rows[0].n, 4, 'the owner is told of 80% and 100%, in the product and by email');
    const ownerAsManager = await r.cell.migrate.query(
      `select count(*)::int as n from workspace.notifications where organisation_id = $1 and kind = 'developer_budget_reached' and recipient_membership_id = $2`,
      [r.cell.org, developer.membershipId]);
    assert.equal(ownerAsManager.rows[0].n, 0);
    const audited = await r.cell.migrate.query(
      `select count(*)::int as n from platform.outbox where organisation_id = $1 and payload->>'event' = 'developer_budget_reached'`, [r.cell.org]);
    assert.ok(audited.rows[0].n >= 2);
    const ledger = await r.cell.migrate.query(
      'select count(*)::int as n from billing.token_transactions where organisation_id = $1 and developer_credential_id = $2', [r.cell.org, id]);
    assert.equal(ledger.rows[0].n, 5, 'the refused charge charged nothing');

    // Alert only: work carries on past the budget.
    await setPolicy({ budget: { ...DEFAULTS.budget, personTokens: 100, credentialTokens: 5, atLimit: 'alert' } });
    assert.equal((await charged()).charged, true);
    // A charge outside a developer session is not counted.
    await compile.call(charge, { body: { operation: 'compile', correlationId: uuidv7() } }, {
      request: { organisationId: r.cell.org, membershipId: developer.membershipId, sessionId: developer.sessionId }, idempotencyKey: uuidv7(),
    });
    const usage = await r.cell.migrate.query(
      `select subject_kind, tokens::int as tokens from billing.developer_budget_usage where organisation_id = $1 and subject_id in ($2, $3) order by subject_kind`,
      [r.cell.org, id, developer.membershipId]);
    assert.deepEqual(usage.rows.map((u) => [u.subject_kind, u.tokens]), [['credential', 6], ['person', 6]]);
    await setPolicy();
  });

  test('simulations have their own budget: held to it apart from tokens, and its owner and those who manage it told (D-29, D-30, ENG-734)', async () => {
    await r.cell.migrate.query(
      `insert into billing.token_balances (id, organisation_id, membership_id, purchased_remaining, simulations_purchased_remaining) values ($1, $2, $3, 100000, 100)
       on conflict (organisation_id, membership_id) do update set purchased_remaining = 100000, simulations_purchased_remaining = 100`,
      [uuidv7(), r.cell.org, developer.membershipId]);
    // A simulation budget alone: tokens have none.
    await setPolicy({ budget: { ...DEFAULTS.budget, personSimulations: 50, credentialSimulations: 5, atLimit: 'refuse' } });
    const { id } = await tokenFor(developer);
    const sessionId = await sessionOf(id);
    const compile = r.cell.client('compile');
    const as = () => ({ request: { organisationId: r.cell.org, membershipId: developer.membershipId, sessionId }, idempotencyKey: uuidv7() });
    // Each charge pays for a run of a scenario, as the ledger keys it.
    const scenario = uuidv7();
    await r.cell.migrate.query(
      `insert into simulation.scenarios (id, organisation_id, owner_membership_id, name, kind, mode, bounds, graph_version)
       values ($1, $2, $3, 'From code', 'branch', 'deterministic', '{}', 1)`, [scenario, r.cell.org, developer.membershipId]);
    const simulate = async () => {
      const run = uuidv7();
      await r.cell.migrate.query(
        `insert into simulation.simulation_runs (id, organisation_id, scenario_id, run_by_membership_id, mode, graph_version, started_at)
         values ($1, $2, $3, $4, 'deterministic', 1, now())`, [run, r.cell.org, scenario, developer.membershipId]);
      return compile.call(charge, { body: { operation: 'simulation', correlationId: run, simulationRunId: run } }, as());
    };
    for (let i = 0; i < 5; i += 1) assert.equal((await simulate()).charged, true);
    const over = await refused(simulate(), 'metering.developer_budget_reached');
    assert.deepEqual([over['pool'], over['subject'], over['limit'], over['used']], ['simulations', 'credential', 5, 5]);
    // Tokens are not held by it.
    assert.equal((await compile.call(charge, { body: { operation: 'compile', correlationId: uuidv7() } }, as())).charged, true);

    const warnings = await r.cell.migrate.query(
      `select id, pool, threshold, used::int as used from billing.developer_budget_warnings where organisation_id = $1 and subject_id = $2 order by threshold`,
      [r.cell.org, id]);
    assert.deepEqual(warnings.rows.map((w) => [w.pool, w.threshold, w.used]), [['simulations', 80, 4], ['simulations', 100, 5]]);
    const ids = warnings.rows.map((w) => w.id);
    const told = await r.cell.migrate.query(
      `select kind, recipient_membership_id as who, count(*)::int as n from workspace.notifications
        where organisation_id = $1 and developer_budget_warning_id = any($2::uuid[]) group by kind, recipient_membership_id order by kind`,
      [r.cell.org, ids]);
    const byWho = new Map(told.rows.map((t) => [`${t.kind}:${t.who}`, t.n]));
    assert.equal(byWho.get(`developer_budget_yours:${developer.membershipId}`), 4, 'the owner, of both thresholds, in the product and by email');
    assert.equal(byWho.get(`developer_budget_reached:${r.root.membershipId}`), 4, 'and the Super admin, who manages Developer Mode');
    const usage = await r.cell.migrate.query(
      `select simulations::text as simulations, tokens::int as tokens from billing.developer_budget_usage
        where organisation_id = $1 and subject_kind = 'credential' and subject_id = $2`, [r.cell.org, id]);
    assert.deepEqual([Number(usage.rows[0].simulations), usage.rows[0].tokens > 0], [5, true], 'both counted, each against its own budget');
    // A credential's simulation budget may not be more than a person's.
    await refused(setPolicy({ budget: { ...DEFAULTS.budget, personSimulations: 5, credentialSimulations: 6 } }), 'developer.policy_invalid');
    await setPolicy();
  });

  test('scopes a kind may no longer have stop at once; a kind turned off is refused; loosened, both work again', async () => {
    const { token, id, secret } = await tokenFor(developer, ['model:read', 'workspace:read']);
    await setPolicy({ scopes: { ...DEFAULTS.scopes, credential: ['model:read', 'admin:read'] as never } });
    assert.equal((await call(token, 'GET', '/ontology')).status, 200);
    const narrowed = await call(token, 'GET', '/notifications');
    assert.deepEqual([narrowed.status, narrowed.body.error.code], [403, 'developer.scope_missing']);
    await refused(made(developer, ['workspace:read']), 'developer.scope_not_allowed');

    await setPolicy({ scopes: { ...DEFAULTS.scopes, credential: [] } });
    const off = await call(token, 'GET', '/ontology');
    assert.deepEqual([off.status, off.body.error.code], [403, 'developer.kind_not_allowed']);
    assert.equal((await exchange(id, secret)).body.error.code, 'developer.kind_not_allowed');
    await refused(made(developer, ['model:read']), 'developer.kind_not_allowed');

    await setPolicy();
    assert.equal((await call(token, 'GET', '/notifications')).status, 200, 'loosened, the same session works again');
  });

  test('a revoked credential never works again, however the controls are loosened (D-32, ENG-735)', async () => {
    const { token, id, secret } = await tokenFor(developer, ['model:read']);
    // Held back by a control, then revoked while held back.
    await setPolicy({ scopes: { ...DEFAULTS.scopes, credential: [] }, lifetime: { maxCredentialDays: 30, maxGrantDays: 365, rotationDays: 7, maxJobMinutes: 360 } });
    assert.equal((await call(token, 'GET', '/ontology')).body.error.code, 'developer.kind_not_allowed');
    await r.gateway.call(revokeDeveloperCredential, { params: { credentialId: id } }, r.cell.as(developer));
    // Every control loosened back: its session stays ended, and its secret buys nothing.
    await setPolicy();
    assert.equal((await call(token, 'GET', '/ontology')).status, 401, 'its session stays ended');
    assert.equal((await exchange(id, secret)).body.error.code, 'auth.developer_credential_invalid', 'its secret stays refused');
    // Tightened and loosened once more, and still refused: a revocation is never undone by a control.
    await setPolicy({ scopes: { ...DEFAULTS.scopes, credential: ['model:read'] as never } });
    await setPolicy();
    assert.equal((await exchange(id, secret)).body.error.code, 'auth.developer_credential_invalid');
    const listed = await r.gateway.call(listDeveloperCredentials, { query: {} }, r.cell.as(developer));
    assert.equal(listed.credentials.find((c) => c.id === id)?.status, 'revoked');
  });

  test('tools that registered themselves can be turned off: the consent page says so', async () => {
    const registered = await fetch(`${base}/api/v1/oauth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Desktop assistant', redirect_uris: ['http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' }),
    });
    const client = await registered.json() as { client_id: string };
    const query = {
      clientId: client.client_id, redirectUri: 'http://127.0.0.1/callback', responseType: 'code', state: 's',
      codeChallenge: randomBytes(32).toString('base64url'), codeChallengeMethod: 'S256', scope: 'model:read workspace:read',
    };
    await setPolicy({ scopes: { ...DEFAULTS.scopes, registered: ['model:read'] as never } });
    const narrowed = await r.gateway.call(readOAuthAuthorisation, { query }, r.cell.as(developer));
    assert.equal(narrowed.outcome, 'ask');
    if (narrowed.outcome === 'ask') assert.deepEqual([narrowed.allowed, narrowed.requested], [['model:read'], ['model:read']]);
    await setPolicy({ scopes: { ...DEFAULTS.scopes, registered: [] } });
    const off = await r.gateway.call(readOAuthAuthorisation, { query }, r.cell.as(developer));
    assert.equal(off.outcome, 'refused');
    if (off.outcome === 'refused') assert.match(off.description, /tools that registered themselves/);
    await setPolicy();
  });

  test('a credential lasts no longer than allowed, and one overdue for rotation stops until it is rotated', async () => {
    await setPolicy({ lifetime: { maxCredentialDays: 30, maxGrantDays: 365, rotationDays: 7, maxJobMinutes: 360 } });
    await refused(r.gateway.call(createDeveloperCredential, {
      body: { acceptTerms: true, name: 'Too long', scopes: ['model:read'] as never, expiresAt: new Date(Date.now() + 60 * 86_400_000).toISOString() },
    }, r.cell.as(developer)), 'auth.developer_credential_expiry');
    const { id, secret, token } = await tokenFor(developer);
    const listed = await call(token, 'GET', '/developer/credentials');
    const mine = listed.body.credentials.find((c: { id: string }) => c.id === id);
    assert.ok(Date.parse(mine.rotationDueAt) > Date.now() + 6 * 86_400_000, 'it says when it must be rotated by');

    // Eight days since it was made or rotated.
    await r.cell.migrate.query(`update iam.developer_credentials set rotated_at = now() - interval '8 days' where id = $1`, [id]);
    const due = await call(token, 'GET', '/ontology');
    assert.deepEqual([due.status, due.body.error.code], [403, 'developer.rotation_due']);
    assert.equal((await exchange(id, secret)).body.error.code, 'developer.rotation_due');

    // Older than the longest lifetime (made 40 days ago), whatever its rotation.
    await r.cell.migrate.query('alter table iam.developer_credentials disable trigger developer_credentials_frozen');
    try {
      await r.cell.migrate.query(`update iam.developer_credentials set created_at = now() - interval '40 days', rotated_at = now() where id = $1`, [id]);
    } finally {
      await r.cell.migrate.query('alter table iam.developer_credentials enable trigger developer_credentials_frozen');
    }
    const old = await call(token, 'GET', '/ontology');
    assert.deepEqual([old.status, old.body.error.code], [403, 'developer.lifetime_exceeded']);
    await setPolicy();
    assert.equal((await call(token, 'GET', '/ontology')).status, 200, 'undone, it works again');
  });

  test('credentials are used only from the addresses the organisation and the credential allow', async () => {
    const { id, secret, token } = await tokenFor(developer);
    await setPolicy({ ipAllow: ['203.0.113.0/24'] });
    const elsewhere = await call(token, 'GET', '/ontology');
    assert.deepEqual([elsewhere.status, elsewhere.body.error.code], [403, 'developer.ip_not_allowed']);
    assert.equal((await exchange(id, secret)).body.error.code, 'developer.ip_not_allowed');
    await setPolicy({ ipAllow: ['127.0.0.0/8', '::1'] });
    assert.equal((await call(token, 'GET', '/ontology')).status, 200);

    // The credential's own, narrower; changing it is the owner's, in a browser, and audited.
    const own = await call(token, 'PATCH', `/developer/credentials/${id}`, { ipAllow: ['10.0.0.0/8'] });
    assert.deepEqual([own.status, own.body.error.code], [403, 'developer.browser_only']);
    const { credential } = await r.gateway.call(updateDeveloperCredential, { params: { credentialId: id }, body: { ipAllow: ['10.0.0.0/8'] } },
      r.cell.as(developer));
    assert.deepEqual(credential.ipAllow, ['10.0.0.0/8']);
    assert.equal((await call(token, 'GET', '/ontology')).body.error.code, 'developer.ip_not_allowed');
    await r.gateway.call(updateDeveloperCredential, { params: { credentialId: id }, body: { ipAllow: ['127.0.0.1'] } }, r.cell.as(developer));
    assert.equal((await call(token, 'GET', '/ontology')).status, 200);
    const audited = await r.cell.migrate.query(
      `select count(*)::int as n from platform.outbox where organisation_id = $1 and payload->>'event' = 'developer_credential_updated'
        and payload->'detail'->>'credential_id' = $2`, [r.cell.org, id]);
    assert.equal(audited.rows[0].n, 2);
    // A credential made with its own addresses.
    const narrow = await made(developer, ['model:read'], { ipAllow: ['198.51.100.7'] });
    assert.deepEqual(narrow.credential.ipAllow, ['198.51.100.7/32']);
    assert.equal((await exchange(narrow.credential.id, narrow.secret)).body.error.code, 'developer.ip_not_allowed');
    await setPolicy();
  });
});
