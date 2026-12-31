// connect-registry: connections (spec 14.7, 14.8). A configured instance of a connector for
// one organisation, owned by a scope and a membership, default deny until granted.
//
// Status moves (spec 14.7): draft -> probing -> verified -> active -> halted -> active, and
// any -> revoked. Probing needs every required parameter; confirming (probing to verified)
// needs a conformance run on the connection's version that passed the read, pagination and
// error classes (spec 17.1, 17.2), and the authorising connector.verify.
//
// Parameters (a tenant subdomain, a region) are public and live on the connection; secrets
// are sealed by the credential service through setConnectionSecrets.

import { z } from 'zod';
import { connectionSchema } from '../../schemas/connect/connection.schema.ts';
import { connectionParameters } from '../connect/parameters.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

// discovery: an approved finding promoted to a private connector and a draft connection (spec 19.4).
const CALLERS = ['gateway', 'connector-builder', 'visual-builder', 'conformance', 'connector-maintenance', 'discovery'] as const;

export const connectionView = connectionSchema.pick({
  id: true, connectorId: true, manifestId: true, name: true, provider: true, trustTier: true, owningScopeId: true,
  owningMembershipId: true, policyAuthority: true, draftsNeedSecondReviewer: true, draftsReviewSetBy: true, draftsReviewSetAt: true,
  aiReadsText: true, aiReadsTextSetBy: true, aiReadsTextSetAt: true,
  signIn: true, signInSetBy: true, signInSetAt: true, authOption: true, authOptionSetBy: true, authOptionSetAt: true,
  scopesLeftOut: true, scopesLeftOutSetBy: true, scopesLeftOutSetAt: true, writeAccess: true, writeAccessSetBy: true, writeAccessSetAt: true, status: true, writesEnabled: true, agentPoolId: true, credentialCustody: true, createdAt: true,
  lastHealthyAt: true, haltedReason: true, haltedAt: true, revokedAt: true, version: true,
}).extend({ parameters: connectionParameters });
export type ConnectionView = z.infer<typeof connectionView>;

const connectionId = z.strictObject({ connectionId: z.uuid() });

/**
 * ENG-818: the system stopped answering Silo's light checks (two in a row, read every 15 minutes): since the first failed
 * one, and how the read failed (an error code, never a value); null while it answers.
 */
const notAnswering = z.object({ since: z.string(), reason: z.string() }).nullable();

/**
 * D405, the plan's limits before a form: what the organisation's plan allows for connecting, read by whoever may connect a
 * system, so a page says it before a form is filled rather than refusing at the end. The same gates createConnection and
 * the builders apply (D76, D301); ungated where the organisation has no entitlement.
 */
export const getPlanRoom = defineContract({
  service: 'connect-registry', name: 'getPlanRoom', method: 'GET', path: '/v1/plan-room', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({
    gated: z.boolean(),
    plan: z.enum(['starter', 'professional', 'business', 'pilot', 'enterprise']).nullable(),
    /** Systems connected that count toward the limit, and the limit (null: none). */
    connections: z.object({ used: z.int(), limit: z.int().nullable() }),
    /** Only certified prebuilt connectors may be connected. */
    prebuiltOnly: z.boolean(),
    /** Whether the plan includes building connectors: with Silo's AI, and with the no-code builder. */
    builders: z.object({ ai: z.boolean(), visual: z.boolean() }),
    /** What would hold more systems: more on the subscription, or Enterprise; null where there is room or no limit. */
    upgrade: z.enum(['plan', 'enterprise']).nullable(),
  }),
});

const connectionTeamView = z.object({ scopeId: z.uuid(), name: z.string(), organisationWide: z.boolean(), yours: z.boolean() });

/**
 * ENG-762: the team a new connection will belong to unless another is chosen (the maker's own; a super admin's in no team,
 * the organisation-wide team), the teams they may choose instead, and the organisation's rule on who adds connections.
 * default is null where they may add none.
 */
export const readConnectionTeam = defineContract({
  service: 'connect-registry', name: 'readConnectionTeam', method: 'GET', path: '/v1/connection-team', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({
    default: connectionTeamView.nullable(), choices: z.array(connectionTeamView), superAdmin: z.boolean(),
    rule: z.enum(['everyone', 'team_admins', 'super_admins']),
  }),
});

