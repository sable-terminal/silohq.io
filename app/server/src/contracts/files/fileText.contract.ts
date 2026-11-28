// Files by their text (D313): a search over the documents a person may open (their own uploads,
// those shared with them to download, and the items of media sets they may see), each found with
// its best passages; and a file's whole text by page, opened as the file is.
//
// What matched but the person may not open is never counted or named. Passages and text are
// record values, never logged; the search is recorded with counts only (files_searched).

import { z } from 'zod';
import { readFileText as siloText } from '../siloes/fileText.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

const passage = z.object({
  n: z.int().min(1), label: z.string(), text: z.string(),
  marks: z.array(z.tuple([z.int().min(0), z.int().min(0)])),
});

export const fileTextHit = z.object({
  fileId: z.uuid(),
  name: z.string(),
  contentType: z.string().nullable(),
  markings: z.array(z.object({ id: z.uuid(), name: z.string() })),
  /** Found as an item of this media set (the person sees the set), or null for a file of their own or shared with them. */
  mediaSetId: z.uuid().nullable(),
  mediaItemId: z.uuid().nullable(),
  format: z.string(),
  /**
   * native: the document's own text; ocr or mixed: some read from images, so a word may be misread;
   * transcription: a recording's sound, transcribed, so a word may be misheard (D318).
   */
  method: z.enum(['native', 'ocr', 'mixed', 'transcription']),
  passages: recordValue(z.array(passage)),
});
export type FileTextHit = z.infer<typeof fileTextHit>;

export const searchFileText = defineContract({
  service: 'files', name: 'searchFileText', method: 'GET', path: '/v1/file-searches', callers: ['gateway', 'ask'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    q: recordValue(z.string().trim().min(1).max(500)),
    /** all: every term in the file (a person's search); most: at least half of them, the most first (Ask's context). */
    match: z.enum(['all', 'most']).default('all'),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
  response: z.object({
    results: z.array(fileTextHit),
    /** The query's terms searched for; 0 where it had none a search reads (only punctuation, or single letters). */
    terms: z.int().min(0),
    /** Files being indexed again after the organisation's key changed: found once they are. */
    rehashing: z.int().min(0),
  }),
});

const textReply = siloText.response;

/** A file's text by page, for a person who may open the file (its creator, or a share to download; every marking on it held). */
export const getFileText = defineContract({
  service: 'files', name: 'getFileText', method: 'GET', path: '/v1/files/:fileId/text', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ fileId: z.uuid() }), query: siloText.query, response: textReply,
});

/** A media item's text by page, for a person who may see its set and holds every marking on it. */
export const getMediaItemText = defineContract({
  // recognition: clause comparison reads a linked document's text as the runner (D314).
  service: 'files', name: 'getMediaItemText', method: 'GET', path: '/v1/media-sets/:mediaSetId/items/:itemId/text', callers: ['gateway', 'recognition'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ mediaSetId: z.uuid(), itemId: z.uuid() }), query: siloText.query, response: textReply,
});
