// Findings (spec 38.3, 38.5, 38.7, 38.10, 38.11).
//
// A finding is a stated fact about named objects, produced by one detector in one run. It
// holds the detector and version, the object type and object ids, the property names
// examined, the contributing connections, the computation (statistic, threshold crossed,
// population, sample size), coverage and its markings (from lineage), plus a score within
// its detector, links to other findings about the same objects, and its run. Never a
// record value. A finding is visible only to a viewer who can see its object type and
// every property it names, and who holds every marking on it.
//
// Dispositions: an organisation disposition (finding.disposition) counts toward tuning the
// detector's threshold (38.5); a disposition in a Lens is personal and never does (38.9).
//
// Ranking (38.7): a model reads a summary of the reader's current findings and proposes an
// order. It cannot introduce a finding (a placement naming none is discarded and counted),
// it must cite (an uncited placement is discarded), and what it leaves out stays visible,
// listed as unranked.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

export const DISPOSITIONS = ['confirmed', 'dismissed', 'deferred'] as const;

export const computationView = z.object({
  /** The statistic's name, e.g. robust_z, fill_rate, group_size, disputed_properties. */
  statistic: z.string(),
  /** The statistic's value for this finding: a computed figure, never a record value. */
  value: z.number(),
  threshold: z.number(),
  /** ge: raised when the value is at least the threshold; le: at most. */
  comparison: z.enum(['ge', 'le']),
  population: z.int(),
  sampleSize: z.int(),
  /**
   * D307, name_screening: the list entry the object matched (its type and Silo object id), each
   * field's grade, the best name pair's score, and each field's log-likelihood contribution to
   * the probability. Grades and figures, never a name or a date.
   */
  screening: z.object({
    listObjectTypeId: z.uuid(),
    listObjectId: z.uuid(),
    levels: z.object({
      name: z.enum(['exact', 'strong', 'medium', 'weak', 'none']),
      dob: z.enum(['exact', 'transposed', 'year_month', 'year', 'near', 'disagree', 'missing']),
      country: z.enum(['agree', 'disagree', 'missing']),
      identifier: z.enum(['agree', 'disagree', 'missing']),
    }),
    nameScore: z.number(),
    contributions: z.object({ name: z.number().nullable(), dob: z.number().nullable(), country: z.number().nullable(), identifier: z.number().nullable() }),
  }).optional(),
  /**
   * D314, clause_comparison: the document compared (its media item and file), the library and the
   * version compared against, and each clause found missing, changed or added: the standard's key,
   * the contract clause's number and page, and how alike. Never the contract's words: the words
   * added and removed are worked out again when asked (explainClauseFinding), under the reader's access.
   */
  clauses: z.object({
    libraryId: z.uuid(),
    libraryVersion: z.int().min(1),
    mediaSetId: z.uuid(),
    mediaItemId: z.uuid(),
    fileId: z.uuid(),
    missing: z.int().min(0), changed: z.int().min(0), added: z.int().min(0), matched: z.int().min(0),
    results: z.array(z.object({
      key: z.string().nullable(),
      kind: z.enum(['missing', 'changed', 'added']),
      similarity: z.number().nullable(),
      number: z.string().nullable(),
      page: z.string().nullable(),
    })),
  }).optional(),
  /**
   * D414, the scan: its pattern, the property that grouped the records and one of them, what the finding is about where
   * the group is another type's object (a supplier, by Silo object id), and its figures (days late, a rise in per cent,
   * an amount at stake). Identifiers and figures, never a record value: who it is about is read when it is shown.
   */
  scan: z.object({
    pattern: z.string(),
    groupBy: z.string(),
    example: z.uuid(),
    party: z.string().optional(),
    about: z.object({ objectTypeId: z.uuid(), objectId: z.uuid() }).optional(),
    /**
     * ENG-561: the same pattern about the same thing, from run to run (a run states its findings afresh, each with a new
     * id): derived from the detector and what it is about, or the group's key where it is about no other object. An
     * identifier, never the value it was derived from.
     */
    subject: z.uuid().optional(),
    figures: z.record(z.string(), z.number().nullable()),
    /** The currency of the amount at stake, where the records it rests on name one (ISO 4217). */
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  }).optional(),
});

export const coverageView = z.object({ decided: z.int(), disputed: z.int(), empty: z.int(), unchecked: z.int() });

/**
 * ENG-609: a decision on a finding that no longer held when the same thing was raised again, kept with the new finding
 * until someone decides it again: the organisation's, or the reader's own (forYou); what it was, who made it and when,
 * why it is back (it got worse, or the date it was put off until came), and what was at stake then and now.
 */
