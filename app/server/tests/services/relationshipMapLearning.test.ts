// C.H.A.O.S stage 3 (ENG-639): learn continuously.
//
// A product system's parts and a manufacturing system's batches, each batch holding its part's number and the plant it
// was made in. The link is proven in the background. Then the map learns:
// - one plant's batches start holding drawing numbers instead: the failures share a cause, so the link stays proven for
//   the rest, with the exception kept as a field and counts, never the plant (CH-73, CH-74);
// - the source changes (a field renamed): the link is out of date, tested again, and proven again (CH-77);
// - the values stop matching everywhere: the link is stale, not erased, and the owner of a set built on it is told (CH-75);
// - a person's decisions are undone, each by whoever may (CH-76).
// The order of background tests is pure: stale first, then where a test teaches most (CH-36, CH-72). Synthetic data.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { saveObjectSet } from '../../src/contracts/ontology/objectSet.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import {
  decideRelationship, disputeRelationship, getRelationship, listRelationships, markRelationshipsStale, undoRelationshipChange, type PatternView,
} from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { ontologyDependencyRepo } from '../../src/repos/ontology/index.repo.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { testPriority } from '../../src/services/ontology/relationshipMap.service.ts';
import { sharedCause } from '../../src/services/ontology/relationshipValidation.service.ts';
import { isAppError } from '../../src/utils/errors.util.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

describe('the rules (pure)', () => {
  const seen = (held: boolean, group: number) => ({ fingerprint: uuidv7(), held, ambiguous: false, groups: [group] });
  test('a shared cause: one group holds the failures and the rest hold by the same rule', () => {
    const set = [...Array.from({ length: 45 }, (_, i) => seen(true, i % 3)), ...Array.from({ length: 20 }, () => seen(false, 3))];
    assert.deepEqual(sharedCause(set, ['plant'], true), { field: 'plant', group: 3, tested: 20, matched: 0, failing: 20, restTested: 45, restMatched: 45 },
      'and which group, so its own key can be looked for (ENG-641)');
    const spread = Array.from({ length: 60 }, (_, i) => seen(i % 2 === 0, i % 4));
    assert.equal(sharedCause(spread, ['plant'], true), undefined, 'failures everywhere share no cause');
  });

  test('what to test next: stale first, then the most uncertain and least tested, a link like a proven one sooner', () => {
    const stale = testPriority({ stale: true, confidence: 0.99, tested: 500 }, false);
    const untested = testPriority({ stale: false, confidence: 0.5, tested: 0 }, false);
    const settled = testPriority({ stale: false, confidence: 0.999, tested: 900 }, false);
    assert.ok(stale > untested && untested > settled);
    assert.ok(testPriority({ stale: false, confidence: 0.2, tested: 10 }, true) > testPriority({ stale: false, confidence: 0.2, tested: 10 }, false));
  });
});

const PARTS = Array.from({ length: 60 }, (_, i) => ({ part_number: `PN-${String(i + 1).padStart(4, '0')}`, name: `Bracket ${i + 1}` }));
const batches = (partOf: (i: number) => string) => Array.from({ length: 80 }, (_, i) => ({ batch_id: `B-${1001 + i}`, part_ref: partOf(i), plant: `P${(i % 4) + 1}` }));
let BATCHES = batches((i) => PARTS[i % 60]!.part_number);

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let viewer: Signed;
let mes = '';
let manifest: OntologyManifest;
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

