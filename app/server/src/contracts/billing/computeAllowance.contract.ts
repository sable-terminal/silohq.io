// Data Silo compute allowances (ENG-692; Tommy, 22 December 2026, D-16). Compute is priced apart from storage, and Silo
// does not carry compute it has not been paid for:
// - Silo staff record the committed allowance from the signed contract, through the admin portal: the time allowed, the
//   period it is counted over (a calendar month, or a year from the day it takes effect), the date it takes effect and
//   the contract's reference. Each change is kept, with who made it and why.
// - Until then the cell's starting allowance applies, counted from the first statement and never renewed.
// - What is counted is the time Silo spends running each statement and load, as Silo records it.
// - Customer admins (billing.view) see their usage and allowance, and are told at 80% and 100%. At 100% new statements
//   and loads are refused until the allowance is raised. Exporting the organisation's data is never refused (ENG-703).
// - "Add more compute" (billing.manage) asks Silo for a quote. Nothing is charged automatically.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const STAFF = ['admin-portal'] as const;
const seconds = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const day = z.iso.date();

export const computeAllowanceView = z.object({
  id: z.uuid(),
  allowanceSeconds: seconds,
  /** month: each calendar month; year: each year from the day it took effect. */
  period: z.enum(['month', 'year']),
  effectiveFrom: day,
  contractReference: z.string(),
  contractId: z.uuid().nullable(),
  reason: z.string(),
  /** The member of staff who set it. */
  setBy: z.uuid(),
  createdAt: z.string(),
});
export type ComputeAllowanceView = z.infer<typeof computeAllowanceView>;

export const computeQuoteRequestView = z.object({
  id: z.uuid(),
  requestedBy: z.uuid(),
  requestedAt: z.string(),
  /** Usage and allowance as they stood when asked. */
  usedSeconds: seconds,
  allowanceSeconds: seconds.nullable(),
  increaseSeconds: seconds,
  note: z.string().nullable(),
  /** open: waiting for Silo; quoted: Silo sent a quote; approved or declined: the customer's answer, as staff recorded it. */
  status: z.enum(['open', 'quoted', 'approved', 'declined']),
  staffNote: z.string().nullable(),
  handledAt: z.string().nullable(),
});
export type ComputeQuoteRequestView = z.infer<typeof computeQuoteRequestView>;

/** The period usage is counted over now: the contract's month or year, or the starting allowance (from the beginning). */
export const computePeriodView = z.object({
  kind: z.enum(['month', 'year', 'starting']),
  allowanceSeconds: seconds,
  start: z.string(),
  /** When it starts again; null for the starting allowance. */
  end: z.string().nullable(),
});
export type ComputePeriodView = z.infer<typeof computePeriodView>;

/** Where an organisation's Data Silo compute stands: what it used this period, what it may use, and what it has asked for. */
export const computeStandingView = z.object({
  /** The organisation keeps a Data Silo: without one there is nothing to count. */
  dataSilo: z.boolean(),
  period: computePeriodView,
  /** The allowance recorded from the contract; null while the starting allowance applies. */
  allowance: computeAllowanceView.pick({ allowanceSeconds: true, period: true, effectiveFrom: true, contractReference: true }).nullable(),
  usedSeconds: seconds,
  /** Usage as a share of the allowance, in percent (rounded down). */
  percent: z.int().min(0),
  /** The allowance is used: new statements and loads are refused until it is raised. Exports still work. */
  usedUp: z.boolean(),
  /** The thresholds reached this period, and when. */
  warnings: z.array(z.object({ threshold: z.union([z.literal(80), z.literal(100)]), reachedAt: z.string() })),
  requests: z.array(computeQuoteRequestView),
});
export type ComputeStandingView = z.infer<typeof computeStandingView>;

// ----------------------------------------------------------------------------- the staff path (admin portal)

export const setComputeAllowance = defineContract({
  service: 'billing', name: 'setComputeAllowance', method: 'POST', path: '/v1/compute-allowances', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    allowanceSeconds: seconds.min(1),
    period: z.enum(['month', 'year']),
    effectiveFrom: day,
    contractReference: z.string().trim().min(1).max(200),
    /** The contract in Silo it comes from, where it is one. */
    contractId: z.uuid().optional(),
    /** Why it changed: the signed contract, an approved increase. */
    reason: z.string().trim().min(1).max(500),
  }),
  response: computeAllowanceView, status: 201,
});

/** The allowance in force, every change made, the usage and the requests: what staff see for an organisation. */
export const readComputeAllowances = defineContract({
  service: 'billing', name: 'readComputeAllowances', method: 'GET', path: '/v1/compute-allowances', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  response: computeStandingView.extend({ inForce: computeAllowanceView.nullable(), history: z.array(computeAllowanceView) }),
});

export const answerComputeQuoteRequest = defineContract({
  service: 'billing', name: 'answerComputeQuoteRequest', method: 'POST', path: '/v1/compute-quote-requests/:requestId/answer', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ requestId: z.uuid() }),
  body: z.strictObject({ status: z.enum(['quoted', 'approved', 'declined']), staffNote: z.string().trim().max(1_000).optional() }),
  response: computeQuoteRequestView,
});

/** Requests still to answer across organisations, oldest first, for staff. */
export const listOpenComputeQuoteRequests = defineContract({
  service: 'billing', name: 'listOpenComputeQuoteRequests', method: 'GET', path: '/v1/compute-quote-requests/open', callers: STAFF,
  context: 'none', idempotency: 'none',
  response: z.object({ requests: z.array(computeQuoteRequestView.extend({ organisationId: z.uuid() })) }),
});

// ----------------------------------------------------------------------------- the customer

export const readComputeStanding = defineContract({
  service: 'billing', name: 'readComputeStanding', method: 'GET', path: '/v1/compute-standing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: computeStandingView,
});

export const requestComputeQuote = defineContract({
  service: 'billing', name: 'requestComputeQuote', method: 'POST', path: '/v1/compute-quote-requests', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ increaseSeconds: seconds.min(1), note: z.string().trim().max(1_000).optional() }),
  response: computeQuoteRequestView, status: 201,
});
