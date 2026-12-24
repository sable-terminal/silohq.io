// Developer Mode's usage and request history (ENG-726, docs/siloDeveloperMode.doc.md 2.7): what credentials and signed-in
// tools did, read from iam.developer_requests.
//
// - A person sees their own. A holder of developer.manage across the organisation sees everyone's (every=true), and may
//   narrow to one person.
// - The history keeps no inputs and no record values, so none are shown. Each row's correlation id is the one every audit
//   event of the request carries (listAuditEvents' correlationId), so what a request changed is found there.
// - Days are the organisation's calendar days, as its budgets' are. The history is kept DEVELOPER_HISTORY_DAYS.
// - Credits are metering's: contracts/metering/developerCredits.contract.ts.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/** How long the request history is kept: a day's partition is dropped after this (maintenance.service.ts). */
export const DEVELOPER_HISTORY_DAYS = 90;

const instant = z.iso.datetime({ offset: true });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rowId = z.string().regex(/^\d{1,19}$/);
const routeName = z.string().regex(/^[a-z][A-Za-z0-9]{1,63}$/);
const errorCode = z.string().regex(/^[a-z][a-z0-9_.]*$/).max(120);

/** Whose requests: the caller's own unless every; then anyone's, or one person's. One credential or one sign-in at most. */
const whose = {
  every: z.enum(['true', 'false']).optional(),
  membershipId: z.uuid().optional(),
  credentialId: z.uuid().optional(),
  grantId: z.uuid().optional(),
};
const oneSubject = (q: { credentialId?: string | undefined; grantId?: string | undefined }): boolean =>
  q.credentialId === undefined || q.grantId === undefined;

export const developerRequestView = z.object({
  id: rowId,
  credentialId: z.uuid().nullable(),
  grantId: z.uuid().nullable(),
  /** The credential's name, or the signed-in tool's. */
  subjectName: z.string(),
  membershipId: z.uuid(),
  personName: z.string(),
  route: routeName,
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  status: z.number().int(),
  errorCode: errorCode.nullable(),
  durationMs: z.number().int(),
  correlationId: z.uuid(),
  /** The client that sent it, as its User-Agent said. */
  userAgent: z.string().nullable(),
  occurredAt: instant,
});
export type DeveloperRequestView = z.infer<typeof developerRequestView>;

export const listDeveloperRequests = defineContract({
  service: 'auth', name: 'listDeveloperRequests', method: 'GET', path: '/v1/developer/request-history', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    ...whose,
    route: routeName.optional(),
    /** succeeded: answered below 400; failed: 400 and above, refusals included. */
    outcome: z.enum(['succeeded', 'failed']).optional(),
    status: z.coerce.number().int().min(100).max(599).optional(),
    errorCode: errorCode.optional(),
    from: instant.optional(),
    to: instant.optional(),
    /** The cursor from the previous page. */
    beforeOccurredAt: instant.optional(),
    beforeId: rowId.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }).refine((q) => (q.beforeOccurredAt === undefined) === (q.beforeId === undefined), {
    message: 'a cursor is beforeOccurredAt with beforeId', path: ['beforeId'],
  }).refine(oneSubject, { message: 'a credential or a sign-in, not both', path: ['grantId'] }),
  response: z.object({
    requests: z.array(developerRequestView),
    next: z.object({ beforeOccurredAt: instant, beforeId: rowId }).nullable(),
  }),
});

const counts = { requests: z.number().int().min(0), failed: z.number().int().min(0) };

export const readDeveloperUsage = defineContract({
  service: 'auth', name: 'readDeveloperUsage', method: 'GET', path: '/v1/developer/usage', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    ...whose,
    /** The last this many days, today included. */
    days: z.coerce.number().int().min(1).max(DEVELOPER_HISTORY_DAYS).default(30),
  }).refine(oneSubject, { message: 'a credential or a sign-in, not both', path: ['grantId'] }),
  response: z.object({
    /** The first and last day, in the organisation's calendar. */
    from: day,
    to: day,
    timeZone: z.string(),
    /** Every day of the window, oldest first, those with no requests as zeros. */
    days: z.array(z.object({ day, ...counts })),
    /** Each credential and signed-in tool that made a request in the window, busiest first. */
    subjects: z.array(z.object({
      credentialId: z.uuid().nullable(),
      grantId: z.uuid().nullable(),
      subjectName: z.string(),
      membershipId: z.uuid(),
      personName: z.string(),
      ...counts,
      /** The 95th percentile of how long its requests took, in milliseconds. */
      p95Ms: z.number().int().min(0),
      lastAt: instant,
    })),
    /** Each person, busiest first (every person's only where every). */
    people: z.array(z.object({ membershipId: z.uuid(), personName: z.string(), ...counts })),
    /** The routes called most, at most ten. */
    routes: z.array(z.object({ route: routeName, ...counts })),
    /** The error codes seen most, at most ten. */
    errors: z.array(z.object({ errorCode, count: z.number().int().min(1) })),
  }),
});
