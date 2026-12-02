// D406, the connector network effect: in a commercial cell only, a connector an organisation builds joins the cell's
// catalogue once a connection of it is live (kind shared), naming no author; one per system; never an address naming
// the organisation or a private network, never through an agent, never a database or file share's description; the
// organisation's switch (a super admin's) stops it; a share withdrawn is not offered again. Real processes: connect-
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

  test('never in a sovereign, dedicated or self-managed cell, whatever is asked', async () => {
    for (const cellKind of ['sovereign', 'dedicated', 'self_managed'] as const) {
      const secure = createCatalogue({ databases: { pool: () => undefined } as never, migrate: undefined, services: undefined as never, logger: undefined as never, releasePublicKey: undefined, cellKind });
      const ctx = { request: { organisationId: uuidv7() }, correlationId: uuidv7() } as never;
      assert.deepEqual(await secure.share(ctx, uuidv7()), { outcome: 'not_shared', reason: 'not_commercial', sharedConnectorId: null });
    }
  });
});
