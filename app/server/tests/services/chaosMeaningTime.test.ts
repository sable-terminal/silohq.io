// C.H.A.O.S stage 6 (ENG-642; v1.2 items 1 and 2): meaning and time, on synthetic systems.
//
// Meaning. A factory's batches hold two part numbers, the part ordered and the part installed; both join the product
// system's parts and mean different things. A batch's test station holds codes that happen to be stores', and an asset's
// manufacturer holds supplier codes: the values cannot tell a true role from a coincidence, so neither is fact until a
// person says what it is. Each approval's date is unique among suppliers' approval dates: a date, not a key.
//
// Time. The product system holds each part's revisions, each in effect from one date to another: a batch is joined to the
// revision in effect on the day it was made, never the latest by default, and one made before any revision Silo can see
// joins none, said in the answer. Parts keep no history but say when each last changed: an answer reaching a part changed
// after the batch naming it says it shows the part as it is now.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { decideRelationship, getRelationship, listRelationships, markRelationshipsStale, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const day = (i: number) => new Date(Date.UTC(2026, 0, 5) + i * 86_400_000).toISOString().slice(0, 10);
const part = (n: number) => `PN-${pad(n, 4)}`;
// Parts keep no history; each says when it last changed: the first thirty before any batch, the rest after every one.
// Part 59 was superseded by part 60: a batch built with 59 is 59, with what replaced it named.
const PARTS = Array.from({ length: 60 }, (_, i) => ({
  part_number: part(i + 1), name: `Bracket ${i + 1}`, updated_at: i < 30 ? '2026-01-02' : '2026-12-01', superseded_by: i === 58 ? part(60) : null,
}));
// Each part's revisions: A until the end of May, B from June. Parts 1 to 10 have no revision before March.
let REVISIONS = PARTS.flatMap((p, i) => [
  { revision_id: `R-${pad(i * 2 + 1, 4)}`, part_number: p.part_number, rev: 'A', effective_from: i < 10 ? '2026-03-01' : '2026-01-01', effective_to: '2026-05-31', drawing: `DRG-${pad(i + 1, 3)}-A` },
  { revision_id: `R-${pad(i * 2 + 2, 4)}`, part_number: p.part_number, rev: 'B', effective_from: '2026-06-01', effective_to: null, drawing: `DRG-${pad(i + 1, 3)}-B` },
]);
const STORES = Array.from({ length: 40 }, (_, i) => ({ store_code: `ST-${pad(i + 1, 2)}`, name: `Store ${i + 1}` }));
const SUPPLIERS = Array.from({ length: 40 }, (_, i) => ({ supplier_code: `SUP-${pad(i + 1, 3)}`, name: `Supplier ${i + 1}`, appr_dt: day(i * 5).replace(/-/g, '') }));
// 600 batches made over the year; every seventh had another part installed than the one ordered.
const BATCHES = Array.from({ length: 600 }, (_, i) => ({
  batch_id: `B-${pad(1_001 + i, 4)}`, ordered_part: part((i % 60) + 1), installed_part: part(i % 7 === 0 ? ((i + 1) % 60) + 1 : (i % 60) + 1),
  station: `ST-${pad((i % 30) + 1, 2)}`, made_on: day(Math.floor(i / 2)),
}));
const ASSETS = Array.from({ length: 200 }, (_, i) => ({ asset_id: `AS-${pad(i + 1, 4)}`, manufacturer_code: SUPPLIERS[i % 40]!.supplier_code, name: `Press ${i + 1}` }));
// Purchase lines, each its part and the day it was ordered; switched, the tenth supplier writes its own codes instead.
type Line = { line_id: string; supplier_id: string; part_no: string; ordered_on: string };
const lines = (switched: boolean): Line[] => Array.from({ length: 400 }, (_, i) => {
  const supplier = SUPPLIERS[i % 10]!.supplier_code;
  return { line_id: `L-${pad(i + 1, 4)}`, supplier_id: supplier, part_no: switched && i % 10 === 9 ? `KX-${pad(5_000 + i, 5)}` : part(((i * 7) % 60) + 1), ordered_on: day(i % 300) };
});
let LINES = lines(false);
const APPROVALS = Array.from({ length: 200 }, (_, i) => ({ approval_id: `AP-${pad(i + 1, 4)}`, supplier_code: SUPPLIERS[i % 40]!.supplier_code, appr_dt: SUPPLIERS[i % 40]!.appr_dt }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let manifest: OntologyManifest;
const systems: Record<string, string> = {};
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } });
const field = (name: string, type = 'string', nullable = false) => ({ name, type, nullable });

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
const linkBy = (holderField: string, target: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField
  && (r.referencedObject === target || (r.referencedObject == null && [l.fromTypeId, l.toTypeId].includes(typeOf(target).id)))))!;
