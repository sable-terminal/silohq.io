// Exporting a canvas view (spec 29.10): drawn for its exporter now, a PDF in Files printed with
// when it was computed, the state age of each source, its markings, its flags and the count
// not placed; a list layout prints as a table; a layout not drawn yet is refused, naming it.
// A DXF (D355) is the same drawing as CAD line work; over a plan registered from a drawing, on
// that drawing, in its coordinates; a plan's own markings travel with either. An IFC (D356) is a
// 3D canvas's model, each part saying which objects stand on it, the model's markings with it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { completeImageExport, exportCanvasView, getRenderJob, saveCanvasView } from '../../src/contracts/canvas-layout/canvasView.contract.ts';
import { downloadFile, type FileView } from '../../src/contracts/files/file.contract.ts';
import { saveObjectSet } from '../../src/contracts/ontology/objectSet.contract.ts';
import { registerAssetModel, registerSpatialPlan, setSpatialAnchor } from '../../src/contracts/canvas-layout/spatial.contract.ts';
import { createMarking, grantClearance } from '../../src/contracts/policy/governance.contract.ts';
import { createImportSilo, createSource, uploadFile } from '../../src/contracts/siloes/import.contract.ts';
import { flattenDrawing, readDxf } from '../../src/utils/dxf.util.ts';
import { readIfc } from '../../src/utils/ifc.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createFilesCell, invoiceType, type FilesCell } from './scheduler.helper.ts';

let f: FilesCell;
let setId = '';

const canvas = async (name: string, layoutKind: string) => (await f.gateway.call(saveCanvasView, {
  body: { canvasScope: 'set', objectSetId: setId, name, layoutKind } as never,
}, f.keyed(f.member))).id;
const exportOf = (canvasViewId: string) => f.gateway.call(exportCanvasView, { params: { canvasViewId }, body: {} }, f.keyed(f.member));
/** The page content of a PDF, inflated. */
async function pages(file: FileView): Promise<string> {
  const pdf = Buffer.from((await f.gateway.call(downloadFile, { params: { fileId: file.id } }, f.cell.as(f.member))).content, 'base64');
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  const text = pdf.toString('latin1');
  return [...text.matchAll(/<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)]
    .map((m) => inflateSync(pdf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1]))).toString('latin1')).join('\n');
}

before(async () => {
  f = await createFilesCell({ canvas: true, siloes: true });
  setId = (await f.gateway.call(saveObjectSet, { body: {
    name: 'Invoices', definition: { kind: 'filter', base: { objectTypeId: invoiceType(f.manifest) }, predicate: { cel: 'true', properties: [] } },
  } }, f.keyed(f.member))).id;
});

after(async () => {
  await f?.close();
});

describe('exporting a canvas view (spec 29.10)', () => {
  test('a drawing in Files: computed time, state age by source, markings, flags, every object placed, provenance to the view', async () => {
    const viewId = await canvas('Invoices drawn', 'graph_layered');
    const out = await exportOf(viewId);
    assert.equal(out.outcome, 'exported', JSON.stringify(out));
    const { file, placed, notPlaced } = out as { file: FileView; placed: number; notPlaced: number };
    assert.deepEqual([file.name, file.contentType, placed, notPlaced], ['Invoices drawn.pdf', 'application/pdf', 3, 0]);
    const content = await pages(file);
    for (const expected of ['(Markings: none)', 'computed at', 'State age by source: crm', 'Flags: 0 not placed', 'i1 \\(normal\\)']) {
      assert.ok(content.includes(expected), `prints ${expected}`);
    }
    const { rows } = await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query(
      'select source_kind, source_canvas_view_id from files.file_provenance where file_id = $1', [file.id]));
    assert.deepEqual(rows[0], { source_kind: 'canvas_view', source_canvas_view_id: viewId });
  });

  test('a list prints as a table; a map prints what it can place and says why not the rest; a 3D canvas is refused, naming its layout', async () => {
    const list = await exportOf(await canvas('Invoices listed', 'list'));
    assert.equal(list.outcome, 'exported');
    const content = await pages((list as { file: FileView }).file);
    assert.ok(content.includes('(Invoice number)') && content.includes('(i3)'), 'the table, headed by the type\'s title');
    // No Located property in the type's clone layout: nothing has a position, every invoice is counted as not placed.
    const mapped = await exportOf(await canvas('Invoices mapped', 'spatial_map'));
    assert.equal(mapped.outcome, 'exported');
    const { placed, notPlaced, file } = mapped as { placed: number; notPlaced: number; file: FileView };
    assert.deepEqual([placed, notPlaced > 0], [0, true]);
    const printed = await pages(file);
    assert.ok(printed.includes(`(Flags: ${notPlaced} not placed`) && printed.includes('Base map unavailable'), 'the count not placed, and the missing base map, printed');
    const modelled = await exportOf(await canvas('Invoices in 3D', 'spatial_3d'));
    assert.deepEqual([modelled.outcome, (modelled as { code: string }).code], ['refused', 'canvas.export_layout_unsupported']);
    void uuidv7;
  });
});

