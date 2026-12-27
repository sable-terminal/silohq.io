// connect-registry: connectors and their immutable manifest versions (spec 14.3, 14.8, 16).
// A tenant creates private connectors only; global catalogue rows arrive by Fleet release
// or the Silo promotion review (catalogue reference rule, design doc).

import { browserStep } from '../connect/browserSteps.contract.ts';
import { z } from 'zod';
import { connectorSchema } from '../../schemas/connect/connector.schema.ts';
import { AUTH_STRATEGIES, FIELD_TYPES } from '../connect/manifest.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

// discovery: an approved finding promoted to a private connector and a draft connection (spec 19.4).
const CALLERS = ['gateway', 'connector-builder', 'visual-builder', 'conformance', 'connector-maintenance', 'discovery'] as const;

export const connectorView = connectorSchema.pick({
  id: true, organisationId: true, kind: true, slug: true, name: true, provider: true, description: true, trustTier: true,
  sourceRoute: true, status: true, createdAt: true, version: true,
}).extend({ currentManifestId: z.uuid().nullable() });
export type ConnectorView = z.infer<typeof connectorView>;

export const manifestVersionView = z.object({
  id: z.uuid(),
  connectorId: z.uuid(),
  version: z.string(),
  schemaVersion: z.string(),
  /** SHA-256 of the canonical document, hex. */
  documentHash: z.string().regex(/^[0-9a-f]{64}$/),
  sourceRoute: z.enum(['catalogue', 'ai', 'visual', 'silo', 'database']),
  parentVersionId: z.uuid().nullable(),
  firstUsedAt: z.string().nullable(),
  createdAt: z.string(),
  supersededAt: z.string().nullable(),
});
export type ManifestVersionView = z.infer<typeof manifestVersionView>;

export const createConnector = defineContract({
  service: 'connect-registry', name: 'createConnector', method: 'POST', path: '/v1/connectors', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    name: z.string().trim().min(1).max(200),
    provider: z.string().trim().min(1).max(200),
    description: z.string().max(2_000).optional(),
    /** database (ENG-768): made from a database's own tables by connectDatabase; only SQL versions are accepted. */
    sourceRoute: z.enum(['ai', 'visual', 'database']),
  }),
  response: connectorView,
  status: 201,
  maxBodyBytes: 8_192,
});

export const listConnectors = defineContract({
  service: 'connect-registry', name: 'listConnectors', method: 'GET', path: '/v1/connectors', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
  response: z.object({ connectors: z.array(connectorView) }),
});

export const getConnector = defineContract({
  service: 'connect-registry', name: 'getConnector', method: 'GET', path: '/v1/connectors/:connectorId', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid() }),
  response: connectorView,
});

export const createManifestVersion = defineContract({
  service: 'connect-registry', name: 'createManifestVersion', method: 'POST', path: '/v1/connectors/:connectorId/versions',
  callers: CALLERS, context: 'organisation', idempotency: 'keyed',
  params: z.strictObject({ connectorId: z.uuid() }),
  body: z.strictObject({
    /** The manifest. Validated by the schema, the protocol engine and the expression evaluator. */
    document: z.record(z.string(), z.json()),
    parentVersionId: z.uuid().optional(),
  }),
  response: manifestVersionView,
  status: 201,
  maxBodyBytes: 2 * 1024 * 1024,
});

export const listManifestVersions = defineContract({
  service: 'connect-registry', name: 'listManifestVersions', method: 'GET', path: '/v1/connectors/:connectorId/versions',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid() }),
  response: z.object({ versions: z.array(manifestVersionView) }),
});

export const getManifestVersion = defineContract({
  service: 'connect-registry', name: 'getManifestVersion', method: 'GET', path: '/v1/connectors/:connectorId/versions/:versionId',
  callers: [...CALLERS, 'canvas-layout', 'fde-orchestrator'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid(), versionId: z.uuid() }),
  response: manifestVersionView.extend({ document: z.record(z.string(), z.json()) }),
});

/**
 * A version's document, for the visual builder to open (spec 16.4: a half-built connector
 * stays a draft the visual builder can open; D262): only the organisation's own private
 * connectors. A certified connector's manifest stays with the services.
 */
export const getOwnManifestDocument = defineContract({
  service: 'connect-registry', name: 'getOwnManifestDocument', method: 'GET', path: '/v1/connectors/:connectorId/versions/:versionId/document',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid(), versionId: z.uuid() }),
  response: manifestVersionView.extend({ document: z.record(z.string(), z.json()) }),
});