export const returnedView = z.object({
  forYou: z.boolean(),
  disposition: z.enum(['dismissed', 'deferred']),
  decidedBy: z.uuid(),
  decidedAt: z.string(),
  why: z.enum(['worse', 'due']),
  scoreThen: z.number().nullable(),
  scoreNow: z.number(),
  deferUntil: z.string().nullable(),
});

/**
 * ENG-609: when a finding put off comes back: a date, sooner if it gets worse (what is at stake grows by more than a
 * quarter), or both. Only a finding put off says so, and it says at least one.
 */
const deferral = {
  until: z.iso.datetime({ offset: true }).optional(),
  orWorse: z.boolean().optional(),
};
const deferralSaid = (b: { disposition: string; until?: string | undefined; orWorse?: boolean | undefined }) =>
  b.disposition === 'deferred' ? b.until !== undefined || b.orWorse === true : b.until === undefined && b.orWorse === undefined;
const DEFERRAL_MESSAGE = 'a finding put off says when it comes back (a date, if it gets worse, or both); only one put off says so';

export const findingView = z.object({
  id: z.uuid(),
  detector: z.string(),
  detectorVersion: z.string(),
  runId: z.uuid(),
  objectTypeId: z.uuid(),
  /** Silo object ids. */
  objectIds: z.array(z.uuid()),
  /** Property API names examined. */
  properties: z.array(z.string()),
  connectionIds: z.array(z.uuid()),
  markingIds: z.array(z.uuid()),
  computation: computationView,
  coverage: coverageView,
  score: z.number(),
  links: z.array(z.object({ findingId: z.uuid(), sharedObjects: z.int() })),
  orgDisposition: z.enum(DISPOSITIONS).nullable(),
  /** The disposition in the Lens the request named, if any. */
  lensDisposition: z.enum(DISPOSITIONS).nullable(),
  /** The reader's own decision (their own model, stage 3): theirs alone, never counted. */
  yourDisposition: z.enum(DISPOSITIONS).nullable(),
  /**
   * ENG-609: the organisation's decision: who made it and when, when one put off comes back, and whether it was carried
   * from an earlier run's finding about the same thing.
   */
  orgDecided: z.object({ by: z.uuid(), at: z.string(), deferUntil: z.string().nullable(), orWorse: z.boolean(), carried: z.boolean() }).nullable(),
  /** ENG-609: the reader's own decision: when it was made, and when one put off comes back. */
  yourDecided: z.object({ at: z.string(), deferUntil: z.string().nullable(), orWorse: z.boolean() }).nullable(),
  /** ENG-609: decisions that came back with it, the organisation's and the reader's own, while not decided again. */
  returned: z.array(returnedView),
  /**
   * Where the organisation turned inference on for findings (D73): the chance a finding of this
   * detector on this type is confirmed rather than dismissed, from the organisation's own
   * dispositions (a uniform prior), with its 95% interval and evidence. Null otherwise. The
   * finding stays a computed fact; this says how often such facts proved useful.
   */
  usefulness: z.object({
    probability: z.number(), interval: z.tuple([z.number(), z.number()]), confirmed: z.int(), dismissed: z.int(), statement: z.string(),
  }).nullable(),
  current: z.boolean(),
  raisedAt: z.string(),
  /** When a later run no longer raised it, or raised it again; null while current. */
  supersededAt: z.string().nullable(),
  /** The finding's version: an organisation disposition names it, so two people deciding at once do not overwrite each other. */
  version: z.int().min(1),
});
export type FindingView = z.infer<typeof findingView>;

// ask: explaining a finding (36.4).
// compile: an object's one history across systems (D426) reads the findings naming it.
const CALLERS = ['gateway', 'scheduler', 'fde-orchestrator', 'studio', 'canvas-layout', 'ask', 'compile'] as const;

/**
 * Findings raised after a moment on these object types, as the reader may see them: Home's
 * "new findings on object sets the person follows" (spec 33.7), the types being those of the
 * sets. Current findings only; one dismissed for the organisation is not new to anyone.
 */
export const listFindingsRaisedSince = defineContract({
  service: 'recognition', name: 'listFindingsRaisedSince', method: 'POST', path: '/v1/findings/raised-since', callers: ['workspace'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    since: z.iso.datetime({ offset: true }),
    objectTypeIds: z.array(z.uuid()).min(1).max(50),
    limit: z.int().min(1).max(100).default(20),
  }),
  response: z.object({
    findings: z.array(z.object({ finding: findingView, detectorName: z.string(), objectTypeName: z.string(), objectTypePlural: z.string() })),
    more: z.boolean(),
    /** Findings left out because the reader may not see what they examined (38.11): a count, never which. */
    withheld: z.int(),
  }),
  maxBodyBytes: 4096,
});

