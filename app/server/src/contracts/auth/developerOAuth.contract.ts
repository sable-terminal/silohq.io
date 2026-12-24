// Developer Mode's OAuth 2.0 (ENG-723, docs/siloDeveloperMode.doc.md 2.2): a person signs in to a tool as themselves,
// on Silo's own consent page, and the tool gets an access session of at most DEVELOPER_SESSION_MINUTES and a refresh token.
//
// - Clients: an OAuth application one of the organisation's developers registered (confidential, with a secret, or
//   public); Silo's own CLI and MCP bridge (FIRST_PARTY_CLIENTS: public, loopback redirects and the device flow); or a
//   client that registered itself (RFC 7591), as AI tools speaking MCP do. No client ever acts on its own: every token
//   is a person's, given on the consent page by a person holding developer.use.
// - Grants (the token endpoint): authorization_code with PKCE (S256 only, for every client), the device flow (RFC 8628),
//   refresh_token, and client_credentials for a person's developer credential or an API client.
// - A grant (iam.oauth_grants) is one sign-in. Its refresh tokens rotate on every use; one presented twice revokes the
//   grant and every session it made, and so does an authorisation code redeemed twice.
// - Revocation (RFC 7009) and the server's metadata (RFC 8414) are served by the gateway (controllers/gateway/oauth).
//
// Codes and device codes live in redis-data for minutes (OAUTH_CODE_SECONDS, OAUTH_DEVICE_SECONDS) and are used once.
// Every secret is shown once and kept as its SHA-256.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { client } from './session.contract.ts';
import { acceptTerms, developerScope, developerScopes } from './developerCredential.contract.ts';

/** How long an authorisation code lasts: the tool redeems it at once. */
export const OAUTH_CODE_SECONDS = 120;
/** How long a device code lasts, and how often its device may ask whether it was allowed (RFC 8628 3.2, 3.5). */
export const OAUTH_DEVICE_SECONDS = 600;
export const OAUTH_DEVICE_INTERVAL_SECONDS = 5;
/** How long a refresh token lasts unused; using it issues the next, so a tool in use stays signed in. */
export const OAUTH_REFRESH_DAYS = 30;
/** The longest a grant lasts, however often it is refreshed (ENG-725 lets an organisation shorten it). */
export const OAUTH_GRANT_DAYS = 365;

/** Silo's own public clients: no secret, loopback redirects (any port) and the device flow. */
export const FIRST_PARTY_CLIENTS = {
  'silo-cli': { name: 'Silo CLI' },
  'silo-mcp-bridge': { name: 'Silo MCP bridge' },
} as const;
export type FirstPartyClient = keyof typeof FIRST_PARTY_CLIENTS;

export const OAUTH_CODE = /^silo_oac_[A-Za-z0-9_-]{43}$/;
export const REFRESH_TOKEN = /^silo_ort_[A-Za-z0-9_-]{43}$/;
export const DEVICE_CODE = /^silo_odc_[A-Za-z0-9_-]{43}$/;
export const OAUTH_APP_SECRET = /^silo_oas_[A-Za-z0-9_-]{43}$/;
/** What a person types: eight letters from twenty consonants (RFC 8628 6.1), shown as two groups of four. */
export const USER_CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
export const USER_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

const instant = z.iso.datetime({ offset: true });
const redirectUri = z.string().min(1).max(2000);

// ----------------------------------------------------------------------------- applications

export const oauthApplicationView = z.object({
  /** The application's client id. */
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(['confidential', 'public']),
  redirectUris: z.array(z.string()),
  scopes: z.array(developerScope),
  membershipId: z.uuid(),
  ownerName: z.string(),
  status: z.enum(['active', 'revoked']),
  createdAt: instant,
  rotatedAt: instant.nullable(),
  revokedAt: instant.nullable(),
});
export type OAuthApplicationView = z.infer<typeof oauthApplicationView>;

const applicationId = z.strictObject({ applicationId: z.uuid() });
const every = z.strictObject({ every: z.enum(['true', 'false']).optional() });

export const createOAuthApplication = defineContract({
  service: 'auth', name: 'createOAuthApplication', method: 'POST', path: '/v1/developer/oauth-applications', callers: ['gateway'],
  // A new application each call, a confidential one's secret shown once.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['confidential', 'public']),
    redirectUris: z.array(redirectUri).min(1).max(10),
    /** The most it may ask for; a person may allow less. */
    scopes: developerScopes,
    /** The terms accepted (ENG-731): needed until the person has accepted this version. */
    acceptTerms,
  }),
  response: z.object({ application: oauthApplicationView, secret: z.string().regex(OAUTH_APP_SECRET).nullable() }),
  status: 201,
  maxBodyBytes: 32 * 1024,
});

export const listOAuthApplications = defineContract({
  service: 'auth', name: 'listOAuthApplications', method: 'GET', path: '/v1/developer/oauth-applications', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  /** every: the whole organisation's, which needs developer.manage across the organisation; else the caller's own. */
  query: every,
  response: z.object({ applications: z.array(oauthApplicationView) }),
});