describe('a canvas as a DXF drawing (D355)', () => {
  const download = async (file: FileView) => Buffer.from((await f.gateway.call(downloadFile, { params: { fileId: file.id } }, f.cell.as(f.member))).content, 'base64');

  test('every object its state\'s shape and word, every link a line, what must travel with it at its head and above it', async () => {
    const out = await f.gateway.call(exportCanvasView, { params: { canvasViewId: await canvas('Invoices as lines', 'graph_layered') }, body: { format: 'dxf' } }, f.keyed(f.member));
    assert.equal(out.outcome, 'exported', JSON.stringify(out));
    const { file, placed } = out as { file: FileView; placed: number };
    assert.deepEqual([file.name, file.contentType, placed], ['Invoices as lines.dxf', 'image/vnd.dxf', 3]);
    const bytes = await download(file);
    assert.match(bytes.toString('latin1'), /^999\r\nExported by Silo\r\n999\r\nMarkings: none\r\n/, 'its markings in the head, first');
    const drawing = readDxf(bytes);
    const texts = (layer: string) => drawing.entities.filter((e) => e.layer === layer && e.kind === 'text').map((e) => (e as { value: string }).value);
    assert.equal(texts('SILO_STAMP')[0], 'Markings: none');
    assert.ok(texts('SILO_STAMP').some((t) => t.startsWith('State age by source: crm')) && texts('SILO_STAMP').some((t) => t === 'Flags: 0 not placed'));
    assert.deepEqual(texts('SILO_LABELS').sort(), ['i1 (normal)', 'i2 (normal)', 'i3 (normal)']);
    assert.equal(drawing.entities.filter((e) => e.layer === 'SILO_OBJECTS' && e.kind === 'circle').length, 3, 'a normal object is a circle');
    const list = await f.gateway.call(exportCanvasView, { params: { canvasViewId: await canvas('Invoices table', 'list') }, body: { format: 'dxf' } }, f.keyed(f.member));
    assert.deepEqual([list.outcome, (list as { code: string }).code], ['refused', 'canvas.export_layout_unsupported'], 'a list is a table, not a drawing');
  });

  test('over a drawing plan: the drawing whole, in its own coordinates, and the plan\'s marking on the DXF and the PDF alike', async () => {
    const marking = await f.gateway.call(createMarking, { body: { name: 'Site', kind: 'classification', rank: 1 } }, f.cell.as(f.root));
    for (const holder of [f.root, f.member]) {
      await f.gateway.call(grantClearance, { body: { markingId: marking.id, holder: { kind: 'membership', id: holder.membershipId } } }, f.cell.as(f.root));
    }
    await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [f.cell.org]));
    const siloId = (await f.gateway.call(createImportSilo, { body: { name: 'Drawings', purpose: 'Site drawings', retentionDays: 365 } }, f.keyed(f.root))).id;
    const sourceId = (await f.gateway.call(createSource, { params: { siloId }, body: { kind: 'upload' } }, f.cell.as(f.root))).id;
    const dxf = readFileSync(new URL('../fixtures/drawings/site.dxf', import.meta.url));
    const fileId = (await f.gateway.call(uploadFile, { params: { siloId, sourceId }, body: { filename: 'site.dxf', contentBase64: dxf.toString('base64') } }, f.keyed(f.root))).id;
    const plan = await f.gateway.call(registerSpatialPlan, { body: { siloFileId: fileId, name: 'Pump house', markingIds: [marking.id] } }, f.keyed(f.root));
    // The member's own set, over the plan: they hold its marking.
    const viewId = (await f.gateway.call(saveCanvasView, { body: { canvasScope: 'set', objectSetId: setId, name: 'Pump house', layoutKind: 'spatial_map', planId: plan.id } as never }, f.keyed(f.member))).id;

    const asDxf = await f.gateway.call(exportCanvasView, { params: { canvasViewId: viewId }, body: { format: 'dxf' } }, f.keyed(f.member));
    assert.equal(asDxf.outcome, 'exported', JSON.stringify(asDxf));
    const dxfFile = (asDxf as { file: FileView }).file;
    assert.deepEqual(dxfFile.markings.map((m) => m.name), ['Site'], 'the plan\'s marking travels with the file');
    const written = readDxf(await download(dxfFile));
    const original = readDxf(dxf);
    assert.equal(written.units.code, 4, 'in the drawing\'s own units');
    const inserts = written.entities.filter((e) => e.kind === 'insert' && e.block === 'PUMP') as { at: number[]; attributes: { value: string }[] }[];
    assert.deepEqual(inserts.map((e) => [e.at[0], e.at[1], e.attributes[0]?.value]), [[5000, 5000, 'P-101'], [15000, 5000, 'P-102']], 'the drawing whole, where it was');
    const [a, b] = [flattenDrawing(original).extent!, flattenDrawing(written).extent!];
    assert.ok(b[0] <= a[0] && b[1] <= a[1] && b[2] >= a[2] && b[3] > a[3], 'the drawing within, the stamp above it');
    assert.ok(written.entities.some((e) => e.layer === 'SILO_STAMP' && e.kind === 'text' && e.value === 'Markings: Site'));

    const asPdf = await f.gateway.call(exportCanvasView, { params: { canvasViewId: viewId }, body: { format: 'pdf' } }, f.keyed(f.member));
    assert.equal(asPdf.outcome, 'exported', JSON.stringify(asPdf));
    assert.deepEqual((asPdf as { file: FileView }).file.markings.map((m) => m.name), ['Site'], 'printed over the plan, the PDF carries the plan\'s marking too');
  });
});

