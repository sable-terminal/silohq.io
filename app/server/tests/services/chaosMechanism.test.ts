// C.H.A.O.S stage 5 (ENG-641, CH-78): Silo learns the mechanism that links one kind of record to another.
//
// Key transforms: a factory system holds each batch's part as a bare number ("204") where the product system
// identifies parts as "PN-00204", and each batch's consumable as a 12-digit barcode body where the catalogue keys
// items by the full GS1 code with its check digit. Discovery learns each conversion from the values; questions follow
// the links both ways through it; a value that does not fit its side's format is a gap, never a guess.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { listRelationships, markRelationshipsStale } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { checkDigit } from '../../src/utils/keyFormat.util.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const PARTS = Array.from({ length: 300 }, (_, i) => ({ part_number: `PN-${pad(i + 1, 5)}`, name: `Housing ${i + 1}` }));
const BODIES = Array.from({ length: 60 }, (_, i) => `501234${pad(100_001 + i, 6)}`);
const ITEMS = BODIES.map((b, i) => ({ ean: b + checkDigit(b, 'gs1'), description: `Sealant ${i + 1}` }));
// A bill of materials over the first forty parts: part k is made of parts 2k and 2k+1, five levels deep, and part 40 is
// (wrongly) listed as made of part 1, a loop.
const BOM = [
  ...Array.from({ length: 20 }, (_, i) => i + 1).flatMap((k) => [2 * k, 2 * k + 1].filter((c) => c <= 40).map((c) => ({ parent_part: PARTS[k - 1]!.part_number, child_part: PARTS[c - 1]!.part_number }))),
  { parent_part: PARTS[39]!.part_number, child_part: PARTS[0]!.part_number },
].map((r, i) => ({ bom_line: `BL-${pad(i + 1, 4)}`, ...r, qty: String((i % 4) + 1) }));
// Stores are numbered within each site: a location is its site and its local number together (ENG-641).
const SITES = ['LEEDS', 'DERBY', 'BATH', 'YORK'];
const LOCATIONS = SITES.flatMap((site, s) => Array.from({ length: 50 }, (_, i) => ({ location_id: `LOC-${pad(s * 50 + i + 1, 3)}`, site, local_no: pad(i + 1, 3), name: `${site} bay ${pad(i + 1, 3)}` })));
// The factory writes the part as a bare number and the consumable without its check digit. One batch's part was keyed
// as "0042", which the factory's format never writes: a gap, not part 42. Each batch is stored at a site's local bay.
const BATCHES = Array.from({ length: 600 }, (_, i) => ({
  batch_id: `B-${pad(1_001 + i, 4)}`, part_number: i === 5 ? '0042' : String((i % 300) + 1), ean: BODIES[i % 60]!, line: `L${(i % 3) + 1}`,
  site: SITES[i % 4]!, local_no: pad((i % 50) + 1, 3),
}));

// Purchase lines from ten suppliers, each naming its part; each line also carries the supplier's own catalogue code.
type Line = { line_id: string; supplier_id: string; part_no: string; vendor_part: string; qty: string };
const lines = (switched: boolean): Line[] => Array.from({ length: 400 }, (_, i) => {
  const supplier = `SUP-${pad((i % 10) + 1, 3)}`;
  const part = PARTS[(i * 7) % 300]!.part_number;
  // The tenth supplier, switched, writes its catalogue code where the part number was and the part number beside it.
  const own = switched && supplier === 'SUP-010';
  return { line_id: `L-${pad(i + 1, 4)}`, supplier_id: supplier, part_no: own ? `KX-${pad(5_000 + i, 5)}` : part, vendor_part: own ? part : `V-${supplier}-${i}`, qty: String((i % 7) + 1) };
});
let LINES = lines(false);

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let manifest: OntologyManifest;
const systems: Record<string, string> = {};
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

const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
const prop = (object: string, name: string) => typeOf(object).properties.find((p) => p.apiName === name)!.identityId;
// The link a field holds into a kind of record: across systems by the object it names; within one by the link's ends.
const linkBy = (holderField: string, target: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField
  && (r.referencedObject === target || (r.referencedObject == null && [l.fromTypeId, l.toTypeId].includes(typeOf(target).id)))))!;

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

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/mes/batches': BATCHES, '/plm/parts': PARTS, '/plm/items': ITEMS, '/plm/locations': LOCATIONS, '/buy/lines': LINES, '/plm/bom': BOM } as Record<string, unknown>)[req.url!.split('?')[0]!];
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
      { name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('name')] },
      { name: 'items', identifier: ['ean'], source: rest('/items'), fields: [field('ean'), field('description')] },
      { name: 'bom', identifier: ['bom_line'], source: rest('/bom'), fields: [field('bom_line'), field('parent_part'), field('child_part'), field('qty')] },
      {
        name: 'locations', identifier: ['location_id'], uniqueKeys: [['site', 'local_no']], source: rest('/locations'),
        fields: [field('location_id'), field('site'), field('local_no'), field('name')],
      },
    ]],
    ['mes', [{
      name: 'batches', identifier: ['batch_id'], source: rest('/batches'),
      fields: [field('batch_id'), field('part_number'), field('ean'), field('line'), field('site'), field('local_no')],
    }]],
    ['buy', [{
      name: 'lines', identifier: ['line_id'], source: rest('/lines'),
      fields: [field('line_id'), field('supplier_id'), field('part_no'), field('vendor_part'), field('qty')],
    }]],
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