export const revokeOAuthApplication = defineContract({
  service: 'auth', name: 'revokeOAuthApplication', method: 'POST', path: '/v1/developer/oauth-applications/:applicationId/revoke',
  callers: ['gateway'],
  // Revoking a revoked application changes nothing. Every grant to it ends, and every session they made.
  context: 'organisation', idempotency: 'none',
  params: applicationId,
  response: z.object({ application: oauthApplicationView }),
});

export const rotateOAuthApplicationSecret = defineContract({
  service: 'auth', name: 'rotateOAuthApplicationSecret', method: 'POST', path: '/v1/developer/oauth-applications/:applicationId/rotate',
  callers: ['gateway'],
  // A new secret each call, shown once; the one before stops. People's grants carry on: their tokens are theirs.
  context: 'organisation', idempotency: 'none',
  params: applicationId,
  response: z.object({ application: oauthApplicationView, secret: z.string().regex(OAUTH_APP_SECRET) }),
});

// ----------------------------------------------------------------------------- grants

export const oauthGrantView = z.object({
  id: z.uuid(),
  clientKind: z.enum(['application', 'first_party', 'registered']),
  clientId: z.string(),
  /** The name the person saw when they allowed it. */
  clientName: z.string(),
  applicationId: z.uuid().nullable(),
  scopes: z.array(developerScope),
  flow: z.enum(['authorization_code', 'device']),
  membershipId: z.uuid(),
  ownerName: z.string(),
  status: z.enum(['active', 'expired', 'revoked']),
  revokedReason: z.enum(['revoked', 'refresh_reused', 'code_reused', 'application_revoked']).nullable(),
  createdAt: instant,
  expiresAt: instant,
  lastUsedAt: instant.nullable(),
  revokedAt: instant.nullable(),
});
export type OAuthGrantView = z.infer<typeof oauthGrantView>;

export const listOAuthGrants = defineContract({
  service: 'auth', name: 'listOAuthGrants', method: 'GET', path: '/v1/developer/oauth-grants', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: every,
  response: z.object({ grants: z.array(oauthGrantView) }),
});

export const revokeOAuthGrant = defineContract({
  service: 'auth', name: 'revokeOAuthGrant', method: 'POST', path: '/v1/developer/oauth-grants/:grantId/revoke', callers: ['gateway'],
  // Revoking a revoked grant changes nothing. Its person may always revoke it; anyone else needs developer.manage.
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ grantId: z.uuid() }),
  response: z.object({ grant: oauthGrantView }),
});

// ----------------------------------------------------------------------------- the consent page

/**
 * An authorisation request as the tool sent the person to Silo with it (RFC 6749 4.1.1, RFC 7636, RFC 8707). Loose on
 * purpose: a malformed request is answered as OAuth says, back to the tool where its redirect is known, never as a
 * contract violation.
 */
export const authorisationRequest = z.strictObject({
  clientId: z.string().max(200).optional(),
  redirectUri: z.string().max(2000).optional(),
  responseType: z.string().max(100).optional(),
  scope: z.string().max(2000).optional(),
  state: z.string().max(1000).optional(),
  codeChallenge: z.string().max(200).optional(),
  codeChallengeMethod: z.string().max(20).optional(),
  resource: z.string().max(2000).optional(),
});
export type AuthorisationRequest = z.infer<typeof authorisationRequest>;

/** Who is asking, as the consent page names them. */
export const oauthClientView = z.object({
  kind: z.enum(['application', 'first_party', 'registered']),
  id: z.string(),
  name: z.string(),
  /** For an organisation's application: who registered it. */
  ownerName: z.string().nullable(),
  /** Where the person will be sent back, in words (utils/oauthRedirect redirectPlace); null for the device flow. */
  returnsTo: z.string().nullable(),
});
export type OAuthClientView = z.infer<typeof oauthClientView>;

export const readOAuthAuthorisation = defineContract({
  service: 'auth', name: 'readOAuthAuthorisation', method: 'GET', path: '/v1/developer/oauth/authorisation', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: authorisationRequest,
  response: z.discriminatedUnion('outcome', [
    /** Ask the person: requested is what the tool asked for (null: it named none), allowed what it may ever have. */
    z.object({ outcome: z.literal('ask'), client: oauthClientView, requested: z.array(developerScope).nullable(), allowed: z.array(developerScope) }),
    /** The tool's request is wrong in a way the tool is told of, at its own redirect. */
    z.object({ outcome: z.literal('redirect'), redirectUrl: z.string() }),
    /** Nowhere safe to send the person: the page says why. */
    z.object({ outcome: z.literal('refused'), error: z.string(), description: z.string() }),
  ]),
});

export const decideOAuthAuthorisation = defineContract({
  service: 'auth', name: 'decideOAuthAuthorisation', method: 'POST', path: '/v1/developer/oauth/authorisation', callers: ['gateway'],
  // Each allow issues a new code, used once.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    request: authorisationRequest,
    allow: z.boolean(),
    /** What the person allowed: within what the tool may have. Without it, what the tool asked for. */
    scopes: developerScopes.optional(),
  }),
  response: z.object({ redirectUrl: z.string() }),
  maxBodyBytes: 16 * 1024,
});

