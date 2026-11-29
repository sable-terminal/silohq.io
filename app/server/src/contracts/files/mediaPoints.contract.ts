// A media item that is a point cloud (D315), as points to draw: for a person who may see its set and
// holds every marking on it, opened as the file is opened (file_opened). Thinned to at most a
// quarter of a million points, each relative to the cloud's centre, so a browser draws it at once;
// the file itself is downloaded for anything more.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

/** Points one preview draws at most. */
export const PREVIEW_POINTS = 250_000;

const triple = z.tuple([z.number(), z.number(), z.number()]);

export const getMediaItemPoints = defineContract({
  service: 'files', name: 'getMediaItemPoints', method: 'GET', path: '/v1/media-sets/:mediaSetId/items/:itemId/points', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ mediaSetId: z.uuid(), itemId: z.uuid() }),
  response: z.object({
    format: z.string(),
    /** Points the file holds; shown is how many are drawn (every thinnedBy-th). */
    total: z.int().min(0),
    shown: z.int().min(0),
    thinnedBy: z.int().min(1),
    bounds: z.object({ min: triple, max: triple }),
    /** Where the points are counted from: the middle of the bounds. */
    centre: triple,
    /** x, y, z of each point from the centre, little-endian 32-bit floats. Record values. */
    positions: recordValue(z.base64()),
    /** r, g, b of each point, 0 to 255, where the file has colour. */
    colours: recordValue(z.base64()).nullable(),
    /** 0 to 255 per point, where the file has intensity. */
    intensity: recordValue(z.base64()).nullable(),
  }),
});
