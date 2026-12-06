// D426, one history per object across systems: what each of its systems dates (an order placed in one, shipped in
// another, invoiced in a third), the changes a Capture Silo observed, what Silo's Actions changed, and the findings raised
// about it, in one timeline, newest first, each saying where it came from. Read as the reader, each part as they may see
// it: a part that cannot be read is said to be missing rather than failing the rest.
//
// - dated: every date or time the reader may see in full on the object, read live from each system holding it now, one
//   entry per system's own reading (two systems dating it differently show both). A date ahead of now is marked ahead.
// - changed: a Capture Silo's observed transitions, where one holds the type (otherwise said: history between reads is
//   kept only for captured types).
// - action: each governed change Silo made to it (its commits: who, the fields, the outcome; an undo says so).
// - finding: each finding naming it.
// Values are the reader's alone, never logged or kept.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { RUN_TIMEOUT_MS } from '../executor/result.contract.ts';

export const historyEntry = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('dated'), at: z.string(), propertyIdentityId: z.uuid(), property: z.string(),
    connectionId: z.uuid(), sourceObject: z.string(),
    /** A date still to come (a due date). */
    ahead: z.boolean(),
  }),
  z.object({
    kind: z.literal('changed'), at: z.string(), property: z.string(),
    /** Record values, under the reader's field policy. */
    previousValue: z.json(), newValue: z.json(), withheld: z.enum(['mask', 'redact']).nullable(), connectionId: z.uuid(),
  }),
  z.object({
    kind: z.literal('action'), at: z.string(), commitId: z.uuid(), mutationId: z.uuid(), receiptId: z.uuid(), authorMembershipId: z.uuid(),
    fieldsChanged: z.array(z.string()), outcome: z.enum(['verified', 'diverged', 'failed']),
    /** An undo of an earlier change. */
    undo: z.boolean(),
  }),
  z.object({ kind: z.literal('finding'), at: z.string(), findingId: z.uuid(), detector: z.string() }),
]);
export type HistoryEntry = z.infer<typeof historyEntry>;

export const readObjectHistory = defineContract({
  service: 'compile', name: 'readObjectHistory', method: 'POST', path: '/v1/objects/histories', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', timeoutMs: RUN_TIMEOUT_MS,
  body: z.strictObject({
    objectTypeId: z.uuid(),
    objectId: z.uuid(),
    /** The most entries returned, newest first (dates ahead first of all). */
    limit: z.int().min(1).max(500).default(200),
  }),
  response: z.discriminatedUnion('outcome', [
    z.object({
      outcome: z.literal('history'),
      entries: z.array(historyEntry),
      /** Whether each part was read; why where it was not. */
      sources: z.object({
        /** The object read live now: its systems' dates. */
        dated: z.boolean(),
        /** silo: a Capture Silo holds the type, its changes read from when it began (capturedFrom). */
        captured: z.enum(['silo', 'unavailable', 'withheld']), capturedFrom: z.string().nullable(),
        actions: z.boolean(),
        findings: z.boolean(),
        /** Findings naming it the reader may not see: counted, never described. */
        findingsWithheld: z.int(),
        /** The systems it was read from now. */
        systems: z.array(z.uuid()),
      }),
      /** More entries than the limit: the oldest left out. */
      more: z.boolean(),
    }),
    /** No such object, or none the reader may see. */
    z.object({ outcome: z.literal('not_found') }),
  ]),
  maxBodyBytes: 1024,
});