/** D414: what the scan found, as the reader may see it: each finding with its pattern, what it is about by name, and its figures. */
export const scanFindingView = z.object({
  findingId: z.uuid(),
  /** ENG-561: what it is about, the same from run to run (computation.scan.subject); null for a finding raised before it was kept. */
  subject: z.uuid().nullable(),
  /** ENG-609: decisions that came back with it (it got worse, or its date came), the organisation's and the reader's. */
  returned: z.array(returnedView),
  detector: z.string(),
  detectorName: z.string(),
  objectTypeId: z.uuid(),
  objectTypePlural: z.string(),
  /** The records it rests on, how many. */
  records: z.int(),
  /** What it is about (a supplier, a part), named as the reader may see its title; null where it is not another type's object or the reader may not see it. */
  about: z.object({ objectTypeId: z.uuid(), objectId: z.uuid(), typeName: z.string(), title: z.string().nullable() }).nullable(),
  /** The property that grouped the records, as the reader reads its name, where the finding is not about another object. */
  groupedBy: z.string().nullable(),
  value: z.number(),
  figures: z.record(z.string(), z.number().nullable()),
  /** The currency of the amount at stake, where there is one. */
  currency: z.string().nullable(),
  /** problem_reach: what the problem's lot reached, by type (as the reader names them), and the parties on it (customers). */
  reached: z.array(z.object({ name: z.string(), count: z.int() })),
  parties: z.array(z.object({ name: z.string(), count: z.int() })),
  raisedAt: z.string(),
});

export const listScanFindings = defineContract({
  service: 'recognition', name: 'listScanFindings', method: 'GET', path: '/v1/recognition/scan/findings', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
  response: z.object({ findings: z.array(scanFindingView), withheld: z.int(),
    /** ENG-778: the checks switched on across the organisation; none on means an empty list is not an all-clear. */
    checksOn: z.int() }),
});

export const listFindings = defineContract({
  service: 'recognition', name: 'listFindings', method: 'GET', path: '/v1/recognition/findings', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    objectTypeId: z.uuid().optional(),
    detector: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
    /** A detector by its id, as a Cron's finding condition names it (40.3). */
    detectorId: z.uuid().optional(),
    /** Superseded findings too. */
    includeSuperseded: z.enum(['true', 'false']).default('false'),
    /** Apply a Lens: its dismissed findings are silenced for its owner (38.9). */
    lensId: z.uuid().optional(),
    /** The reader's own dismissals are silenced for them unless they ask to see those too (to change their mind). */
    includeDismissedByYou: z.enum(['true', 'false']).default('false'),
    /**
     * Their own model: findings on these types first, in this order (the types the reader uses most, as their model has
     * learned), newest first within each, across every finding rather than within the newest read. Comma separated.
     */
    firstTypeIds: z.string().regex(/^[0-9a-f-]{36}(,[0-9a-f-]{36}){0,19}$/).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }),
  response: z.object({
    findings: z.array(findingView),
    /** Findings left out because the reader cannot see them. Counted, never described. */
    withheld: z.int(),
    /** Findings silenced by the reader's own dismissals (or the Lens's). */
    silenced: z.int(),
  }),
});

export const getFinding = defineContract({
  service: 'recognition', name: 'getFinding', method: 'GET', path: '/v1/recognition/findings/:findingId', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ findingId: z.uuid() }),
  query: z.strictObject({ lensId: z.uuid().optional() }),
  response: findingView,
});

/** The findings panel of an object view or a clone (38.10). */
/**
 * Why a name screening finding was raised (D307): both objects' names, dates of birth, countries
 * and identifiers as the reader may see them now, the best name pair part by part, and each
 * field's grade and contribution. Worked out when asked and kept nowhere.
 */
const screeningSide = z.object({
  objectTypeId: z.uuid(), objectId: z.uuid(),
  names: recordValue(z.array(z.string())), dateOfBirth: recordValue(z.json()), countries: recordValue(z.array(z.string())), identifiers: recordValue(z.array(z.string())),
});
export const screeningExplanation = z.object({
  findingId: z.uuid(),
  probability: z.number(),
  levels: computationView.shape.screening.unwrap().shape.levels,
  contributions: computationView.shape.screening.unwrap().shape.contributions,
  subject: screeningSide,
  listEntry: screeningSide,
  names: z.object({
    subject: recordValue(z.string()), listEntry: recordValue(z.string()), score: z.number(),
    matches: z.array(z.object({ subject: recordValue(z.string()), listEntry: recordValue(z.string()), how: z.enum(['exact', 'equivalent', 'phonetic', 'spelling', 'initial']) })),
    unmatchedSubject: recordValue(z.array(z.string())), unmatchedListEntry: recordValue(z.array(z.string())),
  }),
});

