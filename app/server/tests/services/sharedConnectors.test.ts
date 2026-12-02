// D406, the connector network effect: in a commercial cell only, a connector an organisation builds joins the cell's
// catalogue once a connection of it is live (kind shared), naming no author; one per system; never an address naming
// the organisation or a private network, never through an agent, never a database or file share's description; never a
// client ID or secret (Tommy, 2026-12-02): those live under OAuth apps and the connections' sign-in fields, a save refuses
// one written in, and sharing searches for the organisation's own; the organisation's switch (a super admin's) stops it; a
// share withdrawn is not offered again. Real processes: connect-
// registry, catalogue (on its migration login), credential, policy, auth.

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import {
  browseCatalogue, getConnectorShare, getConnectorSharing, setConnectorSharing, shareConnector, withdrawConnectorShare,
} from '../../src/contracts/catalogue/catalogue.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { service as catalogueService } from '../../src/routes/catalogue/index.route.ts';
import { createCatalogue, notShareable } from '../../src/services/catalogue/catalogue.service.ts';
import { inlineClientCredentials } from '../../src/services/connect-registry/inlineClients.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, restManifest, type ConnectCell, type Signed } from './connect.helper.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'silo-shared-'));
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let member: Signed;

const keyed = (who: Signed = root) => ({ ...cell.as(who), idempotencyKey: uuidv7() });

/** A connector built here, versioned, connected and taken live as a member would. */
async function buildAndGoLive(slug: string, baseUrl: string, provider = 'Example'): Promise<{ connectorId: string; connectionId: string }> {
  const connector = await gateway.call(createConnector, { body: { slug, name: 'Example CRM', provider, sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: restManifest({ baseUrl }) as never } }, keyed());
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed());
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'secret-token' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return { connectorId: connector.id, connectionId: connection.id };
}

/** A connector built here and versioned, not connected. */
async function build(slug: string, document: unknown, provider = 'Example'): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: 'Example', provider, sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: document as never } }, keyed());
  return connector.id;
}

/** The organisation's own OAuth app, as registering one under OAuth apps keeps it: its own row, never the manifest. */
async function ownOAuthApp(clientId: string, at: { connectorId: string } | { tokenOrigin: string }): Promise<void> {
  await cell.migrate.query(
    `insert into connect.oauth_clients (id, organisation_id, connector_id, token_origin, origin, client_id, redirect_uri, created_by)
     values ($1, $2, $3, $4, 'bring_your_own', $5, 'https://silo.example/oauth/callback', $6)`,
    [uuidv7(), cell.org, 'connectorId' in at ? at.connectorId : null, 'tokenOrigin' in at ? at.tokenOrigin : null, clientId, root.membershipId]);
}

