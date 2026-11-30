// A media item that is a raster (D316): its map tiles and elevation; or a DICOM image (D359): its
// attributes and frames; for a person who may see its set and holds every marking on it; siloes-import
// checks the Silo again and reads the file.

import type { z } from 'zod';
import { getFileRaster, readFileElevation, readFileTile, type elevationBody } from '../../contracts/siloes/fileRaster.contract.ts';
import { getFileDicom, readFileDicomFrame } from '../../contracts/siloes/fileDicom.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { fileMarkingRepo } from '../../repos/files/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { memberOf, satisfiesAll, type Context, type FilesDeps } from './deps.service.ts';
import { itemNotFound, liveItem, reachable } from './media.service.ts';

/** The item's Silo file, if the caller may open it now. */
async function openable(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string): Promise<{ siloFileId: string; call: { request: Context['request']; correlationId: string } }> {
  const actor = await memberOf(deps, ctx);
  await reachable(deps, actor, mediaSetId);
  const found = await inTransaction(deps.databases.pool('control'), actor.request, async (db) => {
    const live = await liveItem(db, mediaSetId, itemId);
    return live === undefined ? undefined : { file: live.file, markings: (await fileMarkingRepo.labelsFor(db, [live.file.id])).map((m) => m.id) };
  }, { readOnly: true });
  if (found === undefined || found.file.siloFileId === null) throw itemNotFound();
  if (!await satisfiesAll(deps, ctx, found.markings)) throw new AppError('forbidden', 'you cannot open this item', { code: 'files.cannot_open', details: { reason: 'marking_unsatisfied' } });
  return { siloFileId: found.file.siloFileId, call: { request: actor.request, correlationId: ctx.correlationId } };
}

/** The Silo's refusal answered as the item's. */
const asItem = (error: unknown): never => {
  if (isAppError(error) && (error.category === 'forbidden' || error.category === 'not_found') && error.code !== 'files.cannot_open') {
    throw new AppError('forbidden', 'you cannot open this item', { code: 'files.cannot_open', details: { reason: 'silo_access' } });
  }
  throw error;
};

export async function getMediaItemRaster(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string) {
  const o = await openable(deps, ctx, mediaSetId, itemId);
  return deps.services.call(getFileRaster, { params: { siloFileId: o.siloFileId } }, o.call).catch(asItem);
}

export async function readMediaItemTile(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string, z: number, x: number, y: number) {
  const o = await openable(deps, ctx, mediaSetId, itemId);
  return deps.services.call(readFileTile, { params: { siloFileId: o.siloFileId, z, x, y } }, o.call).catch(asItem);
}

export async function readMediaItemElevation(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string, body: z.output<typeof elevationBody>) {
  const o = await openable(deps, ctx, mediaSetId, itemId);
  return deps.services.call(readFileElevation, { params: { siloFileId: o.siloFileId }, body }, o.call).catch(asItem);
}

export async function getMediaItemDicom(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string) {
  const o = await openable(deps, ctx, mediaSetId, itemId);
  return deps.services.call(getFileDicom, { params: { siloFileId: o.siloFileId } }, o.call).catch(asItem);
}

export async function readMediaItemFrame(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string, frame: number, query: { centre?: number | undefined; width?: number | undefined }) {
  const o = await openable(deps, ctx, mediaSetId, itemId);
  return deps.services.call(readFileDicomFrame, { params: { siloFileId: o.siloFileId, frame }, query }, o.call).catch(asItem);
}
