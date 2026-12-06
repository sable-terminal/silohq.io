// Each person's own model (docs/siloPersonalModel.doc.md; 4 Dec 2026), a layer over the organisation's model kept per
// membership in ontology.personal_* and laid over their vocabulary by compile, which serves it: compile holds the
// reader's access, so a name is given only to what the person may see. Stage 1: their own names for the organisation's
// object types and properties, which their vocabulary shows them (and Ask hears) in place of the organisation's; and an
// administrator's read of someone's own model, under member.model_read over that person, recorded in the audit log and
// shown to the person.
//
// A name is a person's own words for an element, never a record value. An element is named by the id that stays the
// same across versions (an object type's id, a property's identity id), so a name follows the organisation's renames.
//
// Stage 2: their own calculated properties of a type (days late), from recipes over the type's own properties; their own
// metrics, defined as the organisation's are (D423); and names for link types and the organisation's metrics. A plan that
// uses a calculation carries it (plan.contract.ts planCalculation), so a rerun means what it meant; a metric is expanded
// into the plan's measures when the plan is made, as the organisation's are.
//
// Stage 5: their own data (a spreadsheet kept in a Silo of theirs under a marking only they hold) is served by workspace
// (contracts/workspace/personalSource.contract.ts); its kinds of thing reach their vocabulary marked ownData.
//
// Stage 6: an element is shared with a colleague (ontology.personal_shares): a calculation or metric to copy into their
// own model, a source of their own data to read as it is; a metric is proposed to the organisation by the usual proposal,
// and once merged, the person's gives way to the organisation's and they keep their name for it.
//
// Stage 4: Silo learns from how each person works (workspace.usage_counts): what they open, ask about and show, counted
// by reference and day, never a value, a question's words or a filter's value. It changes what comes first for them
// (Explore's list, a type's columns, Ask's suggestions, Home, findings), never what anyone may see. On unless they switch
// it off; they can reset it, which deletes their counts. Kept 180 days.

import { carriedMetric } from './compile.contract.ts';
import { readObjectView } from '../executor/objectView.contract.ts';
import { RUN_TIMEOUT_MS } from '../executor/result.contract.ts';
import { shareGrantee } from '../workspace/sharing.contract.ts';
import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { METRIC_MEASURES, METRIC_UNITS, metricCondition } from '../ontology/manifest.contract.ts';
import { calculationRecipe } from '../planner/plan.contract.ts';

export const PERSONAL_NAME_KINDS = ['object_type', 'property', 'link_type', 'metric'] as const;

export const personalNameView = z.object({
  id: z.uuid(),
  elementKind: z.enum(PERSONAL_NAME_KINDS),
  /** An object type's id, or a property's identity id. */
  elementId: z.uuid(),
  /** For a property: its type. */
  objectTypeId: z.uuid().nullable(),
  name: z.string(),
  /** For a type: what they call more than one. */
  pluralName: z.string().nullable(),
  /** For a link type: its name read from its second type (an order's "supplier"); name is read from its first. */
  reverseName: z.string().nullable(),
  updatedAt: z.string(),
  /** Proposed to the organisation as its name, waiting for its proposal to be decided. */
  proposalId: z.uuid().nullable(),
});
export type PersonalNameView = z.infer<typeof personalNameView>;

export const modelRead = z.object({ readByName: z.string(), readAt: z.string() });

const words = z.string().trim().min(1).max(200);

/** A person's own calculated property of one type. */
export const personalCalculationView = z.object({
  id: z.uuid(),
  objectTypeId: z.uuid(),
  name: z.string(),
  /** How plans and the model name it (lower snake case, from the name it was first given). */
  apiName: z.string(),
  recipe: calculationRecipe,
  /** What it works out, in the organisation's names for its inputs ("the days from Due date to Received date"). */
  says: z.string().nullable(),
  /** False where it reads something the person can no longer see, or that is no longer in the organisation's model. */
  usable: z.boolean(),
  updatedAt: z.string(),
  /** Proposed to the organisation as a computed property of its type, waiting for its proposal to be decided. */
  proposalId: z.uuid().nullable(),
});
export type PersonalCalculationView = z.infer<typeof personalCalculationView>;

