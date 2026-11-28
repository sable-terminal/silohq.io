// Transcription through the model gateway (D318; Tommy: "Transcription: through the model gateway,
// and a local model on sovereign cells"). Siloes Import sends a recording kept in an import Silo a
// piece at a time (utils/audioChunks.util.ts); the gateway sends each piece on the cell's
// transcription route (Speech-to-Text v2 on Vertex AI in the commercial cells; a speech model
// inside the cell behind the OpenAI-compatible transcription API in sovereign and air-gapped
// ones) and returns its timed segments.
//
// A recording is a record value, as a document is: it is sent only under the extraction carve-out
// (spec 62.5), checked by the gateway on every piece (an import Silo whose carve-out a holder of
// silo.enable acknowledged), recorded with request type transcription and the audio's length, and
// written as extraction_carveout_used with the file and byte count. The audio and the transcript
// are never logged, hashed or kept by the gateway.

import { z } from 'zod';
import { TRANSCRIPTION_MEDIA_TYPES } from '../../config/model.config.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

const timed = { startMs: z.int().min(0), endMs: z.int().min(0) };

/** How this cell's transcription route takes a recording: the pieces to cut it into, and the codecs it decodes. */
export const transcriptionRoute = defineContract({
  service: 'model-gateway', name: 'transcriptionRoute', method: 'GET', path: '/v1/transcription-route', callers: ['siloes-import'],
  context: 'organisation', idempotency: 'none',
  response: z.discriminatedUnion('configured', [
    z.object({ configured: z.literal(false) }),
    z.object({
      configured: z.literal(true),
      route: z.string(),
      provider: z.enum(['vertex_ai', 'self_hosted']),
      chunkMs: z.int().min(1),
      overlapMs: z.int().min(0),
      maxChunkBytes: z.int().min(1),
      codecs: z.array(z.string()),
      languages: z.array(z.string()),
    }),
  ]),
});

export const transcribeAudio = defineContract({
  service: 'model-gateway', name: 'transcribeAudio', method: 'POST', path: '/v1/transcriptions', callers: ['siloes-import'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    siloId: z.uuid(),
    fileId: z.uuid(),
    /** The piece: where it starts in the recording and how long it is (the ledger's audio_ms). */
    startMs: z.int().min(0),
    durationMs: z.int().min(1).max(3_600_000),
    audio: z.strictObject({
      mediaType: z.enum(TRANSCRIPTION_MEDIA_TYPES),
      /** The piece's bytes, base64. Record values: never logged, hashed or kept. */
      contentBase64: recordValue(z.base64().min(4)),
    }),
  }),
  response: z.object({
    callId: z.uuid(),
    /** Times from the piece's start. Record values. */
    segments: recordValue(z.array(z.object({ ...timed, text: z.string(), words: z.array(z.object({ ...timed, text: z.string() })).optional() }))),
    language: z.string().nullable(),
    model: z.string(),
    route: z.string(),
    latencyMs: z.int().min(0),
  }),
  status: 201,
  // The process limit (HTTP_MAX_BODY_BYTES) applies when lower.
  maxBodyBytes: 96 * 1024 * 1024,
});