describe('key transforms (CH-78)', () => {
  test('discovery learns how each key converts, from the values, and the map and the route keep it', async () => {
    const patterns = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns;
    const part = patterns.find((p) => p.holder.field === 'part_number' && p.target.object === 'parts')!;
    assert.ok(part !== undefined, 'the bare part number is found to name a part');
    assert.equal(part.state, 'inferred', 'proposed, never fact until tested');
    assert.deepEqual(part.keyTransform, { kind: 'numbered', holder: { prefix: '', suffix: '', width: 0, check: null }, target: { prefix: 'PN-', suffix: '', width: 5, check: null } });
    const item = patterns.find((p) => p.holder.field === 'ean' && p.target.object === 'items')!;
    assert.equal(item.keyTransform?.kind === 'numbered' && item.keyTransform.target.check, 'gs1', 'the catalogue carries a GS1 check digit the factory leaves off');
    assert.deepEqual(linkBy('part_number', 'parts').routes[0]!.keyTransform, part.keyTransform, 'the route converts as the map learned');
    assert.ok(!patterns.some((p) => p.holder.field === 'ean' && p.target.object === 'parts'), 'a barcode is never read as a part number');
  });

  test('a question follows the link from the batch: tested first, each batch its part, a stray value a gap', async () => {
    const chosen = ['B-1001', 'B-1004', 'B-1006', 'B-1300'];
    const out = await across('batches', 'parts', linkBy('part_number', 'parts'), { object: 'batches', field: 'batch_id', values: chosen }, [['batches', 'batch_id'], ['parts', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['batch_id']), linked(o, 'name')]));
    assert.deepEqual(by.get('B-1001'), ['Housing 1']);
    assert.deepEqual(by.get('B-1004'), ['Housing 4']);
    assert.deepEqual(by.get('B-1300'), ['Housing 300']);
    assert.deepEqual(by.get('B-1006'), [], '"0042" is not how the factory writes 42: no part, never a guess');
    const lineage = (out.result.lineage as { node: number; route: { validation?: unknown }[] }[]).find((l) => l.node === 1)!;
    assert.ok(lineage.route.every((hop) => hop.validation !== undefined), 'the link was proven against the source records before use');
  });

  test('and back from the part: its key converted to the factory\'s form to read the batches holding it', async () => {
    const out = await across('parts', 'batches', linkBy('part_number', 'parts'), { object: 'parts', field: 'part_number', values: ['PN-00007', 'PN-00042'] }, [['parts', 'part_number'], ['batches', 'batch_id']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['part_number']), linked(o, 'batch_id')]));
    assert.deepEqual(by.get('PN-00007'), ['B-1007', 'B-1307']);
    assert.deepEqual(by.get('PN-00042'), ['B-1042', 'B-1342'], 'B-1006, keyed "0042", is not among them');
  });

  test('a check digit: the batch\'s consumable found in the catalogue by its full code', async () => {
    const out = await across('batches', 'items', linkBy('ean', 'items'), { object: 'batches', field: 'batch_id', values: ['B-1001', 'B-1061'] }, [['batches', 'batch_id'], ['items', 'description']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    for (const o of out.result.page.objects as Answer[]) assert.deepEqual(linked(o, 'description'), ['Sealant 1'], String(o.values['batch_id']));
  });
});

