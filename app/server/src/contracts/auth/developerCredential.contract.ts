// Developer Mode (ENG-722, docs/siloDeveloperMode.doc.md 2.1–2.4, 2.7): a person's own credentials, to use Silo from
// code as themselves.
//
// A holder of developer.use makes a credential: a name, the scopes it may use and an expiry. Its secret is shown once
// and kept as its SHA-256. Code exchanges the credential's id and secret for an access session of at most
// DEVELOPER_SESSION_MINUTES: an iam.sessions row for the person's membership, auth_method developer, carrying the
// credential's scopes. The gateway resolves that session on every request as the person's own, narrowed to the
// scopes, so every route the person may use is open to it and nothing more: the policy service, markings, approvals,
// audit and metering are those of the person in the browser.
//
// A credential stops when it expires, when it is revoked (by its owner, or by a holder of developer.manage), when its
// secret is rotated (its live sessions end), and with its person: suspended or removed, the membership's sessions are
// revoked; no longer holding developer.use, the gateway refuses it.

import { z } from 'zod';
import { AppError, ERROR_CATEGORIES } from '../../utils/errors.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { client, sessionToken, sessionView } from './session.contract.ts';
import { clientSessionView } from './clientSession.contract.ts';

export { DEVELOPER_AREAS, DEVELOPER_SCOPES, developerScope, developerScopes, type DeveloperArea, type DeveloperScope } from './developerScope.contract.ts';
import { developerScope, developerScopes, type DeveloperScope } from './developerScope.contract.ts';
import { cidrText, developerControls, DEVELOPER_CREDENTIAL_IP_ALLOW_MAX } from './developerPolicy.contract.ts';

/** How long an access session lasts at most; never past the credential's own expiry. */
export const DEVELOPER_SESSION_MINUTES = 15;
/** The longest a credential may last; an organisation may set less (developerPolicy.contract.ts, ENG-725). */
export const DEVELOPER_CREDENTIAL_MAX_DAYS = 365;
/** A credential's secret: silo_dev_ and 43 base64url characters (256 bits). */
export const DEVELOPER_SECRET = /^silo_dev_[A-Za-z0-9_-]{43}$/;

const instant = z.iso.datetime({ offset: true });

export const developerCredentialView = z.object({
  id: z.uuid(),
  name: z.string(),
  scopes: z.array(developerScope),
  membershipId: z.uuid(),
  /** The owner's name, for a holder of developer.manage looking across the organisation. */
  ownerName: z.string(),
  status: z.enum(['active', 'expired', 'revoked']),
  createdAt: instant,
  expiresAt: instant,
  rotatedAt: instant.nullable(),
  lastUsedAt: instant.nullable(),
  revokedAt: instant.nullable(),
  /** The addresses it may be used from, within the organisation's (ENG-725); empty, any the organisation allows. */
  ipAllow: z.array(z.string()),
  /** When its secret must be rotated by, where the organisation requires rotation (ENG-725); past it, it is refused until rotated. */
  rotationDueAt: instant.nullable(),
});
export type DeveloperCredentialView = z.infer<typeof developerCredentialView>;

const credentialId = z.strictObject({ credentialId: z.uuid() });

/** Developer Mode's terms (ENG-731, design 2.13): accepted once for each version, before a person's first credential or application. */
export const DEVELOPER_TERMS_VERSION = '2026-12-24';
export const DEVELOPER_TERMS: readonly string[] = [
  'Developer Mode is included in every plan, for your organisation\'s own internal use.',
  'It is not for building public-facing applications, or products or services for others, on Silo, nor for reselling, redistributing or white-labelling Silo.',
  'Everything done through it is done as you, within what you may do in Silo, and is recorded as yours.',
];
/** Accepting the terms, sent with a person's first credential or application; ignored once accepted. */
export const acceptTerms = z.literal(true).optional();

export const readDeveloperTerms = defineContract({
  service: 'auth', name: 'readDeveloperTerms', method: 'GET', path: '/v1/developer/terms', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ version: z.string(), terms: z.array(z.string()), acceptedAt: z.string().nullable() }),
});

