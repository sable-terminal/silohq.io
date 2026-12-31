// The admin portal end to end (spec 7 catalogue, 13.3, 13.4, 13.5, 63.6): real auth,
// policy, ontology, notify and admin-portal processes, a local staff identity provider that
// signs real ID tokens, and a stand-in billing service that runs the real session check.
//
// What it shows: staff sign in only through the provider, with a hardware key, as an active
// operator; capabilities come from the provider's groups; break-glass goes request, second
// staff approval, customer approval where required, start, use, end, each step in the
// customer's audit log; every use is counted and recorded first, and the serving service
// checks the session again; a running session ends at the customer's revocation or at its
// expiry; an emergency session takes two staff approvers, is disclosed at once and never
// acts; and the operator directory is kept by someone other than the person it is about.
//
// D-26 (Tommy, 23 December 2026, ENG-711): on a self-managed install Silo keeps no implicit access. Every session needs
// the organisation's approval whatever its policy, and there is no emergency session to skip it.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import * as oa from '../../src/contracts/admin-portal/operatorAccess.contract.ts';
import * as st from '../../src/contracts/admin-portal/supportTicket.contract.ts';
import { ENQUIRY_REFERENCE, submitEnterpriseEnquiry } from '../../src/contracts/admin-portal/enterpriseEnquiry.contract.ts';
import { setBillingStatus } from '../../src/contracts/billing/staff.contract.ts';
import { listNotifications } from '../../src/contracts/notify/notification.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { route } from '../../src/infra/http.infra.ts';
import { inTransaction } from '../../src/infra/postgres.infra.ts';
import { defineService } from '../../src/infra/service.infra.ts';
import { createAdminPortalService } from '../../src/routes/admin-portal/index.route.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { requireOperatorSession } from '../../src/services/admin-portal/sessionCheck.service.ts';
import { createBreakGlass } from '../../src/services/admin-portal/breakGlass.service.ts';
import type { AdminPortalDeps } from '../../src/services/admin-portal/deps.service.ts';
import type { RequestContext } from '../../src/infra/postgres.infra.ts';
import { createOrganisation } from '../db/fixtures.helper.ts';
import { completeOrganisationClaim, readOrganisationClaim } from '../../src/contracts/auth/organisationClaim.contract.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, type ConnectCell, type Signed } from './connect.helper.ts';
import { startFakeOidc, type FakeOidc } from './sso.helper.ts';

const ORIGIN = 'https://staff.silo.test';
const CLIENT_ID = 'silo-staff-portal';
const CLIENT_SECRET = randomBytes(24).toString('base64url');
const GROUPS = {
  'silo-support': ['access.request', 'billing.status'],
  'silo-approvers': ['access.approve'],
  'silo-staff-admin': ['staff.manage', 'staff.review'],
  'silo-helpdesk': ['support.tickets'],
  'silo-sales': ['contracts.quote'],
  'silo-finance': ['contracts.manage'],
};

let cell: ConnectCell;
let idp: FakeOidc;
let root: Signed;
let staffPort = 0;
// A small staff console export (ENG-745): the portal serves whatever app/web/staff builds, beside its API.
const webRoot = mkdtempSync(path.join(tmpdir(), 'silo-staff-web-'));
mkdirSync(path.join(webRoot, 'sso', 'callback'), { recursive: true });
writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>Organisations</title><script>self.ready=1</script>');
writeFileSync(path.join(webRoot, '404.html'), '<!doctype html><title>No such page</title>');
writeFileSync(path.join(webRoot, 'sso', 'callback', 'index.html'), '<!doctype html><title>Signing you in</title>');
const billingSeen: (string | undefined)[] = [];
const ops: Record<string, string> = {};

// A stand-in billing with the real check a staff path makes (spec 75.3).
const fakeBilling = defineService({
  name: 'billing',
  needs: { postgres: ['control'] },
  create(deps) {
    return {
      routes: [route(setBillingStatus, {
        async handle(input, ctx) {
          await inTransaction(deps.databases.pool('control'), ctx.request, (db) => requireOperatorSession(db, ctx.request, 'tenant_act'));
          billingSeen.push(ctx.request.operatorSessionId);
          return { billingStatus: input.body.status, changed: true };
        },
      })],
    };
  },
});

