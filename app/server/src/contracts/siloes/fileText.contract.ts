// Files' text (D313), held by siloes-import beside each Silo file: read from the document or by
// OCR after the file is stored, searched by its blind index, and read back for a person Files has
// decided may open the file (the Silo open, every marking on it held, now).
//
// Files asks; a person never calls these. matchFileTexts answers identifiers only, which Files
// narrows to what the person may open before asking for passages; passages and text are record
// values, never logged.

import { z } from 'zod';
import type { DocFormat } from '../../utils/documentText.util.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

export const FILE_TEXT_MATCH_LIMIT = 1_000;
export const FILE_TEXT_PASSAGE_FILES = 50;
/** Pages one read of a file's text gives. */
export const FILE_TEXT_PAGES_PER_READ = 50;
/** Characters one read gives at most: pages past it wait for the next read. */
export const FILE_TEXT_CHARS_PER_READ = 1_000_000;

const passage = z.object({
  n: z.int().min(1), label: z.string(), text: z.string(),
  marks: z.array(z.tuple([z.int().min(0), z.int().min(0)])),
});
export type PassageView = z.infer<typeof passage>;

/** The formats documentText.util.ts reads (named here so a client never loads the reader), and recordings (D318). */
const FORMATS = [...(['pdf', 'docx', 'pptx', 'xlsx', 'eml', 'msg', 'html', 'rtf', 'txt', 'image', 'dicom'] as const satisfies readonly DocFormat[]), 'audio', 'video'] as const;

const how = {
  format: z.enum(FORMATS),
  /** transcription: a recording's sound, transcribed (D318). */
  method: z.enum(['native', 'ocr', 'mixed', 'transcription']),
};

/** A page of text; a transcript's pages are timed, with the segments they hold (D318). */
export const textPage = z.object({
  n: z.int().min(1), label: z.string(), text: z.string(), ocr: z.boolean(),
  startMs: z.int().min(0).optional(), endMs: z.int().min(0).optional(),
  segments: z.array(z.object({ startMs: z.int().min(0), endMs: z.int().min(0), text: z.string() })).optional(),
});

/** Files whose text holds the terms of a query, under the key their terms were hashed with now: identifiers, best and newest first. */
export const matchFileTexts = defineContract({
  service: 'siloes-import', name: 'matchFileTexts', method: 'POST', path: '/v1/silo-file-texts/matches', callers: ['files'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    query: recordValue(z.string().trim().min(1).max(500)),
    /** all: every term; most: at least half of them (common words dropped), those holding the most first. */
    match: z.enum(['all', 'most']).default('all'),
  }),
  response: z.object({
    siloFileIds: z.array(z.uuid()).max(FILE_TEXT_MATCH_LIMIT),
    /** The query's terms searched for; 0 where it had none. */
    terms: z.int().min(0),
    /** Texts being hashed again after the organisation's key changed: not found until they are. */
    rehashing: z.int().min(0),
  }),
  status: 201,
});

/** The best passages of each file for a query, for the files the caller may open now; others are left out, never refused. */
export const readFileTextPassages = defineContract({
  service: 'siloes-import', name: 'readFileTextPassages', method: 'POST', path: '/v1/silo-file-texts/passages', callers: ['files'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    siloFileIds: z.array(z.uuid()).min(1).max(FILE_TEXT_PASSAGE_FILES),
    query: recordValue(z.string().trim().min(1).max(500)),
    perFile: z.int().min(1).max(5).default(2),
    match: z.enum(['all', 'most']).default('all'),
  }),
  response: z.object({
    files: z.array(z.object({ siloFileId: z.uuid(), ...how, passages: recordValue(z.array(passage)) })),
  }),
  status: 201,
});

/** A file's text by page, from a page on, for a caller who may open the file now; where it stands while it is read. */
export const readFileText = defineContract({
  service: 'siloes-import', name: 'readFileText', method: 'GET', path: '/v1/silo-files/:siloFileId/text', callers: ['files'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ siloFileId: z.uuid() }),
  query: z.strictObject({
    from: z.coerce.number().int().min(1).default(1),
    count: z.coerce.number().int().min(1).max(FILE_TEXT_PAGES_PER_READ).default(FILE_TEXT_PAGES_PER_READ),
  }),
  response: z.object({
    /** none: not a document Silo reads text from (a video, a CAD model); pending: not read yet. */
    status: z.enum(['none', 'pending', 'done', 'failed']),
    failure: z.string().nullable(),
    format: how.format.nullable(),
    method: how.method.nullable(),
    ocrConfidence: z.int().min(0).max(100).nullable(),
    /** The text was cut at its bound (2,000,000 characters or 2,000 pages). */
    truncated: z.boolean(),
    pageCount: z.int().min(0),
    pages: recordValue(z.array(textPage)),
    /** The page to read from next; null at the end. */
    next: z.int().min(1).nullable(),
    /** D318: a recording's length, and the language its transcript was heard in. */
    durationMs: z.int().min(1).nullable(),
    language: z.string().nullable(),
  }),
});
