// Measurement plans and runs (D315), through the real processes: a part's scan (a binary PLY in a
// media set, linked to the part) aligned by its datums and measured against its plan, the results
// written as rows into the plan's Import Silo source (objects the customer maps to the part), the
// run keeping counts only; the deviation view worked out again when asked; an output Silo short of
// the scan's markings refused; and two plates mated, each aligned by its own plan and placed in the
// assembly, their gaps and shims at each fastener written likewise.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { addMediaItem, createMediaSet, linkMediaItem } from '../../src/contracts/files/media.contract.ts';
import { getMediaItemPoints } from '../../src/contracts/files/mediaPoints.contract.ts';
import { applyMarking, createMarking, grantClearance } from '../../src/contracts/policy/governance.contract.ts';
import { createImportSilo, createSource } from '../../src/contracts/siloes/import.contract.ts';
import {
  createMeasurementPlan, listMeasurementRuns, readMeasurementView, runMeasurement, type MeasurementPlanView,
} from '../../src/contracts/workspace/metrology.contract.ts';
import { inTx } from '../db/harness.helper.ts';
import { moved, PART_FEATURES, PLATE_FEATURES, plyOf, rotation, scanPart, scanPlate } from '../fixtures/parts.fixture.ts';
import { createFilesCell, invoiceType, type FilesCell } from './scheduler.helper.ts';

let f: FilesCell;
let invoices = '';
let outputSilo = '';
let outputSource = '';
let mediaSetId = '';
let partPlan: MeasurementPlanView;
const objectOf = new Map<string, string>();
const items = new Map<string, string>();

const add = async (name: string, bytes: Buffer, invoiceKey: string, setId = mediaSetId) => {
  const item = await f.gateway.call(addMediaItem, { params: { mediaSetId: setId }, body: { name, contentBase64: bytes.toString('base64') } }, f.keyed(f.root));
  await f.gateway.call(linkMediaItem, { params: { mediaSetId: setId, itemId: item.id }, body: { objectTypeId: invoices, objectId: objectOf.get(invoiceKey)! } }, f.cell.as(f.root));
  items.set(name, item.id);
  return item;
};
const scanOf = (name: string, invoiceKey: string, setId = mediaSetId) => ({ objectId: objectOf.get(invoiceKey)!, mediaSetId: setId, itemId: items.get(name)! });
/** The CSV a run wrote, as rows by header. */
const written = async (siloFileId: string) => {
  const key = f.siloesStore.keys('siloes').find((k) => k.endsWith(siloFileId))!;
  const [header, ...lines] = (await f.siloesStore.get('siloes', key as never)).toString('utf8').trim().split('\n');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [header!.split(',')[i]!, v])));
};
const output = () => ({ siloId: outputSilo, sourceId: outputSource, filename: 'measurements.csv' });

before(async () => {
  f = await createFilesCell({ siloes: true });
  await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [f.cell.org]));
  const scans = (await f.gateway.call(createImportSilo, { body: { name: 'Scans', purpose: 'Part scans', retentionDays: 365 } }, f.keyed(f.root))).id;
  outputSilo = (await f.gateway.call(createImportSilo, { body: { name: 'Measurements', purpose: 'Metrology results', retentionDays: 365 } }, f.keyed(f.root))).id;
  outputSource = (await f.gateway.call(createSource, { params: { siloId: outputSilo }, body: { kind: 'upload' } }, f.cell.as(f.root))).id;
  mediaSetId = (await f.gateway.call(createMediaSet, { body: { name: 'Part scans', siloId: scans } }, f.keyed(f.root))).id;
  invoices = invoiceType(f.manifest);
  const out = await f.cell.client('workspace').call(runPlan, {
    body: {
      plan: { schemaVersion: '1', ontologyVersionId: f.manifest.version.id, nodes: [{ objectTypeId: invoices, filters: [] }], hops: [], select: [{ node: 0, property: f.prop('invoice_id') }], sort: [] },
      parameters: {}, trigger: 'structured', useCache: false,
    },
  }, f.cell.as(f.root));
  if (out.outcome !== 'answer') throw new Error(JSON.stringify(out));
  for (const o of out.result.page.objects) objectOf.set(String(o.values['invoice_id']), o.id);
  // The part as scanned: a little turned and shifted on the fixture.
  await add('part-17.ply', plyOf(moved(scanPart(7), { r: rotation([0.3, -0.2, 1], 0.4), t: [0.35, -0.2, 0.15] })), objectOf.keys().next().value!);
});

after(async () => {
  await f?.close();
});