/**
 * A person's own metric, defined as the organisation's are (D423), by identity id: a property or condition may be one of
 * their own calculations of the type.
 */
export const personalMetricDefinition = z.strictObject({
  description: z.string().trim().min(1).max(1_000).nullable().default(null),
  measure: z.enum(METRIC_MEASURES),
  /** The property summed, averaged or compared (none for count and share). */
  propertyIdentityId: z.uuid().nullable().default(null),
  where: z.array(metricCondition).max(3).default([]),
  /** For a share: the part counted. */
  share: z.array(metricCondition).max(3).default([]),
  unit: z.enum(METRIC_UNITS),
  better: z.enum(['higher', 'lower']),
  target: z.number().finite().nullable().default(null),
  /** One of the type's time fields; null: the type's default. */
  timePropertyIdentityId: z.uuid().nullable().default(null),
});
export type PersonalMetricDefinition = z.output<typeof personalMetricDefinition>;

export const personalMetricView = z.object({
  id: z.uuid(),
  objectTypeId: z.uuid(),
  name: z.string(),
  apiName: z.string(),
  definition: personalMetricDefinition,
  usable: z.boolean(),
  updatedAt: z.string(),
  /** Stage 6: proposed to the organisation, waiting for its proposal to be decided. */
  proposalId: z.uuid().nullable(),
});
export type PersonalMetricView = z.infer<typeof personalMetricView>;

/**
 * Stage 3: a saved set in the person's model (theirs, or shared with them): a kind of thing Ask understands by name, where
 * it is a set of conditions on one type or a list of its objects and the person may see what it reads.
 */
export const personalSetView = z.object({
  id: z.uuid(),
  objectSetId: z.uuid(),
  /** The set's name; null where it is no longer there for them (removed, or no longer shared with them). */
  name: z.string().nullable(),
  objectTypeId: z.uuid().nullable(),
  /** Whether Ask can answer questions about it now, and why not where it cannot. */
  askable: z.boolean(),
  why: z.string().nullable(),
  addedAt: z.string(),
  /** Proposed to the organisation as a yes-or-no property of its type, waiting for its proposal to be decided. */
  proposalId: z.uuid().nullable(),
});
export type PersonalSetView = z.infer<typeof personalSetView>;

export const USE_KINDS = ['object_type', 'property', 'metric', 'object_set', 'page'] as const;
export const USE_HOWS = ['opened', 'asked', 'shown', 'sorted', 'filtered'] as const;
/** How a client may say a thing was used: asked is counted by compile from the question's plan, never said by a client. */
export const CLIENT_HOWS = ['opened', 'shown', 'sorted', 'filtered'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A page by its address in the client: a path, lower case, no query. */
const PAGE = /^\/[a-z0-9/_-]{0,199}$/;

/** One use, as a client says it: a thing by reference and how it was used. */
export const recordedUse = z.strictObject({
  elementKind: z.enum(USE_KINDS),
  /** An object type's, metric's or set's id, a property's identity id, or a page's address. */
  elementId: z.string().min(1).max(200),
  /** For a property: its type. */
  objectTypeId: z.uuid().optional(),
  how: z.enum(CLIENT_HOWS),
}).refine((u) => (u.elementKind === 'page' ? PAGE.test(u.elementId) : UUID.test(u.elementId)), 'a page is named by its address, anything else by its id')
  .refine((u) => (u.elementKind === 'property') === (u.objectTypeId !== undefined), 'a property is named with its type, and only a property')
  .refine((u) => (u.elementKind === 'property' ? u.how !== 'opened' : u.how === 'opened'), 'a property is shown, sorted or filtered by; anything else is opened');

/** What Silo has learned of one thing: how much it was used, lately and in all. */
export const learnedUse = z.object({
  elementKind: z.enum(USE_KINDS),
  elementId: z.string(),
  objectTypeId: z.uuid().nullable(),
  /** In the reader's words where they may see it; null for a page (the client names its pages) or what they cannot see. */
  name: z.string().nullable(),
  /** Times used in the last recentDays, by how. */
  recent: z.object({ opened: z.number().int(), asked: z.number().int(), shown: z.number().int(), sorted: z.number().int(), filtered: z.number().int() }),
  /** Times used in the days kept. */
  uses: z.number().int(),
  lastUsedOn: z.string(),
  /** Each use counted half as much every halfLifeDays: what orders things for them. */
  score: z.number(),
  /** Used enough lately to put it first (score at least learnedAt). */
  learned: z.boolean(),
});
export type LearnedUse = z.infer<typeof learnedUse>;

export const learningView = z.object({
  on: z.boolean(),
  resetAt: z.string().nullable(),
  keptDays: z.number().int(), recentDays: z.number().int(), halfLifeDays: z.number().int(), learnedAt: z.number(),
  /** Most used first, at most 200. */
  uses: z.array(learnedUse).max(200),
});
export type LearningView = z.infer<typeof learningView>;

const ownModel = {
  names: z.array(personalNameView), calculations: z.array(personalCalculationView), metrics: z.array(personalMetricView), sets: z.array(personalSetView),
};

/** The signed-in person's own model, and each time an administrator read it (newest first, the latest 50). */
export const readMyModel = defineContract({
  service: 'compile', name: 'readMyModel', method: 'GET', path: '/v1/my-model', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ ...ownModel, reads: z.array(modelRead) }),
});

