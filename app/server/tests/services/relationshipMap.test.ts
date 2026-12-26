// C.H.A.O.S stage 1 (ENG-637, D441): discover probabilistically, validate deterministically.
//
// The engine's rules, pure; then three systems, as a manufacturer might hold them: a product system's parts, a
// manufacturing system's batches (each holding a part reference), a quality system's inspections (each holding a batch
// reference). No system declares a key into another. Discovery finds both links from the values and enters them on the
// map as Inferred; neither is fact until tested. A question crossing a link tests it first, against its source records:
// a link that holds is Validated and the answer says so; a system that cannot be read leaves the link untested and its
// confidence as it was; a link whose values no longer match is Rejected and refused, naming what was found. Re-testing
// the same records adds no evidence, and the database refuses a validation without a passing test. Synthetic data.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { standRoutes } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { judge, spread, type Observed, type PatternEnds } from '../../src/services/ontology/relationshipValidation.service.ts';
import { routeEndsOf } from '../../src/services/planner/routeEnds.service.ts';
import { linkRefusal } from '../../src/services/executor/execute.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const ENDS: PatternEnds = {
  cardinality: 'one_to_many',
  holder: { connectionId: uuidv7(), object: 'batches', field: 'part_ref' },
  target: { connectionId: uuidv7(), object: 'parts', field: 'part_number' },
};
const seen = (n: number, held: number, from = 0) => Array.from({ length: n }, (_, i) => ({ fingerprint: (from + i).toString(16).padStart(16, '0'), held: i < held, ambiguous: false }));
const observed = (observations: Observed['observations'], over: Partial<Observed> = {}): Observed => ({
  kind: 'observed', observations, complete: false, integers: false, distinctive: true, named: true, hmacKeyVersionId: uuidv7(), scope: {}, ...over,
});