describe('a part plan', () => {
  test('its datums must be features of it; a primary datum is not a sphere', async () => {
    await assert.rejects(f.gateway.call(createMeasurementPlan, {
      body: { name: 'Bad', objectTypeId: invoices, document: { kind: 'part', features: PART_FEATURES, datums: ['a', 'zz'], output: output() } },
    }, f.keyed(f.root)), { code: 'workspace.measurement_datum_unknown' });
    partPlan = await f.gateway.call(createMeasurementPlan, {
      body: { name: 'Bracket 17', objectTypeId: invoices, document: { kind: 'part', features: PART_FEATURES, datums: ['a', 'b', 'c'], output: output() } },
    }, f.keyed(f.root));
    assert.equal(partPlan.kind, 'part');
  });

  test('a scan aligned by its datums and measured: hole 2 off position, the boss large; rows written for each feature; the run keeps counts', async () => {
    const first = objectOf.keys().next().value!;
    const run = await f.gateway.call(runMeasurement, { params: { planId: partPlan.id }, body: { scan: scanOf('part-17.ply', first) } }, f.keyed(f.root));
    assert.equal(run.status, 'completed', JSON.stringify(run));
    assert.equal(run.alignment?.by, 'datums');
    const byKey = new Map(run.results!.map((r) => [r.key, r]));
    assert.equal(byKey.get('hole_2')!.checks.find((c) => c.tolerance === 'position')!.ok, false);
    assert.equal(byKey.get('boss')!.checks.find((c) => c.tolerance === 'size')!.ok, false);
    assert.equal(byKey.get('hole_1')!.ok, true);
    assert.deepEqual([run.measured, run.passed, run.failedChecks, run.notMeasured], [6, 2, 2, 0], 'the datum planes have no tolerance but a\'s flatness');
    const rows = await written(run.siloFileId!);
    assert.equal(rows.length, 6);
    const hole2 = rows.find((r) => r['feature'] === 'hole_2')!;
    assert.deepEqual([hole2['part_object_id'], hole2['position_ok'], hole2['ok'], hole2['run_id']], [objectOf.get(first), 'false', 'false', run.id]);
    assert.ok(Math.abs(Number(hole2['true_position']) - 2 * Math.hypot(0.1, 0.05)) < 0.01);
    // Kept: counts and the file, never a figure.
    const listed = (await f.gateway.call(listMeasurementRuns, { params: { planId: partPlan.id } }, f.cell.as(f.root))).runs[0]!;
    assert.deepEqual([listed.id, listed.results, listed.passed], [run.id, undefined, 2]);
    const { rows: kept } = await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query('select * from workspace.measurement_runs where id = $1', [run.id]));
    assert.ok(!JSON.stringify(kept[0]).includes('0.22'), 'no measured figure in the run');
  });

  test('a scan not linked to the part is refused; the deviation view aligned again, the boss\'s points standing proud', async () => {
    const [, second] = [...objectOf.keys()];
    await assert.rejects(f.gateway.call(runMeasurement, { params: { planId: partPlan.id }, body: { scan: scanOf('part-17.ply', second!) } }, f.keyed(f.root)),
      { code: 'workspace.measurement_scan_not_linked' });
    const view = await f.gateway.call(readMeasurementView, { params: { planId: partPlan.id }, body: { scan: scanOf('part-17.ply', objectOf.keys().next().value!) } }, f.cell.as(f.root));
    const dev = new Float32Array(Buffer.from(view.deviations, 'base64').buffer.slice(0));
    assert.equal(dev.length, view.count);
    const positions = new Float32Array(Buffer.from(view.positions, 'base64').buffer.slice(0));
    assert.equal(positions.length, view.count * 3);
    const taken = [...dev].filter((v) => !Number.isNaN(v));
    assert.ok(taken.length > 1000);
    assert.ok(view.scale > 0);
  });

  test('an output Silo that does not carry the scan\'s marking: the run fails and says so', async () => {
    const marking = (await f.gateway.call(createMarking, { body: { name: 'Defence', kind: 'compartment' } }, f.cell.as(f.root))).id;
    await f.gateway.call(grantClearance, { body: { markingId: marking, holder: { kind: 'membership', id: f.root.membershipId } } }, f.cell.as(f.root));
    const marked = (await f.gateway.call(createImportSilo, { body: { name: 'Marked scans', purpose: 'Defence part scans', retentionDays: 365 } }, f.keyed(f.root))).id;
    await f.gateway.call(applyMarking, { body: { markingId: marking, resource: { type: 'silo', id: marked } } }, f.cell.as(f.root));
    const set = (await f.gateway.call(createMediaSet, { body: { name: 'Marked scans', siloId: marked } }, f.keyed(f.root))).id;
    const [, second] = [...objectOf.keys()];
    await add('part-18.ply', plyOf(scanPart(8)), second!, set);
    const run = await f.gateway.call(runMeasurement, { params: { planId: partPlan.id }, body: { scan: scanOf('part-18.ply', second!, set) } }, f.keyed(f.root));
    assert.deepEqual([run.status, run.failure], ['failed', 'the output Silo does not carry every marking the scan carries']);
  });
});

