// Developer Mode, DM1 (ENG-722, docs/siloDeveloperMode.doc.md 2.1–2.4, 2.7): a person's own credential, made by someone
// an Admin gave the Developer role, exchanged over real HTTP for an access session that is the person's own session
// narrowed to its scopes. It reaches a route that names a permission, a route of the person's own records and a route
// the service decides; it never reaches a browser-only route, a route outside its scopes, or anything once revoked,
// expired, its person suspended or no longer a Developer. Each request is kept in the request history, refusals too.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  createDeveloperCredential, DEVELOPER_SCOPES, DEVELOPER_TERMS_VERSION, listDeveloperCredentials, readDeveloperTerms, revokeDeveloperCredential, rotateDeveloperCredential,
} from '../../src/contracts/auth/developerCredential.contract.ts';
import { createOAuthApplication } from '../../src/contracts/auth/developerOAuth.contract.ts';
import { grantRole, revokeRole, suspendMember } from '../../src/contracts/policy/admin.contract.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import type { Signed } from './connect.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

let r: RecognitionCell;
let base = '';
let admin: Signed;
let developer: Signed;
let developerAssignment = '';

const inAWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString();

async function exchange(clientId: string, clientSecret: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1/developer/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: r.cell.org, clientId, clientSecret }),
  });
  return { status: res.status, body: await res.json() };
}

async function call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text) };
}

const made = (who: Signed, scopes: string[], name = 'Nightly export') =>
  r.gateway.call(createDeveloperCredential, { body: { acceptTerms: true, name, scopes: scopes as never, expiresAt: inAWeek() } }, r.cell.as(who));

async function tokenFor(who: Signed, scopes: string[]): Promise<{ id: string; secret: string; token: string }> {
  const { credential, secret } = await made(who, scopes);
  const issued = await exchange(credential.id, secret);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  return { id: credential.id, secret, token: issued.body.accessToken };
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
  // An Admin of engineering gives a member of engineering the Developer role there: no Super admin is needed.
  admin = await r.cell.member('eng.admin@acme.example', 'Admin', 'engineering');
  developer = await r.cell.member('dev@acme.example', 'Member', 'engineering');
  developerAssignment = (await r.gateway.call(grantRole, {
    body: { membershipId: developer.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! },
  }, r.cell.as(admin))).id;
});

after(async () => {
  await r?.close();
});

