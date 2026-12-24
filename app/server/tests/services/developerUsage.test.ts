// Developer Mode, DM5 (ENG-726, docs/siloDeveloperMode.doc.md 2.7): usage and request history, over a real gateway.
// A person reads what their own credentials did, filtered and paged; requests and failures per day, per credential, per
// route and per error code; the credits their work from code was charged, per day, per credential, per person and per
// request. Someone else's is not told; everyone's needs developer.manage. A refusal by the organisation's controls is
// kept in the history, and MCP tool calls are held to the addresses and limits as REST calls are.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { createDeveloperCredential, DEVELOPER_SCOPES, updateDeveloperCredential } from '../../src/contracts/auth/developerCredential.contract.ts';
import { readDeveloperPolicy, updateDeveloperPolicy, type DeveloperPolicyChange } from '../../src/contracts/auth/developerPolicy.contract.ts';
import { listDeveloperRequests, readDeveloperUsage } from '../../src/contracts/auth/developerUsage.contract.ts';
import { charge } from '../../src/contracts/metering/charge.contract.ts';
import { listDeveloperCredits } from '../../src/contracts/metering/developerCredits.contract.ts';
import { grantRole } from '../../src/contracts/policy/admin.contract.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { isAppError } from '../../src/utils/errors.util.ts';
import { uuidv7 } from '../db/harness.helper.ts';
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

const inAWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString();

async function exchange(clientId: string, clientSecret: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1/developer/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: r.cell.org, clientId, clientSecret }),
  });
  return { status: res.status, body: await res.json() };
}

async function call(token: string, method: string, path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, 'user-agent': 'nightly-export/2.1 (python)' } });
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text) };
}

async function tokenFor(who: Signed, name: string, scopes: string[]) {
  const { credential, secret } = await r.gateway.call(createDeveloperCredential, {
    body: { acceptTerms: true, name, scopes: scopes as never, expiresAt: inAWeek() },
  }, r.cell.as(who));
  const issued = await exchange(credential.id, secret);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  return { id: credential.id, token: issued.body.accessToken as string };
}

async function sessionOf(credentialId: string): Promise<string> {
  const { rows } = await r.cell.migrate.query(
    'select id from iam.sessions where developer_credential_id = $1 order by issued_at desc limit 1', [credentialId]);
  return rows[0].id;
}

/** Waits for the gateway's batches: the history holds this many of the credential's requests. */
async function historyOf(credentialId: string, count: number): Promise<{ route: string; error_code: string | null }[]> {
  const deadline = Date.now() + 10_000;
  let rows: { route: string; error_code: string | null }[] = [];
  while (Date.now() < deadline) {
    rows = (await r.cell.migrate.query(
      'select route, error_code from iam.developer_requests where credential_id = $1 order by occurred_at, id', [credentialId])).rows;
    if (rows.length >= count) return rows;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new assert.AssertionError({ message: `expected ${count} requests in the history, found ${rows.length}` });
}

async function setPolicy(change: Partial<Omit<DeveloperPolicyChange, 'version'>> = {}) {
  const { policy } = await r.gateway.call(readDeveloperPolicy, {}, r.cell.as(r.root));
  return (await r.gateway.call(updateDeveloperPolicy, { body: { ...DEFAULTS, ...change, version: policy.version } }, r.cell.as(r.root))).policy;
}

async function refused(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(isAppError(error), `an AppError, not ${String(error)}`);
    assert.equal(error.code, code, error.message);
    return;
  }
  throw new assert.AssertionError({ message: `expected ${code}` });
}

async function developerNamed(email: string): Promise<Signed> {
  const admin = await r.cell.member(`admin.${email}`, 'Admin', 'engineering');
  const who = await r.cell.member(email, 'Member', 'engineering');
  await r.gateway.call(grantRole, {
    body: { membershipId: who.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! },
  }, r.cell.as(admin));
  return who;
}

let developer: Signed;
let other: Signed;
let mine: { id: string; token: string };
let theirs: { id: string; token: string };

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  developer = await developerNamed('dev@acme.example');
  other = await developerNamed('other.dev@acme.example');
  mine = await tokenFor(developer, 'Nightly export', ['model:read', 'admin:read', 'billing:read']);
  theirs = await tokenFor(other, 'Their sync', ['model:read']);
  // Three reads, one refused outside the credential's scopes; and one of theirs.
  for (let i = 0; i < 3; i += 1) assert.equal((await call(mine.token, 'GET', '/ontology')).status, 200);
  assert.equal((await call(mine.token, 'GET', '/notifications')).status, 403);
  assert.equal((await call(theirs.token, 'GET', '/ontology')).status, 200);
  await historyOf(mine.id, 4);
  await historyOf(theirs.id, 1);
});

