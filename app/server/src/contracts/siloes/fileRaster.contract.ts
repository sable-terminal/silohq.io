// Rasters' map tiles and elevation (D316), held by siloes-import beside each Silo file: drawn into
// tiles once stored, kept as one PMTiles archive; elevation read from the raster itself. Files asks,
// for a person it has decided may open the file; here the Silo open and every marking on it held.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

const byFile = z.strictObject({ siloFileId: z.uuid() });
const lonLat = z.strictObject({ lon: z.number().min(-180).max(180), lat: z.number().min(-90).max(90) });

export const rasterView = z.object({
  /** none: not a raster; pending: not tiled yet. */
  status: z.enum(['none', 'pending', 'done', 'failed']),
  failure: z.string().nullable(),
  format: z.enum(['geotiff', 'nitf']).nullable(),
  width: z.int().nullable(), height: z.int().nullable(), bands: z.int().nullable(),
  /** The CRS it was in; null for longitude and latitude corners (NITF). */
  epsg: z.int().nullable(),
  /** West, south, east, north. */
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
  minZoom: z.int().nullable(), maxZoom: z.int().nullable(),
  elevation: z.boolean().nullable(),
});
export type RasterView = z.infer<typeof rasterView>;

export const tileParams = byFile.extend({ z: z.coerce.number().int().min(0).max(24), x: z.coerce.number().int().min(0), y: z.coerce.number().int().min(0) });
export const tileReply = z.object({ content: recordValue(z.base64()).nullable() });

export const elevationBody = z.strictObject({
  /** Values at these points. */
  points: z.array(lonLat).max(500).default([]),
  /** And a profile along this line. */
  line: z.array(lonLat).min(2).max(100).optional(),
  samples: z.int().min(2).max(2000).default(200),
});
export const elevationReply = z.object({
  points: recordValue(z.array(z.object({ lon: z.number(), lat: z.number(), elevation: z.number().nullable() }))),
  profile: recordValue(z.object({
    points: z.array(z.object({ distance: z.number(), lon: z.number(), lat: z.number(), elevation: z.number().nullable() })),
    length: z.number(), lowest: z.number().nullable(), highest: z.number().nullable(), climb: z.number(), descent: z.number(),
  })).nullable(),
});

export const getFileRaster = defineContract({
  service: 'siloes-import', name: 'getFileRaster', method: 'GET', path: '/v1/silo-files/:siloFileId/raster', callers: ['files'],
  context: 'organisation', idempotency: 'none', params: byFile, response: rasterView,
});

export const readFileTile = defineContract({
  service: 'siloes-import', name: 'readFileTile', method: 'GET', path: '/v1/silo-files/:siloFileId/tiles/:z/:x/:y', callers: ['files'],
  context: 'organisation', idempotency: 'none', params: tileParams, response: tileReply,
});

export const readFileElevation = defineContract({
  service: 'siloes-import', name: 'readFileElevation', method: 'POST', path: '/v1/silo-files/:siloFileId/elevation', callers: ['files'],
  context: 'organisation', idempotency: 'none', params: byFile, body: elevationBody, response: elevationReply, status: 201,
});

/**
 * D354: a stored map or raster file converted to another format, the original left as it is: a
 * geographic file (GeoJSON, KML, KMZ, GPX, Shapefile, GeoPackage) to any of those, a raster
 * (GeoTIFF, NITF) to either; D357: a point cloud (PLY, XYZ, PTS, LAS, LAZ, E57) to any of those or a
 * glTF binary; D359: a DICOM image as a de-identified copy (the Basic Profile). For a person who may
 * open the file now; Files keeps the copy, up to the size an export may be.
 */
export const CONVERT_FORMATS = ['geojson', 'kml', 'kmz', 'gpx', 'shapefile', 'geopackage', 'geotiff', 'nitf', 'ply', 'xyz', 'pts', 'las', 'laz', 'e57', 'glb', 'dicom'] as const;
export const convertSiloFile = defineContract({
  service: 'siloes-import', name: 'convertSiloFile', method: 'POST', path: '/v1/silo-files/:siloFileId/conversions', callers: ['files'],
  context: 'organisation', idempotency: 'none', params: byFile,
  // Callers wait this long for it (the UI walkthrough: a route's listener otherwise cuts it off at 30 seconds).
  timeoutMs: 60_000,
  body: z.strictObject({ format: z.enum(CONVERT_FORMATS) }),
  response: z.object({
    name: z.string(), contentType: z.string(), contentBase64: recordValue(z.string()),
    /** What the format could not hold, said (GPX's areas). */
    note: z.string().nullable(),
  }),
  maxBodyBytes: 1024,
});