const setupAuth = z.object({
  strategy: z.enum(AUTH_STRATEGIES),
  fields: z.array(z.object({ name: z.string(), kind: z.enum(['secret', 'public']), label: z.string(), role: z.string() })),
});
const setupSignIn = z.object({ tokenOrigin: z.string(), scopes: z.array(z.string()) }).nullable();
/** D433: what Silo can make at the provider for the person with its own tool: what the tool needs from them, and what is asked last. */
const setupProvision = z.object({
  tool: z.string(),
  signIn: z.array(z.object({ name: z.string(), label: z.string(), hint: z.string().nullable() })),
  ask: z.array(z.object({ into: z.enum(['field', 'client_id', 'client_secret']), field: z.string().nullable(), where: z.string() })),
}).nullable();
const setupGuide = z.object({
  steps: z.array(z.object({ title: z.string(), detail: z.string(), url: z.string().nullable() })),
  source: z.string().nullable(),
}).nullable();

/**
 * What a person fills in to connect with a connector version (spec 14.9; W7): the parameters it
 * declares and the auth fields its strategy takes, by name, kind and label, never a value; the
 * objects it reads, by name; and whether it runs through the Silo Agent, which then needs a pool.
 * The manifest itself (its endpoints, mappings and expressions) stays with the services.
 */
export const connectorSetupView = z.object({
  connectorId: z.uuid(),
  manifestId: z.uuid(),
  version: z.string(),
  protocol: z.string(),
  viaAgent: z.boolean(),
  /** ENG-768: how the connector was made; database: from a database's own tables, read again while it is set up. */
  sourceRoute: z.enum(['catalogue', 'ai', 'visual', 'silo', 'database']),
  params: z.array(z.object({ name: z.string(), label: z.string(), required: z.boolean(), pattern: z.string().nullable() })),
  auth: setupAuth,
  /**
   * Walkthrough, 6 Dec 2026: with each one's fields (name and type) and the writes it declares, by kind alone, so the
   * write test offers only what applies and a person picks a field rather than writing JSON.
   */
  objects: z.array(z.object({
    name: z.string(), label: z.string().nullable(), identifier: z.array(z.string()),
    fields: z.array(z.object({ name: z.string(), type: z.enum(FIELD_TYPES) })),
    writes: z.array(z.enum(['create', 'update', 'delete'])),
    /** D439: its bulk interface, many records to a request or import jobs; null where it declares none. */
    bulk: z.enum(['batch', 'job']).nullable(),
  })),
  /** D367: an OAuth sign-in's server (its token endpoint's origin) and scopes, for registering an application for it. */
  signIn: setupSignIn,
  /**
   * The scopes allowed at the provider for this way, which its guide's {silo.scopes} stands for: its own, or where it asks
   * none (a token whose permissions are chosen in the provider's settings), those the other ways ask for.
   */
  scopes: z.array(z.string()),
  /**
   * D440: the scopes allowed at the provider only for writing, asked for once a connection is allowed to write (its
   * own, or the other ways' where it asks none); empty where writing needs none of its own.
   */
  writeScopes: z.array(z.string()),
  /** D367: what the person does outside Silo before connecting, from the documentation; its {silo.*} values filled in where shown. */
  guide: setupGuide,
  /**
   * D430: where the system offers several ways of signing in, each with what it takes, its fields, its sign-in and its
   * steps, for the person to choose one (auth, signIn and guide above are the first's); null where it offers one.
   */
  authOptions: z.array(z.object({
    name: z.string(), label: z.string(), about: z.string(), auth: setupAuth, signIn: setupSignIn, scopes: z.array(z.string()), writeScopes: z.array(z.string()),
    guide: setupGuide, setUp: setupProvision,
    cannotSetUp: z.string().nullable(),
  })).nullable(),
  /** D433: what Silo can make at the provider for the person (the first way's); null where it cannot. */
  setUp: setupProvision,
  /** Why Silo cannot make it (the first way's), where it can for another way or read the tool's pages and found no steps; else null. */
  cannotSetUp: z.string().nullable(),
  /**
   * D327: a browser connector's steps, as its connection's page shows them: the sign-in's, and each object's (its read,
   * its record's page, its writes). They hold no login: a step names the login's username or password, never its value.
   */
  browser: z.object({
    signIn: z.array(browserStep),
    objects: z.array(z.object({
      name: z.string(), steps: z.array(browserStep), record: z.array(browserStep).nullable(),
      writes: z.array(z.object({ operation: z.string(), steps: z.array(browserStep) })),
    })),
  }).nullable(),
});
export type ConnectorSetupView = z.infer<typeof connectorSetupView>;

export const getConnectorSetup = defineContract({
  service: 'connect-registry', name: 'getConnectorSetup', method: 'GET', path: '/v1/connectors/:connectorId/setup', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectorId: z.uuid() }),
  /** Default: the connector's current version. */
  query: z.strictObject({ manifestId: z.uuid().optional() }),
  response: connectorSetupView,
});
