// Document extraction (spec 62.5): the one disclosed carve-out from "no record values in a
// prompt". Siloes Import sends the contents of a file the person explicitly imported into
// an import Silo, and only once a holder of silo.enable has acknowledged the carve-out on
// that Silo. Tabular files never come here: a CSV import never invokes a model.
//
// The document is a recordValue() field, the only one in any model request; the
// vocabulary request (call.contract.ts) has none. The gateway checks the acknowledgement
// itself, records the call with request type document_extraction, and writes
// extraction_carveout_used with the file reference and byte count.

import { z } from 'zod';
import { DOCUMENT_MEDIA_TYPES } from '../../config/model.config.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { modelCallResult, outputContract } from './call.contract.ts';

export const extractDocument = defineContract({
  service: 'model-gateway', name: 'extractDocument', method: 'POST', path: '/v1/extractions',
  callers: ['siloes-import'],
  context: 'organisation', idempotency: 'none',
  // Callers wait this long for it (the UI walkthrough: a route's listener otherwise cuts it off at 30 seconds).
  timeoutMs: 270_000,
  body: z.strictObject({
    siloId: z.uuid(),
    fileId: z.uuid(),
    instructions: z.string().min(1).max(32_000),
    document: z.strictObject({
      mediaType: z.enum(DOCUMENT_MEDIA_TYPES),
      /** The file's bytes, base64. Record values: never logged, hashed or kept. */
      contentBase64: recordValue(z.base64().min(4)),
    }),
    output: outputContract,
    maxOutputTokens: z.int().min(1).max(1_000_000).optional(),
  }),
  response: modelCallResult,
  // The process limit (HTTP_MAX_BODY_BYTES) applies when lower.
  maxBodyBytes: 64 * 1024 * 1024,
});

/**
 * D381, record extraction: the text of records read for a question, sent so the AI reads named values from it (an amount
 * in a receipt email). The second disclosed carve-out from "no record values in a prompt": only from the executor, only
 * text the asker sees in full, only from connections whose super admin has not switched it off (on by default), checked
 * here again; recorded as request type record_extraction with the connections and how many records, never the text.
 * Where a record's text does not say a value, it is null: never a guess.
 */
export const extractRecords = defineContract({
  service: 'model-gateway', name: 'extractRecords', method: 'POST', path: '/v1/record-extractions',
  /**
   * The executor for a question (D381); the workspace for a pipeline's AI step (D383) and a check of an AI function (D391);
   * actions for an Action's value read by an AI function from the target's text, shown in the preview before approval (D394).
   */
  callers: ['executor', 'workspace', 'actions'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 180_000,
  body: z.strictObject({
    connectionIds: z.array(z.uuid()).min(1).max(10),
    fields: z.array(z.strictObject({
      name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
      type: z.enum(['string', 'integer', 'decimal', 'date', 'boolean']),
      find: z.string().min(1).max(500),
    })).min(1).max(5),
    records: z.array(z.strictObject({
      ref: z.uuid(),
      /**
       * The record's text, its properties labelled. A record value: never logged; what was read from it is kept briefly by
       * the hash of the text with the model and the values asked (D399), so the same text is not sent again while results are.
       */
      text: recordValue(z.string().min(1).max(20_000)),
    })).min(1).max(10),
    /** Read now, whatever was read before: a check of an AI function tests the model as it answers today (D391). */
    fresh: z.boolean().default(false),
  }),
  response: z.object({
    model: z.string(),
    records: z.array(z.object({ ref: z.uuid(), values: z.record(z.string(), z.json()) })),
  }),
  maxBodyBytes: 512 * 1024,
});
