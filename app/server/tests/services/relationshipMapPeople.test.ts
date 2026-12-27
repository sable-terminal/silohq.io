// C.H.A.O.S stage 2 (ENG-638): links tested in the background, and people deciding.
//
// The same three synthetic systems as tests/services/relationshipMap.test.ts, with the background on: deriving them
// queues a job, as the person who connected them, that tests the links found before anyone asks (CH-23). Then people:
// anyone who sees the ontology reads the map and may dispute a found link, which is then tested again before its next
// use (CH-111); only a person with ontology.confirm confirms or rejects one, and their decision is the evidence (CH-13).
// Then following the map (CH-40): the cell each batch was made in is held by five short codes in a field not named for
// them, a link D408 leaves for a person; it is on the map, not in the ontology, and a plan that carries it follows it once
// it holds. A plan naming a link Silo never found is refused.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { decideRelationship, disputeRelationship, getRelationship, listRelationships, standRoutes, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { routeEndsOf } from '../../src/services/planner/routeEnds.service.ts';
import { isAppError } from '../../src/utils/errors.util.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const PARTS = Array.from({ length: 60 }, (_, i) => ({ part_number: `PN-${String(i + 1).padStart(4, '0')}`, name: `Bracket ${i + 1}` }));
const CELLS = Array.from({ length: 5 }, (_, i) => ({ cell_code: `CELL-0${i + 1}`, name: `Cell ${i + 1}` }));
const BATCHES = Array.from({ length: 80 }, (_, i) => ({ batch_id: `B-${1001 + i}`, part_ref: PARTS[i % 60]!.part_number, made_at: CELLS[i % 5]!.cell_code, quantity: String(10 + (i % 7)) }));
const INSPECTIONS = Array.from({ length: 50 }, (_, i) => ({ inspection_id: `INS-${i + 1}`, batch_ref: BATCHES[i]!.batch_id, result: ['pass', 'hold'][i % 2]! }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let viewer: Signed;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } });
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

const found = async (): Promise<PatternView[]> =>
  (await gateway.call(listRelationships, { query: { limit: 200 } }, cell.as(root))).patterns.filter((p) => p.origin === 'value_overlap');
const holding = async (object: string, holderField?: string) => (await found()).find((p) => p.holder.object === object && (holderField === undefined || p.holder.field === holderField))!;

