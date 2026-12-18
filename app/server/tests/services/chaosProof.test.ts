// C.H.A.O.S stage 8 (ENG-644; v1.2 items 4, 7 and 9): findings and proof, on synthetic systems.
//
// - Proof that can be re-run: an answer crossing a found link names the validation it stood on; the evidence comes back
//   as an auditor reads it (test, version, scope, counts), a replay is said to be unavailable, and the link tested again
//   now says what changed since.
// - References to nothing: orders naming suppliers no supplier record has, raised as findings by a federated detector,
//   only on links proven against the data; a link not proven is not examined, and the run says so.
// - Before anyone asks: a link something depends on is tested ahead of the rest.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { proveRelationships, retestRelationships } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import { runDetectors } from '../../src/contracts/recognition/detector.contract.ts';
import { listFindings } from '../../src/contracts/recognition/finding.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as recognitionService } from '../../src/routes/recognition/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { testPriority } from '../../src/services/ontology/relationshipMap.service.ts';
import { differencesOf } from '../../src/services/ontology/relationshipProof.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const SUPPLIERS = Array.from({ length: 200 }, (_, i) => ({ supplier_code: `SUP-${pad(i + 1, 3)}`, name: `Supplier ${i + 1}` }));
// 600 orders; three name suppliers no supplier record has (SUP-901 to SUP-903): references to nothing.
let ORDERS = Array.from({ length: 600 }, (_, i) => ({ order_no: `PO-${pad(i + 1, 5)}`, supplier_code: i < 3 ? `SUP-${901 + i}` : SUPPLIERS[i % 200]!.supplier_code, buyer: SUPPLIERS[(i * 3) % 200]!.supplier_code }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let manifest: OntologyManifest;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });

async function connect(slug: string, objects: unknown[]): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return connection.id;
}

const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
const prop = (object: string, name: string) => typeOf(object).properties.find((p) => p.apiName === name)!.identityId;
const linkBy = (holderField: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField))!;