export const createConnection = defineContract({
  service: 'connect-registry', name: 'createConnection', method: 'POST', path: '/v1/connections', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    connectorId: z.uuid(),
    /** Default: the connector's current version. */
    manifestId: z.uuid().optional(),
    name: z.string().trim().min(1).max(200),
    /** ENG-762: optional; without it, the maker's own team (as readConnectionTeam offers it). */
    owningScopeId: z.uuid().optional(),
    /** Required when the manifest runs through the Silo Agent. */
    agentPoolId: z.uuid().optional(),
    /**
     * Through the Silo Agent (spec 10.7): cell (the default) keeps the login sealed in the cell,
     * passed to the agent for one call at a time; agent keeps it on the agent's host, and the
     * cell holds none. Fixed for the connection's life.
     */
    credentialCustody: z.enum(['cell', 'agent']).default('cell'),
    /** Declared parameters, by name. Required ones may follow before probing. */
    parameters: connectionParameters.optional(),
  }),
  response: connectionView,
  status: 201,
  maxBodyBytes: 8_192,
});

export const listConnections = defineContract({
  // ask: the systems a picture of an answer's chart was read from, by name (ENG-861).
  service: 'connect-registry', name: 'listConnections', method: 'GET', path: '/v1/connections', callers: [...CALLERS, 'canvas-layout', 'fde-orchestrator', 'ask'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
  response: z.object({
    connections: z.array(connectionView.extend({
      /**
       * Its newest re-check finished and found it unhealthy, with nothing repaired: flagged for a person, who decides what
       * is done (10 Dec 2026: "flag them… and ask for users input on whats needed"), never fixed unattended.
       */
      checksFailing: z.boolean(),
      notAnswering,
    })),
  }),
});

export const getConnection = defineContract({
  service: 'connect-registry', name: 'getConnection', method: 'GET', path: '/v1/connections/:connectionId', callers: [...CALLERS, 'canvas-layout', 'fde-orchestrator'],
  context: 'organisation', idempotency: 'none',
  params: connectionId,
  response: connectionView.extend({ notAnswering: notAnswering.optional() }),
});

export const renameConnection = defineContract({
  service: 'connect-registry', name: 'renameConnection', method: 'PATCH', path: '/v1/connections/:connectionId', callers: CALLERS,
  // Setting a name to the value it already has changes nothing.
  context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ name: z.string().trim().min(1).max(200), version: z.int().min(1) }),
  response: connectionView,
  maxBodyBytes: 4_096,
});

export const setConnectionParameters = defineContract({
  service: 'connect-registry', name: 'setConnectionParameters', method: 'PUT', path: '/v1/connections/:connectionId/parameters',
  callers: CALLERS,
  // The whole set replaces the last, at the version read; the same set again changes nothing.
  context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ parameters: connectionParameters, version: z.int().min(1) }),
  response: connectionView,
  maxBodyBytes: 16_384,
});

export const CONNECTION_MOVES = ['probe', 'confirm', 'activate', 'halt', 'resume', 'revoke'] as const;

/**
 * The connection's policy authority (spec 14.7, 44.4), set by a super admin
 * (connection.policy_authority): owner_set (the owner sets approval policy), delegated (one
 * named admin does), or locked (only a super admin). The database already holds approval
 * policies to it. Revoking a delegation does not revert policies already written.
 */
export const setConnectionPolicyAuthority = defineContract({
  service: 'connect-registry', name: 'setConnectionPolicyAuthority', method: 'PUT', path: '/v1/connections/:connectionId/policy-authority',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({
    mode: z.enum(['owner_set', 'delegated', 'locked']),
    /** delegated only: the admin who holds the connection's policy authority. */
    delegateMembershipId: z.uuid().optional(),
    version: z.int().min(1),
  }),
  response: connectionView,
});

/**
 * D375: whether the object types drafted from this system need a second person to confirm and
 * approve them (spec 25.4 as amended: by default their author may). A super admin's decision.
 */
export const setConnectionDraftReview = defineContract({
  service: 'connect-registry', name: 'setConnectionDraftReview', method: 'PUT', path: '/v1/connections/:connectionId/draft-review',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ secondReviewer: z.boolean(), version: z.int().min(1) }),
  response: connectionView,
});

/**
 * D381: whether Silo's AI may read the text of this system's records to answer from what they say (an amount in a receipt
 * email). On unless a super admin switches it off; each use is a recorded model call.
 */
export const setConnectionAiText = defineContract({
  service: 'connect-registry', name: 'setConnectionAiText', method: 'PUT', path: '/v1/connections/:connectionId/ai-text',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ aiReadsText: z.boolean(), version: z.int().min(1) }),
  response: connectionView,
});

