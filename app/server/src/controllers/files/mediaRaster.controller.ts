// A media item that is a raster (D316) or a point cloud (D315): thin, over services/files/mediaRaster.service.ts
// and mediaPoints.service.ts.

import type * as c from '../../contracts/files/mediaRaster.contract.ts';
import type { getMediaItemPoints as pointsContract } from '../../contracts/files/mediaPoints.contract.ts';
import { getMediaItemPoints } from '../../services/files/mediaPoints.service.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { FilesDeps } from '../../services/files/deps.service.ts';
import { getMediaItemRaster, readMediaItemElevation, readMediaItemTile } from '../../services/files/mediaRaster.service.ts';

export function mediaRasterController(deps: FilesDeps): {
  getMediaItemRaster: RouteHandlers<typeof c.getMediaItemRaster>;
  readMediaItemTile: RouteHandlers<typeof c.readMediaItemTile>;
  readMediaItemElevation: RouteHandlers<typeof c.readMediaItemElevation>;
  getMediaItemPoints: RouteHandlers<typeof pointsContract>;
} {
  return {
    getMediaItemRaster: { handle: (input, ctx) => getMediaItemRaster(deps, ctx, input.params.mediaSetId, input.params.itemId) },
    readMediaItemTile: { handle: (input, ctx) => readMediaItemTile(deps, ctx, input.params.mediaSetId, input.params.itemId, input.params.z, input.params.x, input.params.y) },
    readMediaItemElevation: { handle: (input, ctx) => readMediaItemElevation(deps, ctx, input.params.mediaSetId, input.params.itemId, input.body) },
    getMediaItemPoints: { handle: (input, ctx) => getMediaItemPoints(deps, ctx, input.params.mediaSetId, input.params.itemId) },
  };
}