describe('the engine\'s rules (pure)', () => {
  test('the whole population read: a pass at 90% found, a fail below it', () => {
    const pass = judge(observed(seen(60, 58), { complete: true }), new Set(), { tested: 0, matched: 0 }, ENDS);
    assert.equal(pass.outcome, 'pass');
    assert.match(pass.statement, /58 of the 60 values in batches\.part_ref are parts\.part_number keys: every value was read/);
    const fail = judge(observed(seen(60, 40), { complete: true }), new Set(), { tested: 0, matched: 0 }, ENDS);
    assert.equal(fail.outcome, 'fail');
    assert.deepEqual(fail.tests.map((t) => t.test), ['existence', 'coincidence', 'uniqueness', 'coverage', 'match_rate']);
  });

  test('D-54: short over distinct values, the records holding them judged: a few records naming nothing do not fail the link', () => {
    // 50 distinct values, 40 keys (80%): every value read, so over values it fails. 1,980 of the 2,000 records hold a key.
    const counted = seen(50, 40).map((o, i) => ({ ...o, rows: i < 40 ? 49 + (i % 2) : 2 }));
    const total = counted.reduce((n, o) => n + o.rows, 0);
    const inKeys = counted.filter((o) => o.held).reduce((n, o) => n + o.rows, 0);
    const pass = judge(observed(counted, { complete: true }), new Set(), { tested: 0, matched: 0 }, ENDS);
    assert.equal(pass.outcome, 'pass', pass.statement);
    assert.deepEqual(pass.rows, { matched: inKeys, tested: total });
    assert.match(pass.statement, new RegExp(`${inKeys} of the ${total} batches records hold parts\\.part_number keys in batches\\.part_ref; 10 values name no record of parts\\.part_number, raised as findings`));
    // Not counted (a read that gave no counts): judged over values alone, as before.
    assert.equal(judge(observed(seen(50, 40), { complete: true }), new Set(), { tested: 0, matched: 0 }, ENDS).outcome, 'fail');
    // A sample: credible over records; and where the strays hold many records, it still fails.
    assert.equal(judge(observed(counted), new Set(), { tested: 0, matched: 0 }, ENDS).outcome, 'pass');
    const heavy = seen(50, 40).map((o, i) => ({ ...o, rows: i < 40 ? 10 : 30 }));
    assert.equal(judge(observed(heavy, { complete: true }), new Set(), { tested: 0, matched: 0 }, ENDS).outcome, 'fail');
  });

  test('a link that does not stand is refused, saying why, wherever it is crossed: an answer or an object\'s page (ENG-641)', () => {
    const hop = { link: { id: '01a00000-0000-7000-8000-0000000000c1', apiName: 'batch_part', forwardName: 'has part' } } as never;
    assert.equal(linkRefusal(hop, { routeId: 'r', patternId: 'p', state: 'validated', stale: false, usable: true, confidence: 0.99 }, true), undefined);
    const failed = linkRefusal(hop, { routeId: 'r', patternId: 'p', state: 'rejected', stale: false, usable: false, confidence: 0.1,
      refusal: { outcome: 'rejected', statement: 'only 3 of 200 values are keys' } }, true)!;
    assert.equal(failed.code, 'query.link_failed');
    assert.match(failed.reason, /did not hold .*only 3 of 200 values are keys/);
    assert.equal(linkRefusal(hop, undefined, false)!.code, 'query.link_unchecked', 'ends not both in the ontology: it cannot be tested');
  });

  test('a large population is sampled across its whole range, not from one end of it (ENG-640)', () => {
    // 300 part numbers and 1,000 drawing numbers that sort before them: one end would be all one kind.
    const values = [...Array.from({ length: 300 }, (_, i) => `PN-${String(i).padStart(4, '0')}`), ...Array.from({ length: 1_000 }, (_, i) => `DRG-${String(i).padStart(5, '0')}`)];
    const sample = spread(values, 100);
    assert.equal(sample.length, 100);
    assert.equal(new Set(sample).size, 100, 'each value once');
    const parts = sample.filter((v) => v.startsWith('PN-')).length;
    assert.ok(parts >= 20 && parts <= 26, `both kinds, in proportion (${parts} part numbers of 100)`);
    assert.deepEqual(spread(['b', 'a'], 10), ['a', 'b'], 'a population within the bound is taken whole');
  });

  test('values tested before are tested again for the verdict, but only new ones change confidence (CH-34, CH-51)', () => {
    // Discovery read 200 values, every one a key; this read finds the same 200 (a large table, few distinct keys).
    const sample = seen(200, 200);
    const prior = new Set(sample.map((o) => o.fingerprint));
    const repeat = judge(observed(sample), prior, { tested: 200, matched: 200 }, ENDS);
    assert.equal(repeat.outcome, 'pass', 'the same values looked up exactly in the target now: the link holds');
    assert.equal(repeat.newTested, 0);
    assert.equal(repeat.totalTested, 200, 'and the counts do not move');
    assert.equal(judge(observed(sample), prior, { tested: 200, matched: 200 }, ENDS, 'new').outcome, 'insufficient', 'on new values alone, nothing to say');
    // Only new values move confidence: 19 of 20 seen before, then 200 new keys.
    const few = seen(20, 19);
    const seenBefore = new Set(few.map((o) => o.fingerprint));
    const again = judge(observed(few), seenBefore, { tested: 20, matched: 19 }, ENDS);
    assert.equal(again.totalTested, 20);
    const fresh = judge(observed(seen(200, 200, 1_000)), seenBefore, { tested: 20, matched: 19 }, ENDS);
    assert.equal(fresh.totalTested, 220);
    assert.ok(fresh.confidence > again.confidence, 'only new values raise confidence');
  });

  test('chance and shape: unnamed whole numbers are not enough; a key naming several records fails', () => {
    assert.equal(judge(observed(seen(40, 40), { complete: true, integers: true, named: false }), new Set(), { tested: 0, matched: 0 }, ENDS).outcome, 'insufficient');
    const twice = seen(40, 40).map((o, i) => ({ ...o, ambiguous: i < 3 }));
    const ambiguous = judge(observed(twice, { complete: true }), new Set(), { tested: 0, matched: 0 }, ENDS);
    assert.equal(ambiguous.outcome, 'fail');
    assert.match(ambiguous.statement, /3 of 40 values in batches\.part_ref match more than one record of parts\.part_number/);
    assert.equal(judge(observed(seen(4, 4), { complete: true, named: false, distinctive: false }), new Set(), { tested: 0, matched: 0 }, ENDS).outcome, 'insufficient',
      'a few short codes could match by chance');
  });
});

// The systems' records, changeable between questions.
const PARTS = Array.from({ length: 60 }, (_, i) => ({ part_number: `PN-${String(i + 1).padStart(4, '0')}`, name: `Bracket ${i + 1}` }));
const BATCHES = Array.from({ length: 80 }, (_, i) => ({ batch_id: `B-${1001 + i}`, part_ref: PARTS[i % 60]!.part_number, quantity: String(10 + (i % 7)) }));
let INSPECTIONS = Array.from({ length: 50 }, (_, i) => ({ inspection_id: `INS-${i + 1}`, batch_ref: BATCHES[i]!.batch_id, result: ['pass', 'hold'][i % 2]! }));
let batchesDown = false;

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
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