/** Gives an element of the organisation's model the person's own name, replacing one they gave it before. */
export const setMyName = defineContract({
  service: 'compile', name: 'setMyName', method: 'PUT', path: '/v1/my-model/names', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    elementKind: z.enum(PERSONAL_NAME_KINDS),
    elementId: z.uuid(),
    /** For a property: its type. */
    objectTypeId: z.uuid().optional(),
    name: words,
    /** For a type: what they call more than one; otherwise their name stands for both. */
    pluralName: words.optional(),
    /** For a link type: its name read from its second type; name is read from its first. */
    reverseName: words.optional(),
  }).refine((b) => (b.elementKind === 'property') === (b.objectTypeId !== undefined), 'a property is named with its type, and only a property')
    .refine((b) => b.pluralName === undefined || b.elementKind === 'object_type', 'only a type has a name for more than one')
    .refine((b) => b.reverseName === undefined || b.elementKind === 'link_type', 'only a link has a name read from its other end'),
  response: personalNameView,
});

/** Makes a calculated property of a type, or changes one of the person's (calculationId): its name and recipe. */
export const saveMyCalculation = defineContract({
  service: 'compile', name: 'saveMyCalculation', method: 'PUT', path: '/v1/my-model/calculations', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ calculationId: z.uuid().optional(), objectTypeId: z.uuid(), name: words, recipe: calculationRecipe }),
  response: personalCalculationView,
});

export const removeMyCalculation = defineContract({
  service: 'compile', name: 'removeMyCalculation', method: 'DELETE', path: '/v1/my-model/calculations/:calculationId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ calculationId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/** Makes a metric over a type, or changes one of the person's (metricId). */
export const saveMyMetric = defineContract({
  service: 'compile', name: 'saveMyMetric', method: 'PUT', path: '/v1/my-model/metrics', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ metricId: z.uuid().optional(), objectTypeId: z.uuid(), name: words, definition: personalMetricDefinition }),
  response: personalMetricView,
});

export const removeMyMetric = defineContract({
  service: 'compile', name: 'removeMyMetric', method: 'DELETE', path: '/v1/my-model/metrics/:metricId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ metricId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/** Puts a saved set in the person's model: one of theirs, or one shared with them. */
export const addMySet = defineContract({
  service: 'compile', name: 'addMySet', method: 'PUT', path: '/v1/my-model/sets', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ objectSetId: z.uuid() }),
  response: personalSetView,
});

