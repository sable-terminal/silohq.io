// Self-serve sign-up (decision 2026-11-14; D78): a plan (ENG-744: Starter, Professional or Business, per user and
// paid yearly, on shared cloud only) and its users, or the paid
// pilot for its users (decision 2026-11-27; ENG-772: two months at £200 per user per month, by card or by invoice). Enterprise stays on
// contract: the same page sends an enquiry instead (admin-portal). The directory places the sign-up in a cell of the chosen residency; there the
// person gives their address and the organisation, verifies the address through the emailed
// link, and completing it creates the organisation with them as its founding super admin,
// signs them in, and starts the subscription in the payment provider's checkout.

import { z } from 'zod';
import { MAX_PASSWORD_LENGTH } from '../../utils/password.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { PLAN_IDS, seatsField } from '../billing/pricing.contract.ts';
import { client, sessionView } from './session.contract.ts';

export const SIGNUP_HOURS = 24;
/** ENG-771: how long the person who approves a purchase has to open their link. */
export const APPROVAL_DAYS = 7;

const emailAddress = z.string().max(320).trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address');
const personName = z.string().trim().min(1).max(100);

/**
 * ENG-771: the person who approves the purchase, when the one signing up does not pay themselves. They are emailed once
 * the one signing up has confirmed their own address; they create the organisation as its founder, or decline it.
 */
export const approverField = z.strictObject({
  firstName: personName,
  lastName: personName,
  email: emailAddress,
  /** A note to them, shown on their link's page (not in the email). */
  note: z.string().trim().min(1).max(2000).optional(),
});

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
  email: emailAddress,
  organisationName: z.string().trim().min(1).max(200),
  organisationSlug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  /** A self-serve plan (ENG-744), paid yearly, or the pilot. */
  plan: z.enum([...PLAN_IDS, 'pilot']),
  /** The users of a subscription or of a pilot. */
  seats: seatsField.optional(),
  /** How a pilot is paid; a subscription has none. */
  pilotPayment: z.enum(['card', 'invoice']).optional(),
  /** A pilot invoice's purchase order, when there is one. */
  purchaseOrder: z.string().trim().min(1).max(100).optional(),
  /** ENG-771: sent to the person who approves the purchase instead of being paid by the one signing up. */
  approver: approverField.optional(),
  client: client.optional(),
});

/** Either names its users; a pilot is paid by card or invoice, a subscription by card. */
export function checkSignup(body: z.infer<typeof SIGNUP_FIELDS>, ctx: z.RefinementCtx): void {
  const pilot = body.plan === 'pilot';
  if (body.seats === undefined) ctx.addIssue({ code: 'custom', path: ['seats'], message: 'required' });
  if (pilot !== (body.pilotPayment !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['pilotPayment'], message: pilot ? 'required' : 'only a pilot is paid this way' });
  }
  if (body.purchaseOrder !== undefined && body.pilotPayment !== 'invoice') {
    ctx.addIssue({ code: 'custom', path: ['purchaseOrder'], message: 'a purchase order goes on an invoice' });
  }
  if (body.approver !== undefined && body.approver.email.toLowerCase() === body.email.toLowerCase()) {
    ctx.addIssue({ code: 'custom', path: ['approver', 'email'], message: 'the person who approves it is someone else' });
  }
}

/** ENG-771: what an approver may change before approving: the plan or pilot, its users, and how a pilot is paid. */
export const approvalChanges = z.strictObject({
  plan: z.enum([...PLAN_IDS, 'pilot']),
  seats: seatsField,
  pilotPayment: z.enum(['card', 'invoice']).optional(),
  purchaseOrder: z.string().trim().min(1).max(100).optional(),
}).superRefine((body, ctx) => {
  if ((body.plan === 'pilot') !== (body.pilotPayment !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['pilotPayment'], message: body.plan === 'pilot' ? 'required' : 'only a pilot is paid this way' });
  }
  if (body.purchaseOrder !== undefined && body.pilotPayment !== 'invoice') {
    ctx.addIssue({ code: 'custom', path: ['purchaseOrder'], message: 'a purchase order goes on an invoice' });
  }
});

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
  maxBodyBytes: 12_288,
});

