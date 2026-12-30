// Setup questions (D409; Tommy, 2026-12-02: "ask during the setup like how you ask mid way through writing code"): what
// Silo cannot tell about a connected system on its own, asked of the person setting it up, one question at a time, with
// its AI's suggestion filled in. Three kinds: plain names for a type's abbreviated columns (GR_VAL), what the codes in a
// coded column mean (a status O or C), and (D417) a link Silo found from the values but would not make on its own (a few
// codes, all another table's keys): asked yes or no, with why it thinks so. Nothing is applied until a person answers; an answer is an ontology change made
// as them (proposed, confirmed, merged, undoable), so a second reviewer, where a system asks for one, still applies.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const apiName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

export const setupQuestion = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('names'),
    id: z.string(),
    objectTypeId: z.uuid(),
    typeName: z.string(),
    /** The table, as the system names it. */
    table: z.string(),
    /** What one of its records is called now, and Silo's AI's plainer name, where it offers one. */
    record: z.object({ current: z.object({ singular: z.string(), plural: z.string() }), suggested: z.object({ singular: z.string(), plural: z.string() }) }).optional(),
    /** Each column with Silo's AI's plain name for it. */
    items: z.array(z.object({ property: apiName, field: z.string(), current: z.string(), suggested: z.string() })),
  }),
  z.object({
    kind: z.literal('codes'),
    id: z.string(),
    objectTypeId: z.uuid(),
    typeName: z.string(),
    property: apiName,
    propertyName: z.string(),
    field: z.string(),
    /** The table, as the system names it. */
    table: z.string(),
    /** Each code the column holds, how many records hold it (in what Silo read), and what Silo's AI suggests it means. */
    codes: z.array(z.object({ code: z.string(), records: z.int(), suggested: z.string().nullable() })).min(1).max(12),
  }),
  z.object({
    kind: z.literal('link'),
    id: z.string(),
    /** The type holding the key, the field it is in, and the type whose records it names, by that type's field. */
    holder: z.object({ typeName: z.string(), field: z.string(), table: z.string(), column: z.string() }),
    target: z.object({ typeName: z.string(), field: z.string(), table: z.string(), column: z.string() }),
    /** Whether the two are in different systems. */
    across: z.boolean(),
    /** Why Silo thinks so, in words (how many of the values are the other's keys). */
    evidence: z.array(z.string()),
  }),
  z.object({
    /**
     * ENG-814: records of this system that look like ones Silo already has from another (an acquired company's accounts and
     * your customers: identifiers shared), which Silo would not join on its own because it changes a type in use. Yes:
     * the existing type is fed by both systems from then on, matched on the identifier, each record of both kept; this
     * system's own type stays.
     */
    kind: z.literal('same'),
    id: z.string(),
    type: z.object({ typeName: z.string(), table: z.string() }),
    existing: z.object({ typeName: z.string(), systems: z.array(z.string()) }),
    /** Why Silo thinks so, in words (how many identifiers are shared, compared how). */
    evidence: z.array(z.string()),
  }),
]);
export type SetupQuestion = z.infer<typeof setupQuestion>;

export const listSetupQuestions = defineContract({
  service: 'ontology', name: 'listSetupQuestions', method: 'GET', path: '/v1/ontology/connections/:connectionId/questions',
  callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 150_000,
  params: z.strictObject({ connectionId: z.uuid() }),
  response: z.object({
    questions: z.array(setupQuestion),
    /** Whether the suggestions are Silo's AI's (suggested), it could not be reached (unavailable), or may not read the codes (codes_off). */
    suggestions: z.enum(['suggested', 'unavailable', 'codes_off']),
  }),
});

export const answerSetupQuestion = defineContract({
  service: 'ontology', name: 'answerSetupQuestion', method: 'POST', path: '/v1/ontology/connections/:connectionId/questions/:questionId/answers',
  callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  params: z.strictObject({ connectionId: z.uuid(), questionId: z.string().min(1).max(200) }),
  body: z.strictObject({
    /** For a names question: each column's name as the person gives it. */
    names: z.array(z.strictObject({ property: apiName, name: z.string().trim().min(1).max(200) })).max(300).optional(),
    /** For a names question: what one of its records is called, as the person gives it. */
    record: z.strictObject({ singular: z.string().trim().min(1).max(200), plural: z.string().trim().min(1).max(200) }).optional(),
    /** For a codes question: what each code means, as the person gives it; every code the question named. */
    codes: z.array(z.strictObject({ code: z.string().min(1).max(40), meaning: z.string().trim().min(1).max(200) })).max(12).optional(),
    /** For a link question: whether the field does hold the other type's keys. */
    link: z.boolean().optional(),
    /** ENG-814: for a same question: whether the two hold the same kind of record. */
    same: z.boolean().optional(),
  }).refine((b) => [b.names !== undefined || b.record !== undefined, b.codes !== undefined, b.link !== undefined, b.same !== undefined].filter(Boolean).length === 1,
    'an answer gives names, codes, whether the link holds, or whether the two are the same'),
  response: z.object({ outcome: z.enum(['applied', 'awaiting_review']), proposalId: z.uuid() }),
  maxBodyBytes: 64 * 1024,
});
