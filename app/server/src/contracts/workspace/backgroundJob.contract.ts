// Background work (docs/siloBackgroundWork.doc.md; 4 Dec 2026): a member's own jobs, to show what is still working and
// what has finished, and to cancel one. Each reaches only the member's own jobs: the service scopes every read and change
// to the membership in the context. A job holds references only, never a value.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/** A reference a job names: an id, a sequence, a name of a kind. Never a record's value. */
const reference = z.union([z.string().max(8000), z.number(), z.boolean(), z.null()]);

export const backgroundJobView = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']),
  /** How far it has got: planning, reading... */
  stage: z.string().nullable(),
  /** The record it fills, by reference (a thread and turn, a build). */
  subject: z.record(z.string(), reference),
  /** What it made, by reference, once it has succeeded. */
  result: z.record(z.string(), reference).nullable(),
  failureCode: z.string().nullable(),
  /** Silo's own words for why it failed or was interrupted. */
  failureMessage: z.string().nullable(),
  cancelRequested: z.boolean(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type BackgroundJobView = z.infer<typeof backgroundJobView>;

const byId = z.strictObject({ jobId: z.uuid() });

/** The member's jobs still to finish, and those finished in the last day, newest first. */
export const listMyBackgroundJobs = defineContract({
  service: 'workspace', name: 'listMyBackgroundJobs', method: 'GET', path: '/v1/workspace/background-jobs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ jobs: z.array(backgroundJobView) }),
});

export const readBackgroundJob = defineContract({
  service: 'workspace', name: 'readBackgroundJob', method: 'GET', path: '/v1/workspace/background-jobs/:jobId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: byId,
  response: backgroundJobView,
});

/** Cancels one of the member's jobs: at once if it has not started, at its next safe point if it has; a finished one is left. */
export const cancelBackgroundJob = defineContract({
  service: 'workspace', name: 'cancelBackgroundJob', method: 'POST', path: '/v1/workspace/background-jobs/:jobId/cancellation', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: byId,
  response: backgroundJobView,
});