describe('a key of several fields (ENG-641)', () => {
  test('discovery finds the site and local number together naming a location, never either alone', async () => {
    const patterns = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns;
    const location = patterns.find((p) => p.target.object === 'locations')!;
    assert.ok(location !== undefined, 'the pair is found to name a location');
    assert.deepEqual([location.holder.field, location.target.field], ['site', 'site']);
    assert.deepEqual(location.extraKeyFields, [{ foreignKeyField: 'local_no', referencedField: 'local_no' }]);
    assert.equal(patterns.filter((p) => p.target.object === 'locations').length, 1, 'one link, not a link per field');
    assert.deepEqual(linkBy('site', 'locations').routes[0]!.extraKeyFields, location.extraKeyFields, 'the route reads both fields');
  });

  test('a question follows it both ways, each batch to its one location and each location to its batches', async () => {
    const link = linkBy('site', 'locations');
    const out = await across('batches', 'locations', link, { object: 'batches', field: 'batch_id', values: ['B-1001', 'B-1002', 'B-1051'] }, [['batches', 'batch_id'], ['locations', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['batch_id']), linked(o, 'name')]));
    assert.deepEqual(by.get('B-1001'), ['LEEDS bay 001']);
    assert.deepEqual(by.get('B-1002'), ['DERBY bay 002'], 'its own site\'s bay 002, not every site\'s');
    assert.deepEqual(by.get('B-1051'), ['BATH bay 001']);
    const back = await across('locations', 'batches', link, { object: 'locations', field: 'name', values: ['DERBY bay 002'] }, [['locations', 'name'], ['batches', 'batch_id']]);
    assert.equal(back.outcome, 'answer', JSON.stringify(back).slice(0, 600));
    if (back.outcome !== 'answer') return;
    const objects = back.result.page.objects as Answer[];
    assert.deepEqual(objects.map((o) => String(o.values['name'])), ['DERBY bay 002'], 'only the location asked about, though bay 002 is at every site');
    assert.deepEqual(linked(objects[0]!, 'batch_id'), ['B-1002', 'B-1102', 'B-1202', 'B-1302', 'B-1402', 'B-1502']);
  });
});

describe('a group keyed in another field (ENG-641)', () => {
  test('one supplier starts writing the part number elsewhere: the link holds for the rest, and that supplier\'s own key is learned and followed both ways', async () => {
    LINES = lines(true);
    await cell.client('connector-maintenance').call(markRelationshipsStale, {
      body: { connectionId: systems['buy']!, changes: [{ object: 'lines', field: 'part_no', kind: 'meaning_changed' }], recheck: false },
    }, cell.as(root));
    const link = linkBy('part_no', 'parts');
    const out = await across('lines', 'parts', link, { object: 'lines', field: 'line_id', values: ['L-0001', 'L-0010', 'L-0020'] }, [['lines', 'line_id'], ['parts', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const by = new Map((out.result.page.objects as Answer[]).map((o) => [String(o.values['line_id']), linked(o, 'name')]));
    assert.deepEqual(by.get('L-0001'), ['Housing 1'], 'the other suppliers\' lines by their part number, as before');
    assert.deepEqual(by.get('L-0010'), ['Housing 64'], 'the tenth supplier\'s lines by the field it now writes the part number in');
    assert.deepEqual(by.get('L-0020'), ['Housing 134']);
    const pattern = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns.find((p) => p.holder.field === 'part_no')!;
    assert.equal(pattern.state, 'validated');
    assert.deepEqual(pattern.keyConditions, [{ whenField: 'supplier_id', values: ['SUP-010'], field: 'vendor_part' }], 'learned, and held on the map');
    const back = await across('parts', 'lines', link, { object: 'parts', field: 'part_number', values: ['PN-00001', 'PN-00064'] }, [['parts', 'part_number'], ['lines', 'line_id']]);
    assert.equal(back.outcome, 'answer', JSON.stringify(back).slice(0, 600));
    if (back.outcome !== 'answer') return;
    const parts = new Map((back.result.page.objects as Answer[]).map((o) => [String(o.values['part_number']), linked(o, 'line_id')]));
    assert.deepEqual(parts.get('PN-00001'), ['L-0001', 'L-0301']);
    assert.deepEqual(parts.get('PN-00064'), ['L-0010', 'L-0310'], 'found through the tenth supplier\'s own field');
  });

  test('when that supplier goes back to the usual field, the condition is dropped', async () => {
    LINES = lines(false);
    await cell.client('connector-maintenance').call(markRelationshipsStale, {
      body: { connectionId: systems['buy']!, changes: [{ object: 'lines', field: 'part_no', kind: 'meaning_changed' }], recheck: false },
    }, cell.as(root));
    const out = await across('lines', 'parts', linkBy('part_no', 'parts'), { object: 'lines', field: 'line_id', values: ['L-0010'] }, [['lines', 'line_id'], ['parts', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(linked((out.result.page.objects as Answer[])[0]!, 'name'), ['Housing 64']);
    const pattern = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns.find((p) => p.holder.field === 'part_no')!;
    assert.equal(pattern.keyConditions, null);
  });
});

describe('a hierarchy (ENG-641)', () => {
  test('a bill of materials\' two links into parts are measured as a hierarchy when one is proven: how deep, and its loop', async () => {
    const out = await across('bom', 'parts', linkBy('child_part', 'parts'), { object: 'bom', field: 'bom_line', values: ['BL-0001', 'BL-0002'] }, [['bom', 'bom_line'], ['parts', 'name']]);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    const pattern = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns.find((p) => p.holder.object === 'bom' && p.holder.field === 'child_part')!;
    assert.equal(pattern.state, 'validated');
    assert.deepEqual(pattern.hierarchy, { via: 'pairs', partnerField: 'parent_part', levels: 5, deeper: false, cycles: 1, records: 40, whole: true });
  });
});
