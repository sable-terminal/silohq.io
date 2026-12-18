// C.H.A.O.S stage 9 (ENG-645; CH-15 to 17, CH-90 to 95): wherever the data lives, on synthetic systems.
//
// - Who sees the map: a link only for one who may read both systems and every field it names; what its evidence found
//   only for one who may see what it read. Others are counted, never named; asking by id is no such link.
// - Markings on evidence: kept as they were when it was read, gathered onto the pattern.
// - What Silo may read changes: the proof is out of scope and the link is tested again.
// - Copies: a copy stands on a proof only when it is of a time from which the link has stood unbroken; copies counted
//   once by the scorer.
// - Written joins are resolved only against what the person may read; chains only for one who sees every type in them.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import {
  disputeRelationship, getRelationship, listRelationshipChains, listRelationships, proveRelationships, recordRelationshipChains, recordWrittenJoins,
  standRoutes, type RouteEnds, type RouteStanding,
} from '../../src/contracts/ontology/relationshipMap.contract.ts';
import { applyMarking, createFieldPolicy, createMarking, grantClearance, grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { fieldFingerprintRepo } from '../../src/repos/ontology/index.repo.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { Run } from '../../src/services/executor/execute.service.ts';
import { labelsOnce } from '../../src/services/ontology/linkScorer.service.ts';
import { fieldsNamed, readAsOf } from '../../src/services/ontology/relationshipAccess.service.ts';
import { routeEndsOf } from '../../src/services/planner/routeEnds.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const SUPPLIERS = Array.from({ length: 200 }, (_, i) => ({ supplier_code: `SUP-${pad(i + 1, 3)}`, name: `Supplier ${i + 1}` }));
const ORDERS = Array.from({ length: 600 }, (_, i) => ({ order_no: `PO-${pad(i + 1, 5)}`, supplier_code: SUPPLIERS[i % 200]!.supplier_code, buyer: SUPPLIERS[(i * 3) % 200]!.supplier_code }));
const STAFF = Array.from({ length: 120 }, (_, i) => ({ staff_id: `EMP-${pad(i + 1, 4)}`, name: `Person ${i + 1}` }));
const EXPENSES = Array.from({ length: 400 }, (_, i) => ({ claim_no: `EXP-${pad(i + 1, 5)}`, staff_id: STAFF[(i * 7) % 120]!.staff_id }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let member: Signed;
let second: Signed;
let manifest: OntologyManifest;
const systems: Record<string, string> = {};
let hrMarking: string;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });
const sql = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
  inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(text, values)).rows as T[]);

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

