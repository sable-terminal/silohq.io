// Silo's ledger, connected (ENG-714, docs/siloBilling.doc.md 2.3): Silo Technologies' Xero organisation, connected by a
// member of staff through Xero's sign-in, against a stand-in of Xero. The tokens are the credential service's alone:
// sealed under Silo's system organisation, each opening in the unwrap ledger, the refresh token rotated on every refresh.
//
// What it shows: a sign-in is finished once, only by whoever began it; the connection names the Xero organisation and
// who connected it; a call to Xero refreshes a token Xero no longer takes and seals the new refresh token over the old;
// Xero's rate limit is answered with its wait; a refresh Xero refuses shreds the token and marks the connection failed;
// connecting again replaces it; disconnecting revokes it at Xero; only Xero's accounting API is reachable.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import * as lc from '../../src/contracts/billing/ledger.contract.ts';
import { sendLedgerRequest } from '../../src/contracts/credential/ledger.contract.ts';
import { createBillingService } from '../../src/routes/billing/index.route.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from './connect.helper.ts';
import { startFakeXero, xeroEnv, type FakeXero } from './xero.helper.ts';

const REDIRECT = 'https://staff.silo.test/settings/xero/callback/';
let cell: ConnectCell;
let xero: FakeXero;
let staff: ServiceClient;
let billing: ServiceClient;
let systemOrg: string;
const alice = uuidv7();
const bob = uuidv7();

