// A media item saved in another format (D354): a geographic file or a raster converted by its
// Silo for a person who may open it now (siloes-import checks the Silo again), and the copy kept as
// a new file in Files carrying every marking the original carries. The original is left as it is.

import { convertSiloFile } from '../../contracts/siloes/fileRaster.contract.ts';
import type { CONVERT_FORMATS } from '../../contracts/siloes/fileRaster.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { fileMarkingRepo } from '../../repos/files/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { memberOf, satisfiesAll, type Context, type FilesDeps } from './deps.service.ts';
import { createExportFile } from './exports.service.ts';
import { getFile } from './files.service.ts';
import { itemNotFound, liveItem, reachable } from './media.service.ts';

export async function exportMediaItem(deps: FilesDeps, ctx: Context & Pick<HandlerContext, 'caller'>, mediaSetId: string, itemId: string,
  input: { format: (typeof CONVERT_FORMATS)[number]; folderId?: string | undefined }) {
  const actor = await memberOf(deps, ctx);
  await reachable(deps, actor, mediaSetId);
  const found = await inTransaction(deps.databases.pool('control'), actor.request, async (db) => {
    const live = await liveItem(db, mediaSetId, itemId);
    return live === undefined ? undefined : { file: live.file, markings: (await fileMarkingRepo.labelsFor(db, [live.file.id])).map((m) => m.id) };
  }, { readOnly: true });
  if (found === undefined || found.file.siloFileId === null) throw itemNotFound();
  if (!await satisfiesAll(deps, ctx, found.markings)) throw new AppError('forbidden', 'you cannot open this item', { code: 'files.cannot_open', details: { reason: 'marking_unsatisfied' } });
  const converted = await deps.services.call(convertSiloFile, { params: { siloFileId: found.file.siloFileId }, body: { format: input.format } },
    { request: actor.request, correlationId: ctx.correlationId, timeoutMs: 60_000 }).catch((error: unknown) => {
    if (isAppError(error) && (error.category === 'forbidden' || error.category === 'not_found')) {
      throw new AppError('forbidden', 'you cannot open this item', { code: 'files.cannot_open', details: { reason: 'silo_access' } });
    }
    throw error;
  });
  // The copy carries exactly the original's markings.
  const markings = [...new Set(found.markings)];
  const file = await createExportFile(deps, ctx, {
    name: converted.name, contentType: converted.contentType as never, content: converted.contentBase64,
    source: { kind: 'file_conversion', fileId: found.file.id }, ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
    inputs: [], printedMarkingIds: markings, carriedMarkingIds: markings, fieldPolicies: [], connectionIds: [],
  } as never, { conversion: true });
  return { file: await getFile(deps, ctx, (file as { id: string }).id), note: converted.note };
}