/**
 * Completes it with the emailed link's token: a new person chooses a password (their name came
 * with the sign-up); a person who already has an account proves it with their current password.
 * Answers with the founder's session, and the checkout link (null where it could not be
 * started; billing's own route starts it again).
 */
/**
 * ENG-761: what a sign-up link is for, to its holder (who opened the emailed link, so owns the address): the address, the
 * organisation's name, and whether the address already has a Silo account, whose password then completes it, or one that
 * signs in only through an identity provider. Said up front, so the person is not left to guess which password is asked.
 */
export const readSignup = defineContract({
  service: 'auth', name: 'readSignup', method: 'POST', path: '/v1/signups/read', callers: ['gateway'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({ token: z.string().min(1).max(200) }),
  response: z.object({
    /**
     * ENG-771: create (the holder creates the organisation), send_for_approval (the one who asked confirms their address,
     * which sends it to the approver) or approve (the approver approves or declines it).
     */
    purpose: z.enum(['create', 'send_for_approval', 'approve']),
    /** The holder's address: whoever the link was emailed to. */
    email: z.string(),
    organisationName: z.string(),
    /** The holder's account, which approving or creating it uses. */
    account: z.enum(['new', 'existing', 'sso_only']),
    organisationSlug: z.string(),
    plan: z.enum([...PLAN_IDS, 'pilot']),
    seats: z.number().int(),
    pilotPayment: z.enum(['card', 'invoice']).nullable(),
    purchaseOrder: z.string().nullable(),
    /** Who asked, on a link sent for approval. */
    requester: z.object({ name: z.string(), jobTitle: z.string().nullable(), email: z.string() }).nullable(),
    /** Who approves it, on a link sent for approval; their name as the one who asked gave it. */
    approver: z.object({ firstName: z.string(), lastName: z.string(), email: z.string() }).nullable(),
    note: z.string().nullable(),
  }),
  maxBodyBytes: 1024,
});

/**
 * ENG-771: the one who asked confirms their address with their link, which sends the request to the approver with a link
 * of their own for seven days. Their link then no longer works.
 */
export const confirmSignupRequest = defineContract({
  service: 'auth', name: 'confirmSignupRequest', method: 'POST', path: '/v1/signups/request', callers: ['gateway'],
  // The token works once: a repeat is refused as invalid.
  context: 'none', idempotency: 'none',
  body: z.strictObject({ token: z.string().min(1).max(200) }),
  response: z.object({ approverEmail: z.string(), expiresAt: z.iso.datetime({ offset: true }) }),
  maxBodyBytes: 1024,
});

/** ENG-771: the approver declines it: nothing is created, and the one who asked is emailed, with the reason when given. */
export const declineSignup = defineContract({
  service: 'auth', name: 'declineSignup', method: 'POST', path: '/v1/signups/decline', callers: ['gateway'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({ token: z.string().min(1).max(200), reason: z.string().trim().min(1).max(2000).optional() }),
  response: z.object({ declined: z.literal(true) }),
  maxBodyBytes: 4096,
});

export const completeSignup = defineContract({
  service: 'auth', name: 'completeSignup', method: 'POST', path: '/v1/signups/complete', callers: ['gateway'],
  // The token works once: a repeat is refused as invalid.
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    token: z.string().min(1).max(200),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    /** ENG-771: an approver with no account corrects the name the one who asked gave. */
    firstName: personName.optional(),
    lastName: personName.optional(),
    /** ENG-771: what an approver changed before approving. */
    changes: approvalChanges.optional(),
    client: client.optional(),
  }),
  response: sessionView.extend({
    sessionToken: z.string(), checkoutUrl: z.url().nullable(),
    /** ENG-771: the one who asked, invited as an Admin when an approver created it (null otherwise, or if it failed). */
    invited: z.string().nullable(),
  }),
  status: 201,
  maxBodyBytes: 4096,
});