describe('a scan drawn in the browser', () => {
  test('its points from the middle of its bounds, as 32-bit floats; shaded by height where it has no colour; only for a point cloud', async () => {
    const id = items.get('part-17.ply')!;
    const drawn = await f.gateway.call(getMediaItemPoints, { params: { mediaSetId, itemId: id } }, f.cell.as(f.root));
    assert.equal(drawn.format, 'ply');
    assert.ok(drawn.shown > 1000 && drawn.shown === drawn.total && drawn.thinnedBy === 1, JSON.stringify({ shown: drawn.shown, total: drawn.total }));
    const raw = Buffer.from(drawn.positions, 'base64');
    assert.equal(raw.length, drawn.shown * 12);
    const xs = Array.from({ length: drawn.shown }, (_, i) => raw.readFloatLE(i * 12));
    const half = (drawn.bounds.max[0] - drawn.bounds.min[0]) / 2;
    assert.ok(Math.abs(Math.min(...xs) + half) < 1e-3 && Math.abs(Math.max(...xs) - half) < 1e-3, 'centred on the middle of the bounds');
    assert.equal(drawn.colours, null);
    const pdfSet = await f.gateway.call(addMediaItem, { params: { mediaSetId }, body: { name: 'not-a-scan.pdf', contentBase64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64') } }, f.keyed(f.root));
    await assert.rejects(f.gateway.call(getMediaItemPoints, { params: { mediaSetId, itemId: pdfSet.id } }, f.cell.as(f.root)), /not a point cloud/);
  });
});

describe('an assembly plan', () => {
  test('two plates, each aligned by its own plan and placed in the assembly: the gap at each fastener and its shim, written as rows', async () => {
    const plate = await f.gateway.call(createMeasurementPlan, {
      body: { name: 'Plate', objectTypeId: invoices, document: { kind: 'part', features: PLATE_FEATURES, datums: ['a', 'b', 'c'], output: output() } },
    }, f.keyed(f.root));
    const keys = [...objectOf.keys()];
    await add('plate-1.ply', plyOf(scanPlate(11, () => 0)), keys[0]!);
    await add('plate-2.ply', plyOf(moved(scanPlate(12, (x) => 0.002 * x), { r: rotation([0, 0, 1], 0.2), t: [0.2, 0.1, 0] })), keys[1]!);
    const assembly = await f.gateway.call(createMeasurementPlan, {
      body: {
        name: 'Plate stack', objectTypeId: invoices,
        document: {
          kind: 'assembly',
          parts: [{ planId: plate.id, placement: { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] } }, { planId: plate.id, placement: { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0.1] } }],
          fasteners: [10, 40, 80, 110].map((x, i) => ({ key: `bolt_${i + 1}`, position: [x, 20, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number] })),
          radius: 6, depth: 2, nominalGap: 0.1, shimStep: 0.05, output: output(),
        },
      },
    }, f.keyed(f.root));
    const run = await f.gateway.call(runMeasurement, {
      params: { planId: assembly.id }, body: { scans: [scanOf('plate-1.ply', keys[0]!), scanOf('plate-2.ply', keys[1]!)] },
    }, f.keyed(f.root));
    assert.equal(run.status, 'completed', JSON.stringify(run));
    const expected = [0.12, 0.18, 0.26, 0.32];
    run.gaps!.forEach((g, i) => assert.ok(Math.abs(g.gap! - expected[i]!) < 0.01, `${g.key}: ${g.gap} against ${expected[i]}`));
    assert.deepEqual(run.gaps!.map((g) => g.shim), [0.05, 0.1, 0.2, 0.25]);
    const rows = await written(run.siloFileId!);
    assert.deepEqual(rows.map((r) => [r['fastener'], r['shim']]), [['bolt_1', '0.05'], ['bolt_2', '0.1'], ['bolt_3', '0.2'], ['bolt_4', '0.25']]);
  });
});