before(async () => {
  cell = await createConnectCell();
  root = await cell.signIn('root@acme.example');
  idp = await startFakeOidc(CLIENT_ID, CLIENT_SECRET);
  for (const [name, facts] of [
    ['alice', "'sc', true, false, 'active'"], ['bob', "'sc', true, false, 'active'"], ['carol', "'sc', true, false, 'active'"],
    ['dave', "'bpss', true, false, 'suspended'"], ['admin', "'sc', true, false, 'active'"],
  ] as const) {
    ops[name] = uuidv7();
    await cell.migrate.query(
      `insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
       values ($1, $2, $3, ${facts})`, [ops[name], `sub-${name}-${ops[name]}`, name[0]!.toUpperCase() + name.slice(1)]);
  }
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(createNotifyService(), 'notify', 'test_app', { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://app.test/' });
  await cell.start(fakeBilling, 'billing', 'test_app', { PAYMENTS_API_KEY: 'sk_test_unused', PAYMENTS_WEBHOOK_SECRET: 'whsec_unused' });
  await cell.start(createAdminPortalService({ onListening: (port) => { staffPort = port; } }), 'admin-portal', 'test_app', {
    IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'), ADMIN_PORTAL_PUBLIC_ORIGIN: ORIGIN, ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
    ADMIN_PORTAL_PUBLIC_PORT: '0', ADMIN_PORTAL_IDP_ISSUER: idp.issuer, ADMIN_PORTAL_IDP_CLIENT_ID: CLIENT_ID,
    ADMIN_PORTAL_IDP_CLIENT_SECRET: CLIENT_SECRET, ADMIN_PORTAL_IDP_REDIRECT_URI: `${ORIGIN}/sso/callback`, ADMIN_PORTAL_IDP_ALLOW_INSECURE: 'true',
    ADMIN_PORTAL_GROUP_CAPABILITIES: JSON.stringify(GROUPS), ADMIN_PORTAL_SWEEP_SECONDS: '1', ADMIN_PORTAL_WEB_ROOT: webRoot,
    // The reporting replica: here the same database, as the read-only reporting role.
    PG_REPORT_URL: cell.h.url('test_report'),
  });
});

after(async () => {
  await cell?.close();
  await idp?.close();
  rmSync(webRoot, { recursive: true, force: true });
});

// ----------------------------------------------------------------------------- a staff browser

interface Browser { cookie: string | undefined; address: string }
let addresses = 0;
const browser = (): Browser => ({ cookie: undefined, address: `203.0.113.${++addresses}` });

interface Reply { status: number; body: any; text: string }

async function staff(who: Browser | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const h: Record<string, string> = { 'x-forwarded-for': who?.address ?? '203.0.113.250', ...headers };
  if (method !== 'GET' && headers['origin'] === undefined) {
    h['origin'] = ORIGIN;
    h['x-silo-csrf'] = '1';
  }
  if (who?.cookie) h['cookie'] = `__Host-silo_staff=${who.cookie}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${staffPort}/staff/v1${path}`, { method, headers: h, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  for (const cookie of res.headers.getSetCookie()) {
    const match = /^__Host-silo_staff=([^;]*);.*Max-Age=(\d+)$/.exec(cookie);
    if (match && who) who.cookie = match[2] === '0' ? undefined : match[1];
  }
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text), text };
}

const subject = (name: string): string => `sub-${name}-${ops[name]}`;

async function signIn(name: string, groups: string[], claims: Record<string, unknown> = {}): Promise<{ who: Browser; reply: Reply }> {
  const who = browser();
  const started = await staff(who, 'POST', '/sso/start');
  assert.equal(started.status, 201, started.text);
  idp.next = { claims: { sub: subject(name), amr: ['pwd', 'hwk'], groups, ...claims } };
  const authorise = await fetch(started.body.redirectUrl, { redirect: 'manual' });
  const callback = new URL(authorise.headers.get('location')!);
  assert.equal(`${callback.origin}${callback.pathname}`, `${ORIGIN}/sso/callback`);
  const reply = await staff(who, 'POST', '/sso/complete', { callbackQuery: callback.search.slice(1), binding: started.body.binding });
  return { who, reply };
}

async function signedIn(name: string, groups: string[]): Promise<Browser> {
  const { who, reply } = await signIn(name, groups);
  assert.equal(reply.status, 201, reply.text);
  return who;
}

const expectRefused = (reply: Reply, status: number, code: string): void => {
  assert.equal(reply.status, status, reply.text);
  assert.equal(reply.body.error.code, code, reply.text);
};

const auditEvents = async (sessionId: string): Promise<{ event: string; actor: Record<string, unknown>; detail: Record<string, unknown> }[]> => {
  const { rows } = await cell.migrate.query(
    `select payload from platform.outbox where organisation_id = $1 and payload->>'operatorAccessSessionId' = $2 order by id`, [cell.org, sessionId]);
  return rows.map((r) => r.payload as never);
};

const portalFor = (sessionId: string) => `/organisations/${cell.org}/access-sessions/${sessionId}`;
const gateway = () => cell.client('gateway');

describe('the admin portal (spec 13)', () => {
  test('staff sign in only through the staff provider, with a hardware key, as an active operator; groups give capabilities', async () => {
    expectRefused((await signIn('alice', ['silo-support'], { amr: ['pwd'] })).reply, 401, 'staff.sign_in_refused');
    expectRefused((await signIn('dave', ['silo-support'])).reply, 401, 'staff.sign_in_refused');
    idp.next = { claims: {} };
    const unknown = browser();
    const started = await staff(unknown, 'POST', '/sso/start');
    idp.next = { claims: { sub: 'sub-nobody', amr: ['hwk'], groups: ['silo-support'] } };
    const callback = new URL((await fetch(started.body.redirectUrl, { redirect: 'manual' })).headers.get('location')!);
    const answer = { callbackQuery: callback.search.slice(1), binding: started.body.binding };
    expectRefused(await staff(unknown, 'POST', '/sso/complete', answer), 401, 'staff.sign_in_refused');
    // A flow is used once.
    expectRefused(await staff(unknown, 'POST', '/sso/complete', answer), 401, 'staff.sign_in_invalid');

    const { who, reply } = await signIn('alice', ['silo-support', 'unknown-group']);
    assert.equal(reply.status, 201, reply.text);
    assert.deepEqual([reply.body.operatorId, reply.body.capabilities], [ops['alice'], ['access.request', 'billing.status']]);
    assert.ok(who.cookie, 'the session cookie is set');
    assert.equal((await staff(who, 'GET', '/session')).body.displayName, 'Alice');
    expectRefused(await staff(who, 'GET', '/operators'), 403, 'staff.not_permitted');
    expectRefused(await staff(browser(), 'GET', '/session'), 401, 'staff.session_required');
    // The gateway's cross-site rules: a state change needs this origin and the CSRF header.
    expectRefused(await staff(who, 'POST', '/access-sessions', {}, { origin: 'https://evil.example' }), 403, 'gateway.cross_site');
    const found = await staff(who, 'GET', '/organisations/by-slug/acme');
    assert.deepEqual([found.status, found.body.id], [200, cell.org]);
  });

  test('break-glass: request, second staff approval, then the customer, start, use, end; each step in the customer\'s audit log', async () => {
    const alice = await signedIn('alice', ['silo-support']);
    const bob = await signedIn('bob', ['silo-support', 'silo-approvers']);
    // The customer's ontology, which the session reads.
    await gateway().call(getManifest, { query: {} }, cell.as(root));
    const policy = await gateway().call(oa.setOperatorAccessPolicy, { body: { approvalRequired: true } }, cell.as(root));
    assert.deepEqual(policy, { approvalRequired: true, requiredByCell: false });

    const ask = { organisationId: cell.org, purpose: 'support_request', level: 'metadata_read', ticketReference: 'SUP-1042', minutes: 30 };
    expectRefused(await staff(alice, 'POST', '/access-sessions', { ...ask, reason: 'customer jo@acme.example cannot see their manifest' }),
      400, 'redaction.value_pattern');
    const requested = await staff(alice, 'POST', '/access-sessions', { ...ask, reason: 'the customer cannot see their manifest after merging' });
    assert.equal(requested.status, 201, requested.text);
    const id = requested.body.id as string;
    assert.deepEqual([requested.body.status, requested.body.customerApprovalRequired, requested.body.operatorDisplayName], ['requested', true, 'Alice']);

    expectRefused(await staff(alice, 'POST', `${portalFor(id)}/approval`), 403, 'staff.not_permitted');
    const staffApproved = await staff(bob, 'POST', `${portalFor(id)}/approval`);
    assert.deepEqual([staffApproved.status, staffApproved.body.status, staffApproved.body.staffApproverDisplayName], [200, 'requested', 'Bob']);
    expectRefused(await staff(alice, 'POST', `${portalFor(id)}/start`), 409, 'operator_access.not_approved');

    // The customer is told, sees it, and approves.
    const told = await gateway().call(listNotifications, { query: { limit: 50 } }, cell.as(root));
    assert.ok(told.notifications.some((n) => n.kind === 'operator_access_waiting' && n.operatorAccessSessionId === id));
    const listed = await gateway().call(oa.listOperatorAccessSessions, { query: { limit: 10 } }, cell.as(root));
    assert.ok(listed.sessions.some((s) => s.id === id && s.reason === 'the customer cannot see their manifest after merging'));
    const decided = await gateway().call(oa.decideOperatorAccessSession, { params: { sessionId: id }, body: { decision: 'approve' } }, cell.as(root));
    assert.deepEqual([decided.status, decided.approvedByMembershipId], ['approved', root.membershipId]);
    await assert.rejects(gateway().call(oa.decideOperatorAccessSession, { params: { sessionId: id }, body: { decision: 'approve' } }, cell.as(root)),
      { code: 'operator_access.decided' });

    expectRefused(await staff(alice, 'GET', `${portalFor(id)}/manifest`), 409, 'operator_access.not_running');
    expectRefused(await staff(bob, 'POST', `${portalFor(id)}/start`), 403, 'operator_access.not_requester');
    const started = await staff(alice, 'POST', `${portalFor(id)}/start`);
    assert.equal(started.body.status, 'active', started.text);
    const minutes = (Date.parse(started.body.expiresAt) - Date.parse(started.body.startsAt)) / 60_000;
    assert.equal(minutes, 30);

    // Use: counted and recorded first, then served by the ontology, which checks the session itself.
    expectRefused(await staff(bob, 'GET', `${portalFor(id)}/manifest`), 403, 'operator_access.not_requester');
    const manifest = await staff(alice, 'GET', `${portalFor(id)}/manifest`);
    assert.equal(manifest.status, 200, manifest.text);
    assert.equal(manifest.body.organisationId, cell.org);
    expectRefused(await staff(alice, 'POST', `${portalFor(id)}/billing-status`, { status: 'active', reason: 'correction' }),
      403, 'operator_access.level_too_low');
    await assert.rejects(cell.client('admin-portal').call(getManifest, { query: {} }, { request: { organisationId: cell.org, operatorSessionId: uuidv7() } }),
      { code: 'operator_access.session_required' });

    const ended = await staff(alice, 'POST', `${portalFor(id)}/end`);
    assert.deepEqual([ended.body.status, ended.body.endedReason, ended.body.resourcesTouchedCount], ['ended', 'ended', 1]);
    const kept = (Date.parse(ended.body.recordingRetainedUntil) - Date.parse(ended.body.endedAt)) / 86_400_000;
    assert.ok(kept >= 365 && kept <= 366, `the recording is kept 12 months (${kept} days)`);
    expectRefused(await staff(alice, 'GET', `${portalFor(id)}/manifest`), 409, 'operator_access.not_running');

    const all = await auditEvents(id);
    // The session's first use (63.6) is written with its first touch, in one transaction.
    const used = all.filter((e) => e.event === 'operator_access_used');
    assert.deepEqual(used.map((e) => e.actor), [{ kind: 'operator', operatorId: ops['alice'], operatorAccessSessionId: id }], 'used once');
    const trail = all.filter((e) => e.event !== 'operator_access_used');
    assert.deepEqual(trail.map((e) => e.event), [
      'operator_access_requested', 'operator_access_approved', 'operator_access_approved', 'operator_access_started',
      'operator_access_resource_touched', 'operator_access_ended',
    ]);
    assert.deepEqual(trail[2]!.actor, { kind: 'membership', membershipId: root.membershipId });
    assert.deepEqual(trail[4]!.actor, { kind: 'operator', operatorId: ops['alice'], operatorAccessSessionId: id });
    await gateway().call(oa.setOperatorAccessPolicy, { body: { approvalRequired: false } }, cell.as(root));
  });

  test('a tenant_act session reaches a billing staff path; the customer revokes it and it stops at once', async () => {
    await gateway().call(oa.setOperatorAccessPolicy, { body: { approvalRequired: false } }, cell.as(root));
    const alice = await signedIn('alice', ['silo-support']);
    const bob = await signedIn('bob', ['silo-approvers']);
    const requested = await staff(alice, 'POST', '/access-sessions', {
      organisationId: cell.org, purpose: 'support_request', level: 'tenant_act', reason: 'correct a billing status after a refund',
      ticketReference: 'SUP-2001', minutes: 60,
    });
    const id = requested.body.id as string;
    const approved = await staff(bob, 'POST', `${portalFor(id)}/approval`);
    assert.equal(approved.body.status, 'approved', 'no customer approval is required here');
    await staff(alice, 'POST', `${portalFor(id)}/start`);

    const changed = await staff(alice, 'POST', `${portalFor(id)}/billing-status`, { status: 'active', reason: 'refund applied' });
    assert.deepEqual([changed.status, changed.body], [200, { billingStatus: 'active', changed: true }]);
    assert.equal(billingSeen.at(-1), id, 'the session travels to the serving service');

    const revoked = await gateway().call(oa.revokeOperatorAccessSession, { params: { sessionId: id } }, cell.as(root));
    assert.deepEqual([revoked.status, revoked.endedReason, revoked.endedByMembershipId], ['ended', 'revoked', root.membershipId]);
    expectRefused(await staff(alice, 'POST', `${portalFor(id)}/billing-status`, { status: 'active', reason: 'again' }), 409, 'operator_access.not_running');
    await assert.rejects(cell.client('admin-portal').call(setBillingStatus, { body: { status: 'active', reason: 'again' } },
      { request: { organisationId: cell.org, operatorSessionId: id } }), { code: 'operator_access.session_required' });
  });

  test('a tenant_read session reads the tenant\'s rows through the reporting replica: never a sealed column, never another organisation, each read recorded', async () => {
    await gateway().call(oa.setOperatorAccessPolicy, { body: { approvalRequired: false } }, cell.as(root));
    const alice = await signedIn('alice', ['silo-support']);
    const bob = await signedIn('bob', ['silo-approvers']);
    const session = async (level: string) => {
      const requested = await staff(alice, 'POST', '/access-sessions', {
        organisationId: cell.org, purpose: 'support_request', level, reason: 'a connection will not activate after its secret changed', ticketReference: 'SUP-3100', minutes: 30,
      });
      const id = requested.body.id as string;
      await staff(bob, 'POST', `${portalFor(id)}/approval`);
      await staff(alice, 'POST', `${portalFor(id)}/start`);
      return id;
    };
    const metadata = await session('metadata_read');
    expectRefused(await staff(alice, 'GET', `${portalFor(metadata)}/tenant-tables`), 403, 'operator_access.level_too_low');
    await staff(alice, 'POST', `${portalFor(metadata)}/end`);

    const id = await session('tenant_read');
    const tables = await staff(alice, 'GET', `${portalFor(id)}/tenant-tables`);
    assert.equal(tables.status, 200, tables.text);
    const byName = new Map((tables.body.tables as { table: string; columns: string[] }[]).map((t) => [t.table, t.columns]));
    assert.ok(byName.has('iam.memberships'), 'a tenant table the reporting role reads');
    for (const [table, columns] of byName) assert.ok(!columns.some((c) => /sealed|secret_ciphertext|password_hash/.test(c)), `${table}: no sealed column`);
    const rows = await staff(alice, 'GET', `${portalFor(id)}/tenant-rows?table=iam.memberships&limit=5`);
    assert.equal(rows.status, 200, rows.text);
    assert.ok(rows.body.rows.length > 0);
    assert.ok((rows.body.rows as Record<string, unknown>[]).every((r) => r['organisation_id'] === cell.org), 'the session\'s organisation only');
    expectRefused(await staff(alice, 'GET', `${portalFor(id)}/tenant-rows?table=pg_catalog.pg_authid`), 404, 'staff.table_unknown');
    const touched = (await auditEvents(id)).filter((e) => e.event === 'operator_access_resource_touched').map((e) => e.detail['route']);
    assert.deepEqual(touched, ['tenant_tables', 'tenant_rows:iam.memberships'], 'each read in the customer\'s audit log, naming the table');
    await staff(alice, 'POST', `${portalFor(id)}/end`);
  });

  test('an emergency session takes two staff approvers, is disclosed at once, never acts, and expires on time', async () => {
    const alice = await signedIn('alice', ['silo-support']);
    const bob = await signedIn('bob', ['silo-approvers']);
    const carol = await signedIn('carol', ['silo-approvers']);
    await gateway().call(oa.setOperatorAccessPolicy, { body: { approvalRequired: true } }, cell.as(root));
    const ask = { organisationId: cell.org, purpose: 'incident_response', reason: 'an incident needs the audit trail now', ticketReference: 'INC-77',
      minutes: 15, emergency: true };
    expectRefused(await staff(alice, 'POST', '/access-sessions', { ...ask, level: 'tenant_act' }), 400, 'operator_access.emergency_acts');
    const id = (await staff(alice, 'POST', '/access-sessions', { ...ask, level: 'tenant_read' })).body.id as string;

    assert.equal((await staff(bob, 'POST', `${portalFor(id)}/approval`)).body.status, 'requested');
    expectRefused(await staff(bob, 'POST', `${portalFor(id)}/approval`), 409, 'operator_access.already_approved');
    const second = await staff(carol, 'POST', `${portalFor(id)}/approval`);
    assert.deepEqual([second.body.status, second.body.staffSecondApproverDisplayName, second.body.approvedByMembershipId], ['approved', 'Carol', null]);
    assert.ok((await auditEvents(id)).some((e) => e.event === 'operator_access_emergency'));
    const told = await gateway().call(listNotifications, { query: { limit: 50 } }, cell.as(root));
    assert.ok(told.notifications.some((n) => n.kind === 'operator_access_emergency' && n.operatorAccessSessionId === id));
    await assert.rejects(gateway().call(oa.decideOperatorAccessSession, { params: { sessionId: id }, body: { decision: 'deny', reason: 'not now' } },
      cell.as(root)), { code: 'operator_access.emergency' });

    await staff(alice, 'POST', `${portalFor(id)}/start`);
    // Fifteen minutes pass: the sweep closes it.
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `update platform.operator_access_sessions set starts_at = now() - interval '16 minutes', expires_at = now() - interval '1 minute' where id = $1`, [id]));
    expectRefused(await staff(alice, 'GET', `${portalFor(id)}/audit-events`), 409, 'operator_access.not_running');
    const deadline = Date.now() + 10_000;
    let status = '';
    while (Date.now() < deadline && status !== 'expired') {
      status = (await gateway().call(oa.getOperatorAccessSession, { params: { sessionId: id } }, cell.as(root))).status;
      if (status !== 'expired') await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(status, 'expired');
    assert.equal((await auditEvents(id)).at(-1)!.event, 'operator_access_expired');
    await gateway().call(oa.setOperatorAccessPolicy, { body: { approvalRequired: false } }, cell.as(root));
  });

  test('the operator directory is kept by someone else; a suspended operator is signed out at their next request', async () => {
    const admin = await signedIn('admin', ['silo-staff-admin']);
    const carol = await signedIn('carol', ['silo-approvers']);
    expectRefused(await staff(admin, 'POST', '/operators', {
      idpSubject: 'sub-gina', displayName: 'Gina', clearance: 'sc', ukResident: false, sovereignAccessListed: true,
    }), 400, 'staff.sovereign_ineligible');
    const gina = await staff(admin, 'POST', '/operators', { idpSubject: `sub-gina-${uuidv7()}`, displayName: 'Gina', clearance: 'sc', ukResident: true });
    assert.equal(gina.status, 201, gina.text);
    const due = await staff(admin, 'GET', '/operators?reviewDue=true');
    assert.ok(due.body.operators.some((o: { id: string }) => o.id === gina.body.id));

    expectRefused(await staff(admin, 'POST', `/operators/${ops['admin']}/review`), 403, 'staff.not_yourself');
    const reviewed = await staff(admin, 'POST', `/operators/${ops['carol']}/review`);
    assert.equal(reviewed.body.lastReviewedBy, ops['admin']);

    assert.equal((await staff(carol, 'GET', '/session')).status, 200);
    assert.equal((await staff(admin, 'POST', `/operators/${ops['carol']}/status`, { status: 'suspended' })).body.status, 'suspended');
    expectRefused(await staff(carol, 'GET', '/session'), 401, 'staff.session_revoked');
    assert.equal(carol.cookie, undefined, 'the cookie is cleared');
    await staff(admin, 'POST', `/operators/${ops['carol']}/status`, { status: 'active' });
  });

  test('on a self-managed install every session needs the organisation\'s approval, and none is an emergency (D-26)', async () => {
    const pool = new pg.Pool({ connectionString: cell.h.url('test_app'), max: 2 });
    try {
      const quiet = new Proxy({}, { get: () => () => undefined });
      const onSite = (selfManaged: boolean) => createBreakGlass({
        databases: { pool: () => pool }, services: cell.client('admin-portal'), logger: quiet,
        cell: { id: 'acme-site-1', sovereign: false, selfManaged },
      } as unknown as AdminPortalDeps);
      const glass = onSite(true);
      const ctx = { staff: { operator: { id: ops['alice']!, displayName: 'Alice' }, capabilities: new Set(['access.request']) }, correlationId: uuidv7() };
      const ask = { organisationId: cell.org, purpose: 'incident_response' as const, level: 'tenant_read' as const,
        reason: 'the customer asked for help with a failing sync', ticketReference: 'SUP-12', minutes: 30 };
      // The organisation has not asked for approval itself; the install requires it anyway.
      const organisation = { organisationId: cell.org } as RequestContext;
      assert.deepEqual(await glass.policy(organisation), { approvalRequired: false, requiredByCell: true });
      await assert.rejects(glass.request(ctx as never, { ...ask, emergency: true }),
        (error: { code?: string; message?: string }) => error.code === 'operator_access.no_emergency_here' && /no emergency staff access/.test(error.message ?? ''));
      const asked = await glass.request(ctx as never, { ...ask, emergency: false });
      assert.deepEqual([asked.customerApprovalRequired, asked.emergency, asked.status], [true, false, 'requested']);
      // The same organisation on a Silo cell, with the same policy, is not required to approve.
      assert.deepEqual(await onSite(false).policy(organisation), { approvalRequired: false, requiredByCell: false });
      await cell.migrate.query('delete from platform.operator_access_sessions where id = $1', [asked.id]);
    } finally {
      await pool.end();
    }
  });
});

