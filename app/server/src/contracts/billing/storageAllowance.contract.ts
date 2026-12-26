// Data Silo storage allowances (ENG-682; Tommy, 20 December 2026). Billing is upfront, for a year or several: the
// customer commits to the storage they need on their contract.
// - Silo staff record the committed allowance from the signed contract, through the admin portal: the allowance, the
//   date it takes effect and the contract's reference. Each change is kept, with who made it and why.
// - Customer admins (billing.view) see their usage and their allowance, and are told at 80% and 100%. Writing never
//   stops at the allowance.
// - "Add more storage" (billing.manage) asks Silo for a quote, with the usage, the allowance and the increase asked
//   for. Staff record the new allowance once the customer approves the change. Nothing is charged automatically.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const STAFF = ['admin-portal'] as const;
const bytes = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const day = z.iso.date();

export const storageAllowanceView = z.object({
  id: z.uuid(),
  allowanceBytes: bytes,
  effectiveFrom: day,
  contractReference: z.string(),
  contractId: z.uuid().nullable(),
  reason: z.string(),
  /** The member of staff who set it. */
  setBy: z.uuid(),
  createdAt: z.string(),
});
export type StorageAllowanceView = z.infer<typeof storageAllowanceView>;

export const storageQuoteRequestView = z.object({
  id: z.uuid(),
  requestedBy: z.uuid(),
  requestedAt: z.string(),
  /** Usage and allowance as they stood when asked. */
  usedBytes: bytes,
  allowanceBytes: bytes.nullable(),
  increaseBytes: bytes,
  note: z.string().nullable(),
  /** open: waiting for Silo; quoted: Silo sent a quote; approved or declined: the customer's answer, as staff recorded it. */
  status: z.enum(['open', 'quoted', 'approved', 'declined']),
  staffNote: z.string().nullable(),
  handledAt: z.string().nullable(),
});
export type StorageQuoteRequestView = z.infer<typeof storageQuoteRequestView>;

/** Where an organisation's Data Silo storage stands: what it uses, what it committed to, and what it has asked for. */
export const storageStandingView = z.object({
  /** D-59: everything Silo holds for the organisation (every store of every Silo), and by store. */
  usage: z.object({
    usedBytes: bytes, measuredAt: z.string(),
    byStore: z.array(z.object({ store: z.enum(['postgres', 'gcs', 'bigquery', 'index', 'data_silo']), usedBytes: bytes })),
  }).nullable(),
  allowance: storageAllowanceView.pick({ allowanceBytes: true, effectiveFrom: true, contractReference: true }).nullable(),
  /** Usage as a share of the allowance, in percent (rounded down); null without both. */
  percent: z.int().min(0).nullable(),
  /** The thresholds reached under the allowance in force, and when. */
  warnings: z.array(z.object({ threshold: z.union([z.literal(80), z.literal(100)]), measuredAt: z.string() })),
  requests: z.array(storageQuoteRequestView),
});
export type StorageStandingView = z.infer<typeof storageStandingView>;

// ----------------------------------------------------------------------------- the staff path (admin portal)

export const setStorageAllowance = defineContract({
  service: 'billing', name: 'setStorageAllowance', method: 'POST', path: '/v1/storage-allowances', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    allowanceBytes: bytes.min(1),
    effectiveFrom: day,
    contractReference: z.string().trim().min(1).max(200),
    /** The contract in Silo it comes from, where it is one. */
    contractId: z.uuid().optional(),
    /** Why it changed: the signed contract, an approved increase. */
    reason: z.string().trim().min(1).max(500),
  }),
  response: storageAllowanceView, status: 201,
});

/** The allowance in force, every change made, the usage and the requests: what staff see for an organisation. */
export const readStorageAllowances = defineContract({
  service: 'billing', name: 'readStorageAllowances', method: 'GET', path: '/v1/storage-allowances', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  response: storageStandingView.extend({ inForce: storageAllowanceView.nullable(), history: z.array(storageAllowanceView) }),
});

export const answerStorageQuoteRequest = defineContract({
  service: 'billing', name: 'answerStorageQuoteRequest', method: 'POST', path: '/v1/storage-quote-requests/:requestId/answer', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ requestId: z.uuid() }),
  body: z.strictObject({ status: z.enum(['quoted', 'approved', 'declined']), staffNote: z.string().trim().max(1_000).optional() }),
  response: storageQuoteRequestView,
});

/** Requests still to answer across organisations, oldest first, for staff. */
export const listOpenStorageQuoteRequests = defineContract({
  service: 'billing', name: 'listOpenStorageQuoteRequests', method: 'GET', path: '/v1/storage-quote-requests/open', callers: STAFF,
  context: 'none', idempotency: 'none',
  response: z.object({ requests: z.array(storageQuoteRequestView.extend({ organisationId: z.uuid() })) }),
});

// ----------------------------------------------------------------------------- the customer

export const readStorageStanding = defineContract({
  service: 'billing', name: 'readStorageStanding', method: 'GET', path: '/v1/storage-standing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: storageStandingView,
});

export const requestStorageQuote = defineContract({
  service: 'billing', name: 'requestStorageQuote', method: 'POST', path: '/v1/storage-quote-requests', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ increaseBytes: bytes.min(1), note: z.string().trim().max(1_000).optional() }),
  response: storageQuoteRequestView, status: 201,
});