/** Orders and their suppliers, by one link. */
function ordersWithSuppliers(holderField: string) {
  const link = linkBy(holderField);
  return cell.client('compile').call(runPlan, {
    body: {
      plan: {
        schemaVersion: '1', ontologyVersionId: manifest.version.id,
        nodes: [{ objectTypeId: typeOf('orders').id, filters: [{ property: prop('orders', 'order_no'), op: 'in', value: { param: 'p0' } }] }, { objectTypeId: typeOf('suppliers').id, filters: [] }],
        hops: [{ from: 0, to: 1, linkTypeId: link.id, routeId: link.routes[0]!.id }],
        select: [{ node: 0, property: prop('orders', 'order_no') }, { node: 1, property: prop('suppliers', 'name') }], sort: [],
      },
      parameters: { p0: ['PO-00010', 'PO-00011'] }, trigger: 'structured', useCache: false,
    },
  }, cell.as(root));
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/buy/suppliers': SUPPLIERS, '/buy/orders': ORDERS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  await cell.start(recognitionService, 'recognition', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  const buy = await connect('buy', [
    { name: 'suppliers', identifier: ['supplier_code'], source: rest('/suppliers'), fields: [field('supplier_code'), field('name')] },
    { name: 'orders', identifier: ['order_no'], source: rest('/orders'), fields: [field('order_no'), field('supplier_code'), field('buyer')] },
  ]);
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: buy } }, keyed(root))).outcome, 'applied');
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('proof that can be re-run (v1.2 item 9)', () => {
  test('an answer names the validation each found link stood on; the evidence reads as an auditor needs it; a replay is said to be unavailable', async () => {
    const out = await ordersWithSuppliers('supplier_code');
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 500));
    if (out.outcome !== 'answer') return;
    const validation = (out.result.lineage as { node: number; route: { validation?: { id: string } }[] }[]).find((l) => l.node === 1)!.route[0]!.validation!;
    const proof = await gateway.call(proveRelationships, { body: { evidenceIds: [validation.id] } }, cell.as(root));
    const item = proof.items[0]!;
    assert.deepEqual([item.kind, item.outcome, item.method, item.holder.field, item.target.field], ['validation', 'pass', 'containment_beta_v1', 'supplier_code', 'supplier_code']);
    assert.deepEqual([item.tested, item.matched, item.complete], [203, 200, true], 'every value read: 200 suppliers\' codes and 3 that name none');
    assert.equal(item.scope['holder_connector_version'], '1.0.0');
    assert.ok(item.tests.some((t) => t.test === 'match_rate'));
    assert.equal(proof.replay.available, false);

    // The suppliers' system renumbers half its suppliers: tested again now, the link no longer holds, and it says so.
    ORDERS = ORDERS.map((o, i) => (i % 2 === 0 ? { ...o, supplier_code: o.supplier_code.replace('SUP-', 'S-') } : o));
    const again = await gateway.call(retestRelationships, { body: { evidenceIds: [validation.id] } }, cell.as(root));
    const link = again.links[0]!;
    assert.equal(link.then.outcome, 'pass');
    assert.equal(link.now?.outcome, 'fail');
    assert.match(link.differences[0] ?? '', /^then pass \(200 of 203 values found, every value read\); now fail/);
    ORDERS = ORDERS.map((o) => ({ ...o, supplier_code: o.supplier_code.replace('S-', 'SUP-') }));
  });

  test('what changed is said in words, and nothing where the same was found', () => {
    const base = { evidenceId: uuidv7(), patternId: uuidv7(), holder: { connectionId: uuidv7(), object: 'a', field: 'x' }, target: { connectionId: uuidv7(), object: 'b', field: 'y' },
      kind: 'validation' as const, method: 'containment_beta_v1', tests: [], tested: 100, matched: 98, complete: true, statement: 's', createdAt: new Date().toISOString() };
    const then = { ...base, outcome: 'pass' as const, scope: { holder_connector_version: '1.0.0', target_connector_version: '1.0.0', method: 'population' } };
    assert.deepEqual(differencesOf(then, { ...then }), []);
    assert.deepEqual(differencesOf(then, { ...then, scope: { ...then.scope, target_connector_version: '1.1.0' } }), ['the referenced system\'s connector changed from version 1.0.0 to 1.1.0']);
    assert.deepEqual(differencesOf(then, null), ['it could not be tested now: its objects are no longer read into the model']);
  });
});

describe('references to nothing (v1.2 item 4)', () => {
  test('orders naming suppliers no supplier record has are findings, on the proven link only; an unproven link is not examined', async () => {
    // The supplier link proven (it holds: 200 of 203 values), so the detector examines it; the buyer link is named for a role
    // and waits for a person's word (stage 6), so it is not.
    await gateway.call(runDetectors, { body: { objectTypeId: typeOf('orders').id, detectors: ['dangling_reference'] } }, cell.as(root));
    const runs = await gateway.call(runDetectors, { body: { objectTypeId: typeOf('orders').id, detectors: ['dangling_reference'] } }, cell.as(root));
    const run = runs.runs[0]!;
    assert.equal(run.state, 'ran', JSON.stringify(run));
    const findings = (await gateway.call(listFindings, { query: { objectTypeId: typeOf('orders').id, detector: 'dangling_reference' } }, cell.as(root))).findings;
    assert.equal(findings.length, 3, 'the three orders naming suppliers that do not exist');
    assert.ok(findings.every((f) => f.properties.includes('supplier_code')));
    assert.deepEqual(run.stateDetail, { examined: 1, unproven: 1, skipped: 0 }, 'the buyer link is not proven as fact, so nothing is raised on it');
  });
});

describe('before anyone asks (v1.2 item 7)', () => {
  test('a link something depends on is tested ahead of the rest; a stale one first of all', () => {
    const p = { stale: false, confidence: 0.5, tested: 0 };
    assert.ok(testPriority(p, false, true) > testPriority(p, true, false), 'needed before merely similar');
    assert.ok(testPriority({ ...p, stale: true }, false, false) > testPriority(p, true, true), 'a stale link before even a needed one');
  });
});