describe('support tickets (U4, D254)', () => {
  test('a member raises a ticket with references; support answers it from the queue; the raiser is told; each step is in the audit log', async () => {
    const pat = await cell.member('pat@acme.example', 'Member');
    const correlation = uuidv7();
    const raised = await gateway().call(st.raiseSupportTicket, {
      body: {
        subject: 'A connection will not test', category: 'problem', severity: 'high', body: 'Testing the CRM connection fails each time since this morning.',
        place: '/connect/connections/', correlationIds: [correlation], refs: [{ kind: 'connection', id: uuidv7() }],
      },
    }, cell.as(pat));
    assert.match(raised.ticket.reference, st.SUPPORT_REFERENCE);
    assert.equal(raised.ticket.status, 'waiting_on_silo');
    assert.deepEqual(raised.ticket.correlationIds, [correlation]);
    assert.equal(raised.messages.length, 1);
    assert.equal(raised.messages[0]!.authorMembershipId, pat.membershipId);

    // Values never: an address or an account number in a ticket is refused, naming the kind, never the text.
    await assert.rejects(gateway().call(st.raiseSupportTicket, {
      body: { subject: 'Customer jo.bloggs@example.com cannot see orders', category: 'problem', body: 'See subject.' },
    }, cell.as(pat)), (e: { code?: string; message?: string }) => e.code === 'support.value_pattern' && !(e.message ?? '').includes('bloggs'));
    await assert.rejects(gateway().call(st.raiseSupportTicket, {
      body: { subject: 'Wrong total', category: 'billing', body: 'Card 4111 1111 1111 1111 was charged twice' },
    }, cell.as(pat)), { code: 'support.value_pattern' });

    // The raiser sees their own; another member does not; a holder of org.operator_access.view sees all.
    const mine = await gateway().call(st.listSupportTickets, { query: {} }, cell.as(pat));
    assert.deepEqual(mine.tickets.map((t) => t.id), [raised.ticket.id]);
    assert.equal(mine.seesAll, false);
    const other = await cell.member('olly@acme.example', 'Member');
    assert.deepEqual((await gateway().call(st.listSupportTickets, { query: {} }, cell.as(other))).tickets, []);
    await assert.rejects(gateway().call(st.readSupportTicket, { params: { ticketId: raised.ticket.id } }, cell.as(other)), { code: 'support.ticket_not_found' });
    const all = await gateway().call(st.listSupportTickets, { query: {} }, cell.as(root));
    assert.equal(all.seesAll, true);
    assert.ok(all.tickets.some((t) => t.id === raised.ticket.id));

    // Support: the queue, the ticket by its reference, a reply that waits on the customer.
    const helpdesk = await signedIn('carol', ['silo-helpdesk']);
    expectRefused(await staff(await signedIn('bob', ['silo-approvers']), 'GET', '/support-tickets'), 403, 'staff.not_permitted');
    const queue = await staff(helpdesk, 'GET', '/support-tickets');
    assert.equal(queue.status, 200, queue.text);
    const queued = queue.body.tickets.find((t: { ticket: { id: string } }) => t.ticket.id === raised.ticket.id);
    assert.ok(queued, 'in the queue');
    assert.equal(queued.organisation.slug, 'acme');
    assert.equal(queued.raisedByName, 'New Member');
    const opened = await staff(helpdesk, 'GET', `/support-tickets/${raised.ticket.reference}`);
    assert.equal(opened.body.messages.length, 1);
    expectRefused(await staff(helpdesk, 'POST', `/support-tickets/${raised.ticket.reference}/messages`, { body: 'Please send 4111 1111 1111 1111' }), 400, 'support.value_pattern');
    const answered = await staff(helpdesk, 'POST', `/support-tickets/${raised.ticket.reference}/messages`, { body: 'Which test fails: the read or the write class?' });
    assert.equal(answered.status, 201, answered.text);
    assert.equal(answered.body.ticket.status, 'waiting_on_customer');
    assert.equal(answered.body.ticket.assignedTo, 'Carol', 'whoever answers first takes it');
    assert.equal(answered.body.messages.at(-1).authorName, 'Carol');

    const told = await gateway().call(listNotifications, { query: { limit: 10 } }, cell.as(pat));
    const note = told.notifications.find((n) => n.kind === 'support_replied');
    assert.ok(note, 'the raiser is told');
    assert.equal(note.supportTicketId, raised.ticket.id);
    assert.equal((await gateway().call(st.listSupportTickets, { query: {} }, cell.as(pat))).waitingOnYou, 1);

    // The member answers (stale versions refused), then closes it for good.
    const read = await gateway().call(st.readSupportTicket, { params: { ticketId: raised.ticket.id } }, cell.as(pat));
    await assert.rejects(gateway().call(st.replyToSupportTicket, { params: { ticketId: raised.ticket.id }, body: { body: 'The read class.', version: 1 } }, cell.as(pat)),
      { code: 'support.ticket_stale' });
    const replied = await gateway().call(st.replyToSupportTicket, { params: { ticketId: raised.ticket.id }, body: { body: 'The read class.', version: read.ticket.version } }, cell.as(pat));
    assert.equal(replied.ticket.status, 'waiting_on_silo');
    const resolved = await staff(helpdesk, 'PATCH', `/support-tickets/${raised.ticket.reference}`, { status: 'resolved' });
    assert.equal(resolved.body.ticket.status, 'resolved');
    const closed = await gateway().call(st.closeSupportTicket, { params: { ticketId: raised.ticket.id }, body: { version: resolved.body.ticket.version } }, cell.as(pat));
    assert.equal(closed.ticket.status, 'closed');
    await assert.rejects(gateway().call(st.replyToSupportTicket, { params: { ticketId: raised.ticket.id }, body: { body: 'One more thing', version: closed.ticket.version } }, cell.as(pat)),
      { code: 'support.ticket_closed' });
    expectRefused(await staff(helpdesk, 'POST', `/support-tickets/${raised.ticket.reference}/messages`, { body: 'Anything else?' }), 409, 'support.ticket_closed');

    const { rows } = await cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and payload->'resource'->>'id' = $2 order by id`, [cell.org, raised.ticket.id]);
    const events = rows.map((r) => (r.payload as { event: string; actor: { kind: string }; detail: Record<string, unknown> }));
    assert.deepEqual(events.map((e) => e.event), ['support_ticket_raised', 'support_ticket_replied', 'support_ticket_replied', 'support_ticket_updated', 'support_ticket_updated']);
    assert.equal(events[1]!.actor.kind, 'service', 'staff act as admin-portal in the customer\'s log');
    assert.equal(events[1]!.detail['operator_id'], ops['carol'], 'naming the member of staff');
    assert.ok(!JSON.stringify(events).includes('read class'), 'no words in the audit log');
  });
});

describe('Enterprise enquiries (decision 2026-11-27)', () => {
  test('anyone may send one, within limits and without record values; sales work through them, each change a version', async () => {
    // Fixed-hour limits live in redis-data: a run of its own each time.
    const run = uuidv7().slice(-8);
    const email = `dana-${run}@mod.example`;
    const body = {
      name: 'Dana Ops', email, organisationName: 'Defence BattleLab', jobTitle: 'Head of Data', seats: 40,
      needs: ['pilot', 'sovereign', 'sso'] as ('pilot' | 'sovereign' | 'sso')[], message: 'We would like to trial Silo on our own estate.',
    };
    const sent = await gateway().call(submitEnterpriseEnquiry, { body: { ...body, client: { address: `198.51.100.${Number.parseInt(run.slice(-2), 16)}` } } });
    assert.match(sent.reference, ENQUIRY_REFERENCE);
    await assert.rejects(gateway().call(submitEnterpriseEnquiry, { body: { ...body, email: `values-${run}@mod.example`, message: 'Card 4111 1111 1111 1111 was charged' } }),
      (e: { code?: string; message?: string }) => e.code === 'enquiry.values_refused' && !(e.message ?? '').includes('4111'));
    await gateway().call(submitEnterpriseEnquiry, { body: { ...body, needs: [] } });
    await gateway().call(submitEnterpriseEnquiry, { body: { ...body, needs: [] } });
    await assert.rejects(gateway().call(submitEnterpriseEnquiry, { body }), { code: 'enquiry.rate_limited.enquiry_email' });

    expectRefused(await staff(await signedIn('carol', ['silo-helpdesk']), 'GET', '/enterprise-enquiries'), 403, 'staff.not_permitted');
    const sales = await signedIn('alice', ['silo-sales']);
    const queue = await staff(sales, 'GET', '/enterprise-enquiries?status=new');
    assert.equal(queue.status, 200, queue.text);
    const found = (queue.body.enquiries as { reference: string; organisationName: string; needs: string[]; seats: number; status: string; version: number }[])
      .find((e) => e.reference === sent.reference)!;
    assert.deepEqual([found.organisationName, found.needs, found.seats, found.status], ['Defence BattleLab', ['pilot', 'sovereign', 'sso'], 40, 'new']);
    const contacted = await staff(sales, 'PATCH', `/enterprise-enquiries/${sent.reference}`, { status: 'contacted', version: found.version });
    assert.equal(contacted.status, 200, contacted.text);
    assert.deepEqual([contacted.body.status, contacted.body.handledByName], ['contacted', 'Alice']);
    expectRefused(await staff(sales, 'PATCH', `/enterprise-enquiries/${sent.reference}`, { status: 'closed', version: found.version }), 409, 'enquiry.stale');
    const closed = await staff(sales, 'PATCH', `/enterprise-enquiries/${sent.reference}`, { status: 'closed', version: contacted.body.version });
    assert.ok(closed.body.closedAt);
    expectRefused(await staff(sales, 'PATCH', `/enterprise-enquiries/${sent.reference}`, { status: 'contacted', version: closed.body.version }), 409, 'enquiry.closed');
  });
});

describe('the staff console (ENG-745)', () => {
  const page = (p: string) => fetch(`http://127.0.0.1:${staffPort}${p}`, { redirect: 'manual', headers: { 'x-forwarded-for': '203.0.113.240' } });

  test('its pages are served beside the staff API from its own export: never framed, only their own scripts', async () => {
    const home = await page('/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /^text\/html/);
    assert.equal(home.headers.get('x-frame-options'), 'DENY', 'never framed, by the staff host or any other');
    const csp = home.headers.get('content-security-policy') ?? '';
    assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/, 'its own inline script by hash');
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(await home.text(), /Organisations/);
    const callback = await page('/sso/callback?code=abc&state=def');
    assert.deepEqual([callback.status, callback.headers.get('location')], [308, '/sso/callback/?code=abc&state=def'], 'the provider\'s answer reaches the page');
    const customer = await page('/settings/billing/');
    assert.equal(customer.status, 404, 'a customer\'s page is not here');
    assert.match(await customer.text(), /No such page/);
    const api = await page('/staff/v1/nothing-here');
    assert.equal(api.status, 404);
    assert.match(api.headers.get('content-type') ?? '', /json/, 'the API answers its own paths, never a page');
    const write = await fetch(`http://127.0.0.1:${staffPort}/`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.240' } });
    assert.equal(write.status, 404, 'pages are read only');
  });

  test('organisations: listed by name and searched, a page at a time, each read by its id; Silo\'s own is never listed', async () => {
    const sales = await signedIn('alice', ['silo-sales']);
    const all = await staff(sales, 'GET', '/organisations');
    assert.equal(all.status, 200, all.text);
    const listed = all.body.organisations as { id: string; name: string; slug: string; plan: string; billingStatus: string; createdAt: string }[];
    assert.ok(listed.some((o) => o.id === cell.org), 'the customer organisation');
    assert.deepEqual(listed.map((o) => o.name), [...listed.map((o) => o.name)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), 'by name');
    const { rows: [system] } = await cell.migrate.query('select id from iam.organisations where is_system limit 1');
    if (system !== undefined) assert.ok(!listed.some((o) => o.id === system.id), 'Silo\'s own organisation is not a customer');
    const acme = listed.find((o) => o.id === cell.org)!;
    const found = await staff(sales, 'GET', `/organisations?search=${encodeURIComponent(acme.slug.slice(0, 3).toUpperCase())}`);
    assert.ok((found.body.organisations as { id: string }[]).some((o) => o.id === cell.org), 'searched by short name, in any case');
    const none = await staff(sales, 'GET', '/organisations?search=no-such-organisation-anywhere');
    assert.deepEqual([none.body.organisations, none.body.next], [[], null]);

    // A page at a time: the next starts after the last shown.
    const paging = [await createOrganisation(cell.app, 'zz-paging-one'), await createOrganisation(cell.app, 'zz-paging-two')];
    const first = await staff(sales, 'GET', '/organisations?search=zz-paging&limit=1');
    assert.deepEqual([first.body.organisations.map((o: { id: string }) => o.id), first.body.next?.afterId], [[paging[0]], paging[0]]);
    const second = await staff(sales, 'GET', `/organisations?search=zz-paging&limit=1&afterName=${encodeURIComponent(first.body.next.afterName)}&afterId=${first.body.next.afterId}`);
    assert.deepEqual([second.body.organisations.map((o: { id: string }) => o.id), second.body.next], [[paging[1]], null], 'the last page says so');

    const read = await staff(sales, 'GET', `/organisations/${cell.org}`);
    assert.equal(read.status, 200, read.text);
    assert.deepEqual([read.body.id, read.body.slug], [cell.org, acme.slug]);
    expectRefused(await staff(sales, 'GET', `/organisations/${uuidv7()}`), 404, 'staff.organisation_unknown');
    expectRefused(await staff(await signedIn('carol', ['silo-helpdesk']), 'GET', '/organisations'), 403, 'staff.not_permitted');
    expectRefused(await staff(undefined, 'GET', '/organisations'), 401, 'staff.session_required');
  });
});

describe('contract deployments (ENG-747)', () => {
  const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  /** As billing activates one: an Enterprise contract, signed and countersigned. */
  const activeContract = async (organisationId: string): Promise<string> => {
    const id = uuidv7();
    await cell.migrate.query(
      `insert into billing.contracts (id, organisation_id, status, platform_fee, seat_count, seat_rate, token_allocation, daily_token_limit,
         simulation_allocation, storage_included_bytes, capabilities, term_start, term_end, payment_terms, created_by, signed_by, countersigned_at, countersigned_by)
       values ($1, $2, 'active', 30000, 25, 50, 5000, 200, 30, 0, '{sso}', $3, $4, 'Net 30', $5, 'Dana Ops', now(), $5)`,
      [id, organisationId, day(0), day(364), ops['alice']]);
    return id;
  };

  test('an organisation for a contract, made with no members; deployed on a dedicated cell, its checklist walked to its link', async () => {
    const sales = await signedIn('alice', ['silo-sales']);
    const finance = await signedIn('bob', ['silo-finance']);
    const made = await staff(sales, 'POST', '/organisations', { name: 'Newco Defence', slug: `newco-defence-${staffPort}` });
    assert.equal(made.status, 201, made.text);
    const org = made.body.id as string;
    const { rows: [members] } = await cell.migrate.query('select count(*)::int as n from iam.memberships where organisation_id = $1', [org]);
    assert.equal(members.n, 0, 'no members until its administrator claims it');
    expectRefused(await staff(sales, 'POST', '/organisations', { name: 'Again', slug: `newco-defence-${staffPort}` }), 409, 'claim.slug_taken');

    const contractId = await activeContract(org);
    expectRefused(await staff(sales, 'POST', `/organisations/${org}/deployments`, { contractId, kind: 'dedicated' }), 403, 'staff.not_permitted');
    const started = await staff(finance, 'POST', `/organisations/${org}/deployments`, { contractId, kind: 'dedicated' });
    assert.equal(started.status, 201, started.text);
    assert.deepEqual([started.body.status, started.body.steps.map((x: { key: string; done: boolean }) => `${x.key}:${x.done}`)],
      ['in_progress', ['cell:false', 'checks:false', 'hostname:false', 'organisation:true']]);
    const deploymentId = started.body.id as string;
    expectRefused(await staff(finance, 'POST', `/organisations/${org}/deployments/${deploymentId}/link`), 409, 'deployment.not_ready');
    for (const key of ['cell', 'checks', 'hostname']) {
      const ticked = await staff(finance, 'POST', `/organisations/${org}/deployments/${deploymentId}/steps/${key}`);
      assert.equal(ticked.status, 200, ticked.text);
    }
    const listed = await staff(sales, 'GET', `/organisations/${org}/deployments`);
    const ready = listed.body.deployments[0];
    assert.equal(ready.status, 'ready');
    assert.deepEqual(ready.steps.map((x: { doneByName: string }) => x.doneByName), ['Bob', 'Bob', 'Bob', 'Silo']);

    const issued = await staff(finance, 'POST', `/organisations/${org}/deployments/${deploymentId}/link`);
    assert.equal(issued.status, 201, issued.text);
    const url = new URL(issued.body.url);
    assert.equal(url.pathname, '/claim/');
    const token = new URLSearchParams(url.hash.slice(1)).get('token')!;
    assert.match(token, /^silo_clm_/);
    assert.ok(issued.body.deployment.link.expiresAt > new Date(Date.now() + 13 * 86_400_000).toISOString(), 'valid 14 days');
    // A new link replaces it.
    const again = await staff(finance, 'POST', `/organisations/${org}/deployments/${deploymentId}/link`);
    const newer = new URLSearchParams(new URL(again.body.url).hash.slice(1)).get('token')!;
    await assert.rejects(gateway().call(readOrganisationClaim, { body: { token } }, { correlationId: uuidv7() }), { code: 'claim.invalid' });

    // The customer's first administrator uses it: the organisation named, their sign-in made, signed in as its super admin.
    assert.equal((await gateway().call(readOrganisationClaim, { body: { token: newer } }, { correlationId: uuidv7() })).organisationName, 'Newco Defence');
    const session = await gateway().call(completeOrganisationClaim, { body: {
      token: newer, organisationName: 'Newco Defence Systems Ltd', firstName: 'Dee', lastName: 'Admin', email: 'dee@newco-defence.example', password: 'a long passphrase for Newco 2027',
    } }, { correlationId: uuidv7() });
    assert.ok(session.sessionToken);
    const { rows: [after] } = await cell.migrate.query(
      `select o.name, (select count(*)::int from iam.memberships m where m.organisation_id = o.id) as members,
              (select count(*)::int from iam.role_assignments ra join iam.roles r on r.id = ra.role_id where ra.organisation_id = o.id and r.name = 'Super admin') as admins
         from iam.organisations o where o.id = $1`, [org]);
    assert.deepEqual([after.name, after.members, after.admins], ['Newco Defence Systems Ltd', 1, 1]);
    await assert.rejects(gateway().call(completeOrganisationClaim, { body: {
      token: newer, organisationName: 'X', firstName: 'Eve', lastName: 'Other', email: 'eve@elsewhere.example', password: 'another long passphrase 2027',
    } }, { correlationId: uuidv7() }), { code: 'claim.invalid' }, 'once');
    const claimed = (await staff(finance, 'GET', `/organisations/${org}/deployments`)).body.deployments[0];
    assert.equal(claimed.claimed, true);
    assert.ok(claimed.link.usedAt);
    expectRefused(await staff(finance, 'POST', `/organisations/${org}/deployments/${deploymentId}/link`), 409, 'claim.has_members');
    const { rows: audit } = await cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' in ('deployment_started', 'deployment_step_done', 'organisation_claim_issued') order by id`, [org]);
    assert.deepEqual(audit.map((r) => r.event), ['deployment_started', 'deployment_step_done', 'deployment_step_done', 'deployment_step_done', 'organisation_claim_issued', 'organisation_claim_issued']);
  });

  test('shared cloud is placed at once: ready for its link', async () => {
    const finance = await signedIn('bob', ['silo-finance', 'silo-sales']);
    const made = await staff(finance, 'POST', '/organisations', { name: 'Shared Co', slug: `shared-co-${staffPort}` });
    const contractId = await activeContract(made.body.id);
    const started = await staff(finance, 'POST', `/organisations/${made.body.id}/deployments`, { contractId, kind: 'shared' });
    assert.deepEqual([started.status, started.body.status, started.body.steps.every((x: { done: boolean }) => x.done)], [201, 'ready', true]);
  });
});

