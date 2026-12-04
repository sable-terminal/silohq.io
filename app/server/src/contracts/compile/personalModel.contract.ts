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
});
export type PersonalSetView = z.infer<typeof personalSetView>;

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
  response: z.object(ownModel),
});