// ----------------------------------------------------------------------------- the device flow

export const startDeviceAuthorisation = defineContract({
  service: 'auth', name: 'startDeviceAuthorisation', method: 'POST', path: '/v1/developer/oauth/device', callers: ['gateway'],
  // Each call a new device code.
  context: 'none', idempotency: 'none',
  body: z.strictObject({ clientId: z.string().max(200), scope: z.string().max(2000).optional(), client: client.optional() }),
  response: z.object({
    deviceCode: z.string().regex(DEVICE_CODE), userCode: z.string().regex(USER_CODE),
    expiresIn: z.number().int(), interval: z.number().int(),
  }),
  maxBodyBytes: 4096,
});

export const readDeviceAuthorisation = defineContract({
  service: 'auth', name: 'readDeviceAuthorisation', method: 'GET', path: '/v1/developer/oauth/device', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ userCode: z.string().max(20) }),
  response: z.object({ client: oauthClientView, requested: z.array(developerScope).nullable(), allowed: z.array(developerScope) }),
});

export const decideDeviceAuthorisation = defineContract({
  service: 'auth', name: 'decideDeviceAuthorisation', method: 'POST', path: '/v1/developer/oauth/device/decision', callers: ['gateway'],
  // A device code is decided once.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ userCode: z.string().max(20), allow: z.boolean(), scopes: developerScopes.optional() }),
  response: z.object({ decision: z.enum(['allowed', 'denied']) }),
  maxBodyBytes: 4096,
});

// ----------------------------------------------------------------------------- the token endpoint

/**
 * A token request (RFC 6749 4.1.3, 4.4.2, 6; RFC 8628 3.4), its fields as the gateway read them from the form, the
 * client's id and secret from HTTP Basic or the form. Refusals are AppErrors whose code is oauth.<error> (RFC 6749 5.2,
 * RFC 8628 3.5), which the gateway answers in OAuth's own shape.
 */
export const oauthTokenRequest = z.strictObject({
  grantType: z.string().max(100),
  code: z.string().max(200).optional(),
  redirectUri: z.string().max(2000).optional(),
  codeVerifier: z.string().max(200).optional(),
  refreshToken: z.string().max(200).optional(),
  deviceCode: z.string().max(200).optional(),
  scope: z.string().max(2000).optional(),
  clientId: z.string().max(200).optional(),
  clientSecret: z.string().max(200).optional(),
  client: client.optional(),
});
export type OAuthTokenRequest = z.infer<typeof oauthTokenRequest>;

export const oauthTokenResponse = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int(),
  refreshToken: z.string().regex(REFRESH_TOKEN).optional(),
  /** What was granted, space-separated: it may be less than was asked. */
  scope: z.string(),
});
export type OAuthTokenResponse = z.infer<typeof oauthTokenResponse>;

export const issueOAuthToken = defineContract({
  service: 'auth', name: 'issueOAuthToken', method: 'POST', path: '/v1/developer/oauth/token', callers: ['gateway'],
  // Never retried: a code, a device code and a refresh token are each used once, and a second use revokes.
  context: 'none', idempotency: 'none',
  body: oauthTokenRequest,
  response: oauthTokenResponse,
  maxBodyBytes: 8192,
});

export const revokeOAuthToken = defineContract({
  service: 'auth', name: 'revokeOAuthToken', method: 'POST', path: '/v1/developer/oauth/revoke', callers: ['gateway'],
  // RFC 7009: revoking an unknown or revoked token is not an error.
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    token: z.string().max(300), tokenTypeHint: z.string().max(40).optional(),
    clientId: z.string().max(200).optional(), clientSecret: z.string().max(200).optional(), client: client.optional(),
  }),
  response: z.undefined(),
  maxBodyBytes: 4096,
});

// ----------------------------------------------------------------------------- registration (RFC 7591)

export const registerOAuthClient = defineContract({
  service: 'auth', name: 'registerOAuthClient', method: 'POST', path: '/v1/developer/oauth/clients', callers: ['gateway'],
  // Each call a new public client; one left unused goes after 30 days.
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    clientName: z.string().max(200).optional(),
    redirectUris: z.array(z.string().max(2000)).max(20),
    clientUri: z.string().max(2000).optional(),
    tokenEndpointAuthMethod: z.string().max(60).optional(),
    grantTypes: z.array(z.string().max(100)).max(10).optional(),
    responseTypes: z.array(z.string().max(40)).max(10).optional(),
    client: client.optional(),
  }),
  response: z.object({
    clientId: z.uuid(), clientName: z.string(), redirectUris: z.array(z.string()), clientIdIssuedAt: z.number().int(),
    grantTypes: z.array(z.string()), responseTypes: z.array(z.string()), tokenEndpointAuthMethod: z.literal('none'),
  }),
  status: 201,
  maxBodyBytes: 32 * 1024,
});
