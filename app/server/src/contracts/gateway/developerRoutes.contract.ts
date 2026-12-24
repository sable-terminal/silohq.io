// Developer Mode's public routes (ENG-722, docs/siloDeveloperMode.doc.md 2.1–2.2): a person's own credentials, and the
// exchange of one for an access session; OAuth applications, the person's sign-ins to them (grants), and the consent and
// device pages (ENG-723); the organisation's controls (ENG-725). The OAuth endpoints themselves (token, revoke, device authorisation, registration, metadata)
// speak OAuth's form-encoded shape, so controllers/gateway/oauth.controller.ts serves them, as federation does SCIM.
//
// Making a credential or an application, rotating a secret, and allowing a tool are browser-only: a credential never
// mints another, so revoking one ends what it can reach. Listing and revoking are open to a credential too (code may
// revoke itself). The auth service asks the policy service for developer.use, or developer.manage across the
// organisation, as it does for SCIM tokens.
//
// Changing the controls, and a credential's own addresses, is browser-only too (D-31): a credential could otherwise raise
// its own limits or let itself in from elsewhere. Reading the controls is open to code, so a tool can say why it was refused.

import { z } from 'zod';
import {
  createDeveloperCredential as create, describeIdentity as describe, developerScope, readDeveloperTerms as readTerms, issueDeveloperSession as issue, listDeveloperCredentials as list,
  revokeDeveloperCredential as revoke, rotateDeveloperCredential as rotate, updateDeveloperCredential as update,
} from '../auth/developerCredential.contract.ts';
import { readDeveloperPolicy as readPolicy, updateDeveloperPolicy as updatePolicy } from '../auth/developerPolicy.contract.ts';
import { listDeveloperRequests as listRequests, readDeveloperUsage as readUsage } from '../auth/developerUsage.contract.ts';
import { listDeveloperCredits as listCredits } from '../metering/developerCredits.contract.ts';
import {
  createOAuthApplication as createApplication, decideDeviceAuthorisation as decideDevice, decideOAuthAuthorisation as decideAuthorisation,
  listOAuthApplications as listApplications, listOAuthGrants as listGrants, readDeviceAuthorisation as readDevice,
  readOAuthAuthorisation as readAuthorisation, revokeOAuthApplication as revokeApplication, revokeOAuthGrant as revokeGrant,
  rotateOAuthApplicationSecret as rotateApplication,
} from '../auth/developerOAuth.contract.ts';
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

/** Its name, and the addresses it may be used from (ENG-725): its owner, or a holder of developer.manage. */
export const updateDeveloperCredential = definePublicRoute({
  name: 'updateDeveloperCredential', method: 'PATCH', path: '/developer/credentials/:credentialId', session: 'complete', browserOnly: true,
  decidedByService: 'its owner, or a holder of developer.manage across the organisation',
  params: credentialId,
  body: update.body,
  response: update.response,
  forwards: update,
  call: (input) => ({ params: input.params, body: input.body }),
  reply: (output) => output,
});

