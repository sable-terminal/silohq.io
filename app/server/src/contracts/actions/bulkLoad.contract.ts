// Bulk loads (D438; docs/siloMigrationProgramme.doc.md): one system's records into another's, at the size of a merger.
//
// - A load names where the records come from (a connection's object, read in order of a key, filtered where asked),
//   where they go (a connection's object, created or upserted), and how each field of the new record is filled: from a
//   field of the old one, a fixed value, or a template ("A-{cust_no}"), an old system's codes mapped to the new one's.
// - Made, it is counted, then waits for approval as one write of all its records, under the target connection's policy
//   (its bulk guardrails: two approvers at 100 records or more), approved by people who hold mutation.approve there.
// - Approved, a person starts it (the one who asked, or one who may run changes on the target), and it runs as a
//   background job in their session: a page of records at a time, through the target's
//   bulk interface (D437: a batch, or an import job it runs) where it has one and its ordinary writes otherwise (a
//   thousand rows a transaction on SQL, through the Silo Agent under a signed grant). It keeps where it has got, so a
//   restart carries on and nothing is sent twice; a record the target never answered is unknown, never sent again blindly.
// - Kept: counts, and the records not written for certain (failed with the target's reason, or unknown), at most
//   100,000. A migration check named runs when it ends.
// - ENG-558: a load may take only what a check run found in its source and not in its target, after a first load and a
//   check, once what stopped those records is put right.
// - ENG-557: what a load created is kept by the target's identifiers, and withdrawn (deleted there) by a load of its own.
// - ENG-559: a load that creates may first find, through the organisation model, records already in the new system as the
//   same thing, and update them there or leave them as they are.

import { z } from 'zod';
import { stepFilter } from '../connect/step.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;
const field = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'a field of the system\'s object');
const label = z.string().trim().min(1).max(100);
const valueMap = z.record(z.string().max(200), z.string().max(200)).refine((m) => Object.keys(m).length <= 200, 'at most 200 codes');

export const BULK_LOAD_OPERATIONS = ['create', 'upsert'] as const;

/** One field of the new record: from a field of the old one, a fixed value, or a template of the old one's fields. */
export const loadMapping = z.strictObject({
  to: field,
  from: field.optional(),
  value: z.union([z.string().max(4_000), z.number(), z.boolean(), z.null()]).optional(),
  /** The old record's fields in braces: "A-{cust_no}". */
  template: z.string().min(1).max(500).optional(),
  /** An old system's codes as the new one writes them, applied to what from or template gives. */
  map: valueMap.default({}),
}).refine((m) => [m.from, m.value, m.template].filter((x) => x !== undefined).length === 1, 'a field is filled from a field, a value or a template: exactly one');
export type LoadMapping = z.infer<typeof loadMapping>;

export const bulkLoadDefinition = z.strictObject({
  from: z.strictObject({
    label, connectionId: z.uuid(), object: field,
    /** The records are read in order of this field, a page at a time, and the load carries on from the last one read. */
    key: field,
    /** The record's own identifier, to name a record that was not written; the key where omitted. */
    identifier: field.optional(),
    filters: z.array(stepFilter).max(10).default([]),
    /**
     * ENG-558: only the records a migration check run found in this system and not the new one (this load's target):
     * read by their identifiers, in the order the check kept them, within the filters above.
     */
    missing: z.strictObject({ checkRunId: z.uuid() }).optional(),
  }),
  to: z.strictObject({ label, connectionId: z.uuid(), object: field }),
  operation: z.enum(BULK_LOAD_OPERATIONS),
  /**
   * ENG-559: a record that is already in the new system as the same thing, by the organisation model (an object type both
   * systems' records belong to, matched by its match keys, as resolution finds the same customer in two systems): updated
   * there, or left as it is, rather than created again. For a load that creates.
   */
  match: z.strictObject({ found: z.enum(['update', 'skip']) }).optional(),
  mapping: z.array(loadMapping).min(1).max(500),
  /** A migration check to run when the load ends. */
  checkId: z.uuid().optional(),
}).superRefine((d, ctx) => {
  if (new Set(d.mapping.map((m) => m.to)).size !== d.mapping.length) ctx.addIssue({ code: 'custom', path: ['mapping'], message: 'each field of the new record once' });
  if (d.from.connectionId === d.to.connectionId) ctx.addIssue({ code: 'custom', path: ['to', 'connectionId'], message: 'a load moves records into another system' });
  if (d.match !== undefined && d.operation !== 'create') ctx.addIssue({ code: 'custom', path: ['match'], message: 'matching through the organisation model is for a load that creates' });
});
export type BulkLoadDefinition = z.infer<typeof bulkLoadDefinition>;
export type BulkLoadDefinitionInput = z.input<typeof bulkLoadDefinition>;

export const BULK_LOAD_STATUSES = ['counting', 'awaiting_approval', 'approved', 'running', 'completed', 'failed', 'cancelled', 'rejected'] as const;