/** Takes a set out of the person's model; the set itself is kept. */
export const removeMySet = defineContract({
  service: 'compile', name: 'removeMySet', method: 'DELETE', path: '/v1/my-model/sets/:setId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ setId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/** What Silo has learned from how the signed-in person works, and whether it is learning. */
export const readMyLearning = defineContract({
  service: 'compile', name: 'readMyLearning', method: 'GET', path: '/v1/my-model/learning', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: learningView,
});

/** Counts uses the client saw (at most 50 at once); none while learning is off. */
export const recordMyUses = defineContract({
  service: 'compile', name: 'recordMyUses', method: 'POST', path: '/v1/my-model/uses', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ uses: z.array(recordedUse).min(1).max(50) }),
  response: z.object({ counted: z.number().int(), learning: z.boolean() }),
});

/** Switches learning from use on or off. Off keeps what was learned, unused, until they reset it. */
export const setMyLearning = defineContract({
  service: 'compile', name: 'setMyLearning', method: 'PUT', path: '/v1/my-model/learning', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ on: z.boolean() }),
  response: learningView,
});

/** Forgets what was learned: every count of theirs is deleted. */
export const resetMyLearning = defineContract({
  service: 'compile', name: 'resetMyLearning', method: 'DELETE', path: '/v1/my-model/learning/uses', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: learningView,
});

// ----------------------------------------------------------------------------- sharing and proposing (stage 6)

export const SHARED_KINDS = ['calculation', 'metric', 'source'] as const;

export const shareView = z.object({
  id: z.uuid(), elementKind: z.enum(SHARED_KINDS), elementId: z.uuid(),
  /** Whom: a colleague, a team (everyone in it and in the teams within it), or everyone in the organisation. */
  to: shareGrantee,
  /** live, or forbidden_by_policy: the organisation's sharing policy, made stricter since, stops it giving anything. */
  state: z.enum(['live', 'forbidden_by_policy']),
  createdAt: z.string(),
});

/** Something shared with the reader, described in their own view: what it is, and whether they may use it. */
export const sharedWithMeView = z.object({
  id: z.uuid(), elementKind: z.enum(SHARED_KINDS), elementId: z.uuid(),
  /** Who shared it (named by the directory). */
  from: z.uuid(),
  /** How it reaches the reader: shared with them, with a team of theirs, or with everyone. */
  via: shareGrantee,
  name: z.string(), objectTypeId: z.uuid().nullable(),
  /** What it works out or measures, where the reader may see what it reads. */
  says: z.string().nullable(),
  /** A calculation or metric they may copy, a source they read now; why not where they may not. */
  usable: z.boolean(), why: z.string().nullable(),
  createdAt: z.string(),
});

/** The person's shares, both ways: what they shared, and what was shared with them. */
export const listMyShares = defineContract({
  service: 'compile', name: 'listMyShares', method: 'GET', path: '/v1/my-model/shares', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ made: z.array(shareView), withMe: z.array(sharedWithMeView) }),
});

/**
 * Shares a calculation or metric of theirs with a colleague, a team or everyone in the organisation, to copy into their
 * own model; within the organisation's sharing policy, as a view is shared.
 */
export const shareMyElement = defineContract({
  service: 'compile', name: 'shareMyElement', method: 'POST', path: '/v1/my-model/shares', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ elementKind: z.enum(['calculation', 'metric']), elementId: z.uuid(), to: shareGrantee }),
  response: z.object({ shareId: z.uuid(), shared: z.boolean() }),
});

/** Stops sharing a calculation or metric (copies made keep theirs). */
export const removeMyShare = defineContract({
  service: 'compile', name: 'removeMyShare', method: 'DELETE', path: '/v1/my-model/shares/:shareId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ shareId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/** Copies a calculation or metric shared with them into their own model, theirs to change; a metric's calculations come too. */
export const copySharedElement = defineContract({
  service: 'compile', name: 'copySharedElement', method: 'POST', path: '/v1/my-model/shares/:shareId/copies', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ shareId: z.uuid() }),
  response: z.object({ elementKind: z.enum(['calculation', 'metric']), id: z.uuid(), name: z.string() }),
});

/**
 * Proposes a metric of theirs to the organisation: a working branch with it as an organisation metric and the usual
 * proposal, approved and merged as any is (ontology.propose and the organisation's rules). Once merged, theirs gives way
 * to the organisation's, and their name for it stays theirs.
 */
