// A media item that is a DICOM image (D359): its attributes, the identifying ones marked, and its
// frames drawn for viewing, for a person who may see its set and holds every marking on it; the Silo
// checks itself again. Never for diagnosis, and every answer says so.

import { z } from 'zod';
import { dicomFrameQuery, dicomFrameReply, dicomView } from '../siloes/fileDicom.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

const item = z.strictObject({ mediaSetId: z.uuid(), itemId: z.uuid() });

export const getMediaItemDicom = defineContract({
  service: 'files', name: 'getMediaItemDicom', method: 'GET', path: '/v1/media-sets/:mediaSetId/items/:itemId/dicom', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: item, response: dicomView,
});

export const readMediaItemFrame = defineContract({
  service: 'files', name: 'readMediaItemFrame', method: 'GET', path: '/v1/media-sets/:mediaSetId/items/:itemId/frames/:frame', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: item.extend({ frame: z.coerce.number().int().min(0).max(100_000) }), query: dicomFrameQuery, response: dicomFrameReply,
});
