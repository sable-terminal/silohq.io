// A contract customer's organisation, and the link for its first administrator (ENG-747, docs/siloBilling.doc.md 2.5,
// D-49): Silo staff create the organisation from the console, with no members; its contract is quoted and activated
// as any is; once it is deployed, staff issue a one-time link, valid 14 days, which they send to the customer. Opening
// it, the first administrator names the organisation, creates their sign-in and arrives as its founding super admin.

import { z } from 'zod';
import { MAX_PASSWORD_LENGTH } from '../../utils/password.util.ts';
import { sessionView } from './session.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const CLAIM_DAYS = 14;

const client = z.strictObject({ address: z.string().max(64).optional(), userAgent: z.string().max(512).optional() });
const token = z.string().regex(/^silo_clm_[A-Za-z0-9_-]{43}$/, 'the link\'s token');

/** An organisation for a contract, made by staff on this cell, awaiting its first administrator. */
export const createContractOrganisation = defineContract({
  service: 'auth', name: 'createContractOrganisation', method: 'POST', path: '/v1/contract-organisations', callers: ['admin-portal'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    name: z.string().trim().min(1).max(200),
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'a short name of letters, digits and hyphens'),
    timeZone: z.string().min(1).max(64).default('Europe/London'),
  }),
  response: z.object({ id: z.uuid(), name: z.string(), slug: z.string() }),
  status: 201,
});

/** The link for the organisation's first administrator: a new one, the last revoked. Only for one with no members. */
export const issueOrganisationClaim = defineContract({
  service: 'auth', name: 'issueOrganisationClaim', method: 'POST', path: '/v1/organisation-claims', callers: ['admin-portal'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ url: z.url(), expiresAt: z.iso.datetime({ offset: true }) }),
  status: 201,
});

/** What a link is for, before it is used: the organisation it claims, and until when. */
export const readOrganisationClaim = defineContract({
  service: 'auth', name: 'readOrganisationClaim', method: 'POST', path: '/v1/organisation-claims/read', callers: ['gateway'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({ token }),
  response: z.object({ organisationName: z.string(), organisationSlug: z.string(), expiresAt: z.iso.datetime({ offset: true }) }),
  maxBodyBytes: 1024,
});

/** The link used: the organisation named, the first administrator's sign-in made, and them signed in. Once. */
export const completeOrganisationClaim = defineContract({
  service: 'auth', name: 'completeOrganisationClaim', method: 'POST', path: '/v1/organisation-claims/complete', callers: ['gateway'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    token,
    organisationName: z.string().trim().min(1).max(200),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    jobTitle: z.string().trim().min(1).max(200).optional(),
    email: z.string().max(320).trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address'),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    client: client.optional(),
  }),
  response: sessionView.extend({ sessionToken: z.string() }),
  status: 201,
  maxBodyBytes: 4096,
});