export const proposeMyMetric = defineContract({
  service: 'compile', name: 'proposeMyMetric', method: 'POST', path: '/v1/my-model/metrics/:metricId/proposals', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ metricId: z.uuid() }),
  response: z.object({ proposalId: z.uuid(), apiName: z.string() }),
});

/**
 * Proposes a calculation of theirs to the organisation as a computed property of its type, worked out for everyone who
 * may see what it reads; by the usual proposal (ontology.propose and the organisation's rules). Once merged, theirs gives
 * way to the organisation's (their metrics read it), and their name for it stays theirs.
 */
export const proposeMyCalculation = defineContract({
  service: 'compile', name: 'proposeMyCalculation', method: 'POST', path: '/v1/my-model/calculations/:calculationId/proposals', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ calculationId: z.uuid() }),
  response: z.object({ proposalId: z.uuid(), apiName: z.string() }),
});

/** Proposes their name for a kind of thing, a property or a metric as the organisation's name for it; theirs gives way once merged. */
export const proposeMyName = defineContract({
  service: 'compile', name: 'proposeMyName', method: 'POST', path: '/v1/my-model/names/:nameId/proposals', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ nameId: z.uuid() }),
  response: z.object({ proposalId: z.uuid(), apiName: z.string() }),
});

/**
 * Proposes a set in their model, a set of conditions on one type, as a yes-or-no property of its type ("Key supplier"):
 * whether each meets its conditions. A list of objects is not a rule the organisation keeps: it is shared instead.
 */
export const proposeMySet = defineContract({
  service: 'compile', name: 'proposeMySet', method: 'POST', path: '/v1/my-model/sets/:setId/proposals', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ setId: z.uuid() }),
  response: z.object({ proposalId: z.uuid(), apiName: z.string() }),
});

export const removeMyName = defineContract({
  service: 'compile', name: 'removeMyName', method: 'DELETE', path: '/v1/my-model/names/:nameId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ nameId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/**
 * An administrator reads a person's own model: under member.model_read over that person (held organisation-wide, or on
 * a scope they belong to). Each read is recorded (personal_model_read) and shown to the person; it is a POST because
 * it keeps that record.
 */
export const readMemberModel = defineContract({
  service: 'compile', name: 'readMemberModel', method: 'POST', path: '/v1/members/:membershipId/model-reads', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ membershipId: z.uuid() }),
  response: z.object({
    ...ownModel, learning: learningView,
    /** Stage 5: their own data, as an administrator sees it: that it exists, its size and when it was last read; never its rows. */
    sources: z.array(z.object({
      id: z.uuid(), kind: z.enum(['file', 'connection']), name: z.string(), filename: z.string().nullable(), status: z.enum(['reading', 'ready', 'failed']),
      sizeBytes: z.number().int(), createdAt: z.string(), lastReadAt: z.string().nullable(),
    })),
  }),
});

// ----------------------------------------------------------------------------- the object page

/**
 * The object page as the reader sees it, their own calculations and sets of its type worked out for it beside the
 * organisation's properties: compile adds them (the executor never reads a person's layer) and the executor reads the
 * object as readObjectView does.
 */
export const readMyObjectView = defineContract({
  service: 'compile', name: 'readMyObjectView', method: 'POST', path: '/v1/my-model/object-views', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', timeoutMs: RUN_TIMEOUT_MS,
  body: readObjectView.body.omit({ calculate: true }),
  response: readObjectView.response,
  maxBodyBytes: 4096,
});

/**
 * One of the caller's own metrics as something of theirs will carry it (a Cron they set to watch it): its definition as
 * the organisation's are read and the calculations of theirs it reads, so it means what it meant whatever they change.
 */
export const carryMyMetric = defineContract({
  service: 'compile', name: 'carryMyMetric', method: 'POST', path: '/v1/my-model/metrics/:metricId/carried', callers: ['scheduler'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ metricId: z.uuid() }),
  response: carriedMetric,
});