describe('Developer Mode: a person\'s own credentials (ENG-722)', () => {
  test('every organisation has the Developer role, which an Admin may give', async () => {
    assert.ok(r.cell.roles['Developer']);
    const held = await r.cell.migrate.query(
      `select p.permission_id from iam.role_permissions p join iam.roles r on r.id = p.role_id where r.organisation_id = $1 and r.name = 'Developer'`,
      [r.cell.org]);
    assert.deepEqual(held.rows.map((row) => row.permission_id), ['developer.use']);
  });

  test('a credential may hold every scope; its making is audited as counts, never the list', async () => {
    const all = DEVELOPER_SCOPES as unknown as string[];
    const { credential } = await made(developer, all, 'Everything');
    assert.equal(credential.scopes.length, 26);
    const audited = await r.cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'developer_credential_created'
        and payload->'detail'->>'credential_id' = $2`, [r.cell.org, credential.id]);
    assert.deepEqual([audited.rows[0].payload.detail.scope_count, audited.rows[0].payload.detail.may_write], [26, true]);
  });

  test('the terms are accepted once, before a person\'s first credential or application, and the acceptance is kept and audited (ENG-731)', async () => {
    const fresh = await r.cell.member('terms.dev@acme.example', 'Member', 'engineering');
    await r.gateway.call(grantRole, { body: { membershipId: fresh.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! } }, r.cell.as(admin));
    const before = await r.gateway.call(readDeveloperTerms, {}, r.cell.as(fresh));
    assert.equal(before.version, DEVELOPER_TERMS_VERSION);
    assert.equal(before.acceptedAt, null);
    assert.ok(before.terms.some((t) => /own internal use/.test(t)) && before.terms.some((t) => /white-labelling/.test(t)));
    const body = { name: 'First', scopes: ['model:read'] as never, expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
    await assert.rejects(r.gateway.call(createDeveloperCredential, { body }, r.cell.as(fresh)), { code: 'auth.developer_terms_required' });
    await assert.rejects(r.gateway.call(createOAuthApplication, {
      body: { name: 'Tool', kind: 'public', redirectUris: ['http://127.0.0.1/callback'], scopes: ['model:read'] as never },
    }, r.cell.as(fresh)), { code: 'auth.developer_terms_required' }, 'an application too');
    await r.gateway.call(createDeveloperCredential, { body: { ...body, acceptTerms: true } }, r.cell.as(fresh));
    const after = await r.gateway.call(readDeveloperTerms, {}, r.cell.as(fresh));
    assert.ok(after.acceptedAt !== null && Date.parse(after.acceptedAt) <= Date.now());
    // Accepted once: what follows needs nothing more.
    await r.gateway.call(createDeveloperCredential, { body: { ...body, name: 'Second' } }, r.cell.as(fresh));
    await r.gateway.call(createOAuthApplication, {
      body: { name: 'Tool', kind: 'public', redirectUris: ['http://127.0.0.1/callback'], scopes: ['model:read'] as never },
    }, r.cell.as(fresh));
    const kept = await r.cell.migrate.query(
      'select terms_version from iam.developer_terms_acceptances where organisation_id = $1 and membership_id = $2', [r.cell.org, fresh.membershipId]);
    assert.deepEqual(kept.rows.map((k) => k.terms_version), [DEVELOPER_TERMS_VERSION]);
    // Audited once, through the outbox as every auth event is.
    const audited = await r.cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'developer_terms_accepted'
        and payload->>'membershipId' = $2`, [r.cell.org, fresh.membershipId]);
    assert.equal(audited.rows.length, 1);
    assert.equal(audited.rows[0].payload.detail.terms_version, DEVELOPER_TERMS_VERSION);
    // Kept: an acceptance is never changed or removed by the app.
    await assert.rejects(r.cell.migrate.query('update iam.developer_terms_acceptances set terms_version = $1 where membership_id = $2', ['2000-01-01', fresh.membershipId]));
  });

  test('without the Developer role a member cannot make a credential', async () => {
    const plain = await r.cell.member('plain@acme.example', 'Member', 'engineering');
    await assert.rejects(made(plain, ['model:read']), { code: 'auth.not_permitted' });
  });

  test('a credential reaches a permission route, an own-records route and a service-decided route, as the person', async () => {
    const { id, token } = await tokenFor(developer, ['model:read', 'workspace:read', 'admin:read']);
    const ontology = await call(token, 'GET', '/ontology');
    assert.equal(ontology.status, 200, JSON.stringify(ontology.body));
    const notifications = await call(token, 'GET', '/notifications');
    assert.equal(notifications.status, 200, JSON.stringify(notifications.body));
    // The credentials list is the service's decision: the caller's own.
    const listed = await call(token, 'GET', '/developer/credentials');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.ok(listed.body.credentials.some((c: { id: string; ownerName: string }) => c.id === id));
    assert.ok(listed.body.credentials.every((c: { membershipId: string }) => c.membershipId === developer.membershipId));
  });

  test('a route outside the credential\'s scopes is refused, and so is every browser-only route', async () => {
    const { token } = await tokenFor(developer, ['model:read']);
    const outside = await call(token, 'GET', '/notifications');
    assert.deepEqual([outside.status, outside.body.error.code, outside.body.error.details.scope], [403, 'developer.scope_missing', 'workspace:read']);
    // A credential never makes another; never signs in, changes a password or reads the browser's own session.
    const minted = await call(token, 'POST', '/developer/credentials', { name: 'x', scopes: ['model:read'], expiresAt: inAWeek() });
    assert.deepEqual([minted.status, minted.body.error.code], [403, 'developer.browser_only']);
    const profile = await call(token, 'GET', '/session/person');
    assert.deepEqual([profile.status, profile.body.error.code], [403, 'developer.browser_only']);
    const password = await call(token, 'POST', '/password', { currentPassword: 'a', newPassword: 'b' });
    assert.deepEqual([password.status, password.body.error.code], [403, 'developer.browser_only']);
  });

  test('a developer access token is never a browser session: sent as a cookie it is refused', async () => {
    const { token } = await tokenFor(developer, ['model:read']);
    const res = await fetch(`${base}/api/v1/ontology`, { headers: { cookie: `__Host-silo_session=${token}`, 'sec-fetch-site': 'same-origin' } });
    assert.equal(res.status, 401);
    // And a bearer from a browser is refused, as an API client's is.
    const fromBrowser = await fetch(`${base}/api/v1/ontology`, { headers: { authorization: `Bearer ${token}`, 'sec-fetch-site': 'cross-site' } });
    assert.equal(fromBrowser.status, 403);
  });

  test('revoked, rotated or expired, a credential stops; a wrong secret is refused alike', async () => {
    const revoked = await tokenFor(developer, ['model:read']);
    await r.gateway.call(revokeDeveloperCredential, { params: { credentialId: revoked.id } }, r.cell.as(developer));
    assert.equal((await call(revoked.token, 'GET', '/ontology')).status, 401, 'its live session ended with it');
    assert.deepEqual([(await exchange(revoked.id, revoked.secret)).body.error.code], ['auth.developer_credential_invalid']);

    const rotated = await tokenFor(developer, ['model:read']);
    const next = await r.gateway.call(rotateDeveloperCredential, { params: { credentialId: rotated.id } }, r.cell.as(developer));
    assert.equal((await call(rotated.token, 'GET', '/ontology')).status, 401, 'the old secret\'s session ended');
    assert.equal((await exchange(rotated.id, rotated.secret)).status, 401, 'the old secret no longer exchanges');
    assert.equal((await exchange(rotated.id, next.secret)).status, 201, 'the new one does');

    const expiring = await tokenFor(developer, ['model:read']);
    await r.cell.migrate.query(`update iam.developer_credentials set expires_at = now() where id = $1`, [expiring.id]);
    assert.equal((await call(expiring.token, 'GET', '/ontology')).status, 401);
    assert.equal((await exchange(expiring.id, expiring.secret)).status, 401);

    const wrong = await exchange(expiring.id, `silo_dev_${'A'.repeat(43)}`);
    assert.deepEqual([wrong.status, wrong.body.error.code], [401, 'auth.developer_credential_invalid']);
  });

  test('a credential exchanges as often as CI needs; ten wrong secrets stop it, the right one included, for the window (ENG-742)', async () => {
    const { credential, secret } = await made(developer, ['model:read'], 'CI');
    // Each `silo` command in CI exchanges afresh: more than the ten a login is allowed.
    for (let i = 0; i < 25; i += 1) assert.equal((await exchange(credential.id, secret)).status, 201, `exchange ${i + 1}`);
    for (let i = 0; i < 10; i += 1) assert.equal((await exchange(credential.id, `silo_dev_${'B'.repeat(43)}`)).status, 401);
    const locked = await exchange(credential.id, secret);
    assert.deepEqual([locked.status, locked.body.error.code], [429, 'auth.rate_limited.developer_session']);
  });

  test('someone else\'s credential is not found to a member, and revoked by a holder of developer.manage across the organisation', async () => {
    const theirs = await made(developer, ['model:read'], 'Theirs');
    const other = await r.cell.member('other.dev@acme.example', 'Member', 'engineering');
    await r.gateway.call(grantRole, { body: { membershipId: other.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! } },
      r.cell.as(admin));
    await assert.rejects(r.gateway.call(revokeDeveloperCredential, { params: { credentialId: theirs.credential.id } }, r.cell.as(other)),
      { code: 'auth.developer_credential_not_found' });
    // A scoped Admin holds developer.manage only on engineering: not across the organisation.
    await assert.rejects(r.gateway.call(listDeveloperCredentials, { query: { every: 'true' } }, r.cell.as(admin)), { code: 'auth.not_permitted' });
    const every = await r.gateway.call(listDeveloperCredentials, { query: { every: 'true' } }, r.cell.as(r.root));
    assert.ok(every.credentials.some((c) => c.id === theirs.credential.id && c.ownerName.length > 0));
    const revoked = await r.gateway.call(revokeDeveloperCredential, { params: { credentialId: theirs.credential.id } }, r.cell.as(r.root));
    assert.equal(revoked.credential.status, 'revoked');
  });

  test('the request history keeps each request, refusals with their code, with the correlation id audit carries', async () => {
    const { id, token } = await tokenFor(developer, ['model:read']);
    assert.equal((await call(token, 'GET', '/ontology')).status, 200);
    assert.equal((await call(token, 'GET', '/notifications')).status, 403);
    let rows: { route: string; status: number; error_code: string | null; correlation_id: string; ip_hash: Buffer | null }[] = [];
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      rows = (await r.cell.migrate.query(
        'select route, status, error_code, correlation_id, ip_hash from iam.developer_requests where credential_id = $1 order by occurred_at, id', [id])).rows;
      if (rows.length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.deepEqual(rows.map((row) => [row.route, row.status, row.error_code]), [['readOntology', 200, null], ['listNotifications', 403, 'developer.scope_missing']]);
    assert.ok(rows.every((row) => row.correlation_id.length === 36 && row.ip_hash?.length === 32), 'a correlation id and a keyed hash of the address');
    const used = await r.cell.migrate.query('select last_used_at from iam.developer_credentials where id = $1', [id]);
    assert.ok(used.rows[0].last_used_at, 'when it was last used');
  });

  test('suspended, or no longer a Developer, the person\'s credentials stop', async () => {
    const live = await tokenFor(developer, ['model:read']);
    await r.gateway.call(revokeRole, { params: { assignmentId: developerAssignment } }, r.cell.as(admin));
    const removed = await call(live.token, 'GET', '/ontology');
    assert.deepEqual([removed.status, removed.body.error.code], [403, 'developer.access_removed']);

    developerAssignment = (await r.gateway.call(grantRole, {
      body: { membershipId: developer.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! },
    }, r.cell.as(admin))).id;
    assert.equal((await call(live.token, 'GET', '/ontology')).status, 200, 'given the role again, it works again');
    await r.gateway.call(suspendMember, { params: { membershipId: developer.membershipId } }, r.cell.as(r.root));
    assert.equal((await call(live.token, 'GET', '/ontology')).status, 401);
    assert.equal((await exchange(live.id, live.secret)).status, 401);
  });
});
