// Password resets and invitations (spec 55.3, 55.6). Requesting and consuming a reset and
// accepting an invitation need no session; inviting someone is a member's request,
// authorised by the policy service for member.invite at the scope the person joins, and
// keyed, so a retried click sends one invitation.

import { z } from 'zod';
import { acceptInvitation as accept, createInvitation as invite, listInvitations as listOpen, readInvitation as readOne, resendInvitation as resend, revokeInvitation as revoke } from '../auth/invitation.contract.ts';
import { requestPasswordReset as requestReset, resetPassword as consumeReset } from '../auth/password.contract.ts';
import { sessionView } from '../auth/session.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';
import { clientOf, viewOf } from './sessions.contract.ts';

export const requestPasswordReset = definePublicRoute({
  name: 'requestPasswordReset', method: 'POST', path: '/password-resets', session: 'none',
  body: requestReset.body.omit({ client: true }),
  response: requestReset.response,
  status: 202,
  forwards: requestReset,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: (output) => output,
});

export const resetPassword = definePublicRoute({
  name: 'resetPassword', method: 'POST', path: '/password-resets/consume', session: 'none',
  body: consumeReset.body,
  response: z.undefined(),
  forwards: consumeReset,
  call: (input) => ({ body: input.body }),
  reply: () => undefined,
});

export const createInvitation = definePublicRoute({
  name: 'createInvitation', method: 'POST', path: '/invitations', session: 'complete',
  permission: { permission: 'member.invite', scopeId: (input) => input.body.scopeId },
  body: invite.body,
  response: invite.response,
  status: 201,
  forwards: invite,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const acceptInvitation = definePublicRoute({
  name: 'acceptInvitation', method: 'POST', path: '/invitations/accept', session: 'none',
  body: accept.body.omit({ client: true }),
  response: sessionView,
  status: 201,
  forwards: accept,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: (output) => viewOf(output),
  establishes: (output) => ({ token: output.sessionToken, absoluteExpiresAt: output.absoluteExpiresAt }),
});

/** ENG-781: what an invitation is, for the page its link opens, with the link's token; nothing without it. */
export const readInvitation = definePublicRoute({
  name: 'readInvitation', method: 'POST', path: '/invitations/read', session: 'none',
  body: readOne.body, response: readOne.response, forwards: readOne,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

// Open invitations (the UI walkthrough, 2026-12-01): auth decides who sees and changes which.
export const listInvitations = definePublicRoute({
  name: 'listInvitations', method: 'GET', path: '/invitations', session: 'complete',
  decidedByService: 'auth shows a member the invitations they sent, and all of them to someone who may invite organisation-wide',
  response: listOpen.response,
  forwards: listOpen,
  call: () => ({}),
  reply: (output) => output,
});

export const revokeInvitation = definePublicRoute({
  name: 'revokeInvitation', method: 'POST', path: '/invitations/:invitationId/revoke', session: 'complete',
  decidedByService: 'auth shows a member the invitations they sent, and all of them to someone who may invite organisation-wide',
  params: revoke.params,
  response: revoke.response,
  forwards: revoke,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

export const resendInvitation = definePublicRoute({
  name: 'resendInvitation', method: 'POST', path: '/invitations/:invitationId/resend', session: 'complete',
  decidedByService: 'auth shows a member the invitations they sent, and all of them to someone who may invite organisation-wide',
  params: resend.params,
  response: resend.response,
  status: 201,
  forwards: resend,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});