export const createDeveloperCredential = defineContract({
  service: 'auth', name: 'createDeveloperCredential', method: 'POST', path: '/v1/developer/credentials', callers: ['gateway'],
  // A new credential each call, its secret shown once: a retried call leaves a second one, which its owner revokes.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    name: z.string().trim().min(1).max(120),
    scopes: developerScopes,
    expiresAt: instant,
    /** The addresses it may be used from (ENG-725); absent or empty, any the organisation allows. */
    ipAllow: z.array(cidrText).max(DEVELOPER_CREDENTIAL_IP_ALLOW_MAX).optional(),
    /** The terms accepted (ENG-731): needed until the person has accepted this version. */
    acceptTerms,
  }),
  response: z.object({ credential: developerCredentialView, secret: z.string().regex(DEVELOPER_SECRET) }),
  status: 201,
  maxBodyBytes: 4096,
});

export const updateDeveloperCredential = defineContract({
  service: 'auth', name: 'updateDeveloperCredential', method: 'PATCH', path: '/v1/developer/credentials/:credentialId',
  callers: ['gateway'],
  // The same change twice leaves the same credential.
  context: 'organisation', idempotency: 'none',
  /** Its owner, or a holder of developer.manage across the organisation: its name, and the addresses it may be used from. */
  params: z.strictObject({ credentialId: z.uuid() }),
  body: z.strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    ipAllow: z.array(cidrText).max(DEVELOPER_CREDENTIAL_IP_ALLOW_MAX).optional(),
  }).refine((b) => b.name !== undefined || b.ipAllow !== undefined, 'change its name or its addresses'),
  response: z.object({ credential: developerCredentialView }),
  maxBodyBytes: 4096,
});

export const listDeveloperCredentials = defineContract({
  service: 'auth', name: 'listDeveloperCredentials', method: 'GET', path: '/v1/developer/credentials', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  /** every: the whole organisation's, which needs developer.manage across the organisation (auth asks the policy service); else the caller's own. */
  query: z.strictObject({ every: z.enum(['true', 'false']).optional() }),
  response: z.object({ credentials: z.array(developerCredentialView) }),
});

export const revokeDeveloperCredential = defineContract({
  service: 'auth', name: 'revokeDeveloperCredential', method: 'POST', path: '/v1/developer/credentials/:credentialId/revoke',
  callers: ['gateway'],
  // Revoking a revoked credential changes nothing.
  context: 'organisation', idempotency: 'none',
  /** Its owner may always revoke it; anyone else needs developer.manage across the organisation (auth asks the policy service). */
  params: credentialId,
  response: z.object({ credential: developerCredentialView }),
});

export const rotateDeveloperCredential = defineContract({
  service: 'auth', name: 'rotateDeveloperCredential', method: 'POST', path: '/v1/developer/credentials/:credentialId/rotate',
  callers: ['gateway'],
  // A new secret each call, shown once; the one before stops, and so do its live sessions.
  context: 'organisation', idempotency: 'none',
  params: credentialId,
  response: z.object({ credential: developerCredentialView, secret: z.string().regex(DEVELOPER_SECRET) }),
});

export const issueDeveloperSession = defineContract({
  service: 'auth', name: 'issueDeveloperSession', method: 'POST', path: '/v1/developer/sessions', callers: ['gateway'],
  // Each call issues a new session; a retried exchange leaves an extra one that expires.
  context: 'none', idempotency: 'none',
  body: z.strictObject({
    organisationId: z.uuid(),
    /** The credential's id. */
    clientId: z.uuid(),
    clientSecret: z.string().regex(DEVELOPER_SECRET, 'must be a developer credential secret'),
    client: client.optional(),
  }),
  response: z.object({
    accessToken: sessionToken, tokenType: z.literal('Bearer'), expiresAt: z.string(), scopes: z.array(developerScope),
  }),
  status: 201,
  maxBodyBytes: 2048,
});

/**
 * A person's session through a developer credential (credentialId) or an OAuth grant (grantId, ENG-723): their session,
 * narrowed to its scopes. Exactly one of the two is set.
 */
