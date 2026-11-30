// A media item that is a raster (D316) or a point cloud (D315): thin, over services/files/mediaRaster.service.ts
// and mediaPoints.service.ts.

import type * as c from '../../contracts/files/mediaRaster.contract.ts';
import type { getMediaItemPoints as pointsContract } from '../../contracts/files/mediaPoints.contract.ts';
import { getMediaItemPoints } from '../../services/files/mediaPoints.service.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { FilesDeps } from '../../services/files/deps.service.ts';
import { getMediaItemDicom, getMediaItemRaster, readMediaItemElevation, readMediaItemFrame, readMediaItemTile } from '../../services/files/mediaRaster.service.ts';
import type * as d from '../../contracts/files/mediaDicom.contract.ts';
import type { exportMediaItem as convertContract } from '../../contracts/files/mediaConvert.contract.ts';
import { exportMediaItem } from '../../services/files/mediaConvert.service.ts';
import { getFile } from '../../services/files/files.service.ts';

export function mediaRasterController(deps: FilesDeps): {
  getMediaItemRaster: RouteHandlers<typeof c.getMediaItemRaster>;
  readMediaItemTile: RouteHandlers<typeof c.readMediaItemTile>;
  readMediaItemElevation: RouteHandlers<typeof c.readMediaItemElevation>;
  getMediaItemPoints: RouteHandlers<typeof pointsContract>;
  exportMediaItem: RouteHandlers<typeof convertContract>;
  getMediaItemDicom: RouteHandlers<typeof d.getMediaItemDicom>;
  readMediaItemFrame: RouteHandlers<typeof d.readMediaItemFrame>;
} {
  return {
    getMediaItemRaster: { handle: (input, ctx) => getMediaItemRaster(deps, ctx, input.params.mediaSetId, input.params.itemId) },
    readMediaItemTile: { handle: (input, ctx) => readMediaItemTile(deps, ctx, input.params.mediaSetId, input.params.itemId, input.params.z, input.params.x, input.params.y) },
    readMediaItemElevation: { handle: (input, ctx) => readMediaItemElevation(deps, ctx, input.params.mediaSetId, input.params.itemId, input.body) },
    getMediaItemPoints: { handle: (input, ctx) => getMediaItemPoints(deps, ctx, input.params.mediaSetId, input.params.itemId) },
    // D359: a DICOM image's attributes and frames.
    getMediaItemDicom: { handle: (input, ctx) => getMediaItemDicom(deps, ctx, input.params.mediaSetId, input.params.itemId) },
    readMediaItemFrame: { handle: (input, ctx) => readMediaItemFrame(deps, ctx, input.params.mediaSetId, input.params.itemId, input.params.frame, input.query) },
    // D354: a map or raster item saved in another format.
    exportMediaItem: {
      handle: (input, ctx) => exportMediaItem(deps, ctx, input.params.mediaSetId, input.params.itemId, input.body),
      // A retry under the same key: the copy the first request made.
      resultRef: (out) => out.file.id,
      replay: async (ref, ctx) => ({ file: await getFile(deps, ctx, ref!), note: null }),
    },
  };
}