export const bulkLoadView = z.object({
  id: z.uuid(),
  name: z.string(),
  definition: bulkLoadDefinition,
  status: z.enum(BULK_LOAD_STATUSES),
  stage: z.string().nullable(),
  /** How it writes: the target's batch requests, an import job it runs, or its ordinary writes. */
  via: z.enum(['batch', 'job', 'writes']),
  recordsCounted: z.number().nullable(),
  progress: z.object({ read: z.number(), sent: z.number(), applied: z.number(), failed: z.number(), unknown: z.number() }),
  /**
   * ENG-558, a load of what a check found missing: records the check listed that the system no longer has (or that the
   * filters leave out), and whether the check kept every difference it found (else some missing ones are not listed).
   */
  missing: z.object({ gone: z.number(), partial: z.boolean() }).nullable(),
  /**
   * ENG-559, a load that matches through the organisation model: the new system's records read and resolved when it
   * started (indexed), the old system's records found already there and updated, or left as they were (skipped).
   */
  matched: z.object({ indexed: z.number(), updated: z.number(), skipped: z.number() }).nullable(),
  /** ENG-557: the load this one withdraws (it deletes from the target what that one created); null for a load. */
  withdraws: z.uuid().nullable(),
  /** ENG-557: records this load created in its target and kept by their identifiers (a load that creates): what a withdrawal deletes. */
  created: z.number(),
  /** ENG-557: this load's withdrawal, the newest not rejected or cancelled; null where none was asked for (or in a list). */
  withdrawal: z.object({ id: z.uuid(), status: z.enum(['counting', 'awaiting_approval', 'approved', 'running', 'completed', 'failed', 'cancelled', 'rejected']) }).nullable(),
  approvalChainId: z.uuid().nullable(),
  /** What an approver approves: the SHA-256 of the load as counted (its id, name, definition and count); null before. */
  documentHash: z.string().nullable(),
  outcomesKept: z.int(),
  failureCode: z.string().nullable(),
  checkRunId: z.uuid().nullable(),
  requestedBy: z.uuid(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type BulkLoadView = z.infer<typeof bulkLoadView>;

export const loadOutcomeView = z.object({
  seq: z.int(),
  outcome: z.enum(['failed', 'unknown']),
  identifier: z.string(),
  reason: z.string().nullable(),
});

const loadId = z.strictObject({ loadId: z.uuid() });
const name = z.string().trim().min(1).max(200);

export const createBulkLoad = defineContract({
  service: 'actions', name: 'createBulkLoad', method: 'POST', path: '/v1/bulk-loads', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ name, definition: bulkLoadDefinition }),
  response: bulkLoadView,
  status: 202,
});

/** The first records as the load would write them, read now as the person asking: nothing is written. */
export const previewBulkLoad = defineContract({
  service: 'actions', name: 'previewBulkLoad', method: 'POST', path: '/v1/bulk-loads/previews', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ definition: bulkLoadDefinition }),
  response: z.object({
    via: z.enum(['batch', 'job', 'writes']),
    records: z.array(z.object({ identifier: z.string(), values: z.record(z.string(), z.json()) })),
  }),
});

export const listBulkLoads = defineContract({
  service: 'actions', name: 'listBulkLoads', method: 'GET', path: '/v1/bulk-loads', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  response: z.object({ loads: z.array(bulkLoadView) }),
});

export const getBulkLoad = defineContract({
  service: 'actions', name: 'getBulkLoad', method: 'GET', path: '/v1/bulk-loads/:loadId', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: loadId,
  response: bulkLoadView,
});

/**
 * Starts an approved load, or carries on one that stopped (its session ended, its job was lost) from where it got: run in
 * the starter's own session, as the person who asked or one who holds mutation.execute on the target.
 */
export const startBulkLoad = defineContract({
  service: 'actions', name: 'startBulkLoad', method: 'POST', path: '/v1/bulk-loads/:loadId/start', callers: CALLERS,
  // Starting a load already running is refused; one that stopped carries on from its kept place.
  context: 'organisation', idempotency: 'none',
  params: loadId,
  response: bulkLoadView,
});

/** Stops a load: at once while it waits; at the end of the page it is writing while it runs. What it wrote stays. */
export const cancelBulkLoad = defineContract({
  service: 'actions', name: 'cancelBulkLoad', method: 'POST', path: '/v1/bulk-loads/:loadId/cancel', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: loadId,
  response: bulkLoadView,
});

/**
 * ENG-557: withdraws what a load created: a load of its own, deleting from the target each record the load created there,
 * by the identifier the target gave it. Counted, approved as one write under the target's policy, started by a person and
 * carried on from where it got, as any load. Only for a load that created (not one that also updated), finished, whose
 * target deletes; one withdrawal at a time.
 */
export const withdrawBulkLoad = defineContract({
  service: 'actions', name: 'withdrawBulkLoad', method: 'POST', path: '/v1/bulk-loads/:loadId/withdrawal', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  params: loadId,
  response: bulkLoadView,
  status: 202,
});

export const listBulkLoadOutcomes = defineContract({
  service: 'actions', name: 'listBulkLoadOutcomes', method: 'GET', path: '/v1/bulk-loads/:loadId/outcomes', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: loadId,
  query: z.strictObject({
    outcome: z.enum(['failed', 'unknown']).optional(),
    after: z.coerce.number().int().min(-1).max(99_999).default(-1),
    limit: z.coerce.number().int().min(1).max(1_000).default(100),
  }),
  response: z.object({ outcomes: z.array(loadOutcomeView), next: z.int().nullable() }),
});
