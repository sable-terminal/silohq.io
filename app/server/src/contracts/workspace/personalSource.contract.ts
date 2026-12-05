// Each person's own data (their own model, stage 5; docs/siloPersonalModel.doc.md): a spreadsheet of theirs added to
// their own model becomes a kind of thing they alone see, in Ask, Explore and Home. It is kept in an Import Silo of their
// own (under the organisation's residency, counted in its plan) under a marking only they hold, which no administrator
// grants; its kind of thing is in the organisation's model, hidden from everyone without that marking. Administrators
// see that a source exists, how large it is and when it was last read, never its rows.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';

/** The files a person's own data may be for now: spreadsheets, read without a model. */
export const OWN_FILE_EXTENSIONS = ['csv', 'tsv', 'xlsx', 'xls'] as const;

export const personalSourceView = z.object({
  id: z.uuid(),
  kind: z.enum(['file']),
  name: z.string(),
  filename: z.string(),
  status: z.enum(['reading', 'ready', 'failed']),
  /** Why it could not be read, in words; never a value from the file. */
  failure: z.string().nullable(),
  sizeBytes: z.number().int(),
  /** The kinds of thing it made (in the reader's vocabulary when they may see them). */
  objectTypeIds: z.array(z.uuid()),
  createdAt: z.string(),
  lastReadAt: z.string().nullable(),
});
export type PersonalSourceView = z.infer<typeof personalSourceView>;

const words = z.string().trim().min(1).max(200);
const file = {
  /** As chosen: shown to them, never used in a key. */
  filename: z.string().trim().min(1).max(255).refine((f) => OWN_FILE_EXTENSIONS.some((x) => f.toLowerCase().endsWith(`.${x}`)),
    'a spreadsheet: a .csv, .tsv, .xlsx or .xls file'),
  contentBase64: recordValue(z.base64().min(4)),
};

/** Adds a spreadsheet to the person's own model, made a kind of thing they alone see (member.own_data). */
export const addMyFile = defineContract({
  service: 'workspace', name: 'addMyFile', method: 'POST', path: '/v1/my-model/sources', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed', timeoutMs: 120_000,
  /** name: what they call one row's kind of thing ("Budget line"), their name for it too. */
  body: z.strictObject({ name: words, ...file }),
  response: personalSourceView, status: 201, maxBodyBytes: 34 * 1024 * 1024,
});

/** A newer version of the same spreadsheet: its rows replace the earlier ones'. */
export const replaceMyFile = defineContract({
  service: 'workspace', name: 'replaceMyFile', method: 'PUT', path: '/v1/my-model/sources/:sourceId/file', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed', timeoutMs: 120_000,
  params: z.strictObject({ sourceId: z.uuid() }),
  body: z.strictObject(file),
  response: personalSourceView, maxBodyBytes: 34 * 1024 * 1024,
});

export const listMySources = defineContract({
  service: 'workspace', name: 'listMySources', method: 'GET', path: '/v1/my-model/sources', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ sources: z.array(personalSourceView) }),
});

/**
 * Takes a source out of the person's model: they no longer hold its marking, so its kind of thing is seen by nobody at
 * once. Its rows stay in the organisation's store, seen by nobody, until its Silo is purged.
 */
export const removeMySource = defineContract({
  service: 'workspace', name: 'removeMySource', method: 'DELETE', path: '/v1/my-model/sources/:sourceId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ sourceId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});
