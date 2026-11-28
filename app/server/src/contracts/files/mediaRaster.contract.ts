// A media item that is a raster (D316): its map tiles and its elevation, for a person who may see
// its set and holds every marking on it; the Silo checks itself again.

import { z } from 'zod';
import { elevationBody, elevationReply, rasterView, tileReply } from '../siloes/fileRaster.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

const item = z.strictObject({ mediaSetId: z.uuid(), itemId: z.uuid() });

export const getMediaItemRaster = defineContract({
  service: 'files', name: 'getMediaItemRaster', method: 'GET', path: '/v1/media-sets/:mediaSetId/items/:itemId/raster', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: item, response: rasterView,
});

export const readMediaItemTile = defineContract({
  service: 'files', name: 'readMediaItemTile', method: 'GET', path: '/v1/media-sets/:mediaSetId/items/:itemId/tiles/:z/:x/:y', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: item.extend({ z: z.coerce.number().int().min(0).max(24), x: z.coerce.number().int().min(0), y: z.coerce.number().int().min(0) }),
  response: tileReply,
});

export const readMediaItemElevation = defineContract({
  service: 'files', name: 'readMediaItemElevation', method: 'POST', path: '/v1/media-sets/:mediaSetId/items/:itemId/elevation', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: item, body: elevationBody, response: elevationReply, status: 201,
});
