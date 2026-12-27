// A paid pilot, never free (Tommy, 27 Dec 2026: "a pilot is always paid"), of two kinds (ENG-772):
// - self-serve, started by the organisation at sign-up or from the billing page: two calendar months
//   at £200 per user per month plus VAT, for the users it chooses (1 to 499);
// - contract, arranged with Silo (staff, for an Enterprise enquiry; "all contract pilots are at
//   7.5k"): a fixed £7,500 plus VAT, eight weeks, five users, always invoiced.
// Either has Enterprise features with Business allowances, is paid by card or by invoice, and is one
// per organisation. Paid by card it starts when the payment arrives; by invoice, when the invoice is
// issued. At its end the organisation is read-only until it converts or thirty days pass; converting
// in time credits the fee against the first year of the plan converted to.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { seatsField } from './pricing.contract.ts';

const timestamp = z.iso.datetime({ offset: true });

/** The pilots' terms (ENG-772): what sign-up offers and billing sells. */
export const PILOT_TERMS = {
  /** Started by the organisation: two calendar months, priced per user per month, for 1 to 499 users. */
  selfServe: { months: 2, pricePerUserMonthMinor: 20_000 },
  /** Arranged with Silo: a fixed fee for eight weeks and five users. */
  contract: { weeks: 8, seats: 5, feeMinor: 750_000 },
  conversionWindowDays: 30, currency: 'GBP', creditMonths: 12,
  /** Payment terms of a pilot's invoice, in days. */
  invoiceDays: 30,
} as const;

/** A self-serve pilot's fee for its users, in minor units before VAT; its credit is the same. */
export const selfServePilotFeeMinor = (seats: number): number =>
  seats * PILOT_TERMS.selfServe.pricePerUserMonthMinor * PILOT_TERMS.selfServe.months;

export const PILOT_KINDS = ['self_serve', 'contract'] as const;

export const PILOT_STATUSES = ['awaiting_payment', 'active', 'ended', 'converted', 'lapsed'] as const;

export const pilotView = z.object({
  status: z.enum(PILOT_STATUSES),
  /** Self-serve (started by the organisation) or contract (arranged with Silo). */
  kind: z.enum(PILOT_KINDS),
  payment: z.enum(['card', 'invoice']),
  purchaseOrder: z.string().nullable(),
  /** Its users. */
  seats: z.number().int(),
  /** Its length: calendar months (self-serve) or weeks (a contract pilot, and a self-serve one started before ENG-772). */
  months: z.number().int().nullable(),
  weeks: z.number().int().nullable(),
  /** A self-serve pilot's price per user per month before VAT ("200.00"); a contract pilot's fee is fixed. */
  pricePerUserMonth: z.string().nullable(),
  conversionWindowDays: z.number().int(),
  /** The fee and the credit, as major amounts before VAT ("800.00"; "7500.00" for a contract pilot). */
  fee: z.string(),
  credit: z.string(),
  currency: z.string(),
  startsAt: timestamp.nullable(),
  endsAt: timestamp.nullable(),
  /** The last moment converting still earns the credit. */
  conversionDeadline: timestamp.nullable(),
  convertedAt: timestamp.nullable(),
  convertedTo: z.enum(['subscription', 'contract']).nullable(),
  /** Until when the credit applies: the first year of the plan converted to. */
  creditExpiresAt: timestamp.nullable(),
  /** On an Enterprise contract, the credit still to come off its first year's invoices. */
  creditRemaining: z.string().nullable(),
});
export type PilotView = z.infer<typeof pilotView>;

/**
 * billing.manage, or Silo staff: starts the organisation's pilot, self-serve for its users when the
 * organisation starts it, a contract pilot when Silo staff do. By card, the answer carries
 * the checkout to pay in and the pilot starts when the payment arrives; by invoice (with an
 * optional purchase order) it starts at once and the invoice is sent with 30 days' terms. Paying
 * again for a pilot whose card payment never arrived opens a fresh checkout.
 */
export const startPilot = defineContract({
  service: 'billing', name: 'startPilot', method: 'POST', path: '/v1/pilot', callers: ['gateway', 'auth', 'admin-portal'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    payment: z.enum(['card', 'invoice']),
    /** A self-serve pilot's users (1 to 499), required when the organisation starts it; a contract pilot has five. */
    seats: seatsField.optional(),
    purchaseOrder: z.string().trim().min(1).max(100).optional(),
    /** Where an invoice is emailed: the founder's address at sign-up, or one staff give. */
    billingEmail: z.string().max(320).trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address').optional(),
  }),
  response: z.object({ pilot: pilotView, checkoutUrl: z.url().nullable() }),
  status: 201,
  maxBodyBytes: 512,
});
