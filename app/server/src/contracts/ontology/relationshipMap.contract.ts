// The relationship map (C.H.A.O.S, ENG-636, D441; docs/siloChaos.doc.md): where each link a plan crosses stands, and,
// where asked, a deterministic test of the ones not yet proven against their source records before any value crosses
// them. Discover probabilistically, validate deterministically: a link is used as fact only once validated within its
// scope or confirmed (invariant 4).
//
// The caller names each route by its ends as its manifest gives them (the field holding the key, the key it holds, the
// connector version each is read through), so the map holds patterns by what they join, not by ontology version.
// Counts and words come back, never a record value.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { asOfSchema, extraKeyFieldsSchema, keyTransformSchema } from './manifest.contract.ts';
export { asOfSchema, type AsOf } from './manifest.contract.ts';

export const PATTERN_STATES = ['discovered', 'inferred', 'validated', 'confirmed', 'rejected'] as const;
export type PatternState = (typeof PATTERN_STATES)[number];

const end = z.strictObject({
  connectionId: z.uuid(),
  object: z.string().min(1).max(500),
  field: z.string().min(1).max(500),
  connectorVersion: z.string().min(1).max(100),
});

export const routeEnds = z.strictObject({
  linkTypeId: z.uuid(),
  routeId: z.uuid(),
  origin: z.enum(['declared_fk', 'person_declared', 'inferred']),
  cardinality: z.enum(['one_to_one', 'one_to_many', 'many_to_many']),
  holder: end,
  target: end,
  /** A link found on the map that a plan carries (not an ontology route): it must be on the map, and is never entered. */
  found: z.literal(true).optional(),
  /** CH-78: the key written differently on the two sides, as the route converts it. */
  keyTransform: keyTransformSchema.optional(),
  /** A key of several fields: the pairs beyond the holder's and target's first. */
  extraKeyFields: extraKeyFieldsSchema.optional(),
  /** Stage 6: a key held once per period on the referenced side, followed at the holding record's own date. */
  asOf: asOfSchema.optional(),
});
export type RouteEnds = z.infer<typeof routeEnds>;

/**
 * ENG-641: groups of the holder's records that hold the key in another field, as the map learned it from a test that
 * found the link holds except for one group: a record whose `whenField` is one of `values` is keyed by `field`.
 */
export const keyConditions = z.array(z.strictObject({
  whenField: z.string().min(1).max(500),
  values: z.array(z.string().max(500)).min(1).max(20),
  field: z.string().min(1).max(500),
  keyTransform: keyTransformSchema.optional(),
})).max(10);
export type KeyConditions = z.infer<typeof keyConditions>;

/**
 * Stage 6 (ENG-642; v1.2 item 1): what a link means, told apart from whether its values join (utils/linkMeaning.util.ts).
 * Its role (what the holding field calls the record it names), whether the source's names say it, and on whose authority:
 * declared, a person, the source's names, or none (the values alone). Used as fact only once established.
 */
export const linkMeaning = z.object({
  role: z.string(),
  says: z.enum(['target', 'role', 'replacement']),
  replacement: z.enum(['replaced_by', 'replaces']).optional(),
  /** ai (ENG-788): Silo's AI read what the field names, the values having held; a person may say it is wrong at any time. */
  authority: z.enum(['declared', 'person', 'documented', 'names', 'behaviour', 'learned', 'ai', 'none']),
  words: z.string().nullable(),
  /** Stage 7: what documentation says the field is (a dictionary's description, a vendor pack's meaning). */
  documented: z.string().nullable(),
  /** ENG-788: why Silo's AI read the field so, where it settled the meaning. */
  reasons: z.string().nullable().optional(),
  established: z.boolean(),
});
export type LinkMeaningView = z.infer<typeof linkMeaning>;


