// Enterprise enquiries (decision 2026-11-27). Enterprise is on contract, as Palantir's is, so
// the sign-up page asks rather than sells: anyone may send an enquiry from the public edge,
// before any organisation exists, and Silo staff holding contracts.quote work through them on the
// staff API (staffApi.contract.ts). Contact details and the person's own words only.

import { z } from 'zod';
import { client } from '../auth/session.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const ENQUIRY_REFERENCE = /^ENQ-[0-9A-HJKMNP-TV-Z]{8}$/;

/** What an enquirer may say they want to talk about. */
export const ENQUIRY_NEEDS = ['pilot', 'sso', 'scim', 'custom_roles', 'dedicated', 'sovereign', 'connector_builders', 'invoicing'] as const;
export type EnquiryNeed = (typeof ENQUIRY_NEEDS)[number];

export const ENQUIRY_STATUSES = ['new', 'contacted', 'closed'] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

export const enquiryBody = z.strictObject({
  name: z.string().trim().min(1).max(200),
  email: z.string().max(320).trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address'),
  organisationName: z.string().trim().min(1).max(200),
  jobTitle: z.string().trim().min(1).max(200).optional(),
  /** Roughly how many people would use Silo. */
  seats: z.number().int().min(1).max(1_000_000).optional(),
  needs: z.array(z.enum(ENQUIRY_NEEDS)).max(ENQUIRY_NEEDS.length).default([]),
  message: z.string().trim().min(1).max(4000).optional(),
});

/**
 * Sends an enquiry. Limited per client address and per email address; the answer is its
 * reference, for the enquirer to quote.
 */
export const submitEnterpriseEnquiry = defineContract({
  service: 'admin-portal', name: 'submitEnterpriseEnquiry', method: 'POST', path: '/v1/enterprise-enquiries', callers: ['gateway'],
  // Each call is a new enquiry; the limits stop a flood.
  context: 'none', idempotency: 'none',
  body: enquiryBody.extend({ client: client.optional() }),
  response: z.object({ reference: z.string().regex(ENQUIRY_REFERENCE) }),
  status: 202,
  maxBodyBytes: 8 * 1024,
});

/** An enquiry as staff see it. */
export const enquiryView = z.object({
  reference: z.string().regex(ENQUIRY_REFERENCE),
  name: z.string(),
  email: z.string(),
  organisationName: z.string(),
  jobTitle: z.string().nullable(),
  seats: z.number().int().nullable(),
  needs: z.array(z.enum(ENQUIRY_NEEDS)),
  message: z.string().nullable(),
  status: z.enum(ENQUIRY_STATUSES),
  /** Who in Silo staff last moved it on, by name. */
  handledByName: z.string().nullable(),
  handledAt: z.iso.datetime({ offset: true }).nullable(),
  closedAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  version: z.number().int(),
});
export type EnquiryView = z.infer<typeof enquiryView>;