const patterns = async (): Promise<PatternView[]> => (await gateway.call(listRelationships, { query: { limit: 200 } }, cell.as(root))).patterns;
const patternOf = async (holderField: string, target: string) => (await patterns()).find((p) => p.holder.field === holderField && p.target.object === target)!;

/** A question from one kind of record across one link to another, filtered on the first. */
function across(from: string, to: string, link: ReturnType<typeof linkBy>, filter: { object: string; field: string; values: string[] }, show: [string, string][]) {
  return cell.client('compile').call(runPlan, {
    body: {
      plan: {
        schemaVersion: '1', ontologyVersionId: manifest.version.id,
        nodes: [
          { objectTypeId: typeOf(from).id, filters: [{ property: prop(filter.object, filter.field), op: 'in', value: { param: 'p0' } }] },
          { objectTypeId: typeOf(to).id, filters: [] },
        ],
        hops: [{ from: 0, to: 1, linkTypeId: link.id, routeId: link.routes[0]!.id }],
        select: show.map(([object, name]) => ({ node: object === from ? 0 : 1, property: prop(object, name) })),
        sort: [],
      },
      parameters: { p0: filter.values }, trigger: 'structured', useCache: false,
    },
  }, cell.as(root));
}

type Answer = { values: Record<string, unknown>; links?: Record<string, { values: Record<string, unknown> }[]> };
const linked = (o: Answer, name: string) => Object.values(o.links ?? {}).flat().map((x) => String(x.values[name])).sort();
type Hop = { meaning?: { role: string; authority: string; words: string | null }; asOf?: { field: string; unknown: number }; changedSince?: { field: string; changed: number; of: number } };
const hopOf = (out: { result: { lineage: unknown } }) => ((out.result.lineage as { node: number; route: Hop[] }[]).find((l) => l.node === 1)!.route[0]!);

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({
      '/plm/parts': PARTS, '/plm/revisions': REVISIONS, '/plm/stores': STORES, '/plm/suppliers': SUPPLIERS,
      '/mes/batches': BATCHES, '/mes/assets': ASSETS, '/mes/lines': LINES, '/quality/approvals': APPROVALS,
    } as Record<string, unknown>)[req.url!.split('?')[0]!];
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
  for (const [slug, objects] of [
    ['plm', [
      { name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('name'), field('updated_at', 'date'), field('superseded_by', 'string', true)] },
      {
        name: 'revisions', identifier: ['revision_id'], source: rest('/revisions'),
        fields: [field('revision_id'), field('part_number'), field('rev'), field('effective_from', 'date'), field('effective_to', 'date', true), field('drawing')],
      },
      { name: 'stores', identifier: ['store_code'], source: rest('/stores'), fields: [field('store_code'), field('name')] },
      { name: 'suppliers', identifier: ['supplier_code'], source: rest('/suppliers'), fields: [field('supplier_code'), field('name'), field('appr_dt')] },
    ]],
    ['mes', [
      {
        name: 'batches', identifier: ['batch_id'], source: rest('/batches'),
        fields: [field('batch_id'), field('ordered_part'), field('installed_part'), field('station'), field('made_on', 'date')],
      },
      { name: 'assets', identifier: ['asset_id'], source: rest('/assets'), fields: [field('asset_id'), field('manufacturer_code'), field('name')] },
      { name: 'lines', identifier: ['line_id'], source: rest('/lines'), fields: [field('line_id'), field('supplier_id'), field('part_no'), field('ordered_on', 'date')] },
    ]],
    ['quality', [{ name: 'approvals', identifier: ['approval_id'], source: rest('/approvals'), fields: [field('approval_id'), field('supplier_code'), field('appr_dt')] }]],
  ] as const) {
    systems[slug] = await connect(slug, [...objects]);
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: systems[slug]! } }, keyed(root))).outcome, 'applied', slug);
  }
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('meaning (v1.2 item 1)', () => {
  test('two links between the same records keep their own meanings, from the names, and a question follows the one it names', async () => {
    const ordered = await patternOf('ordered_part', 'parts');
    const installed = await patternOf('installed_part', 'parts');
    assert.deepEqual([ordered.meaning.role, ordered.meaning.authority, ordered.meaning.established], ['ordered part', 'names', true]);
    assert.deepEqual([installed.meaning.role, installed.meaning.authority, installed.meaning.established], ['installed part', 'names', true]);
    assert.notEqual(linkBy('ordered_part', 'parts').id, linkBy('installed_part', 'parts').id, 'two links, never one');
    // Batch B-1001 (i = 0) had part 2 installed where part 1 was ordered.
    const out = await across('batches', 'parts', linkBy('installed_part', 'parts'), { object: 'batches', field: 'batch_id', values: ['B-1001', 'B-1002'] }, [['batches', 'batch_id'], ['parts', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['batch_id']), linked(o, 'name')]));
    assert.deepEqual(by.get('B-1001'), ['Bracket 2'], 'the part installed, not the part ordered');
    assert.deepEqual(by.get('B-1002'), ['Bracket 2']);
    assert.deepEqual(hopOf(out).meaning, { role: 'installed part', authority: 'names', words: null }, 'the answer says what the link it followed means');
  });

  test('a field named for something else: its values hold, but it is not fact until a person says what it is', async () => {
    const out = await across('batches', 'stores', linkBy('station', 'stores'), { object: 'batches', field: 'batch_id', values: ['B-1001'] }, [['batches', 'batch_id'], ['stores', 'name']]);
    assert.equal(out.outcome, 'refusal', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'refusal') return;
    assert.equal(out.refusal.code, 'query.link_unchecked');
    assert.match(out.refusal.reason, /they hold, but what it means is not established: .*batches\.station is named "station", not for a store/);
    const station = await patternOf('station', 'stores');
    assert.equal(station.state, 'validated', 'the values were tested and hold');
    assert.deepEqual([station.meaning.says, station.meaning.authority, station.meaning.established], ['role', 'none', false]);
    const read = await gateway.call(getRelationship, { params: { patternId: station.id } }, cell.as(root));
    assert.deepEqual(read.evidence[0]!.tests.find((t) => t.test === 'meaning'), { test: 'meaning', outcome: 'insufficient', detail: 'batches.station is named "station": nothing says what it names is a store' });
    // A person who may confirm the model says it is no link.
    const rejected = await gateway.call(decideRelationship, { params: { patternId: station.id }, body: { decision: 'reject', reason: 'stations are test rigs, not stores' } }, cell.as(root));
    assert.equal(rejected.pattern.state, 'rejected');
  });

  test('a true link named for a role is used once a person confirms it, told in their words', async () => {
    const link = linkBy('manufacturer_code', 'suppliers');
    const refused = await across('assets', 'suppliers', link, { object: 'assets', field: 'asset_id', values: ['AS-0001'] }, [['assets', 'asset_id'], ['suppliers', 'name']]);
    assert.equal(refused.outcome, 'refusal', JSON.stringify(refused).slice(0, 400));
    const manufacturer = await patternOf('manufacturer_code', 'suppliers');
    const confirmed = await gateway.call(decideRelationship, { params: { patternId: manufacturer.id }, body: { decision: 'confirm', meaning: 'the supplier that made it' } }, cell.as(root));
    assert.deepEqual([confirmed.pattern.state, confirmed.pattern.meaning.authority, confirmed.pattern.meaning.words], ['confirmed', 'person', 'the supplier that made it']);
    const out = await across('assets', 'suppliers', link, { object: 'assets', field: 'asset_id', values: ['AS-0001', 'AS-0041'] }, [['assets', 'asset_id'], ['suppliers', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    for (const o of out.result.page.objects as Answer[]) assert.deepEqual(linked(o, 'name'), ['Supplier 1'], String(o.values['asset_id']));
    assert.deepEqual(hopOf(out).meaning, { role: 'the supplier that made it', authority: 'person', words: 'the supplier that made it' });
  });

  test('a date unique by chance is a value, not a key: the link fails on its meaning, without reading a record', async () => {
    const approval = await patternOf('appr_dt', 'suppliers');
    assert.ok(approval !== undefined, 'discovery found the dates matching');
    const out = await across('approvals', 'suppliers', linkBy('appr_dt', 'suppliers'), { object: 'approvals', field: 'approval_id', values: ['AP-0001'] }, [['approvals', 'approval_id'], ['suppliers', 'name']]);
    assert.equal(out.outcome, 'refusal', JSON.stringify(out).slice(0, 400));
    if (out.outcome !== 'refusal') return;
    assert.equal(out.refusal.code, 'query.link_failed');
    assert.match(out.refusal.reason, /suppliers\.appr_dt is a date, not a key/);
    const read = await gateway.call(getRelationship, { params: { patternId: approval.id } }, cell.as(root));
    assert.equal(read.pattern.state, 'rejected');
    assert.deepEqual([read.evidence[0]!.tested, read.evidence[0]!.tests.map((t) => `${t.test}:${t.outcome}`)], [0, ['meaning:fail']], 'decided on its meaning, nothing read');
    // The supplier code beside it is the link.
    assert.equal((await patternOf('supplier_code', 'suppliers')).meaning.established, true);
  });
});

describe('time (v1.2 item 2)', () => {
  test('discovery finds the revisions held once per period, followed at each batch\'s own date', async () => {
    const dated = await patternOf('installed_part', 'revisions');
    assert.ok(dated !== undefined, 'the part number names a revision at a date');
    assert.deepEqual(dated.asOf, { holderTime: 'made_on', from: 'effective_from', to: 'effective_to' });
    assert.deepEqual(linkBy('installed_part', 'revisions').routes[0]!.asOf, dated.asOf, 'the route reads it at that date');
  });

  test('each batch is joined to the revision in effect on the day it was made, never the latest; before any, none, and said', async () => {
    // B-1003 (i = 2): part 3, made 6 January, before part 3's first revision (March): unknown. B-1021 (i = 20): part 21,
    // made 15 January: revision A. B-1563 (i = 562): part 23, made in October: revision B.
    const chosen = ['B-1003', 'B-1021', 'B-1563'];
    const out = await across('batches', 'revisions', linkBy('installed_part', 'revisions'), { object: 'batches', field: 'batch_id', values: chosen }, [['batches', 'batch_id'], ['revisions', 'drawing']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['batch_id']), linked(o, 'drawing')]));
    assert.deepEqual(by.get('B-1021'), ['DRG-021-A'], 'revision A, in effect then, though B is the latest');
    assert.deepEqual(by.get('B-1563'), ['DRG-023-B']);
    assert.deepEqual(by.get('B-1003'), [], 'no revision Silo can see was in effect: none, never the latest in its place');
    assert.deepEqual(hopOf(out).asOf, { field: 'made_on', unknown: 1 }, 'the answer says one batch\'s revision then is unknown');
    const read = await gateway.call(getRelationship, { params: { patternId: (await patternOf('installed_part', 'revisions')).id } }, cell.as(root));
    const time = read.evidence[0]!.tests.find((t) => t.test === 'time');
    assert.match(time?.detail ?? '', /^\d+ of \d+ records fall in one period at their own date; \d+ fall in none, so their state then is unknown$/);
  });

  test('and back from a revision: the batches made while it was in effect', async () => {
    const out = await across('revisions', 'batches', linkBy('installed_part', 'revisions'), { object: 'revisions', field: 'drawing', values: ['DRG-021-A'] }, [['revisions', 'drawing'], ['batches', 'batch_id']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const batches = linked((out.result.page.objects as Answer[])[0]!, 'batch_id');
    const expected = BATCHES.filter((b) => b.installed_part === part(21) && b.made_on <= '2026-05-31').map((b) => b.batch_id).sort();
    assert.deepEqual(batches, expected, 'only those made while revision A was in effect');
    assert.ok(expected.length > 0 && BATCHES.some((b) => b.installed_part === part(21) && b.made_on > '2026-05-31'), 'and part 21 has later batches, under B');
  });

  test('a question keeping some revisions joins only those, and a batch whose revision it left out is not called unknown', async () => {
    const link = linkBy('installed_part', 'revisions');
    const out = await cell.client('compile').call(runPlan, {
      body: {
        plan: {
          schemaVersion: '1', ontologyVersionId: manifest.version.id,
          nodes: [
            { objectTypeId: typeOf('batches').id, filters: [{ property: prop('batches', 'batch_id'), op: 'in', value: { param: 'p0' } }] },
            { objectTypeId: typeOf('revisions').id, filters: [{ property: prop('revisions', 'rev'), op: 'eq', value: { param: 'p1' } }] },
          ],
          hops: [{ from: 0, to: 1, linkTypeId: link.id, routeId: link.routes[0]!.id }],
          select: [{ node: 0, property: prop('batches', 'batch_id') }, { node: 1, property: prop('revisions', 'drawing') }],
          sort: [],
        },
        parameters: { p0: ['B-1021', 'B-1563'], p1: 'B' }, trigger: 'structured', useCache: false,
      },
    }, cell.as(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['batch_id']), linked(o, 'drawing')]));
    assert.deepEqual(by.get('B-1563'), ['DRG-023-B']);
    assert.deepEqual(by.get('B-1021') ?? [], [], 'made under revision A, which the question left out: no B in its place');
    assert.deepEqual(hopOf(out).asOf, { field: 'made_on', unknown: 0 }, 'its revision then is known, only not asked for');
  });

  test('a new revision is historical truth, not staleness: the link stays proven and the past stays as it was', async () => {
    REVISIONS = [...REVISIONS, { revision_id: 'R-9001', part_number: part(21), rev: 'C', effective_from: '2026-12-10', effective_to: null, drawing: 'DRG-021-C' }];
    REVISIONS.find((r) => r.part_number === part(21) && r.rev === 'B')!.effective_to = '2026-12-09';
    await cell.client('connector-maintenance').call(markRelationshipsStale, { body: { connectionId: systems['plm']!, changes: [], recheck: true } }, cell.as(root));
    const dated = await patternOf('installed_part', 'revisions');
    assert.deepEqual([dated.state, dated.stale], ['validated', false]);
    const out = await across('batches', 'revisions', linkBy('installed_part', 'revisions'), { object: 'batches', field: 'batch_id', values: ['B-1021'] }, [['batches', 'batch_id'], ['revisions', 'drawing']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(linked((out.result.page.objects as Answer[])[0]!, 'drawing'), ['DRG-021-A']);
  });

  test('a part that keeps no history but changed after the batch naming it: shown as it is now, and said', async () => {
    // B-1001 installed part 2 (changed before any batch); B-1031 (i = 30) part 31 (changed after every batch).
    const out = await across('batches', 'parts', linkBy('installed_part', 'parts'), { object: 'batches', field: 'batch_id', values: ['B-1031', 'B-1032', 'B-1003'] }, [['batches', 'batch_id'], ['parts', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(hopOf(out).changedSince, { field: 'updated_at', changed: 2, of: 3 }, 'parts 31 and 32 changed after their batches; part 3 before');
  });
});

describe('the as-built DCL, known-answer (v1.2 acceptance: two meanings, revisions, supersession)', () => {
  test('each batch\'s installed part, never the part ordered; its revision in effect the day it was made; a superseded part as built, its successor named, not followed', async () => {
    const installed = linkBy('installed_part', 'parts');
    const revision = linkBy('installed_part', 'revisions');
    // B-1001: part 2 installed where 1 was ordered. B-1003: part 3, made before its first revision. B-1021: part 21 in
    // January (revision A). B-1059: part 59, superseded since by part 60. B-1563: part 23 in October (revision B).
    const chosen = ['B-1001', 'B-1003', 'B-1021', 'B-1059', 'B-1563'];
    const out = await cell.client('compile').call(runPlan, {
      body: {
        plan: {
          schemaVersion: '1', ontologyVersionId: manifest.version.id,
          nodes: [
            { objectTypeId: typeOf('batches').id, filters: [{ property: prop('batches', 'batch_id'), op: 'in', value: { param: 'p0' } }] },
            { objectTypeId: typeOf('parts').id, filters: [] },
            { objectTypeId: typeOf('revisions').id, filters: [] },
          ],
          hops: [
            { from: 0, to: 1, linkTypeId: installed.id, routeId: installed.routes[0]!.id },
            { from: 0, to: 2, linkTypeId: revision.id, routeId: revision.routes[0]!.id },
          ],
          select: [
            { node: 0, property: prop('batches', 'batch_id') }, { node: 1, property: prop('parts', 'part_number') }, { node: 1, property: prop('parts', 'superseded_by') },
            { node: 2, property: prop('revisions', 'drawing') },
          ],
          sort: [],
        },
        parameters: { p0: chosen }, trigger: 'structured', useCache: false,
      },
    }, cell.as(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    type Linked = { values: Record<string, unknown> };
    const rows = (out.result.page.objects as { values: Record<string, unknown>; links?: Record<string, Linked[]> }[]).map((o) => ({
      batch: String(o.values['batch_id']),
      part: o.links?.['0']?.[0] === undefined ? null : String(o.links['0'][0].values['part_number']),
      replacedBy: o.links?.['0']?.[0]?.values['superseded_by'] ?? null,
      drawing: o.links?.['1']?.[0] === undefined ? null : String(o.links['1'][0].values['drawing']),
    })).sort((a, b) => a.batch.localeCompare(b.batch));
    // The known DCL, from the systems' records: the part installed, and the revision whose period holds the build date.
    const knownRows = chosen.map((id) => {
      const b = BATCHES.find((x) => x.batch_id === id)!;
      const p = PARTS.find((x) => x.part_number === b.installed_part)!;
      const r = REVISIONS.find((x) => x.part_number === b.installed_part && x.effective_from <= b.made_on && (x.effective_to === null || b.made_on <= x.effective_to));
      return { batch: id, part: p.part_number, replacedBy: p.superseded_by, drawing: r?.drawing ?? null };
    }).sort((a, b) => a.batch.localeCompare(b.batch));
    assert.deepEqual(rows, knownRows, 'every value is the known DCL\'s');
    assert.equal(rows.find((r) => r.batch === 'B-1001')!.part, part(2), 'the part installed, not the part ordered');
    assert.deepEqual([rows.find((r) => r.batch === 'B-1059')!.part, rows.find((r) => r.batch === 'B-1059')!.replacedBy], [part(59), part(60)],
      'the part as built, with what replaced it named: never its successor in its place');
    assert.equal(rows.find((r) => r.batch === 'B-1003')!.drawing, null, 'no revision in effect then: a gap, said, never the latest');
    const lineages = out.result.lineage as { node: number; route: Hop[] }[];
    // B-1001 (part 2, 5 January) and B-1003 (part 3, 6 January) were both made before their part's first revision.
    assert.deepEqual(lineages.find((l) => l.node === 2)!.route[0]!.asOf, { field: 'made_on', unknown: 2 });
  });
});

describe('a dated link with an exception (CH-74)', () => {
  test('one supplier starts writing its own codes: the dated link holds for the rest, as a link held once does', async () => {
    LINES = lines(true);
    await cell.client('connector-maintenance').call(markRelationshipsStale, {
      body: { connectionId: systems['mes']!, changes: [{ object: 'lines', field: 'part_no', kind: 'meaning_changed' }], recheck: false },
    }, cell.as(root));
    // L-0021 (i = 20): the first supplier, part 21, ordered 25 January: revision A. L-0010: the tenth supplier's own code.
    const out = await across('lines', 'revisions', linkBy('part_no', 'revisions'), { object: 'lines', field: 'line_id', values: ['L-0021', 'L-0010'] }, [['lines', 'line_id'], ['revisions', 'drawing']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['line_id']), linked(o, 'drawing')]));
    assert.deepEqual(by.get('L-0021'), ['DRG-021-A']);
    assert.deepEqual(by.get('L-0010'), [], 'its own code names no revision: a gap, never a guess');
    const dated = await patternOf('part_no', 'revisions');
    assert.deepEqual([dated.state, dated.stale], ['validated', false]);
    assert.match(dated.statement ?? '', /except for one group of lines\.supplier_id/);
  });
});
