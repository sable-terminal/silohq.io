// Invitations (spec 55.6): an admin invites a person by email with a role and, usually, a
// scope; the person accepts with a single-use link (7 days by default). Acceptance
// creates the membership, the role assignment and the scope membership in one
// transaction, under the delegation rules (spec 56.7), and signs the person in.

import { z } from 'zod';
import { MAX_PASSWORD_LENGTH } from '../../utils/password.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { client, sessionToken, sessionView } from './session.contract.ts';

export const createInvitation = defineContract({
  service: 'auth', name: 'createInvitation', method: 'POST', path: '/v1/invitations', callers: ['gateway'],
  // The inviter's request: organisation, membership and session, so policy can decide.
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    email: z.email().max(320),
    roleId: z.uuid(),
    /** The scope the person joins and the role applies on. Absent: organisation-wide, super admins only. */
    scopeId: z.uuid().optional(),
  }),
  response: z.object({ invitationId: z.uuid(), expiresAt: z.iso.datetime({ offset: true }) }),
  status: 201,
  maxBodyBytes: 2048,
});

/**
 * What an invitation is, for the page its link opens (ENG-781): the organisation by name, who invited them, the role, the
 * team and the address, and whether that address already has an account (then their current password joins them). The
 * token proves it is theirs; a link that is not valid answers as acceptInvitation would.
 */
export const readInvitation = defineContract({
  service: 'auth', name: 'readInvitation', method: 'POST', path: '/v1/invitations/read', callers: ['gateway'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    organisationSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    token: z.string().regex(/^silo_inv_[A-Za-z0-9_-]{43}$/, 'must be an invitation token'),
  }),
  response: z.object({
    organisationName: z.string(), invitedBy: z.string().nullable(), role: z.string(), team: z.string().nullable(),
    email: z.string(), expiresAt: z.iso.datetime({ offset: true }), existingAccount: z.boolean(),
  }),
  maxBodyBytes: 1024,
});

export const acceptInvitation = defineContract({
  service: 'auth', name: 'acceptInvitation', method: 'POST', path: '/v1/invitations/accept', callers: ['gateway'],
  // The link is single use, so a retry after success fails rather than repeats.
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    organisationSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    token: z.string().regex(/^silo_inv_[A-Za-z0-9_-]{43}$/, 'must be an invitation token'),
    /** A new person's chosen password, or an existing person's current one, which proves the account is theirs. */
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    firstName: z.string().min(1).max(100).optional(),
    lastName: z.string().min(1).max(100).optional(),
    client: client.optional(),
  }),
  response: sessionView.extend({ sessionToken }),
  status: 201,
  maxBodyBytes: 4096,
});

const timestamp = z.iso.datetime({ offset: true });

/** An invitation not yet accepted or withdrawn: to whom, as what, where, by whom and until when. Never its link. */
export const invitationView = z.object({
  id: z.uuid(),
  email: z.string(),
  roleId: z.uuid(),
  scopeId: z.uuid().nullable(),
  invitedBy: z.uuid(),
  createdAt: timestamp,
  expiresAt: timestamp,
  /** Its link no longer works; resend it, or withdraw it. */
  expired: z.boolean(),
});

/**
 * The organisation's open invitations (the UI walkthrough, 2026-12-01): an open invitation is a
 * way in, so an admin sees each one and can withdraw it. Someone who may invite organisation-wide
 * sees all; anyone else, the ones they sent.
 */
export const listInvitations = defineContract({
  service: 'auth', name: 'listInvitations', method: 'GET', path: '/v1/invitations', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ invitations: z.array(invitationView) }),
});

/** Withdraws an open invitation: its link stops working at once. Withdrawing one already closed changes nothing. */
export const revokeInvitation = defineContract({
  service: 'auth', name: 'revokeInvitation', method: 'POST', path: '/v1/invitations/:invitationId/revoke', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ invitationId: z.uuid() }),
  response: z.object({ revoked: z.boolean() }),
});

/** Sends an open invitation again with a new link and a new expiry; the old link stops working. */
export const resendInvitation = defineContract({
  service: 'auth', name: 'resendInvitation', method: 'POST', path: '/v1/invitations/:invitationId/resend', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  params: z.strictObject({ invitationId: z.uuid() }),
  response: z.object({ invitationId: z.uuid(), expiresAt: timestamp }),
  status: 201,
});
