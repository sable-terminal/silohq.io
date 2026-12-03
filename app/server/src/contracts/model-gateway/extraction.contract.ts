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

/** An answer in words (2026-12-02): what it shows, what stands out, and what to ask next. */
export const resultNarrative = z.object({
  /** One sentence: the answer. */
  headline: z.string().min(1).max(500),
  /** What the answer shows, in depth: comparisons, shares, changes over time, outliers, each figure as the answer gives it. */
  paragraphs: z.array(z.string().min(1).max(2_000)).min(1).max(6),
  /** What stands out, one line each. */
  observations: z.array(z.string().min(1).max(500)).max(8),
  /** Questions to ask next, in the asker's words, about the same data. */
  followUps: z.array(z.string().min(1).max(300)).max(5),
  /** reason: each fact the reasoning rests on, naming the answer it came from. */
  evidence: z.array(z.string().min(1).max(500)).max(10).default([]),
  /** reason: what to do next, most urgent first. */
  actions: z.array(z.string().min(1).max(500)).max(6).default([]),
  /** reason: what the answers cannot tell, and what would settle it. */
  caveats: z.array(z.string().min(1).max(500)).max(5).default([]),
});

/**
 * An answer put into words (Tommy, 2026-12-02: "allow the AI to put it into words so that I can discuss it further"): the
 * third disclosed carve-out from "no record values in a prompt". Only from the executor, only an answer as its own asker
 * reads it, only from connections whose super admin has not switched Silo's AI reading their records off (on by default,
 * the switch D381 checks), checked here again; recorded as request type result_narrative, never the text.
 */
export const narrateResult = defineContract({
  service: 'model-gateway', name: 'narrateResult', method: 'POST', path: '/v1/result-narratives',
  callers: ['executor'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 180_000,
  body: z.strictObject({
    connectionIds: z.array(z.uuid()).min(1).max(20),
    /** The question as the person asked it, where the caller has it. */
    question: z.string().min(1).max(2_000).optional(),
    /** The answer as text: what it is about, its columns and its rows. A record value: never logged. */
    answer: recordValue(z.string().min(1).max(200_000)),
    /**
     * describe: the one answer in words, on the fast route. reason: the answer and the related answers Silo asked for it,
     * reasoned through together on the strongest route: what connects them, the likely cause and its evidence, who is
     * exposed, and what to do.
     */
    mode: z.enum(['describe', 'reason']).default('describe'),
  }),
  response: z.object({ model: z.string(), narrative: resultNarrative }),
  maxBodyBytes: 512 * 1024,
});

/** D409: what a system's abbreviated columns and codes mean, as Silo's AI reads them: suggestions a person confirms. */
export const fieldNaming = z.object({
  objects: z.array(z.object({
    object: z.string().max(200),
    /** What one of the table's records is, where its own name is abbreviated or unclear (GR_ITEM: "Goods receipt", "Goods receipts"). */
    record: z.object({ singular: z.string().min(1).max(100), plural: z.string().min(1).max(100) }).optional(),
    /** Plain names for the columns whose own names are abbreviated or unclear (GR_VAL: "Goods receipt value"). */
    names: z.array(z.object({ field: z.string().max(200), name: z.string().min(1).max(100) })).max(300).default([]),
    /** What each code a column holds means ("O": "open"), where it can tell; a code it cannot tell is left out. */
    codes: z.array(z.object({
      field: z.string().max(200),
      meanings: z.array(z.object({ code: z.string().max(40), meaning: z.string().min(1).max(100) })).max(12),
    })).max(100).default([]),
  })).max(100),
});

/**
 * Setup questions (D409; Tommy, 2026-12-02: "ask during the setup like how you ask mid way through writing code"):
 * Silo's AI suggests plain names for a system's abbreviated columns, and what the codes in its coded columns mean, for a
 * person to confirm or correct while the system is set up; nothing is applied until they answer. Column names are
 * vocabulary; the short code lists are record values, a disclosed carve-out (field_naming), sent only for a connection
 * whose super admin has not switched Silo's AI reading its records off, checked here again; never the text in the ledger.
 */
export const nameFields = defineContract({
  service: 'model-gateway', name: 'nameFields', method: 'POST', path: '/v1/field-names',
  callers: ['ontology'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 120_000,
  body: z.strictObject({
    connectionId: z.uuid(),
    /** The system as it is named. */
    system: z.string().min(1).max(200),
    objects: z.array(z.strictObject({
      name: z.string().min(1).max(200),
      fields: z.array(z.strictObject({ name: z.string().min(1).max(200), type: z.string().max(40) })).min(1).max(300),
      /** The codes a coded column holds (at most twelve, each short). Record values: empty where Silo's AI may not read the system's records. */
      codes: recordValue(z.array(z.strictObject({
        field: z.string().min(1).max(200), values: z.array(z.string().min(1).max(40)).min(1).max(12),
        /** How many of the records read hold each code, in the same order: the usual state of a record from the unusual. */
        records: z.array(z.int().min(0)).max(12).optional(),
      })).max(60)),
    })).min(1).max(60),
  }),
  response: z.object({ model: z.string(), naming: fieldNaming }),
  maxBodyBytes: 256 * 1024,
});
