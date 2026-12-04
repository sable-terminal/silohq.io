// D400, Silo builds the table itself: what a system's text holds that people total or list (purchases, invoices,
// bookings, payments, refunds, subscriptions), found by Silo's AI reading a sample of each of the connection's object
// types' text, as the person it is found for, through the model gateway (only where the system lets it read text). A
// kind found often enough is kept as a table: a pipeline reading every record's text, keeping that kind, each reference
// once, written daily into a Silo of its own and made an object type (makePipelineTable), so a question about it reads
// the table, every record, at once. In a commercial cell with Siloes on, Silo keeps it without being asked; elsewhere, or
// with Siloes off, it waits for a person to keep it. Counts only: never a value read.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { backgroundJobView } from './backgroundJob.contract.ts';

export const TEXT_KINDS = ['purchase', 'invoice', 'booking', 'payment', 'refund', 'subscription'] as const;

export const textFindingView = z.object({
  id: z.uuid(), connectionId: z.uuid(), objectTypeId: z.uuid(),
  state: z.enum(['found', 'kept', 'declined', 'nothing', 'failed']),
  /** Records whose text was read for it. */
  sampled: z.int(),
  /** Each kind found often enough: how many of the sample, how many named a reference, how many an amount. */
  kinds: z.array(z.object({ kind: z.enum(TEXT_KINDS), name: z.string(), count: z.int(), referenced: z.int(), amounts: z.int() })),
  /** Why nothing was found or kept, or why it waits (Siloes are off). */
  reason: z.string().nullable(),
  keptKind: z.enum(TEXT_KINDS).nullable(), pipelineId: z.uuid().nullable(), siloId: z.uuid().nullable(),
  createdAt: z.string(), decidedAt: z.string().nullable(),
});
export type TextFindingView = z.infer<typeof textFindingView>;

const connectionParams = z.strictObject({ connectionId: z.uuid() });
const findingParams = z.strictObject({ findingId: z.uuid() });

/**
 * Looks at what each of the connection's types' text holds, as the caller, and keeps what it found where it may.
 * The builder asks once a connection's types are made; a person, from the connection's page.
 */
export const findTextTables = defineContract({
  service: 'workspace', name: 'findTextTables', method: 'POST', path: '/v1/connections/:connectionId/text-findings', callers: ['gateway', 'connector-builder'],
  context: 'organisation', idempotency: 'none', params: connectionParams,
  response: z.object({ findings: z.array(textFindingView) }),
  // A sample of forty texts read, then a table made and its first run started, for each type.
  timeoutMs: 270_000,
});

export const listTextFindings = defineContract({
  service: 'workspace', name: 'listTextFindings', method: 'GET', path: '/v1/connections/:connectionId/text-findings', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: connectionParams,
  response: z.object({ findings: z.array(textFindingView) }),
});

/** Keeps a kind found as a table, as the caller: they own its pipeline. */
export const keepTextFinding = defineContract({
  service: 'workspace', name: 'keepTextFinding', method: 'POST', path: '/v1/text-findings/:findingId/kept', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed', params: findingParams,
  body: z.strictObject({ kind: z.enum(TEXT_KINDS) }),
  response: textFindingView, timeoutMs: 120_000,
});

/**
 * Background work (4 Dec 2026): looks at what the connection's types' text holds after the request returns, as the caller;
 * what it finds is listed by listTextFindings. One already looking for the connection is returned, not started again.
 */
export const startTextFindings = defineContract({
  service: 'workspace', name: 'startTextFindings', method: 'POST', path: '/v1/connections/:connectionId/text-finding-jobs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: connectionParams,
  response: z.object({ job: backgroundJobView }),
  status: 202,
});

/** Background work (4 Dec 2026): keeps a kind found as a table after the request returns, as the caller (they own its pipeline). */
export const startKeepTextFinding = defineContract({
  service: 'workspace', name: 'startKeepTextFinding', method: 'POST', path: '/v1/text-findings/:findingId/keep-jobs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: findingParams,
  body: z.strictObject({ kind: z.enum(TEXT_KINDS) }),
  response: z.object({ job: backgroundJobView }),
  status: 202,
});

export const declineTextFinding = defineContract({
  service: 'workspace', name: 'declineTextFinding', method: 'POST', path: '/v1/text-findings/:findingId/declined', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: findingParams,
  response: textFindingView,
});
