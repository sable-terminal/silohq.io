// C.H.A.O.S stage 4 (ENG-640): the specification's DCL acceptance test, on synthetic data.
//
// Three systems, as a manufacturer might hold them, none declaring a key into another: a manufacturing system's 6,000
// batches (each holding its part's number, the plant it was made in, and a drawing reference), a product system's parts
// (each holding its PAD), and a documents system's PADs. Discovery finds the links from the values; a DCL for a list of
// batches is a structured plan from batch to part to PAD, with no model in it. Background tests are off, so the first
// DCL is the one that proves its links. The specification's checklist:
//   [x] every value matches the known DCL;            [x] every gap is shown, never guessed;
//   [x] every value shows its source and route;       [x] a group following a second pattern is separated;
//   [x] a source change that breaks a pattern is detected and the output it affects is flagged;
//   [x] a second DCL needs fewer reads of the sources than the first;
//   [x] a reader without access to one system learns nothing restricted from the result;
//   [x] a high-confidence link that is wrong is caught before it reaches a DCL.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { listRelationshipChains, listRelationships, markRelationshipsStale } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w = 4) => String(n).padStart(w, '0');
const PARTS = Array.from({ length: 200 }, (_, i) => ({ part_number: `PN-${pad(i + 1)}`, pad_ref: `PAD-${pad(i + 1)}`, name: `Bracket ${i + 1}` }));
let PADS = PARTS.map((p, i) => ({ pad_id: p.pad_ref, revision: ['A', 'B', 'C'][i % 3]!, status: 'approved' }));
type Batch = { batch_id: string; part_ref: string; plant: string; drawing_ref: string };
// The drawing reference looks like a part number in the first 5,000 batches (all discovery reads) and is a drawing number
// after, one that sorts before every part number: a test reading one end of the values in sort order never meets them
// (ENG-640 found that on its trap company), so this one is read across the whole object.
const batches = (partOf: (i: number) => string): Batch[] => Array.from({ length: 6_000 }, (_, i) => ({
  batch_id: `B-${pad(10_001 + i, 5)}`, part_ref: partOf(i), plant: `P${(i % 4) + 1}`,
  drawing_ref: i < 5_000 ? PARTS[i % 200]!.part_number : `DRG-${pad(70_000 + i, 5)}`,
}));
// One batch names a part the product system does not hold: a gap, never filled.
let BATCHES = batches((i) => (i === 7 ? 'PN-9999' : PARTS[i % 200]!.part_number));

let api: Server;
let reads = 0;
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
const linkBy = (holderField: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField))!;
const CHOSEN = [0, 1, 2, 3, 7, 11, 40, 123, 2_047, 4_999].map((i) => BATCHES[i]!.batch_id);

/** The DCL for these batches: each batch's part and that part's PAD, as a plan from batch to part to PAD. */
function dcl(who: Signed, batchIds: readonly string[], partLink = 'part_ref') {
  const toPart = linkBy(partLink);
  const toPad = linkBy('pad_ref');
  return cell.client('compile').call(runPlan, {
    body: {
      plan: {
        schemaVersion: '1', ontologyVersionId: manifest.version.id,
        nodes: [
          { objectTypeId: typeOf('batches').id, filters: [{ property: prop('batches', 'batch_id'), op: 'in', value: { param: 'p0' } }] },
          { objectTypeId: typeOf('parts').id, filters: [] },
          { objectTypeId: typeOf('pads').id, filters: [] },
        ],
        hops: [
          { from: 0, to: 1, linkTypeId: toPart.id, routeId: toPart.routes[0]!.id },
          { from: 1, to: 2, linkTypeId: toPad.id, routeId: toPad.routes[0]!.id },
        ],
        select: [
          { node: 0, property: prop('batches', 'batch_id') }, { node: 1, property: prop('parts', 'part_number') },
          { node: 2, property: prop('pads', 'pad_id') }, { node: 2, property: prop('pads', 'revision') },
        ],
        sort: [],
      },
      parameters: { p0: [...batchIds] }, trigger: 'structured', useCache: false,
    },
  }, cell.as(who));
}

