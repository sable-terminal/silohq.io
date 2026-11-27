// Self-serve sign-up (decision 2026-11-14; D78): Business, its allowances chosen (D301), and the fixed paid
// pilot (decision 2026-11-27: by card or by invoice, its terms fixed). Enterprise stays on
// contract: the same page sends an enquiry instead (admin-portal). The directory places the sign-up in a cell of the chosen residency; there the
// person gives their address and the organisation, verifies the address through the emailed
// link, and completing it creates the organisation with them as its founding super admin,
// signs them in, and starts the subscription in the payment provider's checkout.

import { z } from 'zod';
import { MAX_PASSWORD_LENGTH } from '../../utils/password.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { ALLOWANCE_FIELDS, BUSINESS_PRICING } from '../billing/pricing.contract.ts';
import { client, sessionView } from './session.contract.ts';

export const SIGNUP_HOURS = 24;

/** What a sign-up names, before the rules tying it together (checkSignup). */
export const SIGNUP_FIELDS = z.strictObject({
  /** The founder's name, for the account the link creates (D300); kept only until it completes. */
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  /** The founder's job title, for their membership. */
  jobTitle: z.string().trim().min(1).max(200).optional(),
  /**
   * The organisation's time zone (spec 26.6): the founder's browser's, sent without asking. One
   * not given, or one the database does not know, is Europe/London. The rest of the calendar
   * (the day weeks start, the financial year) is set later in Settings › Calendar.
   */
  timeZone: z.string().min(1).max(64).optional(),
  email: z.string().max(320).trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address'),
  organisationName: z.string().trim().min(1).max(200),
  organisationSlug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  plan: z.enum(['business', 'pilot']),
  /** A subscription's term; a pilot has none. */
  term: z.enum(['monthly', 'annual']).optional(),
  /** A subscription's seats; a pilot's are fixed. */
  seats: z.number().int().min(1).max(BUSINESS_PRICING.seatsMax).optional(),
  /** What a subscription buys each person and the organisation (D301); a pilot's are fixed. */
  tokensPerSeat: ALLOWANCE_FIELDS.tokensPerSeat.optional(),
  simulationsPerSeat: ALLOWANCE_FIELDS.simulationsPerSeat.optional(),
  systems: ALLOWANCE_FIELDS.systems.optional(),
  /** How a pilot is paid; a subscription has none. */
  pilotPayment: z.enum(['card', 'invoice']).optional(),
  /** A pilot invoice's purchase order, when there is one. */
  purchaseOrder: z.string().trim().min(1).max(100).optional(),
  client: client.optional(),
});

/**
 * A pilot has no term, fixed seats and allowances, and is paid by card or invoice; a subscription
 * the other way about.
 */
export function checkSignup(body: z.infer<typeof SIGNUP_FIELDS>, ctx: z.RefinementCtx): void {
  const pilot = body.plan === 'pilot';
  if (pilot !== (body.term === undefined)) ctx.addIssue({ code: 'custom', path: ['term'], message: pilot ? 'a pilot has no term' : 'required' });
  if (pilot !== (body.seats === undefined)) ctx.addIssue({ code: 'custom', path: ['seats'], message: pilot ? 'a pilot\'s seats are fixed' : 'required' });
  for (const field of ['tokensPerSeat', 'simulationsPerSeat', 'systems'] as const) {
    if (pilot !== (body[field] === undefined)) ctx.addIssue({ code: 'custom', path: [field], message: pilot ? 'a pilot\'s allowances are fixed' : 'required' });
  }
  if (pilot !== (body.pilotPayment !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['pilotPayment'], message: pilot ? 'required' : 'only a pilot is paid this way' });
  }
  if (body.purchaseOrder !== undefined && body.pilotPayment !== 'invoice') {
    ctx.addIssue({ code: 'custom', path: ['purchaseOrder'], message: 'a purchase order goes on an invoice' });
  }
}

/**
 * Starts a sign-up: the verification email goes to the address. The answer is the same
 * whether or not the address has an account; a slug already taken is refused (slugs are
 * public, in every URL).
 */
export const startSignup = defineContract({
  service: 'auth', name: 'startSignup', method: 'POST', path: '/v1/signups', callers: ['gateway'],
  // Each call sends a fresh link; the earlier one still works until it expires.
  context: 'none', idempotency: 'none',
  body: SIGNUP_FIELDS.superRefine(checkSignup),
  response: z.object({ expiresAt: z.iso.datetime({ offset: true }) }),
  status: 202,
  maxBodyBytes: 2048,
});

/**
 * Completes it with the emailed link's token: a new person chooses a password (their name came
 * with the sign-up); a person who already has an account proves it with their current password.
 * Answers with the founder's session, and the checkout link (null where it could not be
 * started; billing's own route starts it again).
 */
export const completeSignup = defineContract({
  service: 'auth', name: 'completeSignup', method: 'POST', path: '/v1/signups/complete', callers: ['gateway'],
  // The token works once: a repeat is refused as invalid.
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    token: z.string().min(1).max(200),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    client: client.optional(),
  }),
  response: sessionView.extend({ sessionToken: z.string(), checkoutUrl: z.url().nullable() }),
  status: 201,
  maxBodyBytes: 2048,
});
