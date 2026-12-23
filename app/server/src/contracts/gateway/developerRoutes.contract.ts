// Developer Mode's public routes (ENG-722, docs/siloDeveloperMode.doc.md 2.1–2.2): a person's own credentials, and the
// exchange of one for an access session.
//
// Making a credential and rotating its secret are browser-only: a credential never mints another, so revoking one ends
// what it can reach. Listing and revoking are open to a credential too (code may revoke itself). The auth service asks
// the policy service for developer.use, or developer.manage across the organisation, as it does for SCIM tokens.

import { z } from 'zod';
import {
  createDeveloperCredential as create, issueDeveloperSession as issue, listDeveloperCredentials as list,
  revokeDeveloperCredential as revoke, rotateDeveloperCredential as rotate,
} from '../auth/developerCredential.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';
import { clientOf } from './sessions.contract.ts';

const credentialId = z.strictObject({ credentialId: z.uuid() });

export const createDeveloperCredential = definePublicRoute({
  name: 'createDeveloperCredential', method: 'POST', path: '/developer/credentials', session: 'complete', browserOnly: true,
  permission: { permission: 'developer.use' },
  body: create.body,
  response: create.response,
  status: 201,
  forwards: create,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const listDeveloperCredentials = definePublicRoute({
  name: 'listDeveloperCredentials', method: 'GET', path: '/developer/credentials', session: 'complete',
  decidedByService: 'the caller\'s own credentials, or every one in the organisation for a holder of developer.manage',
  query: list.query,
  response: list.response,
  forwards: list,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

export const revokeDeveloperCredential = definePublicRoute({
  name: 'revokeDeveloperCredential', method: 'POST', path: '/developer/credentials/:credentialId/revoke', session: 'complete',
  decidedByService: 'its owner may always revoke it; anyone else needs developer.manage across the organisation',
  params: credentialId,
  response: revoke.response,
  forwards: revoke,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

export const rotateDeveloperCredential = definePublicRoute({
  name: 'rotateDeveloperCredential', method: 'POST', path: '/developer/credentials/:credentialId/rotate', session: 'complete',
  browserOnly: true, permission: { permission: 'developer.use' },
  params: credentialId,
  response: rotate.response,
  forwards: rotate,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

/** The exchange: a credential's id and secret, from code, never a browser, for an access session to send as a bearer token. */
export const issueDeveloperSession = definePublicRoute({
  name: 'issueDeveloperSession', method: 'POST', path: '/developer/sessions', session: 'none', apiClient: true,
  body: issue.body.omit({ client: true }),
  response: issue.response,
  status: 201,
  forwards: issue,
  call: (input, ctx) => ({ body: { ...input.body, client: clientOf(ctx.client) } }),
  reply: (output) => output,
});

export const DEVELOPER_ROUTES = [
  createDeveloperCredential, listDeveloperCredentials, revokeDeveloperCredential, rotateDeveloperCredential, issueDeveloperSession,
] as const;