const patterns = async (who: Signed) => gateway.call(listRelationships, { query: { limit: 500 } }, cell.as(who));
const patternOn = async (who: Signed, holderField: string) => (await patterns(who)).patterns.find((p) => p.holder.field === holderField);
const linkBy = (holderField: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField))!;
const endsOf = (holderField: string): RouteEnds => {
  const link = linkBy(holderField);
  return routeEndsOf(manifest, link, link.routes.find((r) => r.foreignKeyField === holderField)!)!;
};
const stand = async (holderField: string, validate: boolean): Promise<RouteStanding> =>
  (await cell.client('executor').call(standRoutes, { body: { routes: [endsOf(holderField)], validate } }, cell.as(root))).routes[0]!;

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/buy/suppliers': SUPPLIERS, '/buy/orders': ORDERS, '/hr/staff': STAFF, '/hr/expenses': EXPENSES } as Record<string, unknown>)[req.url!.split('?')[0]!];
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
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  member = await cell.member('member@acme.example', 'Member');
  second = await cell.member('second@acme.example', 'Super admin');
  systems['buy'] = await connect('buy', [
    { name: 'suppliers', identifier: ['supplier_code'], source: rest('/suppliers'), fields: [field('supplier_code'), field('name')] },
    { name: 'orders', identifier: ['order_no'], source: rest('/orders'), fields: [field('order_no'), field('supplier_code'), field('buyer')] },
  ]);
  systems['hr'] = await connect('hr', [
    { name: 'staff', identifier: ['staff_id'], source: rest('/staff'), fields: [field('staff_id'), field('name')] },
    { name: 'expenses', identifier: ['claim_no'], source: rest('/expenses'), fields: [field('claim_no'), field('staff_id')] },
  ]);
  // The HR system is marked before Silo reads it: everything found there is found under the marking.
  hrMarking = (await gateway.call(createMarking, { body: { name: 'HR confidential', kind: 'compartment' } }, cell.as(root))).id;
  await gateway.call(grantClearance, { body: { markingId: hrMarking, holder: { kind: 'membership', id: root.membershipId } } }, cell.as(root));
  await gateway.call(applyMarking, { body: { markingId: hrMarking, resource: { type: 'connection', id: systems['hr']! } } }, cell.as(root));
  for (const slug of ['buy', 'hr']) assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: systems[slug]! } }, keyed(root))).outcome, 'applied');
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
  // The member may read the buying system only.
  await gateway.call(grantConnection, { body: { connectionId: systems['buy']!, grantee: { kind: 'membership', id: member.membershipId }, access: 'read' } }, keyed(root));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('who sees the map (CH-90 to 95)', () => {
  test('a link is shown only to one who may read both systems; the rest are counted, never named, and asking by id is no such link', async () => {
    const all = await patterns(root);
    const hrLinks = all.patterns.filter((p) => p.holder.connectionId === systems['hr']);
    assert.ok(hrLinks.length > 0, 'the cleared owner sees the HR system\'s links');
    const seen = await patterns(member);
    assert.ok(seen.patterns.every((p) => p.holder.connectionId !== systems['hr'] && p.target.connectionId !== systems['hr']), 'none of the HR system\'s links');
    assert.ok(seen.patterns.some((p) => p.holder.connectionId === systems['buy']), 'the buying system\'s links');
    assert.equal(seen.withheld, all.patterns.length - seen.patterns.length, 'the rest are counted');
    assert.ok(seen.withheld >= hrLinks.length);
    assert.doesNotMatch(JSON.stringify(seen), /staff_id|expenses/, 'nothing of the HR system is named');
    await assert.rejects(gateway.call(getRelationship, { params: { patternId: hrLinks[0]!.id } }, cell.as(member)), { code: 'ontology.relationship_not_found' });
    const evidence = (await gateway.call(getRelationship, { params: { patternId: hrLinks[0]!.id } }, cell.as(root))).evidence[0]!;
    await assert.rejects(gateway.call(proveRelationships, { body: { evidenceIds: [evidence.id] } }, cell.as(member)), { code: 'ontology.relationship_evidence_not_found' });
    await assert.rejects(gateway.call(disputeRelationship, { params: { patternId: hrLinks[0]!.id }, body: { reason: 'probing' } }, cell.as(member)), { code: 'ontology.relationship_not_found' });
  });

  test('what its evidence found is shown only where every field it names is shown plainly: a masked field leaves the link, not its confidence', async () => {
    await gateway.call(createFieldPolicy, {
      body: { target: { connectionId: systems['buy']!, fieldPath: 'buyer' }, effect: 'mask', appliesTo: { roleId: cell.roles['Member']!, includeDescendants: false } },
    }, cell.as(root));
    const buyer = await patternOn(member, 'buyer');
    assert.ok(buyer !== undefined, 'the link is shown: the field is masked, not denied');
    assert.equal(buyer.evidenceWithheld, true);
    assert.equal(buyer.confidence, null);
    assert.equal(buyer.tested, null);
    assert.equal(buyer.statement, null);
    const read = await gateway.call(getRelationship, { params: { patternId: buyer.id } }, cell.as(member));
    assert.deepEqual(read.evidence, [], 'no evidence');
    assert.deepEqual(read.history, [], 'no history of its confidence');
    const plain = await patternOn(member, 'supplier_code');
    assert.equal(plain?.evidenceWithheld, false, 'a link of fields shown plainly shows what was found');
    assert.equal(typeof plain?.confidence, 'number');
    const owner = await patternOn(root, 'buyer');
    assert.equal(owner?.evidenceWithheld, false, 'the policy is the member\'s, not the owner\'s');
  });

  test('a denied field takes the link off the reader\'s map', async () => {
    await gateway.call(createFieldPolicy, {
      body: { target: { connectionId: systems['buy']!, fieldPath: 'buyer' }, effect: 'deny', appliesTo: { roleId: cell.roles['Member']!, includeDescendants: false } },
    }, cell.as(root));
    assert.equal(await patternOn(member, 'buyer'), undefined);
    assert.ok(await patternOn(member, 'supplier_code'));
  });
});