export const routeStanding = z.object({
  routeId: z.uuid(),
  patternId: z.uuid(),
  state: z.enum(PATTERN_STATES),
  stale: z.boolean(),
  /** May a value cross it as fact now: confirmed, or validated within this scope, and not stale. */
  usable: z.boolean(),
  confidence: z.number().min(0).max(1),
  /** The validation it stands on, where it is validated. */
  validation: z.object({ id: z.uuid(), at: z.string(), statement: z.string() }).optional(),
  /**
   * Where it may not be used: why, in words (what the latest test found, or why it could not be tested). meaning: its
   * values hold, but nothing says what it means (stage 6): a person who may confirm the model says whether it is a link.
   */
  refusal: z.object({ outcome: z.enum(['fail', 'insufficient', 'rejected', 'unchecked', 'meaning']), statement: z.string() }).optional(),
  /** Stage 6 (ENG-642): what it means and on whose authority, for the reader to tell the model and the answer to show. */
  meaning: linkMeaning.optional(),
  /** ENG-641: where it may be used, the groups of records keyed in another field, which the reader of the link applies. */
  keyConditions: keyConditions.optional(),
  /** ENG-641: records of the same kind within each other (a bill of materials), as measured: how deep, how many loops. */
  hierarchy: z.object({ levels: z.int(), deeper: z.boolean(), cycles: z.int() }).optional(),
  /**
   * Stage 9 (ENG-645; CH-15 to 17), where usable: the earliest time a copy of its records (the Warehouse's) may be of and
   * still stand on this proof: since it last became proven again after being rejected or made stale, or since the map
   * first saw it. A copy older than this is not the records the proof stands for, so the sources are read instead.
   */
  coveredFrom: z.string().optional(),
});
export type RouteStanding = z.infer<typeof routeStanding>;

/** The most routes one plan asks about. */
export const MAX_STANDING_ROUTES = 64;

export const standRoutes = defineContract({
  // workspace (stage 10): whether a link a pipeline's join would follow holds now, for the systems as the pipeline reads them.
  service: 'ontology', name: 'standRoutes', method: 'POST', path: '/v1/relationship-map/standing', callers: ['executor', 'compile', 'workspace'],
  // A test adds evidence, and a repeat of it adds none (CH-34): calling again is safe.
  context: 'organisation', idempotency: 'none',
  // A test reads the sources within its own bound; the executor's wall time bounds the question.
  timeoutMs: 125_000,
  body: z.strictObject({
    routes: z.array(routeEnds).min(1).max(MAX_STANDING_ROUTES),
    /** Test each route not yet usable now, against its source records, before answering. */
    validate: z.boolean().default(false),
  }),
  response: z.object({ routes: z.array(routeStanding) }),
});

// ------------------------------------------------------------------------------------------------- people (CH-13, CH-111)

const patternEnd = z.object({ connectionId: z.uuid(), object: z.string(), field: z.string() });

/** A pattern as a person reads it: where it stands and why, in counts and words. */
export const patternView = z.object({
  id: z.uuid(),
  state: z.enum(PATTERN_STATES),
  stale: z.boolean(),
  staleCause: z.string().nullable(),
  /** Null where its evidence is withheld from the reader (stage 9: evidenceWithheld). */
  confidence: z.number().min(0).max(1).nullable(),
  /** The independent values tested and matched, each counted once; null where its evidence is withheld from the reader. */
  tested: z.int().nullable(),
  matched: z.int().nullable(),
  // Stage 7: written (a join already written down: a view, report, query, mapping or dictionary); vendor_pack (a signed
  // vendor schema pack, from public documentation).
  origin: z.enum(['declared_key', 'person_declared', 'value_overlap', 'naming', 'earlier_inference', 'written', 'vendor_pack']),
  expectedCardinality: z.enum(['one_to_one', 'one_to_many', 'many_to_many']),
  holder: patternEnd,
  target: patternEnd,
  linkTypeId: z.uuid().nullable(),
  routeId: z.uuid().nullable(),
  /** CH-78: how the key converts between the two sides, as learned from the values; null where it is written the same. */
  keyTransform: keyTransformSchema.nullable(),
  /** A key of several fields: the pairs beyond the holder's and target's first; null where the key is one field. */
  extraKeyFields: extraKeyFieldsSchema.nullable(),
  /** ENG-641: groups of the holder's records keyed in another field, as learned; null where there are none. */
  keyConditions: keyConditions.nullable(),
  /** Stage 6 (ENG-642): what it means and on whose authority; used as fact only once established. */
  meaning: linkMeaning,
  /** Stage 6: the target holds the key once per period, followed at each holding record's own date; null where once. */
  asOf: asOfSchema.nullable(),
  /**
   * Stage 7: the organisation's scorer's estimate that it is a true link, from what discovery saw before any test. It
   * orders what is tested; it never decides whether a link is used. Null where not scored.
   */
  score: z.number().min(0).max(1).nullable(),
  /**
   * ENG-641: records linked to records of the same kind (a bill of materials: this link and its partner from the same
   * records; or a record's parent of its own kind), measured when the link was last proven; null where it is not one.
   */
  hierarchy: z.object({
    via: z.enum(['pairs', 'self']),
    /** For pairs: the holder's other field naming the same kind of record (a component beside its assembly). */
    partnerField: z.string().nullable(),
    levels: z.int(),
    /** Deeper than Silo walks (utils/hierarchy.util.ts). */
    deeper: z.boolean(),
    cycles: z.int(),
    records: z.int(),
    /** Every pair was read; false where the read stopped at its bound. */
    whole: z.boolean(),
  }).nullable(),
  validatedAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  /** What the latest test or decision found, in words. */
  statement: z.string().nullable(),
  updatedAt: z.string(),
  /**
   * Stage 9 (ENG-645; CH-90 to 95): what its evidence found is not shown to this reader (its confidence, counts, words,
   * score, the groups' values, a hierarchy's measures, its evidence and history), as its tests read fields they may not
   * see plainly or markings they do not hold. Its ends, state and meaning are shown.
   */
  evidenceWithheld: z.boolean(),
});
export type PatternView = z.infer<typeof patternView>;

