// connect-runtime: read one source object for a plan step (spec 14.5). The generic engine
// executes the connection's manifest: authentication through the credential service,
// pushdown, paging, rate limits, retries and error classification. What cannot be pushed
// down is computed after, bounded; a bound is a refusal, never a partial answer.

import { z } from 'zod';
import { planStep, pushdownSplit } from '../connect/step.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const readObject = defineContract({
  service: 'connect-runtime', name: 'readObject', method: 'POST', path: '/v1/reads',
  callers: ['executor', 'planner', 'conformance', 'connector-builder', 'schema-inference', 'connector-maintenance', 'change-stream',
    // visual-builder: a draft tried against the live system (spec 16.4).
    'visual-builder',
    // search: federated object search pushes a filter on the title to each source (spec 24.5).
    'state-plane', 'search',
    // resolution: keys and identifiers only, for a type's runs and a proposal's preview (spec 23.2).
    'resolution',
    // actions: the blast radius walk, identifiers of the records that reference a target (spec 43.7).
    'actions',
    // ontology: identifiers and candidate key values, bounded, for inferred links (D75), only where the organisation turned it on.
    'ontology',
    // files: a REST object that lists files (a cloud drive, a bucket), read by a media set sync (D312).
    'files'],
  // A read changes nothing at the source.
  context: 'organisation', idempotency: 'none',
  // A read ends at its own wall time (EXECUTOR_WALL_TIME_MS, at most two minutes); the listener and
  // its callers wait that long and a margin, so a slow read ends with its own refusal, never cut
  // off at the listener's 30 seconds first (the UI walkthrough found tests failing so).
  timeoutMs: 125_000,
  body: z.strictObject({
    connectionId: z.uuid(),
    /**
     * probe: building and verifying, before the connection is active. change_stream:
     * polling with a watermark (spec 18.1), on an active connection.
     */
    reason: z.enum(['query', 'probe', 'change_stream']),
    step: planStep,
    /**
     * Conformance only (spec 17.2, the error class), with reason probe: the credential
     * service places a wrong value for every field, and no token is refreshed, so the read
     * shows how the source refuses a bad credential.
     */
    invalidCredentials: z.literal(true).optional(),
    /**
     * Conformance only: push down everything the manifest declares. Otherwise pushdown that
     * failed the latest conformance run on this version is computed after the source.
     */
    declaredPushdown: z.literal(true).optional(),
    /**
     * Conformance only, with reason probe: read through this version of the connection's
     * connector instead of the version the connection runs, so a repair is tested before it
     * is applied (spec 17.3: propose, sandbox test, apply).
     */
    manifestId: z.uuid().optional(),
    /**
     * D312: a published file's validators from the last read (its ETag, Last-Modified and content
     * hash). A file the server says has not changed (304), or whose bytes hash the same, is not
     * parsed: no rows, and fetched.unchanged.
     */
    conditional: z.strictObject({
      etag: z.string().min(1).max(256).optional(), lastModified: z.string().min(1).max(64).optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    }).optional(),
  }),
  response: z.object({
    /** Record values, keyed by field name. */
    rows: z.array(z.record(z.string(), z.json())),
    pushdown: pushdownSplit,
    /** The Import Silo whose store holds these records (66.5), where the connection is a Silo's; null for a customer system. */
    siloId: z.uuid().nullable().default(null),
    /** D312: for a published file, its validators as this read found them, and whether it was unchanged; null for anything else. */
    fetched: z.object({ etag: z.string().nullable(), lastModified: z.string().nullable(), sha256: z.string(), unchanged: z.boolean() }).nullable().default(null),
    stats: z.object({
      pages: z.number().int(),
      sourceRows: z.number().int(),
      /** Values that did not match their declared type and were returned as null. Counts only. */
      typeMismatches: z.number().int(),
      retries: z.number().int(),
    }),
  }),
  maxBodyBytes: 256 * 1024,
});