/**
 * D376: who signs in to the system: one account for everyone (shared), or each person their own
 * (per_person: email and other personal data, read with the asking person's own sign-in, never
 * another's). A super admin's decision; changing it revokes every sign-in it has.
 */
export const setConnectionSignIn = defineContract({
  service: 'connect-registry', name: 'setConnectionSignIn', method: 'PUT', path: '/v1/connections/:connectionId/sign-in',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ mode: z.enum(['shared', 'per_person']), version: z.int().min(1) }),
  response: connectionView,
});

/**
 * D430: how this connection signs in, of the ways its system offers (its manifest's authOptions), chosen by the person
 * connecting it; never chosen for them. Whoever may give the connection its secrets chooses (its maker while it is a
 * draft, else its owner or connection.credential.rotate). Choosing another way revokes every credential it has, which
 * belonged to the other way.
 */
export const setConnectionAuthOption = defineContract({
  service: 'connect-registry', name: 'setConnectionAuthOption', method: 'PUT', path: '/v1/connections/:connectionId/auth-option',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ authOption: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), version: z.int().min(1) }),
  response: connectionView,
});

/**
 * D434: the scopes this connection connects without, which its system withholds from its app or account until it allows
 * them (it said so, setting up or signing in): never asked for when it signs in or is set up, and the records that need
 * them are left out by its test and named. The whole list, so an empty one asks for them all again. Whoever may give the
 * connection its secrets decides (as D430); each scope left out is one its connector asks for.
 */
export const setConnectionScopesLeftOut = defineContract({
  service: 'connect-registry', name: 'setConnectionScopesLeftOut', method: 'PUT', path: '/v1/connections/:connectionId/scopes-left-out',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ scopes: z.array(z.string().trim().min(1).max(200)).max(20), version: z.int().min(1) }),
  response: connectionView,
});

/**
 * D440: whether this connection is allowed to write, so asks for its connector's write scopes as well as its read ones
 * when it next signs in or is given a secret. Whoever may give the connection its secrets decides (as D430). Allowing it
 * enables no write: writes are enabled only after the write test passes. Stopping it disables writes.
 */
export const setConnectionWriteAccess = defineContract({
  service: 'connect-registry', name: 'setConnectionWriteAccess', method: 'PUT', path: '/v1/connections/:connectionId/write-access',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({ allowed: z.boolean(), version: z.int().min(1) }),
  response: connectionView,
});

export const changeConnectionStatus = defineContract({
  service: 'connect-registry', name: 'changeConnectionStatus', method: 'POST', path: '/v1/connections/:connectionId/status',
  // workspace: a person removing a system they made their own revokes it, as its owner (their own model).
  // conformance (ENG-751): a person's tests asked to connect it, passed: confirmed and activated as that person.
  callers: [...CALLERS, 'workspace', 'conformance'],
  // A move names the status it starts from (by version), so a repeat is refused, not reapplied.
  context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({
    move: z.enum(CONNECTION_MOVES),
    version: z.int().min(1),
    /** halt only: why, in words a reviewer reads. No record values. */
    reason: z.string().trim().min(1).max(500).optional(),
  }),
  response: connectionView,
  maxBodyBytes: 4_096,
});

export const setConnectionSecrets = defineContract({
  service: 'connect-registry', name: 'setConnectionSecrets', method: 'POST', path: '/v1/connections/:connectionId/secrets',
  callers: CALLERS,
  // Replacing a value with itself leaves the connection as it was.
  context: 'organisation', idempotency: 'none',
  params: connectionId,
  body: z.strictObject({
    /** Auth fields the manifest declares, by name. Parameters are set on the connection. */
    values: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.string().min(1).max(16_384)),
  }),
  response: z.object({
    fields: z.array(z.object({ name: z.string(), kind: z.enum(['secret', 'public']), lastFour: z.string().nullable() })),
  }),
  maxBodyBytes: 128 * 1024,
});

/** The cell's live connections, for its Fleet agent to report to the directory (spec 6.3; D203). A count only. */
export const cellConnectionCount = defineContract({
  service: 'connect-registry', name: 'cellConnectionCount', method: 'GET', path: '/v1/cell/connection-count', callers: ['fleet-control'],
  context: 'none', idempotency: 'none',
  response: z.object({ connections: z.int().min(0) }),
});