export const evidenceView = z.object({
  id: z.uuid(),
  kind: z.enum(['discovery', 'validation', 'person', 'ai', 'behaviour']),
  outcome: z.enum(['supports', 'pass', 'fail', 'insufficient', 'confirmed', 'rejected']),
  tested: z.int(),
  matched: z.int(),
  newTested: z.int(),
  complete: z.boolean(),
  statement: z.string(),
  tests: z.array(z.object({ test: z.string(), outcome: z.string(), detail: z.string() })),
  /** A person decided it, or Silo tested it. */
  by: z.enum(['person', 'silo']),
  createdAt: z.string(),
});

export const patternEventView = z.object({
  fromState: z.enum(PATTERN_STATES).nullable(),
  toState: z.enum(PATTERN_STATES),
  stale: z.boolean(),
  confidenceBefore: z.number().nullable(),
  confidenceAfter: z.number(),
  cause: z.string(),
  createdAt: z.string(),
});

export const listRelationships = defineContract({
  // compile: the links found and not yet in the ontology, offered to the model as found links it may follow (CH-40).
  // workspace (stage 10): the links on the systems a pipeline's joins read, as whoever checks it may see them.
  service: 'ontology', name: 'listRelationships', method: 'GET', path: '/v1/relationship-map/patterns', callers: ['gateway', 'compile', 'workspace'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    state: z.enum(PATTERN_STATES).optional(),
    /** Those a connection holds or is referred to by. */
    connectionId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  }),
  /** withheld: links on the map the reader may not know of (stage 9), counted, never named. */
  response: z.object({ patterns: z.array(patternView), withheld: z.int() }),
});

export const getRelationship = defineContract({
  // workspace (stage 10): a link that now holds, or that a pipeline's version joined on.
  service: 'ontology', name: 'getRelationship', method: 'GET', path: '/v1/relationship-map/patterns/:patternId', callers: ['gateway', 'workspace'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ patternId: z.uuid() }),
  response: z.object({
    pattern: patternView, evidence: z.array(evidenceView), history: z.array(patternEventView),
    /** CH-75: what uses the link through the ontology, by kind (apps, saved views, sets, Crons, Action types, scenarios...). */
    usedBy: z.array(z.object({ kind: z.string(), count: z.int() })),
    /** CH-76: the latest change is a person's decision that may be undone. */
    undoable: z.boolean(),
  }),
});

/** CH-76: a person's latest decision on a link (a confirmation, a rejection, a dispute) undone. The evidence stays. */
export const undoRelationshipChange = defineContract({
  service: 'ontology', name: 'undoRelationshipChange', method: 'POST', path: '/v1/relationship-map/patterns/:patternId/undo', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ patternId: z.uuid() }),
  response: z.object({ pattern: patternView }),
});