let manifest: OntologyManifest;
const endsOf = (holder: string) => {
  const link = manifest.linkTypes.find((l) => l.routes.some((r) => r.sourceObject === holder && r.origin === 'inferred'))!;
  return routeEndsOf(manifest, link, link.routes[0]!)!;
};

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/plm/parts': PARTS, '/plm/cells': CELLS, '/mes/batches': BATCHES, '/qms/inspections': INSPECTIONS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService(), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  viewer = await cell.member('viewer@acme.example', 'Member');
  for (const [slug, objects] of [
    ['plm', [{ name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('name')] },
      { name: 'cells', identifier: ['cell_code'], source: rest('/cells'), fields: [field('cell_code'), field('name')] }]],
    ['mes', [{ name: 'batches', identifier: ['batch_id'], source: rest('/batches'), fields: [field('batch_id'), field('part_ref'), field('made_at'), field('quantity')] }]],
    ['qms', [{ name: 'inspections', identifier: ['inspection_id'], source: rest('/inspections'), fields: [field('inspection_id'), field('batch_ref'), field('result')] }]],
  ] as const) {
    const id = await connect(slug, [...objects]);
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: id } }, keyed(root))).outcome, 'applied', slug);
    // Stage 9 (ENG-645): the viewer may read every system, so may know of the links between them.
    await gateway.call(grantConnection, { body: { connectionId: id, grantee: { kind: 'membership', id: viewer.membershipId }, access: 'read' } }, keyed(root));
  }
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('links tested in the background (CH-23)', () => {
  test('the links discovery found are proven before anyone asks', async () => {
    let patterns: PatternView[] = [];
    for (let i = 0; i < 60; i++) {
      patterns = await found();
      if (patterns.length === 3 && patterns.every((p) => p.state === 'validated')) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.deepEqual(patterns.map((p) => [`${p.holder.object}.${p.holder.field}`, p.state, p.routeId === null]).sort(),
      [['batches.made_at', 'validated', true], ['batches.part_ref', 'validated', false], ['inspections.batch_ref', 'validated', false]],
      'the five cell codes were left out of the ontology for a person, and are proven on the map all the same');
    const read = await gateway.call(getRelationship, { params: { patternId: patterns.find((p) => p.holder.field === 'part_ref')!.id } }, cell.as(viewer));
    // ENG-796: a link named for what it refers to has its records read too, when the background pass reaches it.
    assert.deepEqual(read.evidence.filter((e) => e.kind !== 'behaviour').map((e) => [e.kind, e.outcome, e.by]), [['validation', 'pass', 'silo'], ['discovery', 'supports', 'silo']]);
    assert.ok(read.evidence.filter((e) => e.kind === 'behaviour').every((e) => e.outcome === 'insufficient' || e.outcome === 'supports'));
    assert.match(read.evidence.find((e) => e.kind === 'validation')!.statement, /every value was read/);
    assert.deepEqual(read.history.map((h) => h.toState).reverse(), ['discovered', 'inferred', 'validated']);
  });
});

describe('people decide (CH-13, CH-111)', () => {
  test('anyone who sees the ontology may dispute a found link: it is stale until tested again, then used', async () => {
    const batches = await holding('batches', 'part_ref');
    const out = await gateway.call(disputeRelationship, { params: { patternId: batches.id }, body: { reason: 'our batch sheets name the drawing, not the part' } }, cell.as(viewer));
    assert.equal(out.pattern.stale, true);
    assert.match(out.pattern.staleCause!, /disputed by a person: our batch sheets name the drawing/);
    const ends = endsOf('batches');
    const stood = await cell.client('executor').call(standRoutes, { body: { routes: [ends], validate: false } }, cell.as(root));
    assert.equal(stood.routes[0]!.usable, false, 'not used while disputed');
    const tested = await cell.client('executor').call(standRoutes, { body: { routes: [ends], validate: true } }, cell.as(root));
    assert.equal(tested.routes[0]!.usable, true, 'tested again, it holds');
    assert.equal((await holding('batches', 'part_ref')).stale, false);
  });

  test('confirming or rejecting is ontology.confirm\'s; the decision is the evidence and decides the link\'s use', async () => {
    const inspections = await holding('inspections');
    await assert.rejects(gateway.call(decideRelationship, { params: { patternId: inspections.id }, body: { decision: 'reject' } }, cell.as(viewer)),
      (e: unknown) => isAppError(e) && e.category === 'forbidden');
    const rejected = await gateway.call(decideRelationship, { params: { patternId: inspections.id }, body: { decision: 'reject', reason: 'the job numbers were re-keyed' } }, cell.as(root));
    assert.equal(rejected.pattern.state, 'rejected');
    const ends = endsOf('inspections');
    const refused = (await cell.client('executor').call(standRoutes, { body: { routes: [ends], validate: true } }, cell.as(root))).routes[0]!;
    assert.equal(refused.usable, false);
    assert.equal(refused.refusal?.outcome, 'rejected');
    assert.match(refused.refusal!.statement, /Rejected by a person: the job numbers were re-keyed/);
    const confirmed = await gateway.call(decideRelationship, { params: { patternId: inspections.id }, body: { decision: 'confirm' } }, cell.as(root));
    assert.equal(confirmed.pattern.state, 'confirmed');
    assert.equal((await cell.client('executor').call(standRoutes, { body: { routes: [ends], validate: false } }, cell.as(root))).routes[0]!.usable, true);
    const read = await gateway.call(getRelationship, { params: { patternId: inspections.id } }, cell.as(root));
    assert.deepEqual(read.evidence.slice(0, 2).map((e) => [e.kind, e.outcome, e.by]), [['person', 'confirmed', 'person'], ['person', 'rejected', 'person']]);
  });
});

describe('following the map (CH-40)', () => {
  const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
  const prop = (object: string, name: string) => typeOf(object).properties.find((p) => p.apiName === name)!.identityId;
  const plan = (found: { id: string; route: Record<string, string> }) => ({
    schemaVersion: '1' as const, ontologyVersionId: manifest.version.id,
    nodes: [{ objectTypeId: typeOf('cells').id, filters: [] }, { objectTypeId: typeOf('batches').id, filters: [] }],
    hops: [{ from: 0, to: 1, linkTypeId: found.id, routeId: found.id }],
    select: [{ node: 0, property: prop('cells', 'cell_code') }, { node: 1, property: prop('batches', 'batch_id') }], sort: [],
    found: [{ id: found.id, fromTypeId: typeOf('cells').id, toTypeId: typeOf('batches').id, cardinality: 'one_to_many' as const, route: found.route as never }],
  });

  test('a link found on the map, not in the ontology, is followed once it holds and means what it is followed for, and the answer says how it is known', async () => {
    const cellsLink = await holding('batches', 'made_at');
    assert.equal(manifest.linkTypes.some((l) => l.routes.some((r) => r.foreignKeyField === 'made_at')), false, 'not in the ontology');
    const route = {
      connectionId: cellsLink.holder.connectionId, sourceObject: 'batches', foreignKeyField: 'made_at',
      referencedConnectionId: cellsLink.target.connectionId, referencedObject: 'cells', referencedField: 'cell_code',
    };
    // Stage 6 (ENG-642): its values hold, but made_at is named for where a batch was made, not for a cell: nothing says
    // one is the other until a person does.
    const held = await cell.client('compile').call(runPlan, { body: { plan: plan({ id: cellsLink.id, route }), parameters: {}, trigger: 'structured', useCache: false } }, cell.as(root));
    assert.equal(held.outcome, 'refusal', JSON.stringify(held).slice(0, 400));
    if (held.outcome !== 'refusal') return;
    assert.match(held.refusal.reason, /what it means is not established: .*batches\.made_at is named "made at", not for a cell/);
    await gateway.call(decideRelationship, { params: { patternId: cellsLink.id }, body: { decision: 'confirm', meaning: 'the cell the batch was made in' } }, cell.as(root));
    const out = await cell.client('compile').call(runPlan, { body: { plan: plan({ id: cellsLink.id, route }), parameters: {}, trigger: 'structured', useCache: false } }, cell.as(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const cells = out.result.page.objects;
    assert.equal(cells.length, 5);
    assert.ok(cells.every((c) => Object.values(c.links ?? {}).flat().length === 16), 'sixteen batches made in each cell');
    const hop = out.result.lineage.find((l) => l.node === 1)!.route[0]!;
    assert.equal(hop.confirmed, true, 'the answer names the person\'s word it stood on');
    assert.deepEqual(hop.meaning, { role: 'the cell the batch was made in', authority: 'person', words: 'the cell the batch was made in' });
  });

  test('a plan naming a link Silo never found is refused: a plan cannot invent a join', async () => {
    const invented = uuidv7();
    const cellsLink = await holding('batches', 'made_at');
    const route = {
      connectionId: cellsLink.holder.connectionId, sourceObject: 'batches', foreignKeyField: 'quantity',
      referencedConnectionId: cellsLink.target.connectionId, referencedObject: 'cells', referencedField: 'cell_code',
    };
    const out = await cell.client('compile').call(runPlan, { body: { plan: plan({ id: invented, route }), parameters: {}, trigger: 'structured', useCache: false } }, cell.as(root));
    assert.equal(out.outcome, 'refusal');
    if (out.outcome !== 'refusal') return;
    assert.equal(out.refusal.code, 'query.link_unchecked');
    assert.match(out.refusal.reason, /it is not a link Silo found/);
  });
});