describe('a 3D canvas as IFC (D356) and GLB (D357)', () => {
  test('the IFC the model came from, unchanged, each part saying which objects stand on it, the stamp on the project, the model\'s marking on the file', async () => {
    const marking = await f.gateway.call(createMarking, { body: { name: 'Plant', kind: 'classification', rank: 1 } }, f.cell.as(f.root));
    for (const holder of [f.root, f.member]) {
      await f.gateway.call(grantClearance, { body: { markingId: marking.id, holder: { kind: 'membership', id: holder.membershipId } } }, f.cell.as(f.root));
    }
    await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [f.cell.org]));
    const siloId = (await f.gateway.call(createImportSilo, { body: { name: 'Models', purpose: 'Building models', retentionDays: 365 } }, f.keyed(f.root))).id;
    const sourceId = (await f.gateway.call(createSource, { params: { siloId }, body: { kind: 'upload' } }, f.cell.as(f.root))).id;
    const ifc = readFileSync(new URL('../fixtures/buildings/pump-house-ifc4.ifc', import.meta.url));
    const fileId = (await f.gateway.call(uploadFile, { params: { siloId, sourceId }, body: { filename: 'pump-house.ifc', contentClass: 'asset_model', contentBase64: ifc.toString('base64') } }, f.keyed(f.root))).id;
    const model = await f.gateway.call(registerAssetModel, { body: { siloFileId: fileId, name: 'Pump house', markingIds: [marking.id] } }, f.keyed(f.root));
    const original = readIfc(ifc);
    const pump = original.model.elements.find((e) => e.tag === 'P-101')!;
    // Every invoice stands on the first pump.
    await f.gateway.call(setSpatialAnchor, { body: { assetModelId: model.id, objectTypeId: invoiceType(f.manifest), matchRule: 'true', modelNodeName: pump.globalId } }, f.keyed(f.root));
    const viewId = (await f.gateway.call(saveCanvasView, { body: { canvasScope: 'set', objectSetId: setId, name: 'Pump house', layoutKind: 'spatial_3d', assetModelId: model.id } as never }, f.keyed(f.member))).id;

    const out = await f.gateway.call(exportCanvasView, { params: { canvasViewId: viewId }, body: { format: 'ifc' } }, f.keyed(f.member));
    assert.equal(out.outcome, 'exported', JSON.stringify(out));
    const { file, placed, notPlaced } = out as { file: FileView; placed: number; notPlaced: number };
    assert.deepEqual([file.name, file.contentType, placed, notPlaced, file.markings.map((m) => m.name)], ['Pump house.ifc', 'application/x-step', 3, 0, ['Plant']]);
    const downloaded = Buffer.from((await f.gateway.call(downloadFile, { params: { fileId: file.id } }, f.cell.as(f.member))).content, 'base64');
    const written = readIfc(downloaded);
    for (const id of original.step.ids) assert.equal(written.step.text(id), original.step.text(id), `#${id} as it was`);
    const onPump = written.model.elements.find((e) => e.globalId === pump.globalId)!;
    assert.deepEqual([onPump.properties['Silo.Objects'], onPump.properties['Silo.Object count']], ['i1 (normal); i2 (normal); i3 (normal)', '3']);
    const stamp = written.step.ofType('IFCPROPERTYSET').map((id) => written.step.get(id)!).find((p) => p.args[2] === 'Silo export')!;
    const firstLine = written.step.get((stamp.args[4] as { id: number }[])[0]!.id)!;
    assert.equal((firstLine.args[2] as { value: string }).value, 'Markings: Plant', 'the markings first');

    // As a glTF binary (D357): the part the invoices stand on tinted by their state and naming them, the stamp in the asset.
    const asGlb = await f.gateway.call(exportCanvasView, { params: { canvasViewId: viewId }, body: { format: 'glb' } }, f.keyed(f.member));
    assert.equal(asGlb.outcome, 'exported', JSON.stringify(asGlb));
    const glbFile = (asGlb as { file: FileView }).file;
    assert.deepEqual([glbFile.name, glbFile.contentType, glbFile.markings.map((m) => m.name)], ['Pump house.glb', 'model/gltf-binary', ['Plant']]);
    const glb = Buffer.from((await f.gateway.call(downloadFile, { params: { fileId: glbFile.id } }, f.cell.as(f.member))).content, 'base64');
    const gltf = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as {
      asset: { copyright: string; extras: { silo: { stamp: string[] } } }; nodes: { name: string; mesh?: number; extras?: { siloObjects?: string[]; siloState?: string } }[];
      meshes: { primitives: { material: number }[] }[]; materials: { name: string }[];
    };
    assert.deepEqual([gltf.asset.copyright, gltf.asset.extras.silo.stamp[0]], ['Markings: Plant', 'Markings: Plant']);
    const pumpNode = gltf.nodes.find((n) => n.name === pump.globalId)!;
    assert.deepEqual([pumpNode.extras?.siloObjects, pumpNode.extras?.siloState], [['i1 (normal)', 'i2 (normal)', 'i3 (normal)'], 'normal']);
    assert.equal(gltf.materials[gltf.meshes[pumpNode.mesh!]!.primitives[0]!.material]!.name, 'state normal');
    assert.ok(gltf.nodes.filter((n) => n.name !== pump.globalId).every((n) => n.extras?.siloObjects === undefined), 'only the pump names objects');

    const flat = await f.gateway.call(exportCanvasView, { params: { canvasViewId: await canvas('Invoices flat', 'graph_layered') }, body: { format: 'ifc' } }, f.keyed(f.member));
    assert.deepEqual([flat.outcome, (flat as { code: string }).code], ['refused', 'canvas.export_layout_unsupported']);
  });
});

