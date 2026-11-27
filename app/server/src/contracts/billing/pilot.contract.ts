// A fixed paid pilot (decision 2026-11-27): eight weeks, five seats, Enterprise features with
// Business allowances, a fixed fee plus VAT by card or by invoice. One per organisation. Paid by
// card it starts when the payment arrives; by invoice, when the invoice is issued. At its end the
// organisation is read-only until it converts or thirty days pass; converting in time credits
// the fee against the first year of the plan converted to. Started at sign-up (auth, as the
// founder), from the billing page (gateway), or by Silo staff for an Enterprise enquiry
// (admin-portal, always by invoice).

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const timestamp = z.iso.datetime({ offset: true });

/** The pilot's terms, the same for everyone (decision 2026-11-27): what sign-up offers and billing sells. */
export const PILOT_TERMS = {
  weeks: 8, seats: 5, conversionWindowDays: 30, feeMinor: 750_000, creditMinor: 750_000, currency: 'GBP', creditMonths: 12,
  /** Payment terms of a pilot's invoice, in days. */
  invoiceDays: 30,
} as const;

export const PILOT_STATUSES = ['awaiting_payment', 'active', 'ended', 'converted', 'lapsed'] as const;

export const pilotView = z.object({
  status: z.enum(PILOT_STATUSES),
  payment: z.enum(['card', 'invoice']),
  purchaseOrder: z.string().nullable(),
  seats: z.number().int(),
  weeks: z.number().int(),
  conversionWindowDays: z.number().int(),
  /** The fee and the credit, as major amounts before VAT ("7500.00"). */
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
 * billing.manage, or Silo staff: starts the organisation's pilot. By card, the answer carries
 * the checkout to pay in and the pilot starts when the payment arrives; by invoice (with an
 * optional purchase order) it starts at once and the invoice is sent with 30 days' terms. Paying
 * again for a pilot whose card payment never arrived opens a fresh checkout.
 */
export const startPilot = defineContract({
  service: 'billing', name: 'startPilot', method: 'POST', path: '/v1/pilot', callers: ['gateway', 'auth', 'admin-portal'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    payment: z.enum(['card', 'invoice']),
    purchaseOrder: z.string().trim().min(1).max(100).optional(),
    /** Where an invoice is emailed: the founder's address at sign-up, or one staff give. */
    billingEmail: z.string().max(320).trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address').optional(),
  }),
  response: z.object({ pilot: pilotView, checkoutUrl: z.url().nullable() }),
  status: 201,
  maxBodyBytes: 512,
});