export const developerSessionView = sessionView.extend({
  authMethod: z.literal('developer'),
  credentialId: z.uuid().nullable(),
  grantId: z.uuid().nullable(),
  /** Its scopes, narrowed to what the organisation's policy allows its kind now (ENG-725). */
  scopes: z.array(developerScope),
});
export type DeveloperSessionView = z.infer<typeof developerSessionView>;

/**
 * Why the organisation's controls refuse a session that is otherwise live (ENG-725, ENG-726): its kind turned off, its
 * lifetime passed, its rotation overdue. Returned rather than thrown, so the gateway refuses it after noting the request
 * for the history; such a session carries no scopes, so it reaches nothing either way.
 */
export const developerRefusal = z.object({
  category: z.enum(ERROR_CATEGORIES),
  code: z.string().regex(/^[a-z][a-z0-9_.]*$/).max(120),
  message: z.string().max(400),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export type DeveloperRefusal = z.infer<typeof developerRefusal>;

/** The refusal as the error it stands for. */
export const refusalError = (refusal: DeveloperRefusal): AppError =>
  new AppError(refusal.category, refusal.message, { code: refusal.code, details: refusal.details });

/** Who a bearer token is: an API client's service principal, or a person through a developer credential. */
export const bearerSessionView = z.discriminatedUnion('kind', [
  clientSessionView.extend({ kind: z.literal('api_client') }),
  developerSessionView.extend({ kind: z.literal('developer'), controls: developerControls, refusal: developerRefusal.nullable() }),
]);
export type BearerSessionView = z.infer<typeof bearerSessionView>;

export const resolveBearerSession = defineContract({
  service: 'auth', name: 'resolveBearerSession', method: 'POST', path: '/v1/bearer-sessions/resolve', callers: ['gateway'],
  // Read-only: an access session has no idle clock.
  shed: 'session_auth', context: 'none', idempotency: 'none',
  /** writes: as resolveSession's (refused while the organisation's writes are paused). */
  /** paying: as resolveSession's (ENG-773). */
  body: z.strictObject({ accessToken: sessionToken, writes: z.boolean().optional(), paying: z.boolean().optional() }),
  response: bearerSessionView,
  maxBodyBytes: 1024,
});

/** One request a developer credential or an OAuth grant made, as the gateway saw it. No inputs and no values. */
export const developerRequest = z.strictObject({
  organisationId: z.uuid(),
  credentialId: z.uuid().nullable(),
  grantId: z.uuid().nullable(),
  membershipId: z.uuid(),
  route: z.string().regex(/^[a-z][A-Za-z0-9]{1,63}$/),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  status: z.number().int().min(100).max(599),
  errorCode: z.string().regex(/^[a-z][a-z0-9_.]*$/).max(120).nullable(),
  durationMs: z.number().int().min(0),
  correlationId: z.uuid(),
  /** The caller's address as the gateway saw it; auth keeps only its keyed hash, as it does for sessions. */
  address: z.string().max(64).nullable(),
  /** The client's User-Agent, at most 200 characters (ENG-726). */
  userAgent: z.string().min(1).max(200).nullable(),
  occurredAt: instant,
}).refine((r) => (r.credentialId === null) !== (r.grantId === null), 'a credential\'s or a grant\'s');
export type DeveloperRequest = z.infer<typeof developerRequest>;

export const recordDeveloperRequests = defineContract({
  service: 'auth', name: 'recordDeveloperRequests', method: 'POST', path: '/v1/developer/requests', callers: ['gateway'],
  // The gateway's batch, about once a second. A retried batch adds its rows again: the history is diagnostic, not a ledger.
  context: 'none', idempotency: 'none',
  body: z.strictObject({ requests: z.array(developerRequest).min(1).max(500) }),
  response: z.undefined(),
  maxBodyBytes: 512 * 1024,
});

/**
 * Who the caller is, by name (ENG-729): the person and their organisation, so a tool such as Silo's CLI can say who it
 * is signed in as and name each organisation it holds a sign-in for. The gateway adds what the session itself says.
 */
export const describeIdentity = defineContract({
  service: 'auth', name: 'describeIdentity', method: 'GET', path: '/v1/identity', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ displayName: z.string(), email: z.string(), organisationName: z.string(), organisationSlug: z.string() }),
});