const link = async (): Promise<PatternView> => (await gateway.call(listRelationships, { query: { limit: 50 } }, cell.as(root))).patterns.find((p) => p.holder.field === 'part_ref')!;
const read = async () => gateway.call(getRelationship, { params: { patternId: (await link()).id } }, cell.as(root));
/** Waits for the background to have tested the link this many times, and returns it. */
async function testedTimes(n: number): Promise<Awaited<ReturnType<typeof read>>> {
  for (let i = 0; i < 80; i++) {
    const r = await read();
    if (r.evidence.filter((e) => e.kind === 'validation').length >= n) return r;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the link was not tested ${n} times`);
}
const recheck = (changes: { object: string; field: string | null; kind: 'rename' }[] = []) =>
  cell.client('connector-maintenance').call(markRelationshipsStale, { body: { connectionId: mes, changes, recheck: true } }, cell.as(root));

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/plm/parts': PARTS, '/mes/batches': BATCHES } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createNotifyService({ sweep: false }), 'notify', 'test_app', { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://app.test/' });
  await cell.start(createOntologyService(), 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  viewer = await cell.member('viewer@acme.example', 'Member');
  const plm = await connect('plm', [{ name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('name')] }]);
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: plm } }, keyed(root))).outcome, 'applied');
  mes = await connect('mes', [{ name: 'batches', identifier: ['batch_id'], source: rest('/batches'), fields: [field('batch_id'), field('part_ref'), field('plant')] }]);
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: mes } }, keyed(root))).outcome, 'applied');
  // Stage 9 (ENG-645): the viewer may read both systems, so may know of the link between them.
  for (const id of [plm, mes]) await gateway.call(grantConnection, { body: { connectionId: id, grantee: { kind: 'membership', id: viewer.membershipId }, access: 'read' } }, keyed(root));
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
  const proven = await testedTimes(1);
  assert.equal(proven.pattern.state, 'validated', 'proven in the background');
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('learning continuously (ENG-639)', () => {
  test('one plant\'s batches hold drawing numbers: the failures share a cause, and the link holds for the rest (CH-73, CH-74)', async () => {
    BATCHES = batches((i) => (i % 4 === 3 ? `DRW-${7000 + i}` : PARTS[i % 60]!.part_number));
    await recheck();
    const r = await testedTimes(2);
    const latest = r.evidence.find((e) => e.kind === 'validation')!;
    assert.equal(latest.outcome, 'pass');
    assert.ok(latest.tests.some((t) => t.test === 'exceptions' && /20 of the 20 values not found share one value of batches\.plant/.test(t.detail)));
    assert.match(latest.statement, /except for one group of batches\.plant: 45 of 45 values elsewhere are keys, 0 of 20 in that group/);
    assert.equal(r.pattern.state, 'validated');
    assert.equal(r.pattern.stale, false);
    assert.doesNotMatch(JSON.stringify(r), /"P4"|DRW-/, 'neither the plant nor a value is kept');
  });

  test('the source changed (a field renamed): the link is out of date, tested again in the background, and proven again (CH-77)', async () => {
    BATCHES = batches((i) => PARTS[i % 60]!.part_number);
    const before = (await read()).evidence.filter((e) => e.kind === 'validation').length;
    const out = await recheck([{ object: 'batches', field: 'part_ref', kind: 'rename' }]);
    assert.equal(out.staled, 1);
    assert.equal(out.queued, true);
    const marked = (await read()).history.find((h) => h.cause.startsWith('the source changed'));
    assert.equal(marked?.cause, 'the source changed: batches.part_ref was renamed');
    const r = await testedTimes(before + 1);
    assert.equal(r.pattern.stale, false, 'tested again, it holds');
  });

  test('values that stop matching everywhere leave the link stale, not erased, and the owner of a set built on it is told (CH-75)', async () => {
    const holder = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === 'batches'))!;
    const linkTypeId = (await link()).linkTypeId!;
    const set = await gateway.call(saveObjectSet, { body: {
      name: 'Batches', definition: { kind: 'filter', base: { objectTypeId: holder.id }, predicate: { cel: 'true', properties: [] } },
    } }, keyed(root));
    await inTx(cell.app, { orgId: cell.org }, () => ontologyDependencyRepo.record(cell.app, { kind: 'object_set', id: set.id }, manifest.version.id, [{ kind: 'link_type', id: linkTypeId }]));
    assert.deepEqual((await read()).usedBy, [{ kind: 'object_set', count: 1 }]);
    BATCHES = batches((i) => `DRW-${7000 + i}`);
    const before = (await read()).evidence.filter((e) => e.kind === 'validation').length;
    await recheck();
    const r = await testedTimes(before + 1);
    assert.equal(r.pattern.state, 'validated', 'kept, with its history');
    assert.equal(r.pattern.stale, true);
    assert.match(r.pattern.staleCause!, /^a later test failed: only 0 of the 80 values/);
    const told = (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'select recipient_membership_id, ontology_element_id from workspace.notifications where kind = \'relationship_devalidated\''))).rows;
    assert.deepEqual(told.map((t) => t['ontology_element_id']), [linkTypeId]);
    BATCHES = batches((i) => PARTS[i % 60]!.part_number);
  });

  test('a person\'s decision is undone by whoever may: their own dispute by them, a confirmation by one who may confirm (CH-76)', async () => {
    await recheck();
    const id = (await link()).id;
    for (let i = 0; i < 80 && (await link()).stale; i++) await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal((await link()).stale, false);
    await gateway.call(disputeRelationship, { params: { patternId: id }, body: { reason: 'checking' } }, cell.as(viewer));
    assert.equal((await read()).undoable, true);
    assert.equal((await gateway.call(undoRelationshipChange, { params: { patternId: id } }, cell.as(viewer))).pattern.stale, false, 'their own dispute, taken back');
    await gateway.call(decideRelationship, { params: { patternId: id }, body: { decision: 'confirm' } }, cell.as(root));
    await assert.rejects(gateway.call(undoRelationshipChange, { params: { patternId: id } }, cell.as(viewer)), (e: unknown) => isAppError(e) && e.category === 'forbidden');
    const undone = await gateway.call(undoRelationshipChange, { params: { patternId: id } }, cell.as(root));
    assert.equal(undone.pattern.state, 'validated', 'back to proven, as it was before the confirmation');
    const r = await read();
    assert.equal(r.undoable, false, 'an undo is not itself undone');
    assert.ok(r.evidence.some((e) => e.kind === 'person' && e.outcome === 'confirmed'), 'the decision stays in the evidence');
  });
});
