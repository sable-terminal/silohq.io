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
});
export type RouteEnds = z.infer<typeof routeEnds>;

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
  /** Where it may not be used: why, in words (what the latest test found, or why it could not be tested). */
  refusal: z.object({ outcome: z.enum(['fail', 'insufficient', 'rejected', 'unchecked']), statement: z.string() }).optional(),
});
export type RouteStanding = z.infer<typeof routeStanding>;

/** The most routes one plan asks about. */
export const MAX_STANDING_ROUTES = 64;

export const standRoutes = defineContract({
  service: 'ontology', name: 'standRoutes', method: 'POST', path: '/v1/relationship-map/standing', callers: ['executor', 'compile'],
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