describe('markings on evidence and patterns', () => {
  test('evidence keeps the markings on what it read when it was made; the pattern gathers them', async () => {
    const hr = (await patterns(root)).patterns.find((p) => p.holder.connectionId === systems['hr'])!;
    const rows = await sql<{ marking_ids: string[] }>('select marking_ids from ontology.relationship_evidence where pattern_id = $1', [hr.id]);
    assert.ok(rows.length > 0 && rows.every((r) => r.marking_ids.includes(hrMarking)), JSON.stringify(rows));
    const [pattern] = await sql<{ marking_ids: string[] }>('select marking_ids from ontology.relationship_patterns where id = $1', [hr.id]);
    assert.ok(pattern!.marking_ids.includes(hrMarking));
    const buy = (await patterns(root)).patterns.find((p) => p.holder.connectionId === systems['buy'])!;
    const [plain] = await sql<{ marking_ids: string[] }>('select marking_ids from ontology.relationship_patterns where id = $1', [buy.id]);
    assert.deepEqual(plain!.marking_ids, [], 'nothing marked was read');
  });

  test('a marking taken off the system later still guards what was read under it: the link is shown, its evidence is not, until the reader holds the marking', async () => {
    await sql('delete from gov.resource_markings where connection_id = $1 and marking_id = $2', [systems['hr'], hrMarking]);
    await gateway.call(grantConnection, { body: { connectionId: systems['hr']!, grantee: { kind: 'membership', id: member.membershipId }, access: 'read' } }, keyed(root));
    const hr = (await patterns(member)).patterns.find((p) => p.holder.connectionId === systems['hr']);
    assert.ok(hr !== undefined, 'the system is no longer marked: the link is shown');
    assert.equal(hr.evidenceWithheld, true, 'its evidence was read under the marking');
    assert.equal(hr.confidence, null);
    await gateway.call(grantClearance, { body: { markingId: hrMarking, holder: { kind: 'membership', id: member.membershipId } } }, cell.as(root));
    const cleared = (await patterns(member)).patterns.find((p) => p.id === hr.id)!;
    assert.equal(cleared.evidenceWithheld, false);
    assert.equal(typeof cleared.confidence, 'number');
  });
});

describe('what Silo may read changes', () => {
  test('the proof is out of scope and the link tested again, and the proof says so', async () => {
    const proven = await stand('supplier_code', true);
    assert.equal(proven.usable, true, JSON.stringify(proven));
    await sql('update connect.connections set scopes_left_out = $2, scopes_left_out_set_by = $3, scopes_left_out_set_at = now() where id = $1',
      [systems['buy'], ['orders.export'], root.membershipId]);
    try {
      const out = await stand('supplier_code', false);
      assert.equal(out.usable, false);
      assert.equal(out.refusal?.outcome, 'unchecked');
      assert.match(out.refusal!.statement, /what Silo may read in the (holding|referenced) system changed since it was tested/);
      const again = await stand('supplier_code', true);
      assert.equal(again.usable, true, 'tested again under what Silo may read now');
      const [scope] = await sql<{ scope: Record<string, string> }>('select scope from ontology.relationship_evidence where id = $1', [again.validation!.id]);
      assert.equal(scope!.scope['holder_read_as'], readAsOf({ signIn: 'shared', authOption: null, scopesLeftOut: ['orders.export'] }));
    } finally {
      await sql('update connect.connections set scopes_left_out = $2 where id = $1', [systems['buy'], []]);
    }
  });
});

describe('copies (CH-15 to 17)', () => {
  test('a copy stands on a proof only when it is of a time from which the link has stood unbroken', async () => {
    const first = await stand('supplier_code', true);
    const [made] = await sql<{ created_at: string }>('select created_at from ontology.relationship_patterns where id = $1', [first.patternId]);
    assert.equal(Date.parse(first.coveredFrom!), Date.parse(made!.created_at), 'never broken: since the map first saw it');
    await gateway.call(disputeRelationship, { params: { patternId: first.patternId }, body: { reason: 'the copy looks wrong' } }, cell.as(root));
    const before = Date.now();
    const again = await stand('supplier_code', true);
    assert.equal(again.usable, true);
    assert.ok(Date.parse(again.coveredFrom!) >= before - 1_000, `since it was proven again after the dispute (${again.coveredFrom})`);
    const covered = (watermark: string, standings: Map<string, Partial<RouteStanding>>) => Run.prototype.copyCovered.call({ standings } as never, watermark);
    const standing = new Map([['r', again]]);
    assert.equal(covered(new Date(Date.parse(again.coveredFrom!) - 60_000).toISOString(), standing), false, 'a copy from before: the sources are read');
    assert.equal(covered(new Date(Date.parse(again.coveredFrom!) + 60_000).toISOString(), standing), true, 'a copy from after');
    assert.equal(covered('2020-01-01T00:00:00Z', new Map([['d', { usable: true }]])), true, 'a declared link is not asked about');
  });

  test('copies counted once: links to the same key from fields holding the same values, with the same outcome, are one label', async () => {
    const digests = await inTx(cell.app, { orgId: cell.org }, () => fieldFingerprintRepo.digests(cell.app, [
      { connectionId: systems['buy']!, object: 'orders', field: 'supplier_code' },
      { connectionId: systems['buy']!, object: 'orders', field: 'buyer' },
      { connectionId: systems['hr']!, object: 'expenses', field: 'staff_id' },
    ]));
    const of = (f: string) => digests.find((d) => d.field === f)?.digest;
    assert.ok(of('supplier_code') !== undefined && of('staff_id') !== undefined, `indexed: ${JSON.stringify(digests)}`);
    assert.equal(of('supplier_code'), of('buyer'), 'every supplier is named in both fields: the same values');
    assert.notEqual(of('supplier_code'), of('staff_id'));
    const target = { targetConnectionId: 'a', targetObject: 'suppliers', targetField: 'supplier_code' };
    const labels = [
      { p: target, y: 1 as const, d: 'same' }, { p: target, y: 1 as const, d: 'same' }, { p: target, y: 0 as const, d: 'same' },
      { p: target, y: 1 as const, d: undefined }, { p: target, y: 1 as const, d: undefined }, { p: { ...target, targetField: 'name' }, y: 1 as const, d: 'same' },
    ];
    assert.equal(labelsOnce(labels, (l) => l.d).length, 5, 'the copy is dropped; a different outcome, an unindexed field and another key each stay');
  });
});

