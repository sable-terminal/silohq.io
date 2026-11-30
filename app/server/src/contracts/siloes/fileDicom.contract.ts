// DICOM medical images (D359), read by siloes-import from the Silo file itself: its attributes,
// the identifying ones marked, and its frames drawn for viewing. Files asks, for a person it has
// decided may open the file; here the Silo open and every marking on it held. Silo shows and
// indexes medical images; it is never a diagnostic tool, and every answer says so.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

export const DICOM_NOTICE = 'Silo shows and indexes medical images. It is not a diagnostic tool: nothing it shows is for diagnosis.' as const;

const byFile = z.strictObject({ siloFileId: z.uuid() });

export const dicomView = z.object({
  notice: z.literal(DICOM_NOTICE),
  summary: z.object({
    sopClass: z.string(), modality: z.string(), transferSyntax: z.string(), rows: z.int(), columns: z.int(), frames: z.int(), photometric: z.string(),
    bitsAllocated: z.int(), samplesPerPixel: z.int(), drawable: z.boolean(), notDrawn: z.string().nullable(),
    /** The file declares its pixels free of burned-in text (BurnedInAnnotation NO). */
    pixelsDeclaredClean: z.boolean(),
  }),
  /** Every attribute, sequences' items indented by depth; identifying: the Basic Profile acts on it (or it is private, a curve or an overlay). */
  attributes: z.array(z.object({ tag: z.string(), keyword: z.string(), vr: z.string(), value: z.string(), identifying: z.boolean(), depth: z.int() })),
});
export type DicomView = z.infer<typeof dicomView>;

export const dicomFrameQuery = z.strictObject({ centre: z.coerce.number().finite().optional(), width: z.coerce.number().positive().optional() })
  .refine((q) => (q.centre === undefined) === (q.width === undefined), 'a window is its centre and its width');

export const dicomFrameReply = z.object({
  notice: z.literal(DICOM_NOTICE),
  contentType: z.enum(['image/png', 'image/jpeg']), content: recordValue(z.base64()),
  /** The window it was drawn with, for a monochrome image. */
  window: z.object({ centre: z.number(), width: z.number() }).nullable(),
});

export const getFileDicom = defineContract({
  service: 'siloes-import', name: 'getFileDicom', method: 'GET', path: '/v1/silo-files/:siloFileId/dicom', callers: ['files'],
  context: 'organisation', idempotency: 'none', params: byFile, response: dicomView,
});

export const readFileDicomFrame = defineContract({
  service: 'siloes-import', name: 'readFileDicomFrame', method: 'GET', path: '/v1/silo-files/:siloFileId/dicom/frames/:frame', callers: ['files'],
  context: 'organisation', idempotency: 'none', params: byFile.extend({ frame: z.coerce.number().int().min(0).max(100_000) }), query: dicomFrameQuery, response: dicomFrameReply,
});