export const explainScreeningFinding = defineContract({
  service: 'recognition', name: 'explainScreeningFinding', method: 'GET', path: '/v1/recognition/findings/:findingId/screening', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ findingId: z.uuid() }), response: screeningExplanation,
});

/** D314: why a clause comparison finding was raised, worked out again from the document now, under the reader's access. Kept nowhere. */
export const clauseExplanation = z.object({
  library: z.object({ id: z.uuid(), name: z.string(), documentKind: z.string(), version: z.int(), current: z.boolean() }),
  document: z.object({ fileId: z.uuid(), mediaSetId: z.uuid(), mediaItemId: z.uuid(), name: z.string() }),
  /** Each clause as compared now (matched ones too, in the contract's order), with the words. */
  results: recordValue(z.array(z.object({
    kind: z.enum(['matched', 'changed', 'missing', 'added']),
    key: z.string().nullable(),
    title: z.string().nullable(),
    standardText: z.string().nullable(),
    number: z.string().nullable(),
    heading: z.string().nullable(),
    page: z.string().nullable(),
    similarity: z.number().nullable(),
    diff: z.array(z.object({ op: z.enum(['same', 'added', 'removed']), text: z.string() })).nullable(),
    /** An added clause's own words. */
    text: z.string().nullable(),
  }))),
});

export const explainClauseFinding = defineContract({
  service: 'recognition', name: 'explainClauseFinding', method: 'GET', path: '/v1/recognition/findings/:findingId/clauses', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ findingId: z.uuid() }), response: clauseExplanation,
});

export const listObjectFindings = defineContract({
  service: 'recognition', name: 'listObjectFindings', method: 'GET', path: '/v1/recognition/object-types/:objectTypeId/objects/:objectId/findings',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: z.strictObject({ objectTypeId: z.uuid(), objectId: z.uuid() }),
  query: z.strictObject({ lensId: z.uuid().optional() }),
  response: z.object({ findings: z.array(findingView), withheld: z.int() }),
});

/**
 * A person's own decision on a finding (their own model, stage 3; the Lens folded in): theirs wherever findings are shown
 * to them, never counted toward tuning. Needs nothing beyond seeing the finding (38.11).
 */
export const recordMyDisposition = defineContract({
  service: 'recognition', name: 'recordMyDisposition', method: 'PUT', path: '/v1/recognition/my-dispositions/:findingId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ findingId: z.uuid() }),
  body: z.strictObject({ disposition: z.enum(DISPOSITIONS), ...deferral }).refine(deferralSaid, { message: DEFERRAL_MESSAGE, path: ['until'] }),
  response: z.object({ findingId: z.uuid(), disposition: z.enum(DISPOSITIONS), recordedAt: z.string(), deferUntil: z.string().nullable(), orWorse: z.boolean() }),
});

export const removeMyDisposition = defineContract({
  service: 'recognition', name: 'removeMyDisposition', method: 'DELETE', path: '/v1/recognition/my-dispositions/:findingId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ findingId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/** finding.disposition: an organisation disposition, which counts toward tuning (38.5). */
export const dispositionFinding = defineContract({
  service: 'recognition', name: 'dispositionFinding', method: 'POST', path: '/v1/recognition/findings/:findingId/disposition',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ findingId: z.uuid() }),
  body: z.strictObject({ disposition: z.enum(DISPOSITIONS), version: z.int().min(1), ...deferral }).refine(deferralSaid, { message: DEFERRAL_MESSAGE, path: ['until'] }),
  response: z.object({
    finding: findingView,
    /** The threshold movement this disposition caused, if any. */
    tuned: z.object({ from: z.number(), to: z.number() }).nullable(),
  }),
});

export const rankingView = z.object({
  ranked: z.array(z.object({ findingId: z.uuid(), position: z.int(), citation: z.string() })),
  /** Visible findings the model left out, listed below the ranking. */
  unranked: z.array(z.uuid()),
  discarded: z.object({ unknown: z.int(), uncited: z.int(), duplicate: z.int() }),
});

/** recognition.run: a model's proposed order of the reader's current findings (38.7). */
export const rankFindings = defineContract({
  service: 'recognition', name: 'rankFindings', method: 'POST', path: '/v1/recognition/rankings',
  callers: ['gateway', 'fde-orchestrator'], shed: 'recognition_run', context: 'organisation', idempotency: 'none',
  body: z.strictObject({ objectTypeId: z.uuid().optional(), limit: z.int().min(1).max(200).default(50) }),
  response: rankingView,
  maxBodyBytes: 2048,
});
