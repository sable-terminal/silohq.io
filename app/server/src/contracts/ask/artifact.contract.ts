// D418, what Ask makes: an answer is no longer a fixed card in the conversation but a thing opened beside it, a table,
// a chart or a document, that its owner edits by hand (and, from D419, by asking). Each edit is a new version, none
// ever lost: undo and redo move which version is shown, and any earlier one can be shown again. Kept, it becomes a
// Studio report whose answers stay live.
//
// What it holds keeps Ask's rule (36.8): references, never values. A version's outline is its blocks: an answer names
// the turn whose plan it shows (the plan, run with the values the turn was asked with, as whoever opens it) and how it
// is shown (the archetype and representation of chapter 31); a text block names its style. Its words (its title and
// each text block's) may hold record values, as a question may, so they are kept sealed under the organisation's data
// key and opened for the owner alone. Like its thread, an artifact is private to its owner.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { ARCHETYPES } from '../canvas-layout/layout.contract.ts';
import { fileView } from '../files/file.contract.ts';

const CALLERS = ['gateway'] as const;

/** At most this many blocks an artifact holds, and this many versions it keeps. */
export const MAX_ARTIFACT_BLOCKS = 60;
export const MAX_ARTIFACT_VERSIONS = 1_000;

export const REPRESENTATIONS = ['prose', 'view', 'data'] as const;
const blockId = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const artifactBlock = z.discriminatedUnion('kind', [
  /** A turn's answer: its plan run with the turn's values, as the reader; shown as chosen, or as its shape chooses when null. */
  z.strictObject({
    id: blockId, kind: z.literal('answer'), sequence: z.int().min(1), manifestId: z.uuid(),
    archetype: z.enum(ARCHETYPES).nullable().default(null), representation: z.enum(REPRESENTATIONS).nullable().default(null),
    /** D420: its table's columns shown, in order, by name (null: all, as the answer gives them). Names, never values. */
    columns: z.array(z.string().min(1).max(100)).max(100).nullable().default(null),
    /** D420: its table sorted by a column, where the whole answer is on one page. */
    sort: z.strictObject({ column: z.string().min(1).max(100), direction: z.enum(['asc', 'desc']) }).nullable().default(null),
  }),
  /** Words: a heading or a paragraph; the words themselves are in the version's sealed texts. */
  z.strictObject({ id: blockId, kind: z.literal('text'), style: z.enum(['heading', 'paragraph']) }),
]);
export type ArtifactBlock = z.infer<typeof artifactBlock>;

export const artifactOutline = z.strictObject({
  schemaVersion: z.literal('1'),
  blocks: z.array(artifactBlock).min(1).max(MAX_ARTIFACT_BLOCKS),
}).superRefine((o, ctx) => {
  const ids = new Set<string>();
  o.blocks.forEach((b, i) => {
    if (ids.has(b.id)) ctx.addIssue({ code: 'custom', path: ['blocks', i, 'id'], message: 'each block has its own id' });
    ids.add(b.id);
  });
});
export type ArtifactOutline = z.infer<typeof artifactOutline>;

/** The words: the title, and each text block's by its id. Record values. */
export const artifactTexts = z.strictObject({
  title: z.string().trim().min(1).max(200),
  blocks: z.record(blockId, z.string().max(20_000)),
});
export type ArtifactTexts = z.infer<typeof artifactTexts>;

/** What changed, as Silo names it; never a value. */
export const ARTIFACT_CHANGES = ['made', 'shown_as', 'representation', 'words', 'added', 'removed', 'moved', 'renamed', 'asked', 'columns', 'sorted'] as const;
export type ArtifactChange = (typeof ARTIFACT_CHANGES)[number];
/** What a person's own edit may say it changed ('made' and 'asked' are Ask's). */
const PERSON_CHANGES = ['shown_as', 'representation', 'words', 'added', 'removed', 'moved', 'renamed', 'columns', 'sorted'] as const;

export const artifactVersionView = z.object({
  version: z.int(), parentVersion: z.int().nullable(), madeBy: z.enum(['ask', 'person']), sequence: z.int().nullable(),
  change: z.enum(ARTIFACT_CHANGES), createdAt: z.string(),
});