/** The drift that makes a link's evidence out of date: an object gone, a field renamed, a type or meaning changed. */
export const SOURCE_CHANGE_KINDS = ['object_removed', 'type_changed', 'rename', 'meaning_changed'] as const;

/**
 * Connector maintenance found the source changed (CH-77): every pattern with an end there is marked stale, with the
 * cause, and the connection's links are tested again in the background; with recheck, its proven links are re-tested on
 * a fresh read as well, so a falling match rate is found.
 */
export const markRelationshipsStale = defineContract({
  service: 'ontology', name: 'markRelationshipsStale', method: 'POST', path: '/v1/relationship-map/source-changes', callers: ['connector-maintenance'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    changes: z.array(z.strictObject({
      object: z.string().min(1).max(500), field: z.string().min(1).max(500).nullable(), kind: z.enum(SOURCE_CHANGE_KINDS),
    })).max(200),
    recheck: z.boolean().default(false),
  }),
  response: z.object({ staled: z.int(), queued: z.boolean() }),
});

/**
 * Anyone who can see a found link may dispute it (CH-77, CH-111): it is marked stale and tested again before its next use.
 * A declared key is not disputed here: it is the source's own.
 */
export const disputeRelationship = defineContract({
  service: 'ontology', name: 'disputeRelationship', method: 'POST', path: '/v1/relationship-map/patterns/:patternId/disputes', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ patternId: z.uuid() }),
  body: z.strictObject({ reason: z.string().trim().min(1).max(500) }),
  response: z.object({ pattern: patternView }),
});

/** A person with ontology.confirm confirms or rejects a link (CH-13): their decision is evidence, and stands until changed. */
export const decideRelationship = defineContract({
  service: 'ontology', name: 'decideRelationship', method: 'POST', path: '/v1/relationship-map/patterns/:patternId/decisions', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ patternId: z.uuid() }),
  body: z.strictObject({
    decision: z.enum(['confirm', 'reject']), reason: z.string().trim().max(500).optional(),
    /** Stage 6: confirming, what the link is in the person's own words ("the station it was tested at"). */
    meaning: z.string().trim().min(1).max(100).optional(),
  }),
  response: z.object({ pattern: patternView }),
});

// ---------------------------------------------------------------------------- questions about links (stage 12)

const questionEnd = z.object({ connectionId: z.uuid(), object: z.string(), field: z.string() });

/**
 * Stage 12 (ENG-649): the links whose values hold but whose meaning only a person can give, asked about once for each
 * name a field is written under, for one kind of record at a time: "these fields hold People's employee ids in every
 * value Silo checked; their names say approved_by, raised_by, owner: which of them are people?". One answer decides
 * every link listed under that name; the values still proved each. Ordered by operational relevance: names a task
 * needed first, then names something depends on, then the rest.
 */
export const relationshipQuestion = z.object({
  /** The key the fields hold: its system, object and field. */
  target: questionEnd,
  names: z.array(z.object({
    /** The name, as the first of its fields writes it; fields are grouped by their name in lower case. */
    name: z.string(),
    links: z.array(z.object({ patternId: z.uuid(), holder: questionEnd })),
    /** The last time a task needed one of these links and was refused for its meaning; asked first. */
    wantedAt: z.string().nullable(),
    /** Something depends on one of these links: an app, saved view, set, Cron, Action type or a proven route. */
    needed: z.boolean(),
    /**
     * ENG-788: what Silo's AI read the name to mean, where it has: names (whether a field so named holds the record), sure
     * (no other sensible reading), the role in words and why. Read surely as naming it, the links are used; a person may say
     * it is wrong at any time. Read unsurely, they wait for a person, the AI's reading shown.
     */
    ai: z.object({ names: z.boolean(), sure: z.boolean(), role: z.string(), reasons: z.string() }).optional(),
    /**
     * ENG-790: what the links' records showed, where they showed something: supports (they behave as references to the
     * records named, by time or agreement with another path: used now), or contradicts (by time, no more than chance: they
     * wait, and the AI's reading cannot settle them), in words (counts, never values).
     */
    behaviour: z.object({ verdict: z.enum(['supports', 'contradicts']), words: z.string() }).optional(),
    /**
     * ENG-796: for a name Silo settled without a person, on what (its name, its records, its AI's reading checked by them),
     * and whether anything in its records could have said otherwise (false: nothing could, so a person's look matters most).
     */
    basis: z.enum(['names', 'behaviour', 'learned', 'ai']).optional(),
    checked: z.boolean().optional(),
    /**
     * ENG-800: Silo asks this first (one of the few whose answer teaches it most: what it could not check, deciding the
     * most links and patterns), ranked from 1.
     */
    ask: z.int().min(1).optional(),
  })),
});

