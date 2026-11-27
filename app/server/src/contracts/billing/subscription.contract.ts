// Self-serve billing (spec 71.3, 72.1, 74.5): Business, its allowances chosen (D301), through
// the payment provider's hosted checkout; changed here (changeSubscription), and paid for and
// cancelled in the provider's billing portal. The subscription, its entitlements and the
// billing status follow the provider's subscription as its verified webhook (or the provider's
// answer to a change) reports it.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { pilotView } from './pilot.contract.ts';
import { ALLOWANCE_FIELDS, BUSINESS_PRICING } from './pricing.contract.ts';

const timestamp = z.iso.datetime({ offset: true });

/**
 * billing.manage: start a subscription: its term and seats, and each person's tokens and
 * simulations a month and the connected systems, priced by pricing.contract.ts (D301). 500
 * seats and above are quoted (72.1). auth starts it as the founder when a self-serve sign-up
 * completes (decision 2026-11-14).
 */
export const startCheckout = defineContract({
  service: 'billing', name: 'startCheckout', method: 'POST', path: '/v1/subscription/checkout', callers: ['gateway', 'auth'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    term: z.enum(['monthly', 'annual']),
    seats: z.number().int().min(1).max(BUSINESS_PRICING.seatsMax),
    ...ALLOWANCE_FIELDS,
  }),
  response: z.object({ checkoutId: z.string().regex(/^[A-Za-z0-9_]{1,255}$/), checkoutUrl: z.url() }),
  status: 201,
  maxBodyBytes: 512,
});

/**
 * billing.manage: a live subscription's allowances changed (D301). Systems change at once; more
 * tokens or simulations a person are invoiced now for the rest of the period and raise each
 * person's allowance this period by as much; fewer apply from the next period and refund
 * nothing. Seats are bought with buySeats and released by unassigning them.
 */
export const changeSubscription = defineContract({
  service: 'billing', name: 'changeSubscription', method: 'PUT', path: '/v1/subscription/allowances', callers: ['gateway'],
  // The provider is called under a key derived from this request's, so a retry changes once.
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject(ALLOWANCE_FIELDS),
  response: z.object({
    tokensPerSeat: z.int(), simulationsPerSeat: z.int(), systems: z.int(),
    /** Whether an increase was invoiced now. */
    invoiced: z.boolean(),
  }),
  maxBodyBytes: 256,
});

/** billing.manage: payment method, invoices and cancellation, in the provider's portal. */
export const openBillingPortal = defineContract({
  service: 'billing', name: 'openBillingPortal', method: 'POST', path: '/v1/subscription/portal', callers: ['gateway'],
  // Opening a portal session changes nothing; each call gets a fresh short-lived link.
  context: 'organisation', idempotency: 'none',
  response: z.object({ portalUrl: z.url() }),
  status: 201,
});

const entitlementView = z.object({
  seats: z.number().int(),
  tokensPerSeatPeriod: z.number().int(),
  simulationsPerSeatPeriod: z.number().int(),
  dailyTokenLimit: z.number().int(),
  storageIncludedBytes: z.string(),
  capabilities: z.array(z.string()),
  /** Null: unlimited (D76). */
  connectionsLimit: z.number().int().nullable(),
  source: z.enum(['subscription', 'contract', 'sovereign_terms', 'pilot']),
  effectiveFrom: timestamp,
});

/** billing.view: the billing page. */
export const readBilling = defineContract({
  service: 'billing', name: 'readBilling', method: 'GET', path: '/v1/billing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({
    billingStatus: z.enum(['active', 'past_due', 'suspended', 'cancelled']),
    /** The organisation's fixed paid pilot, if it has had one (decision 2026-11-27). */
    pilot: pilotView.nullable(),
    subscription: z.object({
      plan: z.enum(['business']),
      seatCount: z.number().int(),
      term: z.enum(['monthly', 'annual']),
      /** What was bought (D301): each person's tokens and simulations a month, and the connected systems. */
      tokensPerSeat: z.number().int(),
      simulationsPerSeat: z.number().int(),
      systems: z.number().int(),
      discountTier: z.enum(['list', 'tier_25_99', 'tier_100_249', 'tier_250_499', 'quoted']),
      currentPeriodStart: timestamp,
      currentPeriodEnd: timestamp,
      status: z.enum(['active', 'past_due', 'suspended', 'cancelled']),
    }).nullable(),
    entitlement: entitlementView.nullable(),
    invoices: z.array(z.object({
      id: z.uuid(),
      periodCovered: z.string(),
      amount: z.string(),
      currency: z.string(),
      status: z.enum(['draft', 'open', 'paid', 'overdue', 'void']),
      dueDate: z.iso.date(),
      paidAt: timestamp.nullable(),
    })),
  }),
});