before(async () => {
  xero = await startFakeXero();
  cell = await createConnectCell({ credentialEnv: xeroEnv(xero, REDIRECT) });
  // As Fleet provisions them: the cell's system organisation, and two members of staff.
  systemOrg = uuidv7();
  await cell.migrate.query(`insert into iam.organisations (id, name, slug, plan, cell_id, calendar_time_zone, is_system)
    values ($1, 'Silo', 'silo-system', 'enterprise', $2, 'Europe/London', true)`, [systemOrg, CELL_ID]);
  for (const [id, name] of [[alice, 'Alice Finance'], [bob, 'Bob Sales']] as const) {
    await cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, $3, 'sc', true, false, 'active')`, [id, `sub-${id}`, name]);
  }
  await cell.start(createBillingService({ sweep: false }), 'billing', 'test_billing', {
    PAYMENTS_API_URL: 'http://127.0.0.1:1', PAYMENTS_API_KEY: 'sk_test_fake_key_1234', PAYMENTS_WEBHOOK_SECRET: 'whsec_test_secret_5678',
    ...xeroEnv(xero, REDIRECT),
  });
  staff = cell.client('admin-portal');
  billing = cell.client('billing');
});

after(async () => {
  await cell?.close();
  await xero?.close();
});

const as = (operatorId: string) => ({ request: { operatorId }, correlationId: uuidv7() });
const refused = async (work: Promise<unknown>, code: string) => assert.rejects(work, (e: { code?: string }) => e.code === code);

/** Begins a sign-in and follows Xero's answer to the console, as a browser would: the code and the state. */
async function signInAt(operatorId: string): Promise<{ code: string; state: string; authorise: URL }> {
  const started = await staff.call(lc.startLedgerConnection, {}, as(operatorId));
  const authorise = new URL(started.authoriseUrl);
  const back = await fetch(authorise, { redirect: 'manual' });
  const location = new URL(back.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, REDIRECT);
  return { code: location.searchParams.get('code')!, state: location.searchParams.get('state')!, authorise };
}

const ledgerRow = async () => (await cell.migrate.query(
  `select id, credential_id, tenant_name, status, failure, last_heard_at from billing.ledger_connections where status <> 'disconnected'`)).rows[0];
const credentialRow = async (id: string) => (await cell.migrate.query(
  'select organisation_id, connection_id, purpose, ciphertext, revoked_at, last_four from connect.connection_credentials where id = $1', [id])).rows[0];
const unwraps = async (id: string) => Number((await cell.migrate.query(
  `select count(*)::int as n from iam.credential_unwraps where connection_credential_id = $1 and reason = 'ledger' and calling_service = 'billing'`, [id])).rows[0].n);
const asSilo = () => ({ request: { organisationId: systemOrg }, correlationId: uuidv7() });

describe('connecting Silo\'s Xero (ENG-714)', () => {
  test('nothing is connected at first; Silo\'s Xero app is configured, with its webhooks and where Xero returns staff', async () => {
    const read = await staff.call(lc.readLedgerConnection, {}, as(alice));
    assert.deepEqual(read, { configured: true, webhooksConfigured: true, redirectUri: REDIRECT, connection: null });
  });

  test('a sign-in goes to Xero for invoices and contacts, kept connected; it is finished once, only by whoever began it', async () => {
    const { code, state, authorise } = await signInAt(alice);
    assert.equal(`${authorise.origin}${authorise.pathname}`, xero.loginUrl);
    assert.deepEqual([authorise.searchParams.get('client_id'), authorise.searchParams.get('redirect_uri'), authorise.searchParams.get('scope')],
      [xero.clientId, REDIRECT, 'openid offline_access accounting.transactions accounting.contacts']);
    await refused(staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(bob)), 'ledger.flow_invalid');
    const connected = await staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(alice));
    assert.deepEqual([connected.tenantName, connected.tenantId, connected.status, connected.connectedByName],
      ['Silo Technologies Ltd', xero.tenant.tenantId, 'connected', 'Alice Finance']);
    assert.ok(connected.grantedScopes.includes('accounting.transactions'));
    await refused(staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(alice)), 'ledger.flow_invalid');

    // The refresh token is the credential service's, sealed under Silo's system organisation; nothing of it is in clear.
    const row = await ledgerRow();
    const credential = await credentialRow(row.credential_id);
    assert.deepEqual([credential.organisation_id, credential.connection_id, credential.purpose, credential.revoked_at], [systemOrg, null, 'ledger_token', null]);
    assert.ok(!Buffer.from(credential.ciphertext).toString('latin1').includes('refresh-'), 'sealed, not in clear');
    assert.equal((await staff.call(lc.readLedgerConnection, {}, as(bob))).connection?.tenantName, 'Silo Technologies Ltd');
  });

  test('a call to Xero as Silo: a token Xero no longer takes is refreshed under the ledger reason and the new refresh token sealed over the old', async () => {
    const row = await ledgerRow();
    const first = await billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo());
    assert.deepEqual([first.status, first.body], [200, { Contacts: [] }]);
    assert.equal(await unwraps(row.credential_id), 0, 'the access token from connecting, in memory: nothing opened');
    const before = await credentialRow(row.credential_id);
    xero.expireAccess();
    const again = await billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo());
    assert.equal(again.status, 200);
    assert.equal(await unwraps(row.credential_id), 1, 'opened once, to refresh');
    const after = await credentialRow(row.credential_id);
    assert.notDeepEqual(after.ciphertext, before.ciphertext, 'Xero rotated it, and the new one is sealed over the old');
    assert.equal(xero.requests.at(-1)!.headers['xero-tenant-id'], xero.tenant.tenantId);

    // Xero's rate limit comes back with its wait, for billing to honour.
    xero.rateLimitNext = 1;
    const limited = await billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo());
    assert.deepEqual([limited.status, limited.retryAfterSeconds], [429, 1]);

    // Only Xero's accounting API: its sign-in and connections are not reachable this way.
    await refused(billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/connections' as never } }, asSilo()), 'contract.request_invalid');
    await refused(billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/../../connect/token' } }, asSilo()), 'contract.request_invalid');
  });

  test('a refresh Xero refuses shreds the token: Xero is disconnected until staff connect it again, which replaces it', async () => {
    const row = await ledgerRow();
    xero.expireAccess();
    xero.revokeRefresh();
    await refused(billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo()), 'ledger.disconnected');
    const shredded = await credentialRow(row.credential_id);
    assert.ok(shredded.revoked_at !== null && shredded.ciphertext === null);

    const { code, state } = await signInAt(bob);
    const again = await staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(bob));
    assert.equal(again.connectedByName, 'Bob Sales');
    const live = (await cell.migrate.query(`select count(*)::int as n from billing.ledger_connections where status <> 'disconnected'`)).rows[0].n;
    assert.equal(live, 1, 'one connection at a time');
  });

  test('disconnecting revokes the token at Xero and shreds it; nothing is then connected', async () => {
    const row = await ledgerRow();
    const revokedBefore = xero.revoked.length;
    assert.deepEqual(await staff.call(lc.disconnectLedger, {}, as(alice)), { disconnected: true });
    assert.equal(xero.revoked.length, revokedBefore + 1, 'revoked at Xero');
    assert.ok((await credentialRow(row.credential_id)).revoked_at !== null);
    const { rows: [closed] } = await cell.migrate.query('select status, disconnected_by from billing.ledger_connections where id = $1', [row.id]);
    assert.deepEqual([closed.status, closed.disconnected_by], ['disconnected', alice]);
    assert.equal((await staff.call(lc.readLedgerConnection, {}, as(alice))).connection, null);
    assert.deepEqual(await staff.call(lc.disconnectLedger, {}, as(alice)), { disconnected: false });
  });

  test('only staff, from the admin portal', async () => {
    await refused(staff.call(lc.startLedgerConnection, {}, { request: {}, correlationId: uuidv7() }), 'billing.staff_required');
  });
});