/** ENG-800: a pattern Silo learned from a person's answer, applied to other links as a reading (names and keys only). */
export const lessonView = z.object({
  id: z.uuid(),
  kind: z.enum(['name', 'system']),
  /** A name lesson: the key and the name, and the answer (yes with the role, or no). */
  target: z.object({ connectionId: z.uuid(), object: z.string(), field: z.string() }).nullable(),
  name: z.string().nullable(),
  answer: z.enum(['yes', 'no']).nullable(),
  meaning: z.string().nullable(),
  /** A system lesson: the system holding other parties' look-alike codes. */
  holderConnectionId: z.uuid().nullable(),
  learnedBy: z.uuid(),
  learnedAt: z.string(),
  uses: z.int(),
});
export type LessonView = z.infer<typeof lessonView>;
export type RelationshipQuestion = z.infer<typeof relationshipQuestion>;

export const listRelationshipQuestions = defineContract({
  service: 'ontology', name: 'listRelationshipQuestions', method: 'GET', path: '/v1/relationship-map/questions', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  /**
   * withheld: links waiting on a person the reader may not know of (stage 9), counted, never named. read (ENG-788): the
   * names Silo's AI read as holding their record, used now, for a person to say right or wrong (a person's word stands).
   */
  response: z.object({
    questions: z.array(relationshipQuestion), read: z.array(relationshipQuestion), withheld: z.int(),
    /** ENG-800: the patterns Silo learned from people's answers and applies, for anyone who may confirm the model to forget. */
    lessons: z.array(lessonView).default([]),
  }),
});

/** ENG-800: a lesson forgotten, by one who may confirm the model: the links it settled wait again or are read afresh. */
export const forgetRelationshipLesson = defineContract({
  service: 'ontology', name: 'forgetRelationshipLesson', method: 'POST', path: '/v1/relationship-map/lessons/:lessonId/forget', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: z.object({ lessonId: z.uuid() }),
  response: z.object({ lesson: lessonView, released: z.int() }),
});

/**
 * A person with ontology.confirm answers for one name: yes, every listed field so named holds that record (each link is
 * confirmed, in their name); or no (each is rejected). Only the links they were shown, and only those still waiting on
 * this very question (the same key and name, its values holding, its meaning unsaid): any other is skipped, and said.
 */
export const answerRelationshipQuestion = defineContract({
  service: 'ontology', name: 'answerRelationshipQuestion', method: 'POST', path: '/v1/relationship-map/questions/answers', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    target: z.strictObject({ connectionId: z.uuid(), object: z.string().min(1).max(200), field: z.string().min(1).max(200) }),
    name: z.string().trim().min(1).max(200),
    answer: z.enum(['yes', 'no']),
    patternIds: z.array(z.uuid()).min(1).max(500),
    /** Saying yes, what these fields are in the person's own words ("who approved it"). */
    meaning: z.string().trim().min(1).max(100).optional(),
    /**
     * D-53: let the answer stand for fields of this name holding this key in systems connected later, as a standing
     * decision in the person's name (invariant 9). Never a default: only when the person chooses it.
     */
    standing: z.boolean().optional(),
    /**
     * ENG-800: whether Silo learns from this answer (default yes): fields of this name holding this key, now and in systems
     * connected later, are read as it says, and a No teaches it the system holds others' look-alike codes. False for an
     * answer about some of a name's fields only (the name holds both kinds, so nothing about the name is learned).
     */
    learn: z.boolean().optional(),
  }),
  response: z.object({ decided: z.int(), skipped: z.int(), standingAnswerId: z.uuid().nullable() }),
});