export const artifactBlockView = z.discriminatedUnion('kind', [
  z.object({
    id: z.string(), kind: z.literal('answer'), sequence: z.int(), manifestId: z.uuid(),
    archetype: z.enum(ARCHETYPES).nullable(), representation: z.enum(REPRESENTATIONS).nullable(),
    columns: z.array(z.string()).nullable(), sort: z.object({ column: z.string(), direction: z.enum(['asc', 'desc']) }).nullable(),
    /** The turn's result while it lasts (the data plane's key); null once it has expired: re-run the turn, unmetered. */
    resultRef: z.string().nullable(),
  }),
  z.object({ id: z.string(), kind: z.literal('text'), style: z.enum(['heading', 'paragraph']), text: recordValue(z.string()).nullable() }),
]);

export const artifactSummary = z.object({
  id: z.uuid(), threadId: z.uuid(), madeAtSequence: z.int(),
  /** Opened for the owner; null once purged with the thread's questions. */
  title: recordValue(z.string()).nullable(),
  version: z.int(), lastVersion: z.int(),
  /** The blocks shown now, by kind: what the pane calls it (one answer: as shown; more: a document). */
  answers: z.int(), texts: z.int(),
  keptReportId: z.uuid().nullable(), keptWorkbookId: z.uuid().nullable(), keptNotebookId: z.uuid().nullable(), updatedAt: z.string(), lockVersion: z.int(),
});

export const artifactView = artifactSummary.extend({
  blocks: z.array(artifactBlockView),
  /** Every version, oldest first: what each changed and who made it. */
  versions: z.array(artifactVersionView),
  /** Undo goes to the version this one was made from; redo to the newest made from this one. */
  undo: z.int().nullable(), redo: z.int().nullable(),
});
export type ArtifactView = z.infer<typeof artifactView>;

const params = z.strictObject({ artifactId: z.uuid() });

export const listAskArtifacts = defineContract({
  service: 'ask', name: 'listAskArtifacts', method: 'GET', path: '/v1/ask-threads/:threadId/artifacts', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ threadId: z.uuid() }),
  response: z.object({ artifacts: z.array(artifactSummary) }),
});

export const readAskArtifact = defineContract({
  service: 'ask', name: 'readAskArtifact', method: 'GET', path: '/v1/ask-artifacts/:artifactId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, response: artifactView,
});

/** An answered turn's artifact: the one it made, or one made now for a turn answered before D418. */
export const makeAskArtifact = defineContract({
  service: 'ask', name: 'makeAskArtifact', method: 'POST', path: '/v1/ask-artifacts', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ threadId: z.uuid(), sequence: z.int().min(1) }),
  response: artifactView, status: 201,
});

/**
 * An edit by its owner: a new version made from the one shown (`from`, which must still be the one shown), its blocks
 * the thread's own answers and words. Nothing is replaced: the version it was made from stays, for undo.
 */
export const editAskArtifact = defineContract({
  service: 'ask', name: 'editAskArtifact', method: 'POST', path: '/v1/ask-artifacts/:artifactId/versions', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({
    from: z.int().min(1), change: z.enum(PERSON_CHANGES),
    outline: artifactOutline, texts: recordValue(artifactTexts),
  }),
  response: artifactView, status: 201, maxBodyBytes: 1024 * 1024,
});

/** Undo, redo or show an earlier version: which version is shown moves; none is made or lost. */
export const showAskArtifactVersion = defineContract({
  service: 'ask', name: 'showAskArtifactVersion', method: 'POST', path: '/v1/ask-artifacts/:artifactId/shown', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({ version: z.int().min(1), lockVersion: z.int().min(1) }),
  response: artifactView,
});

/**
 * Kept as a Studio report (37.4's sharing, PDF export and copies with it): its headings and words as the report's, each
 * answer a live block of the report, its plan run with a copy of the turn's values for whoever opens it, as them. Or
 * (D420) as a workbook: its words as cells and its answers as live ranges, to calculate over.
 * Kept again after more edits, the same report is brought up to date, unless it was edited in Studio since: then it
 * is refused (ask.artifact_report_changed) and kept as a new report only when asked (asNew).
 */
