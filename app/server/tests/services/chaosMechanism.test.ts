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
import { listRelationships } from '../../src/contracts/ontology/relationshipMap.contract.ts';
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
// The factory writes the part as a bare number and the consumable without its check digit. One batch's part was keyed
// as "0042", which the factory's format never writes: a gap, not part 42.
const BATCHES = Array.from({ length: 600 }, (_, i) => ({
  batch_id: `B-${pad(1_001 + i, 4)}`, part_number: i === 5 ? '0042' : String((i % 300) + 1), ean: BODIES[i % 60]!, line: `L${(i % 3) + 1}`,
}));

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
const linkBy = (holderField: string, target: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField && r.referencedObject === target))!;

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
    const rows = ({ '/mes/batches': BATCHES, '/plm/parts': PARTS, '/plm/items': ITEMS } as Record<string, unknown>)[req.url!.split('?')[0]!];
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
    ]],
    ['mes', [{ name: 'batches', identifier: ['batch_id'], source: rest('/batches'), fields: [field('batch_id'), field('part_number'), field('ean'), field('line')] }]],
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