after(async () => {
  await r?.close();
});

describe('Developer Mode\'s usage and request history (ENG-726)', () => {
  test('a person reads their own requests, newest first, filtered and paged, with names and the correlation id', async () => {
    const all = await r.gateway.call(listDeveloperRequests, { query: { credentialId: mine.id, limit: 50 } }, r.cell.as(developer));
    assert.deepEqual(all.requests.map((q) => [q.route, q.status, q.errorCode]), [
      ['listNotifications', 403, 'developer.scope_missing'], ['readOntology', 200, null], ['readOntology', 200, null], ['readOntology', 200, null],
    ]);
    const first = all.requests[0]!;
    assert.deepEqual([first.subjectName, first.membershipId, first.credentialId, first.grantId], ['Nightly export', developer.membershipId, mine.id, null]);
    assert.ok(first.personName.length > 0 && first.correlationId.length === 36 && first.durationMs >= 0);
    assert.equal(first.userAgent, 'nightly-export/2.1 (python)', 'the client, as its User-Agent said');
    assert.equal(all.next, null);

    const failed = await r.gateway.call(listDeveloperRequests, { query: { outcome: 'failed', limit: 50 } }, r.cell.as(developer));
    assert.deepEqual(failed.requests.map((q) => q.errorCode), ['developer.scope_missing']);
    const byRoute = await r.gateway.call(listDeveloperRequests, { query: { route: 'readOntology', limit: 50 } }, r.cell.as(developer));
    assert.equal(byRoute.requests.length, 3);
    const byCode = await r.gateway.call(listDeveloperRequests, { query: { errorCode: 'developer.scope_missing', limit: 50 } }, r.cell.as(developer));
    assert.equal(byCode.requests.length, 1);
    assert.deepEqual((await r.gateway.call(listDeveloperRequests, { query: { status: 403, limit: 50 } }, r.cell.as(developer))).requests.length, 1);

    const page1 = await r.gateway.call(listDeveloperRequests, { query: { credentialId: mine.id, limit: 3 } }, r.cell.as(developer));
    assert.equal(page1.requests.length, 3);
    assert.ok(page1.next);
    const page2 = await r.gateway.call(listDeveloperRequests, {
      query: { credentialId: mine.id, limit: 3, beforeOccurredAt: page1.next.beforeOccurredAt, beforeId: page1.next.beforeId },
    }, r.cell.as(developer));
    assert.deepEqual([page2.requests.length, page2.next], [1, null]);
    assert.ok(!page1.requests.some((q) => q.id === page2.requests[0]!.id));
  });

  test('usage per day, per credential, per route and per error code, every day of the window shown', async () => {
    const usage = await r.gateway.call(readDeveloperUsage, { query: { days: 7 } }, r.cell.as(developer));
    assert.equal(usage.days.length, 7);
    assert.equal(usage.days.at(-1)!.day, usage.to);
    assert.equal(usage.days[0]!.day, usage.from);
    assert.deepEqual([usage.days.at(-1)!.requests, usage.days.at(-1)!.failed], [4, 1]);
    assert.equal(usage.days.slice(0, -1).reduce((n, d) => n + d.requests, 0), 0);
    assert.ok(usage.timeZone.length > 0);
    assert.deepEqual(usage.subjects.map((s) => [s.credentialId, s.subjectName, s.requests, s.failed]), [[mine.id, 'Nightly export', 4, 1]]);
    assert.ok(usage.subjects[0]!.p95Ms >= 0 && Date.parse(usage.subjects[0]!.lastAt) > Date.now() - 600_000);
    assert.deepEqual(usage.people.map((p) => [p.membershipId, p.requests]), [[developer.membershipId, 4]]);
    assert.deepEqual(usage.routes.map((x) => [x.route, x.requests, x.failed]), [['readOntology', 3, 0], ['listNotifications', 1, 1]]);
    assert.deepEqual(usage.errors, [{ errorCode: 'developer.scope_missing', count: 1 }]);
  });

  test('someone else\'s is not told; everyone\'s needs developer.manage across the organisation', async () => {
    const asked = await r.gateway.call(listDeveloperRequests, { query: { credentialId: theirs.id, limit: 50 } }, r.cell.as(developer));
    assert.deepEqual(asked.requests, [], 'another person\'s credential finds nothing');
    await refused(r.gateway.call(listDeveloperRequests, { query: { every: 'true', limit: 50 } }, r.cell.as(developer)), 'auth.not_permitted');
    await refused(r.gateway.call(readDeveloperUsage, { query: { every: 'true', days: 30 } }, r.cell.as(developer)), 'auth.not_permitted');
    await refused(r.gateway.call(listDeveloperRequests, { query: { membershipId: other.membershipId, limit: 50 } }, r.cell.as(developer)),
      'auth.developer_usage_whose');

    const everyone = await r.gateway.call(readDeveloperUsage, { query: { every: 'true', days: 30 } }, r.cell.as(r.root));
    assert.deepEqual(everyone.subjects.map((s) => s.credentialId).sort(), [mine.id, theirs.id].sort());
    assert.deepEqual(everyone.people.map((p) => [p.membershipId, p.requests]), [[developer.membershipId, 4], [other.membershipId, 1]]);
    const one = await r.gateway.call(listDeveloperRequests, { query: { every: 'true', membershipId: other.membershipId, limit: 50 } }, r.cell.as(r.root));
    assert.deepEqual(one.requests.map((q) => [q.subjectName, q.route]), [['Their sync', 'readOntology']]);
  });

  test('code reads its own history and usage through the API, under the admin:read scope', async () => {
    const history = await call(mine.token, 'GET', `/developer/request-history?credentialId=${mine.id}&limit=2`);
    assert.equal(history.status, 200, JSON.stringify(history.body));
    assert.equal(history.body.requests.length, 2);
    const usage = await call(mine.token, 'GET', '/developer/usage?days=1');
    assert.equal(usage.status, 200, JSON.stringify(usage.body));
    assert.equal(usage.body.days.length, 1);
    const without = await call(theirs.token, 'GET', '/developer/usage');
    assert.deepEqual([without.status, without.body.error.code], [403, 'developer.scope_missing']);
  });

  test('credits per day, per credential, per person and per request; only what was charged from code', async () => {
    await r.cell.migrate.query(
      `insert into billing.token_balances (id, organisation_id, membership_id, purchased_remaining) values ($1, $2, $3, 100000)
       on conflict (organisation_id, membership_id) do update set purchased_remaining = 100000`, [uuidv7(), r.cell.org, developer.membershipId]);
    const sessionId = await sessionOf(mine.id);
    const compile = r.cell.client('compile');
    const correlations = [uuidv7(), uuidv7(), uuidv7()];
    for (const correlationId of correlations) {
      const done = await compile.call(charge, { body: { operation: 'compile', correlationId } }, {
        request: { organisationId: r.cell.org, membershipId: developer.membershipId, sessionId }, idempotencyKey: uuidv7(),
      });
      assert.equal(done.charged, true);
    }
    // In the browser: not work from code, so not counted.
    await compile.call(charge, { body: { operation: 'compile', correlationId: uuidv7() } }, {
      request: { organisationId: r.cell.org, membershipId: developer.membershipId, sessionId: developer.sessionId }, idempotencyKey: uuidv7(),
    });
    const ledger = await r.cell.migrate.query(
      `select coalesce(sum(weight), 0)::int as tokens from billing.token_transactions where organisation_id = $1 and developer_credential_id = $2`,
      [r.cell.org, mine.id]);
    const tokens = String(ledger.rows[0].tokens);
    assert.ok(Number(tokens) > 0);

    const credits = await r.gateway.call(listDeveloperCredits, {
      query: { days: 7, correlationIds: `${correlations[0]},${correlations[1]},${uuidv7()}` },
    }, r.cell.as(developer));
    assert.equal(credits.days.length, 7);
    assert.deepEqual([credits.days.at(-1)!.tokens, credits.days.at(-1)!.simulations], [tokens, '0']);
    assert.deepEqual(credits.subjects, [{ credentialId: mine.id, grantId: null, membershipId: developer.membershipId, tokens, simulations: '0' }]);
    assert.deepEqual(credits.people, [{ membershipId: developer.membershipId, tokens, simulations: '0' }]);
    assert.deepEqual(credits.requests.map((q) => q.correlationId).sort(), correlations.slice(0, 2).sort());
    assert.equal(credits.requests.reduce((n, q) => n + Number(q.tokens), 0), Number(tokens) * 2 / 3);

    await refused(r.gateway.call(listDeveloperCredits, { query: { every: 'true', days: 7 } }, r.cell.as(developer)), 'metering.not_permitted');
    const theirsOnly = await r.gateway.call(listDeveloperCredits, { query: { credentialId: mine.id, days: 7 } }, r.cell.as(other));
    assert.deepEqual([theirsOnly.subjects, theirsOnly.days.at(-1)!.tokens], [[], '0'], 'another person\'s credential is not told');
    const everyone = await r.gateway.call(listDeveloperCredits, { query: { every: 'true', days: 7 } }, r.cell.as(r.root));
    assert.deepEqual(everyone.people.map((p) => [p.membershipId, p.tokens]), [[developer.membershipId, tokens]]);

    // Through the API, under billing:read.
    const api = await call(mine.token, 'GET', '/developer/credits?days=1');
    assert.equal(api.status, 200, JSON.stringify(api.body));
    assert.equal(api.body.days[0].tokens, tokens);
  });

  test('a refusal by the organisation\'s controls is kept in the history with its code', async () => {
    const due = await tokenFor(developer, 'Overdue', ['model:read']);
    await setPolicy({ lifetime: { maxCredentialDays: 365, maxGrantDays: 365, rotationDays: 7, maxJobMinutes: 360 } });
    try {
      await r.cell.migrate.query(`update iam.developer_credentials set rotated_at = now() - interval '8 days' where id = $1`, [due.id]);
      const refusedCall = await call(due.token, 'GET', '/ontology');
      assert.deepEqual([refusedCall.status, refusedCall.body.error.code], [403, 'developer.rotation_due']);
    } finally {
      await setPolicy();
    }
    const rows = await historyOf(due.id, 1);
    assert.deepEqual(rows.map((q) => [q.route, q.error_code]), [['readOntology', 'developer.rotation_due']]);
  });

  test('a credential that keeps none of its scopes says so, not that its kind is turned off', async () => {
    const { credential, secret } = await r.gateway.call(createDeveloperCredential, {
      body: { acceptTerms: true, name: 'Reports', scopes: ['query:read'] as never, expiresAt: inAWeek() },
    }, r.cell.as(developer));
    await setPolicy({ scopes: { ...DEFAULTS.scopes, credential: ['model:read'] as never } });
    try {
      const issued = await exchange(credential.id, secret);
      assert.deepEqual([issued.status, issued.body.error.code], [403, 'developer.scope_not_allowed']);
      assert.match(issued.body.error.message, /none|any of this credential's scopes/);
    } finally {
      await setPolicy();
    }
  });

  test('MCP tool calls are held to the addresses allowed and the requests per minute, and kept in the history', async () => {
    const rpc = async (token: string, id: number) => {
      const res = await fetch(`${base}/api/mcp`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'describe_model', arguments: {} } }),
      });
      return { status: res.status, body: await res.json() as any };
    };
    // Exchanged here, then limited to the office's addresses: the session follows its credential's addresses as they are now.
    const elsewhere = await tokenFor(developer, 'From the office', ['model:read', 'query:read', 'actions:read']);
    await r.gateway.call(updateDeveloperCredential, { params: { credentialId: elsewhere.id }, body: { ipAllow: ['10.9.9.0/24'] } }, r.cell.as(developer));
    const away = await rpc(elsewhere.token, 1);
    assert.equal(away.status, 200);
    assert.equal(away.body.result.isError, true);
    assert.equal(away.body.result.structuredContent.error, 'developer.ip_not_allowed');
    assert.deepEqual((await historyOf(elsewhere.id, 1)).map((q) => [q.route, q.error_code]), [['readVocabulary', 'developer.ip_not_allowed']]);

    const limited = await tokenFor(developer, 'Agent', ['model:read', 'query:read', 'actions:read']);
    await setPolicy({ requestsPerMinute: { organisation: null, person: null, credential: 1 } });
    try {
      // Each tool call's route counts as a request: the second in a minute is refused before it is forwarded. (This cell
      // runs no query service, so the first fails past the checks; the limit is the gateway's either way.)
      assert.equal((await rpc(limited.token, 2)).status, 200);
      const over = await rpc(limited.token, 3);
      assert.equal(over.body.result.isError, true);
      assert.equal(over.body.result.structuredContent.error, 'gateway.rate_limited.developer_credential');
      const rows = await historyOf(limited.id, 2);
      assert.deepEqual(rows.map((q) => q.route), ['readVocabulary', 'readVocabulary']);
      assert.equal(rows[1]!.error_code, 'gateway.rate_limited.developer_credential');
    } finally {
      await setPolicy();
    }
  });
});
