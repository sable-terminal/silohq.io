// Rasters' map tiles and elevation (D316). A raster stored in a Silo (GeoTIFF, NITF) is queued as it
// is recorded and drawn into map tiles by the import worker (siloes.claim_file_rasters, leased),
// never while the upload waits: one PMTiles archive kept beside the file (fileTilesKey: the Silo's
// prefix, so the file's protection, retention, markings and purge). A tile is read from the archive
// by range, as the basemap's are; elevation is read from the raster itself, at points and along a
// line. Reading either is for a person Files has decided may open the file: here the Silo open and
// every marking on it held, now.

import { createRequire } from 'node:module';
import type { RasterView } from '../../contracts/siloes/fileRaster.contract.ts';
import type { ObjectKey } from '../../infra/objectStorage.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { SiloFile } from '../../models/siloes/index.model.ts';
import { fileRasterRepo, siloFileRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { profileAlong, RasterError, readRaster, sniffRaster, valueAt, type Raster } from '../../utils/raster.util.ts';
import { tileArchive } from '../../utils/rasterTiles.util.ts';
import { fileTilesKey, loadSilo, open, person, requireSiloes, type Context } from '../siloes-capture/deps.service.ts';
import { clearedForSilo, type ImportDeps } from './import.service.ts';

const PASS = 2;
const TRIES = 3;

/** Whether a file just stored is drawn into tiles: a raster by its bytes. */
export const tilesRaster = (bytes: Buffer): boolean => sniffRaster(bytes) !== undefined;

export async function queueFileRaster(db: Queryable, file: Pick<SiloFile, 'organisationId' | 'siloId' | 'id'>): Promise<void> {
  await fileRasterRepo.insert(db, { organisationId: file.organisationId, siloId: file.siloId, siloFileId: file.id });
}

/** One band that is not 8-bit imagery: elevation (or another measured quantity), read where it lies. */
const isElevation = (r: Raster) => r.bands.length === 1 && !(r.sampleKind === 'uint' && r.bits <= 8);

export async function readDueRasters(deps: ImportDeps, correlationId: string): Promise<number> {
  const claimed = await inTransaction(deps.databases.pool('control'), {}, (db) => fileRasterRepo.claim(db, PASS, new Date(deps.now()).toISOString()));
  for (const c of claimed) {
    await tileOne(deps, c.organisationId, c.siloFileId).catch((error: unknown) =>
      deps.logger.failure('a raster could not be tiled; it is tried again', error, { event: 'import.raster_failed', organisationId: c.organisationId, correlationId }));
  }
  return claimed.length;
}

export async function tileOne(deps: ImportDeps, organisationId: string, siloFileId: string): Promise<void> {
  const pool = deps.databases.pool('control');
  const request = { organisationId };
  const found = await inTransaction(pool, request, async (db) => ({
    row: await fileRasterRepo.findByKey(db, { organisationId, siloFileId }), file: await siloFileRepo.findById(db, siloFileId),
  }), { readOnly: true });
  if (found.row === undefined || found.file === undefined) return;
  const { row, file } = found;
  const fail = (failure: string) => inTransaction(pool, request, (db) => fileRasterRepo.update(db, { organisationId, siloFileId }, { status: 'failed', failure, leaseExpiresAt: null }));
  if (file.status === 'purged') {
    await inTransaction(pool, request, (db) => fileRasterRepo.removeForFiles(db, [siloFileId]));
    return;
  }
  const key = fileTilesKey(organisationId, file.siloId, file.id);
  let raster: Raster;
  let tiled: ReturnType<typeof tileArchive>;
  try {
    raster = await readRaster(await deps.store.get('siloes', file.objectStoreKey as ObjectKey));
    if (raster.georef === null) return void await fail('georeference');
    tiled = tileArchive(raster);
  } catch (error) {
    if (error instanceof RasterError) return void await fail(error.reason);
    if (error instanceof RangeError) return void await fail('bounds');
    if (row.attempts >= TRIES) return void await fail('tiling.error');
    throw error;
  }
  await deps.store.put('siloes', key, tiled.archive, 'application/vnd.pmtiles');
  const kept = await inTransaction(pool, request, async (db) => {
    if (await fileRasterRepo.findForUpdate(db, siloFileId) === undefined) return false;
    await fileRasterRepo.update(db, { organisationId, siloFileId }, {
      status: 'done', tilesKey: key, format: raster.format, width: raster.width, height: raster.height, bands: raster.bands.length,
      epsg: raster.georef!.kind === 'affine' ? raster.georef!.epsg : null, west: tiled.bounds[0], south: tiled.bounds[1], east: tiled.bounds[2], north: tiled.bounds[3],
      minZoom: tiled.minZoom, maxZoom: tiled.maxZoom, tiles: tiled.tiles, elevation: isElevation(raster), failure: null, tiledAt: new Date(deps.now()).toISOString(), leaseExpiresAt: null,
    });
    return true;
  });
  if (!kept) await deps.store.purge('siloes', key);
}

/** The file, if the caller may read it now: the Silo open, every marking held. */
async function readable(deps: ImportDeps, ctx: Context, siloFileId: string) {
  await requireSiloes(deps, ctx);
  person(ctx);
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const file = await siloFileRepo.findById(db, siloFileId);
    if (file === undefined || file.status === 'purged') return undefined;
    open(await loadSilo(db, file.siloId));
    return { file, raster: await fileRasterRepo.findByKey(db, { organisationId: file.organisationId, siloFileId }) };
  }, { readOnly: true });
  if (found === undefined) throw new AppError('not_found', 'no such file in a Silo', { code: 'import.file_not_found' });
  await clearedForSilo(deps, ctx, found.file.siloId);
  return found;
}

