// A system that declares a unique key gets its types automatically (D407). The benchmark's clean ERP declares each
// delivery's lot number unique; derivation proposed it as a match key on a type read from one system, which may have
// none, so the automatic route was refused for the whole system and it got no types at all. The unique key is now the
// evidence for a match key candidate, and the type is made.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const DELIVERIES = Array.from({ length: 30 }, (_, i) => ({ id: `GRN-${9001 + i}`, lot_number: `TB-26${String(i).padStart(2, '0')}-17`, quantity: 100 + i }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let erp = '';
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    if (req.url?.startsWith('/deliveries')) { res.end(JSON.stringify(DELIVERIES)); return; }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(ontologyService, 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  const connector = await gateway.call(createConnector, { body: { slug: 'erp', name: 'erp', provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'ERP', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [{
      name: 'deliveries', identifier: ['id'], uniqueKeys: [['lot_number']],
      source: { kind: 'rest', request: { method: 'GET', path: '/deliveries', query: {} }, records: { jsonata: '$' } },
      fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'lot_number', type: 'string', nullable: false }, { name: 'quantity', type: 'integer' }],
    }],
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'erp', owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  erp = connection.id;
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('a declared unique key (D407)', () => {
  test('the type is made automatically, the unique key kept as evidence, not as a match key', async () => {
    const out = await gateway.call(deriveAndApply, { body: { connectionId: erp } }, keyed(root));
    assert.equal(out.outcome, 'applied');
    if (out.outcome !== 'applied') return;
    const decision = out.proposal.decisions.find((d) => d.kind === 'object_type')!;
    assert.ok(decision.evidence.some((e) => /lot_number is declared unique: a match key candidate/.test(e.detail)));
    const ontology = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const type = ontology.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === erp && c.sourceObject === 'deliveries'))!;
    assert.equal(type.resolutionClass, 'single_source');
    assert.deepEqual(type.matchKeys, []);
  });
});