/** D-53: an answer about a field name let stand for systems connected later, as those who may know of its key see it. */
export const standingAnswerView = z.object({
  id: z.uuid(),
  target: questionEnd,
  name: z.string(),
  answer: z.enum(['yes', 'no']),
  meaning: z.string().nullable(),
  decidedBy: z.uuid(),
  decidedAt: z.string(),
  /** How many links Silo has decided under it, and when it last did. */
  uses: z.int(),
  lastUsedAt: z.string().nullable(),
});
export type StandingAnswerView = z.infer<typeof standingAnswerView>;

export const listStandingAnswers = defineContract({
  service: 'ontology', name: 'listStandingAnswers', method: 'GET', path: '/v1/relationship-map/standing-answers', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ answers: z.array(standingAnswerView), withheld: z.int() }),
});

/** D-53: a standing answer withdrawn, by its maker or another who may confirm the model; what it decided stays, each undoable. */
export const withdrawStandingAnswer = defineContract({
  service: 'ontology', name: 'withdrawStandingAnswer', method: 'POST', path: '/v1/relationship-map/standing-answers/:answerId/withdraw', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: z.object({ answerId: z.uuid() }),
  response: z.object({ answer: standingAnswerView }),
});

// ---------------------------------------------------------------------------------------------- proof (stage 8)

/** One piece of evidence an answer stood on, as an auditor reads it (stage 8, CH-110): counts and words, never a value. */
export const proofItem = z.object({
  evidenceId: z.uuid(),
  patternId: z.uuid(),
  holder: patternEnd,
  target: patternEnd,
  /** validation: Silo's test; person: a person's decision. */
  kind: z.enum(['discovery', 'validation', 'person', 'ai', 'behaviour']),
  outcome: z.enum(['supports', 'pass', 'fail', 'insufficient', 'confirmed', 'rejected']),
  /** The test's method and its version (containment_beta_v1), or person. */
  method: z.string(),
  tests: z.array(z.object({ test: z.string(), outcome: z.string(), detail: z.string() })),
  /** What it covered: the connector versions it read through, how it read the values, how many, when. */
  scope: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  tested: z.int(),
  matched: z.int(),
  complete: z.boolean(),
  statement: z.string(),
  createdAt: z.string(),
});
export type ProofItem = z.infer<typeof proofItem>;

/**
 * Stage 8 (ENG-644; v1.2 item 9, CH-110): the evidence an answer's links stood on (the validations its lineage names),
 * each with its test, version, scope and result, so an auditor can see how each link was known and repeat the test. A
 * replay of the sources as they were is said to be unavailable: Silo keeps no copy of a source's state.
 */
export const proveRelationships = defineContract({
  service: 'ontology', name: 'proveRelationships', method: 'POST', path: '/v1/relationship-map/proof', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ evidenceIds: z.array(z.uuid()).min(1).max(64) }),
  response: z.object({
    items: z.array(proofItem),
    replay: z.object({ available: z.boolean(), reason: z.string() }),
  }),
});

/**
 * Stage 8: each of those links tested again now, against its source records as they are, beside what was found then:
 * the outcome, the counts, the connector versions and how the values were read, with the differences in words.
 */
export const retestRelationships = defineContract({
  service: 'ontology', name: 'retestRelationships', method: 'POST', path: '/v1/relationship-map/retest', callers: ['gateway'],
  // Each link is read again at its sources: a few at a time, within the longest a call may wait.
  context: 'organisation', idempotency: 'none', timeoutMs: 270_000,
  body: z.strictObject({ evidenceIds: z.array(z.uuid()).min(1).max(8) }),
  response: z.object({
    links: z.array(z.object({
      patternId: z.uuid(), holder: patternEnd, target: patternEnd,
      then: proofItem, now: proofItem.nullable(),
      /** The differences between then and now, in words; empty where the test found the same. */
      differences: z.array(z.string()),
    })),
  }),
});

// ------------------------------------------------------------------------------- joins already written down (stage 7)

