// Self-serve billing (spec 71.3, 74.5; ENG-744): one of the plans, paid yearly, through the payment
// provider's hosted checkout; its plan changed here (changeSubscription), and paid for and cancelled
// in the provider's billing portal. The subscription, its entitlements and the
// billing status follow the provider's subscription as its verified webhook (or the provider's
// answer to a change) reports it.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { pilotView } from './pilot.contract.ts';
import { planField, seatsField } from './pricing.contract.ts';

const timestamp = z.iso.datetime({ offset: true });

/**
 * billing.manage: start a subscription: its plan and seats, paid yearly, priced by pricing.contract.ts (ENG-744). 500
 * seats and above are quoted (72.1). auth starts it as the founder when a self-serve sign-up completes (decision
 * 2026-11-14).
 */
export const startCheckout = defineContract({
  service: 'billing', name: 'startCheckout', method: 'POST', path: '/v1/subscription/checkout', callers: ['gateway', 'auth'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ plan: planField, seats: seatsField }),
  response: z.object({ checkoutId: z.string().regex(/^[A-Za-z0-9_]{1,255}$/), checkoutUrl: z.url() }),
  status: 201,
  maxBodyBytes: 512,
});

/**
 * billing.manage: a live subscription moved to another plan (ENG-744, D-47). A dearer plan applies at once, the rest of
 * the year invoiced now pro rata, and raises each person's allowances this period; a cheaper one waits for renewal
 * (pendingPlan), so nothing paid for is lost and nothing is refunded. Choosing the current plan cancels a pending move.
 * Seats are bought with buySeats and released by unassigning them.
 */
export const changeSubscription = defineContract({
  service: 'billing', name: 'changeSubscription', method: 'PUT', path: '/v1/subscription/plan', callers: ['gateway'],
  // The provider is called under a key derived from this request's, so a retry changes once.
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ plan: planField }),
  response: z.object({
    plan: planField,
    /** A cheaper plan waiting for renewal; null when none is. */
    pendingPlan: planField.nullable(),
    /** Whether a dearer plan was invoiced now. */
    invoiced: z.boolean(),
  }),
  maxBodyBytes: 128,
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
  /** A self-serve plan's (ENG-744): the plan, Data Silo compute a month, what one person may run at once, and support. */
  plan: planField.nullable(),
  computeSecondsPeriod: z.string().nullable(),
  concurrencyPerPerson: z.int().nullable(),
  support: z.enum(['standard', 'priority']),
  source: z.enum(['subscription', 'contract', 'sovereign_terms', 'pilot']),
  effectiveFrom: timestamp,
});

/** An organisation's billing status (spec 75.1); awaiting_payment: a self-serve sign-up not yet paid for (ENG-773). */
export const BILLING_STATUSES = ['awaiting_payment', 'active', 'past_due', 'suspended', 'cancelled'] as const;

/**
 * ENG-773: any member: whether the organisation waits for its first payment (a self-serve sign-up not yet paid for, when
 * every write but paying is refused), and whether this person may pay for it (billing.manage).
 */
export const readPaymentStanding = defineContract({
  service: 'billing', name: 'readPaymentStanding', method: 'GET', path: '/v1/payment-standing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ paymentRequired: z.boolean(), mayPay: z.boolean() }),
});

/** billing.view: the billing page. */
export const readBilling = defineContract({
  service: 'billing', name: 'readBilling', method: 'GET', path: '/v1/billing', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({
    billingStatus: z.enum(BILLING_STATUSES),
    /** The organisation's fixed paid pilot, if it has had one (decision 2026-11-27). */
    pilot: pilotView.nullable(),
    subscription: z.object({
      plan: planField,
      seatCount: z.number().int(),
      term: z.literal('annual'),
      /** A cheaper plan waiting for renewal (D-47). */
      pendingPlan: planField.nullable(),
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
