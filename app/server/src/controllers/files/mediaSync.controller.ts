// Media set syncs (D312): thin, over services/files/mediaSync.service.ts.

import type * as c from '../../contracts/files/mediaSync.contract.ts';
import type { listVirtualMediaItems, openVirtualMediaItem } from '../../contracts/files/media.contract.ts';
import * as virtual from '../../services/files/virtualMedia.service.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { mediaSetSyncRepo } from '../../repos/files/index.repo.ts';
import type { FilesDeps } from '../../services/files/deps.service.ts';
import { listMediaSyncs, removeMediaSync, runMediaSyncNow, setMediaSync, startMediaSyncRun } from '../../services/files/mediaSync.service.ts';
import { AppError } from '../../utils/errors.util.ts';

export function mediaSyncController(deps: FilesDeps): {
  setMediaSync: RouteHandlers<typeof c.setMediaSync>; listMediaSyncs: RouteHandlers<typeof c.listMediaSyncs>;
  removeMediaSync: RouteHandlers<typeof c.removeMediaSync>; runMediaSyncNow: RouteHandlers<typeof c.runMediaSyncNow>;
  startMediaSyncRun: RouteHandlers<typeof c.startMediaSyncRun>;
  listVirtualMediaItems: RouteHandlers<typeof listVirtualMediaItems>; openVirtualMediaItem: RouteHandlers<typeof openVirtualMediaItem>;
} {
  return {
    setMediaSync: {
      handle: ({ params, body }, ctx) => setMediaSync(deps, ctx, params.mediaSetId, body),
      resultRef: (out) => out.id,
      replay: async (ref, ctx) => {
        const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => mediaSetSyncRepo.findById(db, ref!), { readOnly: true });
        if (row === undefined) throw new AppError('not_found', 'no such sync', { code: 'files.media_sync_not_found' });
        return (await listMediaSyncs(deps, ctx, row.mediaSetId)).syncs.find((s) => s.id === row.id)!;
      },
    },
    listMediaSyncs: { handle: ({ params }, ctx) => listMediaSyncs(deps, ctx, params.mediaSetId) },
    removeMediaSync: { handle: ({ params }, ctx) => removeMediaSync(deps, ctx, params.mediaSetId, params.syncId) },
    runMediaSyncNow: { handle: ({ params }, ctx) => runMediaSyncNow(deps, ctx, params.mediaSetId, params.syncId) },
    // Background work (4 Dec 2026): asked for, and followed as a job.
    startMediaSyncRun: { handle: ({ params }, ctx) => startMediaSyncRun(deps, ctx, params.mediaSetId, params.syncId) },
    // Virtual media sets (D312): a source's listing, read where it sits.
    listVirtualMediaItems: { handle: ({ params, query }, ctx) => virtual.listVirtualMediaItems(deps, ctx, params.mediaSetId, query) },
    openVirtualMediaItem: { handle: ({ params, body }, ctx) => virtual.openVirtualMediaItem(deps, ctx, params.mediaSetId, body.ref) },
  };
}