/** What wrote the joins: a view's or report's SQL, an export of query history, an integration's mapping, a data dictionary. */
export const WRITTEN_KINDS = ['view', 'report', 'query_history', 'integration_mapping', 'dictionary'] as const;
const writtenEnd = z.strictObject({ connectionId: z.uuid().optional(), object: z.string().trim().min(1).max(500), field: z.string().trim().min(1).max(500) });

/**
 * Stage 7 (ENG-643; v1.2 item 3, CH-20 to CH-24): joins already written down, given by a person who may propose to the
 * model. SQL statements are read for their joins and dropped (structure only, never a literal); mappings and a
 * dictionary's references are joins as given. Each join between two connected objects, one side a key, is a candidate on
 * the map (origin written), tested against the values before it is used; a dictionary's description saying what a field
 * refers to documents its links' meaning. A repeat adds evidence, never confidence.
 */
export const recordWrittenJoins = defineContract({
  service: 'ontology', name: 'recordWrittenJoins', method: 'POST', path: '/v1/relationship-map/written', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    kind: z.enum(WRITTEN_KINDS),
    /** What it is called where it lives: the report's or view's name, the export's or mapping's. */
    name: z.string().trim().min(1).max(200),
    /** The connection its tables are in, where it is one; otherwise each is found among the connected systems by name. */
    connectionId: z.uuid().optional(),
    statements: z.array(z.string().max(100_000)).max(1_000).optional(),
    mappings: z.array(z.strictObject({ from: writtenEnd, to: writtenEnd })).max(2_000).optional(),
    dictionary: z.array(z.strictObject({
      object: z.string().trim().min(1).max(500), field: z.string().trim().min(1).max(500),
      description: z.string().trim().max(500).optional(), references: writtenEnd.optional(),
    })).max(5_000).optional(),
  }).refine((b) => (b.statements?.length ?? 0) + (b.mappings?.length ?? 0) + (b.dictionary?.length ?? 0) > 0, 'nothing written down was given'),
  response: z.object({
    statements: z.int(),
    /** Statements that could not be followed: counted, never half-read. */
    unread: z.int(),
    joins: z.int(),
    /** Joins naming a table or column no connected system holds, or more than one does. */
    unresolved: z.int(),
    /** Joins between two fields neither of which is a key. */
    notKeys: z.int(),
    entered: z.int(),
    seen: z.int(),
    documented: z.int(),
    patterns: z.array(z.object({ id: z.uuid(), holder: patternEnd, target: patternEnd, times: z.int() })),
  }),
  maxBodyBytes: 8_000_000,
});

// ------------------------------------------------------------------------------------------- proven chains (CH-79)

const chainHop = z.strictObject({ linkTypeId: z.uuid(), routeId: z.uuid(), fromTypeId: z.uuid(), toTypeId: z.uuid() });

/** A chain of links an answer crossed while each stood (CH-79): reused for the same kind of question, each record still checked. */
export const chainView = z.object({
  id: z.uuid(),
  hops: z.array(chainHop).min(2).max(7),
  /** Whether following it may give several records at its end for one at its start. */
  multiplies: z.boolean(),
  uses: z.int(),
  lastProvenAt: z.string(),
  /** Whether every link in it stands as fact now (declared, confirmed, or validated and not stale). */
  stands: z.boolean(),
});
export type ChainView = z.infer<typeof chainView>;

export const recordRelationshipChains = defineContract({
  service: 'ontology', name: 'recordRelationshipChains', method: 'POST', path: '/v1/relationship-map/chains', callers: ['executor'],
  // A chain proven again counts a use: a repeat after a lost reply counts one more, which changes no answer.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    chains: z.array(z.strictObject({ hops: z.array(chainHop.extend({ multiplies: z.boolean() })).min(2).max(7) })).min(1).max(8),
  }),
  response: z.object({ recorded: z.int() }),
});

export const listRelationshipChains = defineContract({
  // compile: the chains that stand, offered to the model so the route is reused, not found again (CH-79).
  service: 'ontology', name: 'listRelationshipChains', method: 'GET', path: '/v1/relationship-map/chains', callers: ['gateway', 'compile'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
  /** withheld: chains crossing a type or link the reader does not see (stage 9), counted, never named. */
  response: z.object({ chains: z.array(chainView), withheld: z.int() }),
});