before(async () => {
  const keys = generateKeyPairSync('ed25519');
  writeFileSync(path.join(dir, 'catalogue.pub'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  // Fixed ports, so connect-registry knows where the catalogue is though it starts after it.
  cell = await createConnectCell({ portBase: 46_100 + (process.pid % 50) * 100 });
  await cell.start(catalogueService, 'catalogue', 'test_app', {
    CATALOGUE_DATABASE_URL: cell.h.url('test_migrate'), CATALOGUE_RELEASE_PUBLIC_KEY_FILE: path.join(dir, 'catalogue.pub'),
  });
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  member = await cell.member('member@acme.example', 'Member');
});

after(async () => {
  await cell?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the connector network effect (D406)', () => {
  test('a connector the organisation built joins the catalogue once live: a global connector naming no author, its hosts said; connectable here', async () => {
    const { connectorId } = await buildAndGoLive('example-crm', 'https://api.example-crm.com');
    const { connectors } = await gateway.call(browseCatalogue, { query: { tier: 'shared' } }, cell.as(root));
    assert.equal(connectors.length, 1, JSON.stringify(connectors));
    const shared = connectors[0]!;
    assert.deepEqual([shared.kind, shared.trustTier, shared.authoredHere, shared.hosts], ['shared', 'shared', false, ['api.example-crm.com']]);
    const { rows } = await cell.migrate.query('select organisation_id, author_organisation_id, status from connect.connectors where id = $1', [shared.id]);
    assert.deepEqual(rows[0], { organisation_id: null, author_organisation_id: null, status: 'active' }, 'a global row naming no one');
    const share = await gateway.call(getConnectorShare, { params: { connectorId } }, cell.as(root));
    assert.deepEqual([share.available, share.shared, share.sharedConnectorId], [true, true, shared.id]);

    // Another organisation in the cell sees the connector, and never who shared it.
    const other = uuidv7();
    await cell.migrate.query(
      `insert into iam.organisations (id, name, slug, plan, cell_id, calendar_time_zone) select $1, 'Globex', 'globex', 'enterprise', cell_id, 'Europe/London' from iam.organisations where id = $2`,
      [other, cell.org]);
    const seen = await inTx(cell.app, { orgId: other }, async () => ({
      connectors: (await cell.app.query(`select id from connect.connectors where kind = 'shared'`)).rows,
      shares: (await cell.app.query('select connector_id from connect.shared_connectors')).rows,
    }));
    assert.deepEqual(seen, { connectors: [{ id: shared.id }], shares: [] });

    // Connected as any catalogue connector is.
    const made = await gateway.call(createConnection, { body: { connectorId: shared.id, name: 'Their CRM', owningScopeId: cell.scopes['engineering']! } }, keyed());
    assert.equal(made.trustTier, 'shared');
  });

  test('one per system; never an address naming the organisation; withdrawn by a super admin, no new connection is made from it and it is not offered again', async () => {
    // The same system, built again here: already in the catalogue.
    const again = await buildAndGoLive('example-crm-2', 'https://api.example-crm.com');
    const registry = cell.client('connect-registry');
    assert.deepEqual((await registry.call(shareConnector, { body: { connectorId: again.connectorId } }, cell.as(root))).reason, 'already_listed');
    // Its address names the organisation (acme): never shared, and its page says why.
    const own = await buildAndGoLive('acme-desk', 'https://acme.helpdesk-example.com', 'Helpdesk');
    const share = await gateway.call(getConnectorShare, { params: { connectorId: own.connectorId } }, cell.as(root));
    assert.deepEqual([share.shared, share.reason], [false, 'names_the_organisation']);

    const { connectors } = await gateway.call(browseCatalogue, { query: { tier: 'shared' } }, cell.as(root));
    const first = (await cell.migrate.query('select source_connector_id from connect.shared_connectors where connector_id = $1', [connectors[0]!.id])).rows[0].source_connector_id as string;
    await assert.rejects(gateway.call(withdrawConnectorShare, { params: { connectorId: first } }, cell.as(member)), 'a super admin\'s');
    assert.deepEqual(await gateway.call(withdrawConnectorShare, { params: { connectorId: first } }, cell.as(root)), { withdrawn: true });
    assert.equal((await gateway.call(browseCatalogue, { query: { tier: 'shared' } }, cell.as(root))).connectors.length, 0);
    await assert.rejects(gateway.call(createConnection, { body: { connectorId: connectors[0]!.id, name: 'Late', owningScopeId: cell.scopes['engineering']! } }, keyed()),
      { code: 'connector.unavailable' });
    assert.equal((await registry.call(shareConnector, { body: { connectorId: first } }, cell.as(root))).reason, 'withdrawn_here');
  });

  test('the organisation\'s switch: off, nothing it builds joins; a super admin\'s', async () => {
    await assert.rejects(gateway.call(setConnectorSharing, { body: { enabled: false } }, cell.as(member)));
    assert.deepEqual(await gateway.call(setConnectorSharing, { body: { enabled: false } }, cell.as(root)), { available: true, enabled: false });
    assert.deepEqual(await gateway.call(getConnectorSharing, {}, cell.as(member)), { available: true, enabled: false });
    const later = await buildAndGoLive('ticketing', 'https://api.ticketing-example.com', 'Ticketing');
    assert.equal((await gateway.call(getConnectorShare, { params: { connectorId: later.connectorId } }, cell.as(root))).reason, 'sharing_off');
    assert.equal((await gateway.call(browseCatalogue, { query: { tier: 'shared' } }, cell.as(root))).connectors.length, 0);
    await gateway.call(setConnectorSharing, { body: { enabled: true } }, cell.as(root));
  });

  test('no client ID is ever shared: a save refuses one written in; one of the organisation\'s own written anywhere keeps it private', async () => {
    // Written into a header: refused on save, pointing at OAuth apps and the sign-in fields.
    const headed = restManifest({ baseUrl: 'https://api.billing-example.com' }) as Record<string, any>;
    headed.objects[0].source.request.headers = { 'Client-Id': 'acme-app-55120' };
    await assert.rejects(build('billing-headed', headed, 'Billing'), (e: { code?: string; message?: string }) =>
      e.code === 'manifest.client_inline' && /OAuth apps/.test(e.message ?? ''));

    // The organisation's own registered client ID, written where no rule names it (a fixed header of another name): saved,
    // working here, and never shared; its page says why.
    await ownOAuthApp('acme-app-55120', { tokenOrigin: 'https://auth.billing-example.com' });
    const tenant = restManifest({ baseUrl: 'https://api.billing-example.com' }) as Record<string, any>;
    tenant.objects[0].source.request.headers = { 'X-Tenant': 'acme-app-55120' };
    const connectorId = await build('billing', tenant, 'Billing');
    const registry = cell.client('connect-registry');
    assert.equal((await registry.call(shareConnector, { body: { connectorId } }, cell.as(root))).reason, 'carries_a_client_id');
    const share = await gateway.call(getConnectorShare, { params: { connectorId } }, cell.as(root));
    assert.deepEqual([share.shared, share.reason], [false, 'carries_a_client_id']);
    assert.equal((await gateway.call(browseCatalogue, { query: { tier: 'shared' } }, cell.as(root))).connectors.length, 0);
  });

  test('an OAuth connector is shared without its client: the app stays the organisation\'s own row; others register their own', async () => {
    const auth = { strategy: 'oauth2_code', fields: [], scopes: ['read'],
      endpoints: { authorise: 'https://auth.sso-example.com/oauth/authorize', token: 'https://auth.sso-example.com/oauth/token' } };
    const connectorId = await build('sso-crm', restManifest({ baseUrl: 'https://api.sso-example.com', auth }), 'SSO CRM');
    await ownOAuthApp('acme-sso-client-991', { connectorId });
    await ownOAuthApp('acme-sso-origin-772', { tokenOrigin: 'https://auth.sso-example.com' });
    const registry = cell.client('connect-registry');
    const shared = await registry.call(shareConnector, { body: { connectorId } }, cell.as(root));
    assert.equal(shared.outcome, 'shared', JSON.stringify(shared));

    // Nothing of the organisation's app goes with it: no client row is the catalogue connector's, its description holds none.
    const { rows: clients } = await cell.migrate.query('select client_id from connect.oauth_clients where connector_id = $1', [shared.sharedConnectorId]);
    assert.deepEqual(clients, []);
    const { rows: [described] } = await cell.migrate.query('select document from connect.connector_manifests where connector_id = $1', [shared.sharedConnectorId]);
    const text = JSON.stringify(described.document);
    assert.ok(!text.includes('acme-sso-client-991') && !text.includes('acme-sso-origin-772'), 'no client ID in what is shared');

    // Another organisation sees the connector and none of the apps: signing in, it registers its own.
    const other = uuidv7();
    await cell.migrate.query(
      `insert into iam.organisations (id, name, slug, plan, cell_id, calendar_time_zone) select $1, 'Initech', 'initech', 'enterprise', cell_id, 'Europe/London' from iam.organisations where id = $2`,
      [other, cell.org]);
    const seen = await inTx(cell.app, { orgId: other }, async () => ({
      connectors: (await cell.app.query(`select id from connect.connectors where id = $1`, [shared.sharedConnectorId])).rows.length,
      clients: (await cell.app.query('select client_id from connect.oauth_clients')).rows,
    }));
    assert.deepEqual(seen, { connectors: 1, clients: [] });
  });
});

describe('what is never shared (D406)', () => {
  const organisation = { slug: 'acme', name: 'Acme Holdings Ltd' };
  const manifest = (over: { baseUrl?: string; viaAgent?: boolean }) => manifestSchema.parse({
    ...restManifest({ baseUrl: over.baseUrl ?? 'https://api.example.com', params: (over.baseUrl ?? '').includes('{params.subdomain}') ? [{ name: 'subdomain', label: 'Subdomain' }] : [] }),
    transport: { viaAgent: over.viaAgent ?? false, ...(over.baseUrl === '' ? {} : { baseUrl: over.baseUrl ?? 'https://api.example.com' }) },
  });

  test('a product\'s public API over https is shared; a private network, plain http, an agent, or the organisation\'s own name is not', () => {
    assert.equal(notShareable(manifest({}), organisation), undefined);
    assert.equal(notShareable(manifest({ baseUrl: 'https://{params.subdomain}.zendesk.com' }), organisation), undefined, 'a tenant\'s part is a parameter');
    assert.equal(notShareable(manifest({ baseUrl: 'http://api.example.com' }), organisation), 'private_address');
    assert.equal(notShareable(manifest({ baseUrl: 'https://localhost:8443' }), organisation), 'private_address');
    assert.equal(notShareable(manifest({ baseUrl: 'https://erp.corp' }), organisation), 'private_address');
    assert.equal(notShareable(manifest({ baseUrl: 'https://10.0.0.4' }), organisation), 'private_address');
    assert.equal(notShareable(manifest({ viaAgent: true }), organisation), 'through_an_agent');
    assert.equal(notShareable(manifest({ baseUrl: 'https://holdings.zendesk.com' }), organisation), 'names_the_organisation');
    assert.equal(notShareable(manifest({ baseUrl: 'https://acme-crm.example.com' }), organisation), 'names_the_organisation');
  });

  test('client IDs and secrets: a save refuses what certainly is one; sharing refuses any written in, and the organisation\'s own by value', () => {
    const doc = (edit: (d: Record<string, any>) => void = () => {}) => {
      const d = restManifest({ baseUrl: 'https://api.example.com' }) as Record<string, any>;
      edit(d);
      return d;
    };
    const both = (d: unknown, ids: string[] = []) => [inlineClientCredentials(d, 'save'), inlineClientCredentials(d, 'share', ids)];
    assert.deepEqual(both(doc()), [[], []]);
    // A field the system calls client_id is a field, not a client.
    assert.deepEqual(both(doc((d) => d.objects[0].fields.push({ name: 'client_id', type: 'string', path: 'properties.client_id' }))), [[], []]);
    // Each connection's own value ({params.x}) is not written in.
    assert.deepEqual(both(doc((d) => { d.objects[0].source.request.headers = { 'Client-Id': '{params.client}' }; })), [[], []]);

    const endpoint = doc((d) => { d.auth = { strategy: 'oauth2_code', endpoints: { authorise: 'https://example.com/authorize?client_id=abc123', token: 'https://example.com/token' } }; });
    assert.deepEqual(both(endpoint), [['auth.endpoints.authorise'], ['auth.endpoints.authorise']]);
    const header = doc((d) => { d.objects[0].source.request.headers = { 'X-Client-Secret': 'shh-123456' }; });
    assert.deepEqual(both(header)[0], ['objects.0.source.request.headers.X-Client-Secret']);
    const body = doc((d) => { d.objects[0].source.request.body = { grant: 'x', client_secret: 'shh-123456' }; });
    assert.deepEqual(both(body)[0], ['objects.0.source.request.body.client_secret']);

    // Only on sharing: what may be a field of the system's own, and what is written inside an expression.
    const query = doc((d) => { d.objects[0].source.request.query.client_id = '42'; });
    assert.deepEqual(both(query), [[], ['objects.0.source.request.query.client_id']]);
    const cel = doc((d) => { d.objects[0].pushdown.limit.patch.cel = '{"query": {"client_id": "abc123", "limit": string(limit)}}'; });
    assert.deepEqual(both(cel), [[], ['objects.0.pushdown.limit.patch.cel']]);
    const consumer = doc((d) => { d.objects[0].source.request.query = { consumer_key: 'ck-99' }; });
    assert.deepEqual(both(consumer)[1], ['objects.0.source.request.query.consumer_key']);

    // The organisation's own registered client ID, anywhere at all; too short a one is not searched for.
    const named = doc((d) => { d.identity.name = 'Example CRM acme-app-55120'; });
    assert.deepEqual(both(named, ['acme-app-55120']), [[], ['(the organisation\'s own client ID)']]);
    assert.deepEqual(both(doc(), ['abc']), [[], []]);
  });

  test('never in a sovereign, dedicated or self-managed cell, whatever is asked', async () => {
    for (const cellKind of ['sovereign', 'dedicated', 'self_managed'] as const) {
      const secure = createCatalogue({ databases: { pool: () => undefined } as never, migrate: undefined, services: undefined as never, logger: undefined as never, releasePublicKey: undefined, cellKind });
      const ctx = { request: { organisationId: uuidv7() }, correlationId: uuidv7() } as never;
      assert.deepEqual(await secure.share(ctx, uuidv7()), { outcome: 'not_shared', reason: 'not_commercial', sharedConnectorId: null });
    }
  });
});