describe('PNG export from the exporter\'s own browser (D225)', () => {
  // A one-pixel PNG, as a browser would hand back.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  test('begun, it says what the image must print; the image comes back once and is filed as the exporter\'s export', async () => {
    const viewId = await canvas('Invoices as an image', 'graph_layered');
    const begun = await f.gateway.call(exportCanvasView, { params: { canvasViewId: viewId }, body: { format: 'png', width: 1200, height: 800 } }, f.keyed(f.member));
    assert.equal(begun.outcome, 'awaiting_image', JSON.stringify(begun));
    const { job, stamp } = begun as { job: { id: string; status: string; width: number }; stamp: { markings: string[]; sources: { name: string }[]; computedAt: string } };
    assert.deepEqual([job.status, job.width, stamp.markings, stamp.sources.map((x) => x.name)], ['queued', 1200, [], ['crm']]);
    assert.ok(Date.parse(stamp.computedAt) > 0);
    assert.equal((await f.gateway.call(getRenderJob, { params: { jobId: job.id } }, f.cell.as(f.member))).status, 'queued');

    const done = await f.gateway.call(completeImageExport, { params: { jobId: job.id }, body: { content: PNG } }, f.cell.as(f.member));
    assert.equal(done.outcome, 'exported', JSON.stringify(done));
    const file = (done as { file: FileView }).file;
    assert.deepEqual([file.name, done.job.status, done.job.fileId], ['Invoices as an image.png', 'completed', file.id]);
    const image = await f.gateway.call(downloadFile, { params: { fileId: file.id } }, f.cell.as(f.member));
    assert.deepEqual([image.contentType, image.content], ['image/png', PNG]);
    await assert.rejects(f.gateway.call(completeImageExport, { params: { jobId: job.id }, body: { content: PNG } }, f.cell.as(f.member)), { code: 'canvas.render_job_closed' });
  });

  test('only a PNG within the size the export was begun for, and only the exporter\'s own', async () => {
    const viewId = await canvas('Invoices again', 'graph_layered');
    const begun = await f.gateway.call(exportCanvasView, { params: { canvasViewId: viewId }, body: { format: 'png', width: 640, height: 480 } }, f.keyed(f.member));
    const jobId = (begun as { job: { id: string } }).job.id;
    await assert.rejects(f.gateway.call(completeImageExport, { params: { jobId }, body: { content: Buffer.from('<svg/>').toString('base64') } }, f.cell.as(f.member)),
      { code: 'canvas.image_invalid' });
    await assert.rejects(f.gateway.call(completeImageExport, { params: { jobId }, body: { content: PNG } }, f.cell.as(f.root)), { code: 'canvas.render_job_not_found' });
  });
});