type Row = { batch: string; part: string | null; pad: string | null; revision: string | null };
/** The DCL's rows from an answer: a batch with no part, or a part with no PAD, shows none, never a guess. */
function rowsOf(objects: { values: Record<string, unknown>; links?: Record<string, { values: Record<string, unknown>; links?: Record<string, unknown[]> }[]> }[]): Row[] {
  return objects.map((o) => {
    const part = Object.values(o.links ?? {}).flat()[0];
    const padOf = part === undefined ? undefined : (Object.values(part.links ?? {}).flat()[0] as { values: Record<string, unknown> } | undefined);
    return {
      batch: String(o.values['batch_id']), part: part === undefined ? null : String(part.values['part_number']),
      pad: padOf === undefined ? null : String(padOf.values['pad_id']), revision: padOf === undefined ? null : String(padOf.values['revision']),
    };
  }).sort((a, b) => a.batch.localeCompare(b.batch));
}
/** The known DCL, computed from the systems' records. */
function known(batchIds: readonly string[]): Row[] {
  return batchIds.map((id) => {
    const b = BATCHES.find((x) => x.batch_id === id)!;
    const part = PARTS.find((p) => p.part_number === b.part_ref);
    const padRow = part === undefined ? undefined : PADS.find((p) => p.pad_id === part.pad_ref);
    return { batch: id, part: part?.part_number ?? null, pad: padRow?.pad_id ?? null, revision: padRow?.revision ?? null };
  }).sort((a, b) => a.batch.localeCompare(b.batch));
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    reads += 1;
    const rows = ({ '/mes/batches': BATCHES, '/plm/parts': PARTS, '/docs/pads': PADS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  // The first DCL proves its links: nothing is tested in the background here.
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  for (const [slug, objects] of [
    ['docs', [{ name: 'pads', identifier: ['pad_id'], source: rest('/pads'), fields: [field('pad_id'), field('revision'), field('status')] }]],
    ['plm', [{ name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('pad_ref'), field('name')] }]],
    ['mes', [{ name: 'batches', identifier: ['batch_id'], source: rest('/batches'), fields: [field('batch_id'), field('part_ref'), field('plant'), field('drawing_ref')] }]],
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

describe('the DCL acceptance test (ENG-640)', () => {
  test('the DCL matches the known one, shows every gap, names each value\'s source and route, and a second DCL reads the sources less', async () => {
    reads = 0;
    const first = await dcl(root, CHOSEN);
    const firstReads = reads;
    assert.equal(first.outcome, 'answer', JSON.stringify(first).slice(0, 600));
    if (first.outcome !== 'answer') return;
    assert.deepEqual(rowsOf(first.result.page.objects as never), known(CHOSEN), 'every value is the known DCL\'s');
    const gap = rowsOf(first.result.page.objects as never).find((r) => r.batch === BATCHES[7]!.batch_id)!;
    assert.deepEqual([gap.part, gap.pad], [null, null], 'a batch naming a part the product system lacks shows none, never a guess');
    for (const node of [1, 2]) {
      const lineages = first.result.lineage as { node: number; sources: { connectionId: string }[]; route: { validation?: unknown }[] }[];
      const lineage = lineages.find((l) => l.node === node)!;
      assert.equal(lineage.sources[0]!.connectionId, node === 1 ? systems['plm'] : systems['docs'], 'each value names its system');
      assert.ok(lineage.route.every((hop) => hop.validation !== undefined), 'and the proven link each hop crossed');
    }
    reads = 0;
    const second = await dcl(root, CHOSEN);
    assert.equal(second.outcome, 'answer');
    assert.ok(reads < firstReads, `the second DCL reads the sources ${reads} times, the first ${firstReads}: its links stand proven`);
    // CH-79 (ENG-641): the route batch → part → PAD is kept as a chain proven end to end, each use counted.
    const chain = (await gateway.call(listRelationshipChains, { query: {} }, cell.as(root))).chains
      .find((c) => c.hops.map((h) => h.toTypeId).join() === [typeOf('parts').id, typeOf('pads').id].join())!;
    assert.ok(chain !== undefined, 'the chain is on the map');
    assert.equal(chain.hops[0]!.fromTypeId, typeOf('batches').id);
    assert.equal(chain.stands, true);
    assert.equal(chain.multiplies, false, 'one PAD for each batch');
    assert.ok(chain.uses >= 2, `used by both DCLs (${chain.uses})`);
  });

  test('a high-confidence link that is wrong is caught before it reaches a DCL: D408 applied it, the test rejects it', async () => {
    const drawing = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns.find((p) => p.holder.field === 'drawing_ref')!;
    assert.ok(drawing.confidence !== null && drawing.confidence >= 0.85, `discovery scored it ${drawing.confidence}: D408 would have used it as fact`);
    assert.ok(linkBy('drawing_ref') !== undefined, 'it is in the ontology, as D408 left it');
    const out = await dcl(root, CHOSEN, 'drawing_ref');
    assert.equal(out.outcome, 'refusal');
    if (out.outcome !== 'refusal') return;
    assert.equal(out.refusal.code, 'query.link_failed');
    // 1,200 values (200 part numbers, 1,000 drawing numbers): 1,000 spread across them are tested, not one end.
    const caught = /did not hold when tested against its source records: only (\d+) of 1000 values in batches\.drawing_ref are parts\.part_number keys/.exec(out.refusal.reason);
    assert.ok(caught !== null, out.refusal.reason);
    assert.ok(Number(caught[1]) > 0 && Number(caught[1]) < 300, `the part numbers among them are found and the drawing numbers are not (${caught[1]})`);
  });

  test('a reader without access to the documents system learns nothing of the PADs from a DCL', async () => {
    const reader = await cell.member('reader@acme.example', 'Member');
    for (const slug of ['mes', 'plm']) {
      await gateway.call(grantConnection, { body: { connectionId: systems[slug]!, grantee: { kind: 'membership', id: reader.membershipId }, access: 'read' } }, keyed(root));
    }
    const out = await dcl(reader, CHOSEN);
    assert.equal(out.outcome, 'refusal', JSON.stringify(out).slice(0, 400));
    assert.doesNotMatch(JSON.stringify(out), /PAD-\d/, 'no PAD is named');
  });

  test('one plant\'s batches start holding drawing numbers: that group is separated, the rest of the DCL stands', async () => {
    BATCHES = batches((i) => (i % 4 === 3 ? `DWG-${pad(90_000 + i, 5)}` : i === 7 ? 'PN-9999' : PARTS[i % 200]!.part_number));
    await cell.client('connector-maintenance').call(markRelationshipsStale, {
      body: { connectionId: systems['mes']!, changes: [{ object: 'batches', field: 'part_ref', kind: 'meaning_changed' }], recheck: false },
    }, cell.as(root));
    const out = await dcl(root, CHOSEN);
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(rowsOf(out.result.page.objects as never), known(CHOSEN), 'the other plants\' batches as before; plant 4\'s show no part, never a guess');
    const partRef = (await gateway.call(listRelationships, { query: { limit: 100 } }, cell.as(root))).patterns.find((p) => p.holder.field === 'part_ref')!;
    assert.match(partRef.statement!, /except for one group of batches\.plant/);
  });

  test('a source change that breaks a link is detected, and the DCL it affects is flagged, not answered', async () => {
    const before = PADS;
    PADS = PADS.map((p) => ({ ...p, pad_id: p.pad_id.replace('PAD-', 'PD-') }));
    try {
      await cell.client('connector-maintenance').call(markRelationshipsStale, {
        body: { connectionId: systems['docs']!, changes: [{ object: 'pads', field: 'pad_id', kind: 'rename' }], recheck: false },
      }, cell.as(root));
      const out = await dcl(root, CHOSEN.slice(0, 3));
      assert.equal(out.outcome, 'refusal');
      if (out.outcome !== 'refusal') return;
      assert.match(out.refusal.reason, /"has parts"|"has/);
      assert.match(out.refusal.reason, /only 0 of the 200 values in parts\.pad_ref are pads\.pad_id keys/);
      const chain = (await gateway.call(listRelationshipChains, { query: {} }, cell.as(root))).chains
        .find((c) => c.hops.map((h) => h.toTypeId).join() === [typeOf('parts').id, typeOf('pads').id].join())!;
      assert.equal(chain.stands, false, 'a chain with a link that no longer holds is not offered (CH-79)');
    } finally {
      PADS = before;
    }
  });
});