describe('written joins and chains', () => {
  test('a join written down is resolved only against what the person may read: naming a system they may not is the same as naming nothing', async () => {
    const body = { kind: 'integration_mapping' as const, name: 'Expenses feed', mappings: [{ from: { object: 'expenses', field: 'staff_id' }, to: { object: 'staff', field: 'staff_id' } }] };
    const blind = await gateway.call(recordWrittenJoins, { body }, cell.as(second));
    assert.equal(blind.unresolved, 1);
    assert.deepEqual(blind.patterns, []);
    const sighted = await gateway.call(recordWrittenJoins, { body }, cell.as(root));
    assert.equal(sighted.unresolved, 0);
    assert.equal(sighted.patterns.length, 1);
  });

  test('a chain is listed only for one who sees every type along it', async () => {
    const link = linkBy('staff_id');
    const route = link.routes[0]!;
    const there = { linkTypeId: link.id, routeId: route.id, fromTypeId: link.fromTypeId, toTypeId: link.toTypeId, multiplies: false };
    const back = { ...there, fromTypeId: link.toTypeId, toTypeId: link.fromTypeId };
    await cell.client('executor').call(recordRelationshipChains, { body: { chains: [{ hops: [there, back] }] } }, cell.as(root));
    const payroll = (await gateway.call(createMarking, { body: { name: 'Payroll', kind: 'compartment' } }, cell.as(root))).id;
    await gateway.call(grantClearance, { body: { markingId: payroll, holder: { kind: 'membership', id: root.membershipId } } }, cell.as(root));
    await gateway.call(applyMarking, { body: { markingId: payroll, resource: { type: 'object_type', id: link.fromTypeId } } }, cell.as(root));
    const owner = await gateway.call(listRelationshipChains, { query: { limit: 50 } }, cell.as(root));
    assert.ok(owner.chains.some((c) => c.hops[0]!.linkTypeId === link.id));
    const other = await gateway.call(listRelationshipChains, { query: { limit: 50 } }, cell.as(second));
    assert.ok(other.chains.every((c) => c.hops.every((h) => h.linkTypeId !== link.id)));
    assert.equal(other.withheld, owner.chains.length - other.chains.length);
    assert.ok(other.withheld >= 1);
  });
});

describe('fields a link names', () => {
  test('its key on both sides, a key\'s other fields, the groups keyed elsewhere and the dates it is followed at (pure)', () => {
    const named = fieldsNamed({
      holderConnectionId: 'h', holderField: 'part_ref', targetConnectionId: 't', targetField: 'part_number',
      rule: {
        compare: 'composite', extraKeyFields: [{ foreignKeyField: 'rev', referencedField: 'revision' }],
        conditions: [{ whenField: 'supplier', values: ['S1'], field: 'alt_part' }], asOf: { holderTime: 'made_at', from: 'valid_from', to: 'valid_to' },
      },
    }).map((f) => `${f.connectionId}.${f.path}`);
    assert.deepEqual(named.sort(), ['h.alt_part', 'h.made_at', 'h.part_ref', 'h.rev', 'h.supplier', 't.part_number', 't.revision', 't.valid_from', 't.valid_to']);
  });
});
