// A media item that is a map or a raster saved in another format (D354): a geographic file
// (GeoJSON, KML, KMZ, GPX, Shapefile, GeoPackage) as any of those, a raster (GeoTIFF, NITF) as
// either. The original is left as it is; the copy is a new file in Files carrying every marking
// the original carries, and what the format could not hold is said (GPX holds no areas).

import { z } from 'zod';
import { CONVERT_FORMATS } from '../siloes/fileRaster.contract.ts';
import { defineContract } from '../endpoint.contract.ts';
import { fileView } from './file.contract.ts';

export const exportMediaItem = defineContract({
  service: 'files', name: 'exportMediaItem', method: 'POST', path: '/v1/media-sets/:mediaSetId/items/:itemId/conversions', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  params: z.strictObject({ mediaSetId: z.uuid(), itemId: z.uuid() }),
  body: z.strictObject({ format: z.enum(CONVERT_FORMATS), folderId: z.uuid().optional() }),
  response: z.object({ file: fileView, note: z.string().nullable() }),
  status: 201, maxBodyBytes: 1024,
});