export async function getFileRaster(deps: ImportDeps, ctx: Context, siloFileId: string): Promise<RasterView> {
  const { raster: r } = await readable(deps, ctx, siloFileId);
  const empty = { failure: null, format: null, width: null, height: null, bands: null, epsg: null, bounds: null, minZoom: null, maxZoom: null, elevation: null };
  if (r === undefined) return { status: 'none', ...empty };
  if (r.status !== 'done') return { status: r.status, ...empty, failure: r.failure };
  return {
    status: 'done', failure: null, format: r.format, width: r.width, height: r.height, bands: r.bands, epsg: r.epsg,
    bounds: [r.west!, r.south!, r.east!, r.north!], minZoom: r.minZoom, maxZoom: r.maxZoom, elevation: r.elevation,
  };
}

type PMTilesReader = { getZxy(z: number, x: number, y: number): Promise<{ data: ArrayBuffer } | undefined> };

/** One map tile of a raster, read from its archive by range; null where it has none there. */
export async function readFileTile(deps: ImportDeps, ctx: Context, siloFileId: string, z: number, x: number, y: number): Promise<{ content: string | null }> {
  const { raster: r } = await readable(deps, ctx, siloFileId);
  if (r?.status !== 'done' || r.tilesKey === null) return { content: null };
  if (z < r.minZoom! || z > r.maxZoom!) return { content: null };
  const require = createRequire(import.meta.url);
  const { PMTiles } = require('pmtiles') as { PMTiles: new (source: unknown) => PMTilesReader };
  const key = r.tilesKey as ObjectKey;
  const reader = new PMTiles({
    getKey: () => key,
    getBytes: async (offset: number, length: number) => {
      const b = await deps.store.getRange('siloes', key, offset, offset + length - 1);
      return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
    },
  });
  const tile = await reader.getZxy(z, x, y);
  return { content: tile === undefined ? null : Buffer.from(tile.data).toString('base64') };
}

/** Elevation at points and along a line, read from the raster itself. */
export async function readFileElevation(deps: ImportDeps, ctx: Context, siloFileId: string, body: { points: { lon: number; lat: number }[]; line?: { lon: number; lat: number }[] | undefined; samples: number }) {
  const { file, raster: r } = await readable(deps, ctx, siloFileId);
  if (r?.status !== 'done') throw new AppError('conflict', 'the raster is not read yet', { code: 'import.raster_not_ready' });
  if (r.elevation !== true) throw new AppError('validation', 'the raster is imagery, not elevation', { code: 'import.raster_not_elevation' });
  const raster = await readRaster(await deps.store.get('siloes', file.objectStoreKey as ObjectKey));
  return {
    points: body.points.map((p) => ({ ...p, elevation: valueAt(raster, p) })),
    profile: body.line === undefined ? null : profileAlong(raster, body.line, body.samples),
  };
}
