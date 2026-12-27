// Self-serve sign-up at the cell's public edge (decision 2026-11-14): no session to start or
// complete one; completing it sets the founder's session cookie. An Enterprise enquiry is sent
// from the same page, also before there is anyone to be (decision 2026-11-27).

import { submitEnterpriseEnquiry as enquire } from '../admin-portal/enterpriseEnquiry.contract.ts';
import {
  checkSignup, SIGNUP_FIELDS, startSignup as start, completeSignup as complete, readSignup as read, confirmSignupRequest as confirmRequest,
  declineSignup as decline,
} from '../auth/signup.contract.ts';
import { completeOrganisationClaim as claimComplete, readOrganisationClaim as claimRead } from '../auth/organisationClaim.contract.ts';
import { sessionView } from '../auth/session.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';
import { clientOf, viewOf } from './sessions.contract.ts';
import { z } from 'zod';

export const startSignup = definePublicRoute({
  name: 'startSignup', method: 'POST', path: '/signups', session: 'none',
  body: SIGNUP_FIELDS.omit({ client: true }).superRefine(checkSignup),
  response: start.response,
  status: 202,
  forwards: start,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: (output) => output,
});

export const completeSignup = definePublicRoute({
  name: 'completeSignup', method: 'POST', path: '/signups/complete', session: 'none',
  body: complete.body.omit({ client: true }),
  response: sessionView.extend({ checkoutUrl: z.url().nullable(), invited: z.string().nullable() }),
  status: 201,
  forwards: complete,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: ({ checkoutUrl, invited, ...output }) => ({ ...viewOf(output), checkoutUrl, invited }),
  establishes: (output) => ({ token: output.sessionToken, absoluteExpiresAt: output.absoluteExpiresAt }),
});

/** ENG-761: what a sign-up link is for, to its holder: whether the address's existing password completes it. */
export const readSignup = definePublicRoute({
  name: 'readSignup', method: 'POST', path: '/signups/read', session: 'none',
  body: read.body,
  response: read.response,
  forwards: read,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

/** ENG-771: the one who asked confirms their address, which sends the request to the person who approves it. */
export const confirmSignupRequest = definePublicRoute({
  name: 'confirmSignupRequest', method: 'POST', path: '/signups/request', session: 'none',
  body: confirmRequest.body,
  response: confirmRequest.response,
  forwards: confirmRequest,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

/** ENG-771: the person who approves it declines it. */
export const declineSignup = definePublicRoute({
  name: 'declineSignup', method: 'POST', path: '/signups/decline', session: 'none',
  body: decline.body,
  response: decline.response,
  forwards: decline,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const submitEnterpriseEnquiry = definePublicRoute({
  name: 'submitEnterpriseEnquiry', method: 'POST', path: '/enterprise-enquiries', session: 'none',
  body: enquire.body.omit({ client: true }),
  response: enquire.response,
  status: 202,
  forwards: enquire,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: (output) => output,
});

/** A contract organisation's link (ENG-747): what it is for, before there is anyone to be. */
export const readOrganisationClaim = definePublicRoute({
  name: 'readOrganisationClaim', method: 'POST', path: '/organisation-claims/read', session: 'none',
  body: claimRead.body,
  response: claimRead.response,
  forwards: claimRead,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

/** The link used: the organisation named, its first administrator signed in, the session cookie set. */
export const completeOrganisationClaim = definePublicRoute({
  name: 'completeOrganisationClaim', method: 'POST', path: '/organisation-claims/complete', session: 'none',
  body: claimComplete.body.omit({ client: true }),
  response: sessionView,
  status: 201,
  forwards: claimComplete,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: (output) => viewOf(output),
  establishes: (output) => ({ token: output.sessionToken, absoluteExpiresAt: output.absoluteExpiresAt }),
});

export const SIGNUP_ROUTES = [
  startSignup, completeSignup, readSignup, confirmSignupRequest, declineSignup, submitEnterpriseEnquiry, readOrganisationClaim, completeOrganisationClaim,
] as const;