/** What credentials and signed-in tools did (ENG-726): the request history, newest first, filterable. */
export const listDeveloperRequests = definePublicRoute({
  name: 'listDeveloperRequests', method: 'GET', path: '/developer/request-history', session: 'complete',
  decidedByService: 'the caller\'s own requests, or everyone\'s in the organisation for a holder of developer.manage',
  query: listRequests.query,
  response: listRequests.response,
  forwards: listRequests,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

/** Requests and failures per day, per credential or signed-in tool, per person, per route and per error code (ENG-726). */
export const readDeveloperUsage = definePublicRoute({
  name: 'readDeveloperUsage', method: 'GET', path: '/developer/usage', session: 'complete',
  decidedByService: 'the caller\'s own usage, or everyone\'s in the organisation for a holder of developer.manage',
  query: readUsage.query,
  response: readUsage.response,
  forwards: readUsage,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

/** What work from code was charged, per day, per credential or signed-in tool, per person and per request (ENG-726). */
export const listDeveloperCredits = definePublicRoute({
  name: 'listDeveloperCredits', method: 'GET', path: '/developer/credits', session: 'complete',
  decidedByService: 'the charges of the caller\'s own credentials and sign-ins, or everyone\'s for a holder of developer.manage',
  query: listCredits.query,
  response: listCredits.response,
  forwards: listCredits,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

/** Developer Mode's controls as the organisation set them (ENG-725). */
export const readDeveloperPolicy = definePublicRoute({
  name: 'readDeveloperPolicy', method: 'GET', path: '/developer/policy', session: 'complete',
  decidedByService: 'a holder of developer.use or developer.manage',
  response: readPolicy.response,
  forwards: readPolicy,
  call: () => ({}),
  reply: (output) => output,
});

export const updateDeveloperPolicy = definePublicRoute({
  name: 'updateDeveloperPolicy', method: 'PUT', path: '/developer/policy', session: 'complete', browserOnly: true,
  decidedByService: 'a holder of developer.manage across the organisation',
  body: updatePolicy.body,
  response: updatePolicy.response,
  forwards: updatePolicy,
  call: (input) => ({ body: input.body }),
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

const applicationId = z.strictObject({ applicationId: z.uuid() });

export const createOAuthApplication = definePublicRoute({
  name: 'createOAuthApplication', method: 'POST', path: '/developer/oauth-applications', session: 'complete', browserOnly: true,
  permission: { permission: 'developer.use' },
  body: createApplication.body,
  response: createApplication.response,
  status: 201,
  forwards: createApplication,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const listOAuthApplications = definePublicRoute({
  name: 'listOAuthApplications', method: 'GET', path: '/developer/oauth-applications', session: 'complete',
  decidedByService: 'the caller\'s own applications, or every one in the organisation for a holder of developer.manage',
  query: listApplications.query,
  response: listApplications.response,
  forwards: listApplications,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

export const revokeOAuthApplication = definePublicRoute({
  name: 'revokeOAuthApplication', method: 'POST', path: '/developer/oauth-applications/:applicationId/revoke', session: 'complete',
  decidedByService: 'its owner may always revoke it; anyone else needs developer.manage across the organisation',
  params: applicationId,
  response: revokeApplication.response,
  forwards: revokeApplication,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

export const rotateOAuthApplicationSecret = definePublicRoute({
  name: 'rotateOAuthApplicationSecret', method: 'POST', path: '/developer/oauth-applications/:applicationId/rotate', session: 'complete',
  browserOnly: true, permission: { permission: 'developer.use' },
  params: applicationId,
  response: rotateApplication.response,
  forwards: rotateApplication,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

export const listOAuthGrants = definePublicRoute({
  name: 'listOAuthGrants', method: 'GET', path: '/developer/oauth-grants', session: 'complete',
  decidedByService: 'the caller\'s own sign-ins to tools, or every one in the organisation for a holder of developer.manage',
  query: listGrants.query,
  response: listGrants.response,
  forwards: listGrants,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

export const revokeOAuthGrant = definePublicRoute({
  name: 'revokeOAuthGrant', method: 'POST', path: '/developer/oauth-grants/:grantId/revoke', session: 'complete',
  decidedByService: 'a person may always end their own sign-in; anyone else\'s needs developer.manage across the organisation',
  params: z.strictObject({ grantId: z.uuid() }),
  response: revokeGrant.response,
  forwards: revokeGrant,
  call: (input) => ({ params: input.params }),
  reply: (output) => output,
});

/** The consent page reads the tool's request: who is asking, what for, and where the person goes back to. */
export const readOAuthAuthorisation = definePublicRoute({
  name: 'readOAuthAuthorisation', method: 'GET', path: '/developer/oauth/authorisation', session: 'complete', browserOnly: true,
  decidedByService: 'a person holding developer.use, and only an organisation\'s own people for its applications',
  query: readAuthorisation.query,
  response: readAuthorisation.response,
  forwards: readAuthorisation,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

export const decideOAuthAuthorisation = definePublicRoute({
  name: 'decideOAuthAuthorisation', method: 'POST', path: '/developer/oauth/authorisation', session: 'complete', browserOnly: true,
  decidedByService: 'a person holding developer.use, and only an organisation\'s own people for its applications',
  body: decideAuthorisation.body,
  response: decideAuthorisation.response,
  forwards: decideAuthorisation,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

/** The device page: the code a person typed, what is asking and what for. */
export const readDeviceAuthorisation = definePublicRoute({
  name: 'readDeviceAuthorisation', method: 'GET', path: '/developer/oauth/device', session: 'complete', browserOnly: true,
  decidedByService: 'a person holding developer.use, and only an organisation\'s own people for its applications',
  query: readDevice.query,
  response: readDevice.response,
  forwards: readDevice,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

export const decideDeviceAuthorisation = definePublicRoute({
  name: 'decideDeviceAuthorisation', method: 'POST', path: '/developer/oauth/device/decision', session: 'complete', browserOnly: true,
  decidedByService: 'a person holding developer.use, and only an organisation\'s own people for its applications',
  body: decideDevice.body,
  response: decideDevice.response,
  forwards: decideDevice,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

/**
 * Who a token is (ENG-729): the person, their organisation, and the credential or sign-in behind it, with its scopes and
 * when it ends. Silo's CLI says who it is signed in as from it. Any token may ask, whatever its scopes
 * (EVERY_TOKEN_ROUTES); it tells a token nothing about the person's other organisations.
 */
export const readDeveloperIdentity = definePublicRoute({
  name: 'readDeveloperIdentity', method: 'GET', path: '/developer/identity', session: 'complete', ownRecords: true,
  response: z.object({
    membershipId: z.uuid(),
    displayName: z.string(),
    email: z.string(),
    organisationId: z.uuid(),
    organisationName: z.string(),
    organisationSlug: z.string(),
    /** developer_credential: exchanged from a credential; oauth_grant: a person's sign-in to a tool; browser: Silo itself. */
    kind: z.enum(['developer_credential', 'oauth_grant', 'browser']),
    credentialId: z.uuid().nullable(),
    grantId: z.uuid().nullable(),
    /** What a token may reach; null for a browser session, which reaches all the person may. */
    scopes: z.array(developerScope).nullable(),
    expiresAt: z.string(),
  }),
  forwards: describe,
  call: () => ({}),
  reply: (output, ctx) => {
    const developer = ctx.session.developer;
    return {
      membershipId: ctx.session.membershipId, displayName: output.displayName, email: output.email, organisationId: ctx.session.organisationId,
      organisationName: output.organisationName, organisationSlug: output.organisationSlug,
      kind: developer === undefined ? 'browser' as const : developer.credentialId !== null ? 'developer_credential' as const : 'oauth_grant' as const,
      credentialId: developer?.credentialId ?? null, grantId: developer?.grantId ?? null,
      scopes: developer === undefined ? null : [...developer.scopes] as never, expiresAt: ctx.session.absoluteExpiresAt,
    };
  },
});

/** Developer Mode's terms (ENG-731), and when the caller accepted them: the page asks for acceptance before a first credential. */
export const readDeveloperTerms = definePublicRoute({
  name: 'readDeveloperTerms', method: 'GET', path: '/developer/terms', session: 'complete', ownRecords: true,
  response: readTerms.response,
  forwards: readTerms,
  call: () => ({}),
  reply: (output) => output,
});

export const DEVELOPER_ROUTES = [
  createDeveloperCredential, listDeveloperCredentials, revokeDeveloperCredential, rotateDeveloperCredential, updateDeveloperCredential,
  readDeveloperPolicy, updateDeveloperPolicy, listDeveloperRequests, readDeveloperUsage, listDeveloperCredits, issueDeveloperSession, createOAuthApplication, listOAuthApplications, revokeOAuthApplication, rotateOAuthApplicationSecret, listOAuthGrants, revokeOAuthGrant,
  readOAuthAuthorisation, decideOAuthAuthorisation, readDeviceAuthorisation, decideDeviceAuthorisation, readDeveloperIdentity, readDeveloperTerms,
] as const;