interface Pattern { id: string; state: string; stale: boolean; confidence: string; tested: number; matched: number; origin: string; route_id: string | null; validation_id: string | null }
const patterns = async (): Promise<Pattern[]> => (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
  'select id, state, stale, confidence, tested, matched, origin, route_id, validation_id, holder_object, holder_field from ontology.relationship_patterns order by holder_object'))).rows as Pattern[];
const evidenceOf = async (patternId: string) => (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
  'select kind, outcome, tested, matched, new_tested, complete, statement, octet_length(fingerprints) as bytes from ontology.relationship_evidence where pattern_id = $1 order by created_at, id', [patternId]))).rows as
  { kind: string; outcome: string; tested: number; matched: number; new_tested: number; complete: boolean; statement: string; bytes: number | null }[];

let manifest: OntologyManifest;
const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
const prop = (object: string, name: string) => typeOf(object).properties.find((p) => p.apiName === name)!.identityId;
const linkInto = (holder: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.sourceObject === holder && r.origin === 'inferred'))!;
/** A list of the target's records with the holder's records linked to each: the plan crosses the inferred link. */
const across = (target: string, targetKey: string, holder: string, holderKey: string) => {
  const link = linkInto(holder);
  return cell.client('compile').call(runPlan, {
    body: {
      plan: {
        schemaVersion: '1', ontologyVersionId: manifest.version.id,
        nodes: [{ objectTypeId: typeOf(target).id, filters: [] }, { objectTypeId: typeOf(holder).id, filters: [] }],
        hops: [{ from: 0, to: 1, linkTypeId: link.id, routeId: link.routes[0]!.id }],
        select: [{ node: 0, property: prop(target, targetKey) }, { node: 1, property: prop(holder, holderKey) }], sort: [],
      },
      parameters: {}, trigger: 'structured', useCache: false,
    },
  }, cell.as(root));
};

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const path = req.url!.split('?')[0]!;
    if (path === '/mes/batches' && batchesDown) { res.statusCode = 503; res.end('{}'); return; }
    const rows = ({ '/plm/parts': PARTS, '/mes/batches': BATCHES, '/qms/inspections': INSPECTIONS } as Record<string, unknown>)[path];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  // A service knows only those started before it: connect-runtime first, so ontology can read the systems.
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  // Validation on use: nothing tested in the background here (tests/services/relationshipMapPeople.test.ts does that).
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');

  for (const [slug, objects] of [
    ['plm', [{ name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('name')] }]],
    ['mes', [{ name: 'batches', identifier: ['batch_id'], source: rest('/batches'), fields: [field('batch_id'), field('part_ref'), field('quantity')] }]],
    ['qms', [{ name: 'inspections', identifier: ['inspection_id'], source: rest('/inspections'), fields: [field('inspection_id'), field('batch_ref'), field('result')] }]],
  ] as const) {
    const id = await connect(slug, [...objects]);
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: id } }, keyed(root))).outcome, 'applied', slug);
  }
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('the map and validation on use (D441)', () => {
  test('discovery enters both links on the map as Inferred, with its counts and fingerprints, never as fact', async () => {
    const found = (await patterns()).filter((p) => p.origin === 'value_overlap');
    assert.deepEqual(found.map((p) => [(p as unknown as { holder_object: string }).holder_object, p.state]).sort(), [['batches', 'inferred'], ['inspections', 'inferred']]);
    const batches = found.find((p) => (p as unknown as { holder_object: string }).holder_object === 'batches')!;
    assert.equal(batches.tested, 60, 'the 60 distinct part references discovery read');
    assert.equal(batches.matched, 60);
    const [discovery] = await evidenceOf(batches.id);
    assert.equal(discovery!.kind, 'discovery');
    assert.equal(discovery!.outcome, 'supports', 'discovery supports; it never validates');
    assert.equal(discovery!.bytes, 60 * 8, 'eight bytes of keyed hash per value, never the value');
  });

  test('a question crossing the link tests it first: it holds, is Validated, and the answer says when', async () => {
    const out = await across('parts', 'part_number', 'batches', 'batch_id');
    assert.equal(out.outcome, 'answer', JSON.stringify(out));
    if (out.outcome !== 'answer') return;
    const hop = out.result.lineage.find((l) => l.node === 1)!.route[0]!;
    assert.ok(hop.validation !== undefined, 'the hop names the validation it stood on');
    const p = (await patterns()).find((x) => x.route_id === hop.routeId)!;
    assert.equal(p.state, 'validated');
    assert.equal(p.validation_id, hop.validation!.id);
    const validation = (await evidenceOf(p.id)).at(-1)!;
    assert.equal(validation.kind, 'validation');
    assert.equal(validation.outcome, 'pass');
    assert.ok(validation.complete, 'all 80 batches read');
    assert.match(validation.statement, /60 values in batches\.part_ref are parts\.part_number keys: every value was read/);
    // Asked again, it is used as it stands: no second test.
    assert.equal((await across('parts', 'part_number', 'batches', 'batch_id')).outcome, 'answer');
    assert.equal((await evidenceOf(p.id)).length, 2);
  });

  test('re-testing the same records adds no evidence (CH-34): read through a new connector version, it is re-checked and its counts stand', async () => {
    const link = linkInto('batches');
    const ends = routeEndsOf(manifest, link, link.routes[0]!)!;
    const before = (await patterns()).find((p) => p.route_id === link.routes[0]!.id)!;
    const out = await cell.client('executor').call(standRoutes, {
      body: { routes: [{ ...ends, holder: { ...ends.holder, connectorVersion: '1.0.1' } }], validate: true },
    }, cell.as(root));
    assert.equal(out.routes[0]!.usable, true, 'still holds');
    const afterwards = (await patterns()).find((p) => p.id === before.id)!;
    assert.equal(afterwards.tested, before.tested, 'the same 60 values: nothing new');
    assert.equal(afterwards.confidence, before.confidence);
    assert.equal((await evidenceOf(before.id)).at(-1)!.new_tested, 0);
  });

  test('a system that cannot be read leaves the link untested and its confidence as it was (CH-98)', async () => {
    const before = (await patterns()).find((p) => (p as unknown as { holder_object: string }).holder_object === 'inspections')!;
    batchesDown = true;
    try {
      const out = await across('batches', 'batch_id', 'inspections', 'inspection_id');
      assert.equal(out.outcome, 'refusal');
      if (out.outcome !== 'refusal') return;
      assert.equal(out.refusal.code, 'query.link_unchecked');
      assert.match(out.refusal.reason, /could not be proven against its source records/);
    } finally {
      batchesDown = false;
    }
    const afterwards = (await patterns()).find((p) => p.id === before.id)!;
    assert.equal(afterwards.state, 'inferred');
    assert.equal(afterwards.confidence, before.confidence, 'an outage is not evidence against the link');
    assert.equal((await evidenceOf(before.id)).at(-1)!.outcome, 'insufficient');
  });

  test('a link whose values no longer match is Rejected and refused, naming what was found; it is not tested again', async () => {
    // The quality system re-keyed its inspections: most batch references are now its own job numbers.
    INSPECTIONS = INSPECTIONS.map((x, i) => (i < 40 ? { ...x, batch_ref: `JOB-${7000 + i}` } : x));
    const out = await across('batches', 'batch_id', 'inspections', 'inspection_id');
    assert.equal(out.outcome, 'refusal');
    if (out.outcome !== 'refusal') return;
    assert.equal(out.refusal.code, 'query.link_failed');
    assert.match(out.refusal.reason, /did not hold when tested against its source records: only 10 of the 50 values in inspections\.batch_ref are batches\.batch_id keys/);
    const p = (await patterns()).find((x) => (x as unknown as { holder_object: string }).holder_object === 'inspections')!;
    assert.equal(p.state, 'rejected');
    const count = (await evidenceOf(p.id)).length;
    assert.equal((await across('batches', 'batch_id', 'inspections', 'inspection_id')).outcome, 'refusal');
    assert.equal((await evidenceOf(p.id)).length, count, 'a rejected link waits for new evidence, not another test');
  });

  test('the database refuses a validation without a passing test of its own (CH-12)', async () => {
    const p = (await patterns()).find((x) => x.state === 'rejected')!;
    const other = (await patterns()).find((x) => x.state === 'validated')!;
    await assert.rejects(inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'update ontology.relationship_patterns set state = \'validated\', validation_id = $2, validated_at = now() where id = $1', [p.id, other.validation_id])),
      /violates foreign key|validated only by a passing test/);
    await assert.rejects(inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'update ontology.relationship_patterns set state = \'confirmed\' where id = $1', [other.id])), /confirmed only by a person|violates check constraint/);
  });
});
