// Each person's own model (docs/siloPersonalModel.doc.md; 4 Dec 2026), a layer over the organisation's model kept per
// membership in ontology.personal_* and laid over their vocabulary by compile, which serves it: compile holds the
// reader's access, so a name is given only to what the person may see. Stage 1: their own names for the organisation's
// object types and properties, which their vocabulary shows them (and Ask hears) in place of the organisation's; and an
// administrator's read of someone's own model, under member.model_read over that person, recorded in the audit log and
// shown to the person.
//
// A name is a person's own words for an element, never a record value. An element is named by the id that stays the
// same across versions (an object type's id, a property's identity id), so a name follows the organisation's renames.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

export const PERSONAL_NAME_KINDS = ['object_type', 'property'] as const;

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
  updatedAt: z.string(),
});
export type PersonalNameView = z.infer<typeof personalNameView>;

export const modelRead = z.object({ readByName: z.string(), readAt: z.string() });

const words = z.string().trim().min(1).max(200);

/** The signed-in person's own model, and each time an administrator read it (newest first, the latest 50). */
export const readMyModel = defineContract({
  service: 'compile', name: 'readMyModel', method: 'GET', path: '/v1/my-model', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ names: z.array(personalNameView), reads: z.array(modelRead) }),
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
  }).refine((b) => (b.elementKind === 'property') === (b.objectTypeId !== undefined), 'a property is named with its type, and only a property')
    .refine((b) => b.pluralName === undefined || b.elementKind === 'object_type', 'only a type has a name for more than one'),
  response: personalNameView,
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
  response: z.object({ names: z.array(personalNameView) }),
});
