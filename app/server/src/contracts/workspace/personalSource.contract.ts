// Each person's own data (their own model, stage 5; docs/siloPersonalModel.doc.md): a spreadsheet of theirs added to
// their own model becomes a kind of thing they alone see, in Ask, Explore and Home; so does a system of theirs (a
// connection they own) of a provider an administrator allows for personal use, while it feeds nothing of the
// organisation's. It is kept in an Import Silo of their
// own (under the organisation's residency, counted in its plan) under a marking only they hold, which no administrator
// grants; its kind of thing is in the organisation's model, hidden from everyone without that marking. Administrators
// see that a source exists, how large it is and when it was last read, never its rows.

import { shareGrantee } from './sharing.contract.ts';
import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';

/** Spreadsheets, read without a model. */
export const OWN_TABLE_EXTENSIONS = ['csv', 'tsv', 'xlsx', 'xls'] as const;
/** Documents (a PDF, a Word document, text, or a scan), read by Silo's AI where the person says it may, as their Silo's carve-out discloses. */
export const OWN_DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'txt', 'png', 'jpg', 'jpeg'] as const;
/** The files a person's own data may be. */
export const OWN_FILE_EXTENSIONS = [...OWN_TABLE_EXTENSIONS, ...OWN_DOCUMENT_EXTENSIONS] as const;

export const personalSourceView = z.object({
  id: z.uuid(),
  kind: z.enum(['file', 'connection']),
  name: z.string(),
  /** A file's name; null for a system. */
  filename: z.string().nullable(),
  /** A system's connection; null for a file. */
  connectionId: z.uuid().nullable(),
  /**
   * reading: a document Silo's AI is reading still (in the background); its kinds of thing come once it is read. given:
   * given to the organisation, no longer theirs alone.
   */
  status: z.enum(['reading', 'ready', 'failed', 'given']),
  /** Asked to give it to the organisation: waiting for someone it is shared with to approve, or declined (it stays theirs). */
  giving: z.enum(['waiting', 'declined']).nullable(),
  /** A document read by Silo's AI; false for a spreadsheet (never sent to a model) and a system. */
  readByModel: z.boolean(),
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
    'a spreadsheet (a .csv, .tsv, .xlsx or .xls file) or a document (a .pdf, .docx, .txt, .png or .jpg file)'),
  contentBase64: recordValue(z.base64().min(4)),
};

/**
 * Adds a spreadsheet or a document to the person's own model, made a kind of thing they alone see (member.own_data). A
 * spreadsheet is read at once, without a model. A document is read by Silo's AI only where readWithModel says it may (the
 * carve-out of their Silo, acknowledged by them): it is stored, and read in the background, as them (status reading).
 */
export const addMyFile = defineContract({
  service: 'workspace', name: 'addMyFile', method: 'POST', path: '/v1/my-model/sources', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed', timeoutMs: 120_000,
  /** name: what they call one row's kind of thing ("Budget line"), their name for it too. */
  body: z.strictObject({ name: words, ...file, readWithModel: z.boolean().default(false) }),
  response: personalSourceView, status: 201, maxBodyBytes: 34 * 1024 * 1024,
});

/** A newer version of the same spreadsheet or document: its rows replace the earlier ones' (a document read as the first was). */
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
 * once, and it is retired from the organisation's model. A spreadsheet's Silo is purged as them (purgeId: its rows,
 * files and texts deleted, leaving a receipt of counts); a system of theirs is revoked, its sign-in erased.
 */
export const removeMySource = defineContract({
  service: 'workspace', name: 'removeMySource', method: 'DELETE', path: '/v1/my-model/sources/:sourceId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ sourceId: z.uuid() }),
  response: z.object({ removed: z.boolean(), purgeId: z.uuid().nullable() }),
});

/**
 * Gives a source of their own data to the organisation: their marking asked to come off it (a declassification, approved
 * by someone they shared it with, never by them). Until then it stays theirs; once approved it is the organisation's,
 * read by whoever may read the system it is in, and administered as any (a Silo of theirs released to the organisation).
 */
export const giveMySource = defineContract({
  service: 'workspace', name: 'giveMySource', method: 'POST', path: '/v1/my-model/sources/:sourceId/gift', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ sourceId: z.uuid() }),
  body: z.strictObject({ reason: z.string().trim().min(1).max(1_000).optional() }),
  response: personalSourceView,
});

/** Policy, once a person's own marking is declassified: the source it kept becomes the organisation's. */
export const completeOwnGift = defineContract({
  service: 'workspace', name: 'completeOwnGift', method: 'POST', path: '/v1/my-model/gifts', callers: ['policy'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ declassificationId: z.uuid() }),
  response: z.object({ given: z.boolean() }),
});

// ----------------------------------------------------------------------------- systems of their own

/** The systems people may make their own, by connector: every connector, and whether an administrator allowed it. */
export const listPersonalProviders = defineContract({
  service: 'workspace', name: 'listPersonalProviders', method: 'GET', path: '/v1/personal-providers', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({
    providers: z.array(z.object({ slug: z.string(), name: z.string(), allowed: z.boolean(), allowedAt: z.string().nullable() })),
  }),
});

/** An administrator (connection.manage, organisation-wide) allows a provider for personal use, or stops allowing it. */
export const allowPersonalProvider = defineContract({
  service: 'workspace', name: 'allowPersonalProvider', method: 'PUT', path: '/v1/personal-providers/:slug', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/) }),
  body: z.strictObject({ allowed: z.boolean() }),
  response: z.object({ slug: z.string(), allowed: z.boolean() }),
});

/** The connections the person owns, each with whether it can be made theirs alone, and why not where it cannot. */
export const listMyOwnableConnections = defineContract({
  service: 'workspace', name: 'listMyOwnableConnections', method: 'GET', path: '/v1/my-model/ownable-connections', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({
    connections: z.array(z.object({ connectionId: z.uuid(), name: z.string(), provider: z.string(), ownable: z.boolean(), why: z.string().nullable() })),
  }),
});

/**
 * Makes a connection the person owns theirs alone: a marking of their own on it (nobody else reads it, administrators
 * included), and its objects made kinds of thing of theirs. Only while it feeds nothing of the organisation's, and only
 * for a provider an administrator allows for personal use.
 */
export const makeConnectionMine = defineContract({
  service: 'workspace', name: 'makeConnectionMine', method: 'POST', path: '/v1/my-model/sources/connections', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed', timeoutMs: 120_000,
  body: z.strictObject({ connectionId: z.uuid(), name: words }),
  response: personalSourceView, status: 201,
});

// ----------------------------------------------------------------------------- sharing (stage 6)

/**
 * Shares a source of their own data with a colleague, a team or everyone in the organisation, who then read it as it is
 * (its marking held by them, its connection granted to them): within the part of the organisation it belongs to, and
 * within the organisation's sharing policy.
 */
export const shareMySource = defineContract({
  service: 'workspace', name: 'shareMySource', method: 'POST', path: '/v1/my-model/sources/:sourceId/shares', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ sourceId: z.uuid() }),
  body: z.strictObject({ to: shareGrantee }),
  response: z.object({ shareId: z.uuid(), shared: z.boolean() }),
});

/** Stops a share of it: whoever it reached no longer reads it (unless another share still reaches them). */
export const unshareMySource = defineContract({
  service: 'workspace', name: 'unshareMySource', method: 'DELETE', path: '/v1/my-model/sources/:sourceId/shares/:shareId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ sourceId: z.uuid(), shareId: z.uuid() }),
  response: z.object({ ended: z.boolean() }),
});