/** D422: the answer block a replay plays, and the markings it must print on every frame (those of what the answer reads, for the caller). */
export const readAskReplayMarkings = defineContract({
  service: 'ask', name: 'readAskReplayMarkings', method: 'POST', path: '/v1/ask-artifacts/:artifactId/replay-markings', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({ blockId: z.string().regex(/^[a-z0-9-]{1,40}$/) }),
  response: z.object({ markings: z.array(z.object({ id: z.uuid(), name: z.string() })) }),
});

/**
 * D422: a replay recorded in the person's browser, kept in Files as an export of what Ask made: its lineage the answer's
 * (the types and connections it read, as the caller), carrying their markings, which the video prints on every frame
 * (refused when they changed since it was recorded: record it again).
 */
export const keepAskReplay = defineContract({
  service: 'ask', name: 'keepAskReplay', method: 'POST', path: '/v1/ask-artifacts/:artifactId/replays', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params,
  body: z.strictObject({
    blockId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    content: recordValue(z.base64().max(Math.ceil((5 * 1024 * 1024) / 3) * 4)),
    printedMarkingIds: z.array(z.uuid()).max(100),
  }),
  response: z.object({ file: fileView }), status: 201, maxBodyBytes: 8 * 1024 * 1024,
});

/**
 * ENG-861: an answer block drawn as its chart, as a picture: the SVG Silo draws (its markings at its head and foot, its
 * name, when it was read and from which systems) and the markings it prints. Nothing is kept: the person's browser draws a
 * PNG from it to keep (keepAskPicture). not_drawn: the answer is a table (a comparison, a list with nothing to draw, or
 * longer than one page), said in words.
 */
export const drawAskPicture = defineContract({
  service: 'ask', name: 'drawAskPicture', method: 'POST', path: '/v1/ask-artifacts/:artifactId/picture-drafts', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({ blockId: z.string().regex(/^[a-z0-9-]{1,40}$/) }),
  response: z.discriminatedUnion('outcome', [
    z.object({
      outcome: z.literal('drawn'), svg: recordValue(z.string()), width: z.int(), height: z.int(),
      markings: z.array(z.object({ id: z.uuid(), name: z.string() })),
    }),
    z.object({ outcome: z.literal('not_drawn'), reason: z.string() }),
  ]),
});

/**
 * ENG-861: a picture of an answer's chart kept in Files as an export of what Ask made, its lineage the answer's, carrying
 * their markings: an SVG Silo draws now, or the PNG the person's browser drew from drawAskPicture's SVG (refused when the
 * markings changed since: draw it again).
 */
export const keepAskPicture = defineContract({
  service: 'ask', name: 'keepAskPicture', method: 'POST', path: '/v1/ask-artifacts/:artifactId/pictures', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params,
  body: z.strictObject({
    blockId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    format: z.enum(['svg', 'png']),
    /** png: the picture the browser drew. */
    content: recordValue(z.base64().max(Math.ceil((5 * 1024 * 1024) / 3) * 4)).optional(),
    /** png: the markings it prints, as drawAskPicture gave them. */
    printedMarkingIds: z.array(z.uuid()).max(100).optional(),
  }).refine((b) => b.format === 'svg' || (b.content !== undefined && b.printedMarkingIds !== undefined), 'a PNG comes with its content and the markings it prints'),
  response: z.object({ file: fileView }), status: 201, maxBodyBytes: 8 * 1024 * 1024,
});

export const keepAskArtifact = defineContract({
  service: 'ask', name: 'keepAskArtifact', method: 'POST', path: '/v1/ask-artifacts/:artifactId/report', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params,
  body: z.strictObject({
    name: z.string().trim().min(1).max(200).optional(), asNew: z.boolean().default(false),
    /** D420: a report (its words and answers as a document), or a workbook (its answers as live ranges to calculate over); D421: or a notebook (its answers as tables to work on in steps). */
    as: z.enum(['report', 'workbook', 'notebook']).default('report'),
  }),
  response: z.object({ artifact: artifactView, kept: z.object({ kind: z.enum(['report', 'workbook', 'notebook']), id: z.uuid() }) }), status: 201,
});
