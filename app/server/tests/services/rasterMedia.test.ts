// Rasters in media sets (D316), through the real processes: GeoTIFF and NITF kept as a raster kind,
// drawn into map tiles by the import worker once stored (an archive beside the file), a tile read
// back for a person who may see the set, elevation read at points and along a line for a DEM and
// refused for imagery, a raster with no georeference failed with the reason, nothing for someone the
// set is not shared with, and the tiles gone with the file.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { addMediaItem, createMediaSet, listMediaItems, removeMediaItem } from '../../src/contracts/files/media.contract.ts';
import { getMediaItemRaster, readMediaItemElevation, readMediaItemTile } from '../../src/contracts/files/mediaRaster.contract.ts';
import { exportMediaItem } from '../../src/contracts/files/mediaConvert.contract.ts';
import { getMediaItemDicom, readMediaItemFrame } from '../../src/contracts/files/mediaDicom.contract.ts';
import { readRaster } from '../../src/utils/raster.util.ts';
import { deleteFile } from '../../src/contracts/files/file.contract.ts';
import { createImportSilo } from '../../src/contracts/siloes/import.contract.ts';
import { getPurge, setSiloesEnabled, type SiloView } from '../../src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { fromBng } from '../../src/utils/crs.util.ts';
import { tileOf } from '../../src/utils/rasterTiles.util.ts';
import { readPointCloud } from '../../src/utils/pointCloud.util.ts';
import { inTx } from '../db/harness.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { freePort } from './writeback.helper.ts';

let rc: RecognitionCell;
let gateway: RecognitionCell['gateway'];
let silo: SiloView;
let mediaSetId = '';
const items = new Map<string, string>();
const store = createMemoryStore();
const fixture = (name: string) => readFileSync(new URL(`../fixtures/rasters/${name}`, import.meta.url));
const cloudFixture = readFileSync(new URL('../fixtures/pointClouds/plane.e57', import.meta.url));
const dicomFixture = readFileSync(new URL('../fixtures/medical/ct-explicit.dcm', import.meta.url));
const demAt = (e: number, n: number) => 100 + 0.05 * (e - 400000) + 0.02 * (n - 300000);
const params = (name: string) => ({ mediaSetId, itemId: items.get(name)! });

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
const tiled = (name: string) => until(`${name} tiled`, async () => {
  const r = await gateway.call(getMediaItemRaster, { params: params(name) }, rc.cell.as(rc.root));
  return r.status === 'done' || r.status === 'failed' ? r : undefined;
});

before(async () => {
  const bq = createFakeBigQuery();
  rc = await startRecognitionCell([], { siloStore: createSiloStore(bq, 'silo-test-proj') });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
    SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_TEXT_SECONDS: '1',
    SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
    OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await rc.cell.start(approvalsService, 'approvals', 'test_app');
  await rc.cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  const filesPort = await freePort();
  await rc.cell.start(createSiloesCaptureService({ store }), 'siloes-capture', 'test_app', { ...env, SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` });
  const big = { HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024) };
  await rc.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', { ...env, ...big });
  await rc.cell.start(createFilesService({ store, mediaSyncs: false }), 'files', 'test_app', { ...env, ...big, HTTP_PORT: String(filesPort) });
  gateway = rc.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, rc.cell.as(rc.root));
  await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [rc.cell.org]));
  silo = await gateway.call(createImportSilo, { body: { name: 'Imagery', purpose: 'Survey imagery and terrain', retentionDays: 365 } }, rc.keyed(rc.root));
  mediaSetId = (await gateway.call(createMediaSet, { body: { name: 'Site survey', siloId: silo.id } }, rc.keyed(rc.root))).id;
  for (const name of ['dem-bng.tif', 'rgb-4326.tif', 'image-c8.ntf', 'plain.tif']) {
    const item = await gateway.call(addMediaItem, { params: { mediaSetId }, body: { name, contentBase64: fixture(name).toString('base64') } }, rc.keyed(rc.root));
    items.set(name, item.id);
  }
  // D357: a scan, to be saved in other point cloud formats.
  const scan = await gateway.call(addMediaItem, { params: { mediaSetId }, body: { name: 'plane.e57', contentBase64: cloudFixture.toString('base64') } }, rc.keyed(rc.root));
  items.set('plane.e57', scan.id);
  // D359: a CT slice.
  const ct = await gateway.call(addMediaItem, { params: { mediaSetId }, body: { name: 'head.dcm', contentBase64: dicomFixture.toString('base64') } }, rc.keyed(rc.root));
  items.set('head.dcm', ct.id);
});

after(async () => {
  await rc?.close();
});

describe('kept and tiled', () => {
  test('GeoTIFF and NITF kept as rasters, with their size; each drawn into map tiles once stored', async () => {
    const listed = (await gateway.call(listMediaItems, { params: { mediaSetId }, query: {} }, rc.cell.as(rc.root))).items;
    const byName = new Map(listed.map((i) => [i.name, i]));
    assert.deepEqual([byName.get('dem-bng.tif')!.kind, byName.get('dem-bng.tif')!.width, byName.get('dem-bng.tif')!.height], ['raster', 200, 150]);
    assert.deepEqual([byName.get('image-c8.ntf')!.kind, byName.get('image-c8.ntf')!.contentType, byName.get('image-c8.ntf')!.width], ['raster', 'application/vnd.nitf', 64]);
    const dem = await tiled('dem-bng.tif');
    assert.deepEqual([dem.status, dem.format, dem.epsg, dem.elevation], ['done', 'geotiff', 27700, true]);
    assert.ok(dem.bounds![0] < -1.97 && dem.bounds![2] > -2.01, JSON.stringify(dem.bounds));
    const rgb = await tiled('rgb-4326.tif');
    assert.deepEqual([rgb.status, rgb.elevation, rgb.maxZoom], ['done', false, 11]);
    const nitf = await tiled('image-c8.ntf');
    assert.deepEqual([nitf.status, nitf.format, nitf.epsg], ['done', 'nitf', null]);
  });

  test('a raster with no georeference is failed with the reason; a tile where the raster is, and none where it is not', async () => {
    const plain = await tiled('plain.tif');
    assert.deepEqual([plain.status, plain.failure], ['failed', 'georeference']);
    const rgb = await tiled('rgb-4326.tif');
    const { x, y } = tileOf(11, -1.44, 52.55);
    const tile = await gateway.call(readMediaItemTile, { params: { ...params('rgb-4326.tif'), z: 11, x, y } }, rc.cell.as(rc.root));
    assert.ok(tile.content !== null && Buffer.from(tile.content, 'base64').subarray(1, 4).toString('latin1') === 'PNG');
    const far = tileOf(11, 100, 10);
    assert.equal((await gateway.call(readMediaItemTile, { params: { ...params('rgb-4326.tif'), z: 11, ...far } }, rc.cell.as(rc.root))).content, null);
    assert.equal((await gateway.call(readMediaItemTile, { params: { ...params('rgb-4326.tif'), z: rgb.maxZoom! + 1, x: x * 2, y: y * 2 } }, rc.cell.as(rc.root))).content, null);
  });
});

describe('elevation', () => {
  test('at points and along a line on a DEM, as made; imagery refused', async () => {
    const a = { easting: 400300, northing: 301200 };
    const b = { easting: 401800, northing: 300600 };
    const out = await gateway.call(readMediaItemElevation, {
      params: params('dem-bng.tif'), body: { points: [fromBng(a), fromBng({ easting: 400150, northing: 301350 })], line: [fromBng(a), fromBng(b)], samples: 21 },
    }, rc.cell.as(rc.root));
    assert.ok(Math.abs(out.points[0]!.elevation! - demAt(a.easting, a.northing)) < 0.01);
    assert.equal(out.points[1]!.elevation, null, 'its nodata patch');
    assert.equal(out.profile!.points.length, 21);
    assert.ok(Math.abs(out.profile!.climb - (demAt(b.easting, b.northing) - demAt(a.easting, a.northing))) < 0.05);
    await assert.rejects(gateway.call(readMediaItemElevation, { params: params('rgb-4326.tif'), body: { points: [{ lon: -1.44, lat: 52.55 }] } }, rc.cell.as(rc.root)),
      { code: 'import.raster_not_elevation' });
  });

  test('a copy in another format (D354): NITF from a GeoTIFF, kept in Files as a new file and read back as a raster; a raster is not a map', async () => {
    await tiled('rgb-4326.tif');
    const out = await gateway.call(exportMediaItem, { params: params('rgb-4326.tif'), body: { format: 'nitf' } }, rc.keyed(rc.root));
    assert.deepEqual([out.file.name, out.note], ['rgb-4326.ntf', null]);
    const { rows } = await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query(
      `select f.object_store_key, f.content_type, p.source_kind from files.files f join files.file_provenance p on p.file_id = f.id where f.id = $1`, [out.file.id]));
    assert.deepEqual([rows[0].content_type, rows[0].source_kind], ['application/vnd.nitf', 'file_conversion']);
    const copy = await readRaster(await store.get('files', rows[0].object_store_key));
    const original = await readRaster(fixture('rgb-4326.tif'));
    assert.deepEqual([copy.format, copy.width, copy.height, copy.rgb], ['nitf', original.width, original.height, true]);
    assert.deepEqual(Array.from(copy.bands[1]!).slice(0, 50), Array.from(original.bands[1]!).slice(0, 50));
    await assert.rejects(gateway.call(exportMediaItem, { params: params('rgb-4326.tif'), body: { format: 'geojson' } }, rc.keyed(rc.root)), { code: 'convert.not_geographic' });
  });

  test('a point cloud saved as LAZ and as a glTF binary (D357): every point, where it was; a raster is not a point cloud', async () => {
    const original = await readPointCloud(cloudFixture, 'plane.e57');
    const laz = await gateway.call(exportMediaItem, { params: params('plane.e57'), body: { format: 'laz' } }, rc.keyed(rc.root));
    assert.equal(laz.file.name, 'plane.laz');
    const { rows } = await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('select object_store_key, content_type from files.files where id = $1', [laz.file.id]));
    assert.equal(rows[0].content_type, 'application/vnd.laszip');
    const copy = await readPointCloud(await store.get('files', rows[0].object_store_key), 'plane.laz');
    assert.deepEqual([copy.format, copy.count, Array.from(copy.positions)], ['laz', original.count, Array.from(original.positions)]);
    assert.deepEqual(Array.from(copy.colors!), Array.from(original.colors!));
    const glb = await gateway.call(exportMediaItem, { params: params('plane.e57'), body: { format: 'glb' } }, rc.keyed(rc.root));
    assert.equal(glb.file.name, 'plane.glb');
    await assert.rejects(gateway.call(exportMediaItem, { params: params('rgb-4326.tif'), body: { format: 'ply' } }, rc.keyed(rc.root)), { code: 'convert.not_point_cloud' });
  });

  test('a DICOM image (D359): a medical item, its attributes marked, a frame drawn, never for diagnosis; a de-identified copy in Files', async () => {
    const listed = await gateway.call(listMediaItems, { params: { mediaSetId }, query: {} }, rc.cell.as(rc.root));
    const item = listed.items.find((i) => i.id === items.get('head.dcm'))!;
    assert.deepEqual([item.kind, item.contentType, item.width, item.height], ['medical', 'application/dicom', 48, 64]);
    const read = await gateway.call(getMediaItemDicom, { params: params('head.dcm') }, rc.cell.as(rc.root));
    assert.match(read.notice, /not a diagnostic tool/);
    assert.deepEqual([read.summary.modality, read.summary.frames, read.attributes.find((a) => a.keyword === 'PatientName')?.identifying], ['CT', 1, true]);
    const frame = await gateway.call(readMediaItemFrame, { params: { ...params('head.dcm'), frame: 0 }, query: {} }, rc.cell.as(rc.root));
    assert.deepEqual([frame.contentType, frame.window, Buffer.from(frame.content, 'base64').toString('latin1', 1, 4)], ['image/png', { centre: 40, width: 400 }, 'PNG']);
    const copy = await gateway.call(exportMediaItem, { params: params('head.dcm'), body: { format: 'dicom' } }, rc.keyed(rc.root));
    assert.equal(copy.file.name, 'head-deidentified.dcm');
    assert.match(copy.note ?? '', /^de-identified: \d+ attributes removed, \d+ emptied, \d+ UIDs replaced$/);
    const { rows } = await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('select object_store_key, content_type from files.files where id = $1', [copy.file.id]));
    assert.equal(rows[0].content_type, 'application/dicom');
    const bytes = await store.get('files', rows[0].object_store_key);
    assert.ok(!bytes.includes(Buffer.from('Doe^Jane')) && !bytes.includes(Buffer.from('MRN-12345')));
    await assert.rejects(gateway.call(exportMediaItem, { params: params('plane.e57'), body: { format: 'dicom' } }, rc.keyed(rc.root)), { code: 'convert.not_dicom' });
  });

  test('nothing for someone the set is not shared with', async () => {
    await assert.rejects(gateway.call(getMediaItemRaster, { params: params('dem-bng.tif') }, rc.cell.as(rc.viewer)), { category: 'not_found' });
    await assert.rejects(gateway.call(readMediaItemElevation, { params: params('dem-bng.tif'), body: { points: [] } }, rc.cell.as(rc.viewer)), { category: 'not_found' });
  });
});

describe('gone with the file', () => {
  test('purging the upload takes its tiles', async () => {
    const [{ silo_file_id: siloFileId, file_id: fileId }] = (await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query(
      'select f.silo_file_id, f.id as file_id from files.media_items i join files.files f on f.id = i.file_id where i.id = $1', [items.get('rgb-4326.tif')]))).rows;
    const key = `org/${rc.cell.org}/silo/${silo.id}/tiles/${siloFileId}`;
    assert.ok(store.keys('siloes').includes(key));
    await gateway.call(removeMediaItem, { params: params('rgb-4326.tif') }, rc.cell.as(rc.root));
    const asked = await gateway.call(deleteFile, { params: { fileId } }, rc.cell.as(rc.root));
    if (!('purgeId' in asked)) throw new Error(JSON.stringify(asked));
    await until('the purge', async () => {
      const p = await gateway.call(getPurge, { params: { siloId: silo.id, purgeId: asked.purgeId } }, rc.cell.as(rc.root));
      return p.status === 'completed' ? p : undefined;
    });
    assert.equal(store.keys('siloes').includes(key), false);
    const { rows } = await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('select count(*)::int as n from siloes.file_rasters where silo_file_id = $1', [siloFileId]));
    assert.equal(rows[0].n, 0);
  });
});
