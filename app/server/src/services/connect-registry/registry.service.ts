// connect-registry (catalogue): connectors, immutable manifest versions and connections.
//
// A manifest version is saved only when it passes, in order: the manifest schema, the
// expression evaluator (every expression compiled for its block, spec 14.2) and the
// protocol engine's own checks (strategies it runs, its grammar). Anything failing is
// refused with the paths at fault, never repaired. A saved version is canonicalised and
// hashed, becomes the connector's current version, and never changes once used.
//
// Decisions are the policy service's (spec 14.9): connector.build and connector.edit for
// connectors; connection.create at the owning scope; connection.manage for the owner or
// at the owning scope; connector.verify (authorising) to confirm and activate;
// connection.credential.rotate for new secrets after creation.
//
// Connection parameters are public data on the connection row, checked against the
// manifest (services/connect-registry/parameters.service.ts); probing needs every required
// one. Confirming needs a conformance run on the connection's version that passed the
// required classes (spec 17.1, 17.2).

import { shareConnector } from '../../contracts/catalogue/catalogue.contract.ts';
import { startDeriveAndApply } from '../../contracts/ontology/proposal.contract.ts';
import { planGates, requireBuilder, requireConnectionRoom, requireListed, upgradeForConnections } from '../billing/planGates.service.ts';
import { createOutboundWebhookSecret } from '../../contracts/credential/outboundWebhookSecret.contract.ts';
import type { OutboundWebhookView } from '../../contracts/connect-registry/outboundWebhook.contract.ts';
import type { WebhookEndpoint } from '../../models/connect/webhookEndpoint.model.ts';
import { webhookEndpointRepo } from '../../repos/connect/index.repo.ts';
import { z } from 'zod';
import type { ConnectionView, CONNECTION_MOVES } from '../../contracts/connect-registry/connection.contract.ts';
import type { ConnectorSetupView, ConnectorView, ManifestVersionView } from '../../contracts/connect-registry/connector.contract.ts';
import { gateOf } from '../../contracts/conformance/conformance.contract.ts';
import { chosenAuthOption, manifestForConnection, manifestSchema, OAUTH_STRATEGIES, scopesToMake, withGuideScopes, writeScopesToMake, type Manifest } from '../../contracts/connect/manifest.contract.ts';
import { parametersOf, type ConnectionParameters } from '../../contracts/connect/parameters.contract.ts';
import { revokeConnectionCredentials, storeConnectionCredentials } from '../../contracts/credential/connectionCredential.contract.ts';
import { authorise, listPermittedScopes } from '../../contracts/policy/decision.contract.ts';
import { ensureOrganisationScope } from '../../contracts/policy/admin.contract.ts';
import { KEEP_SOURCE_JOB } from '../../contracts/warehouse/warehouse.contract.ts';
import { enqueueJob } from '../jobs/jobs.service.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { Connection } from '../../models/connect/connection.model.ts';
import type { Connector } from '../../models/connect/connector.model.ts';
import type { ConnectorManifest } from '../../models/connect/connectorManifest.model.ts';
import { conformanceRunRepo, connectionCredentialRepo, connectionOutageRepo, connectionRepo, connectorManifestRepo, connectorRepo, probeRunRepo } from '../../repos/connect/index.repo.ts';
import { membershipRepo, organisationRepo, roleAssignmentRepo, scopeMembershipRepo, servicePrincipalRepo } from '../../repos/iam/index.repo.ts';
import { warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { canonicalJsonBytes } from '../../utils/canonicalJson.util.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { AppError, ContractViolation, fromDatabaseError, isAppError, type Issue } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { protocolIssues } from '../connect-runtime/protocols/checks.protocol.ts';
import { checkManifestExpressions } from '../expression-evaluator/evaluator.service.ts';
import { recordConnectEvent } from './connectEvents.service.ts';
import { INLINE_CLIENT_MESSAGE, inlineClientCredentials } from './inlineClients.service.ts';
import { checkParameters, missingParameters, parameterIssues, usedParameters } from './parameters.service.ts';
import { CATALOGUE_OBJECTS } from '../../contracts/schema-inference/inference.contract.ts';

export interface RegistryDeps {
  databases: Databases;
  services: ServiceClient;
  logger: Logger;
}

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

const actor = (ctx: Context) => {
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined) {
    throw new AppError('forbidden', 'connectors and connections are managed by a member', { code: 'connect.member_required' });
  }
  return { organisationId: ctx.request.organisationId!, membershipId };
};

/**
 * Who builds: a member, or an AI FDE's Integration principal drafting and probing a connector
 * (51.4), under the permissions policy gives it (its role's tools within its engaging
 * administrator's, now). What the principal creates is recorded as the principal's; the
 * connections it creates are owned by its owner, the engaging administrator, who gives their
 * credentials and answers for them.
 */
export interface Builder { organisationId: string; membershipId: string | undefined; servicePrincipalId: string | undefined; owner: string }

export async function builderOf(deps: RegistryDeps, ctx: Context): Promise<Builder> {
  const organisationId = ctx.request.organisationId!;
  if (ctx.request.membershipId !== undefined) {
    return { organisationId, membershipId: ctx.request.membershipId, servicePrincipalId: undefined, owner: ctx.request.membershipId };
  }
  const servicePrincipalId = ctx.request.servicePrincipalId;
  const principal = servicePrincipalId === undefined ? undefined
    : await inTransaction(deps.databases.pool('control'), ctx.request, (db) => servicePrincipalRepo.findById(db, servicePrincipalId), { readOnly: true });
  if (principal === undefined || principal.kind !== 'fde') {
    throw new AppError('forbidden', 'connectors and connections are managed by a member', { code: 'connect.member_required' });
  }
  return { organisationId, membershipId: undefined, servicePrincipalId, owner: principal.ownerMembershipId };
}

async function allowed(deps: RegistryDeps, ctx: Context, permission: string, scopeId?: string, connectionId?: string): Promise<boolean> {
  const decision = await deps.services.call(authorise, {
    body: {
      permission, ...(scopeId === undefined ? {} : { scopeId }),
      ...(connectionId === undefined ? {} : { resource: { type: 'connection' as const, id: connectionId } }),
    },
  }, { request: ctx.request, correlationId: ctx.correlationId });
  return decision.decision === 'allow';
}

export async function demand(deps: RegistryDeps, ctx: Context, permission: string, scopeId?: string, connectionId?: string): Promise<void> {
  if (!await allowed(deps, ctx, permission, scopeId, connectionId)) {
    throw new AppError('forbidden', `you do not hold ${permission} here`, { code: 'connect.not_permitted', details: { permission } });
  }
}

// ----------------------------------------------------------------------------- views

const connectorView = (c: Connector, current: ConnectorManifest | undefined): ConnectorView => ({
  id: c.id, organisationId: c.organisationId, kind: c.kind, slug: c.slug, name: c.name, provider: c.provider,
  description: c.description, trustTier: c.trustTier, sourceRoute: c.sourceRoute, status: c.status, createdAt: c.createdAt,
  version: c.version, currentManifestId: current?.id ?? null,
});

export const manifestView = (m: ConnectorManifest): ManifestVersionView => ({
  id: m.id, connectorId: m.connectorId, version: m.version, schemaVersion: m.schemaVersion, documentHash: m.documentHash.toString('hex'),
  sourceRoute: m.sourceRoute, parentVersionId: m.parentVersionId, firstUsedAt: m.firstUsedAt, createdAt: m.createdAt,
  supersededAt: m.supersededAt,
});

export const connectionView = (c: Connection): ConnectionView => ({
  id: c.id, connectorId: c.connectorId, manifestId: c.manifestId, name: c.name, provider: c.provider, trustTier: c.trustTier,
  owningScopeId: c.owningScopeId, owningMembershipId: c.owningMembershipId, policyAuthority: c.policyAuthority,
  draftsNeedSecondReviewer: c.draftsNeedSecondReviewer, draftsReviewSetBy: c.draftsReviewSetBy, draftsReviewSetAt: c.draftsReviewSetAt,
  aiReadsText: c.aiReadsText, aiReadsTextSetBy: c.aiReadsTextSetBy, aiReadsTextSetAt: c.aiReadsTextSetAt,
  signIn: c.signIn, signInSetBy: c.signInSetBy, signInSetAt: c.signInSetAt, authOption: c.authOption, authOptionSetBy: c.authOptionSetBy,
  authOptionSetAt: c.authOptionSetAt,
  scopesLeftOut: c.scopesLeftOut, scopesLeftOutSetBy: c.scopesLeftOutSetBy, scopesLeftOutSetAt: c.scopesLeftOutSetAt,
  writeAccess: c.writeAccess, writeAccessSetBy: c.writeAccessSetBy, writeAccessSetAt: c.writeAccessSetAt, status: c.status,
  writesEnabled: c.writesEnabled, agentPoolId: c.agentPoolId, credentialCustody: c.credentialCustody, createdAt: c.createdAt, lastHealthyAt: c.lastHealthyAt,
  haltedReason: c.haltedReason, haltedAt: c.haltedAt, revokedAt: c.revokedAt, version: c.version,
  parameters: parametersOf(c.parameters),
});

// ----------------------------------------------------------------------------- connectors

export async function createConnector(deps: RegistryDeps, ctx: Context, input: {
  slug: string; name: string; provider: string; description?: string | undefined; sourceRoute: 'ai' | 'visual' | 'database';
}): Promise<ConnectorView> {
  const { organisationId, membershipId, servicePrincipalId } = await builderOf(deps, ctx);
  await demand(deps, ctx, 'connector.build');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    // Both build routes are Enterprise capabilities (D76). ENG-768: a database's connector, made from what the database
    // declares, is on every plan; createManifestVersion holds it to a SQL manifest, so it opens no other door.
    if (input.sourceRoute !== 'database') requireBuilder(await planGates(db, organisationId), input.sourceRoute);
    let row: Connector;
    try {
      row = await connectorRepo.insert(db, {
        id: uuidv7(), organisationId, kind: 'private', slug: input.slug, name: input.name, provider: input.provider,
        description: input.description ?? null, trustTier: 'private', sourceRoute: input.sourceRoute, status: 'draft',
        authorOrganisationId: organisationId, createdByMembershipId: membershipId ?? null, createdByServicePrincipalId: servicePrincipalId ?? null,
      });
    } catch (error) {
      const mapped = fromDatabaseError(error);
      if (mapped.category === 'conflict') throw new AppError('conflict', 'a connector with that slug exists', { code: 'connector.slug_taken' });
      throw mapped;
    }
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connector_created', membershipId, servicePrincipalId, resourceType: 'connector',
      resourceId: row.id, detail: { source_route: input.sourceRoute },
    });
    return connectorView(row, undefined);
  });
}

export async function getConnector(deps: RegistryDeps, ctx: Context, connectorId: string): Promise<ConnectorView> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await connectorRepo.findById(db, connectorId);
    if (!row) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
    return connectorView(row, await connectorManifestRepo.current(db, connectorId));
  }, { readOnly: true });
}

export async function listConnectors(deps: RegistryDeps, ctx: Context, limit: number): Promise<ConnectorView[]> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const rows = await connectorRepo.listVisible(db, limit);
    return Promise.all(rows.map(async (row) => connectorView(row, await connectorManifestRepo.current(db, row.id))));
  }, { readOnly: true });
}

// ----------------------------------------------------------------------------- manifests

const zodIssues = (error: z.ZodError): Issue[] => error.issues.slice(0, 50).map((issue) => ({
  path: ['document', ...issue.path.map(String)].join('.'), code: issue.code, message: issue.message,
}));

/** The schema, the expressions and the protocol's own checks; the parsed manifest, or a refusal naming every path at fault. */
export function validateManifest(document: unknown): { manifest: Manifest; expressionIssues: Issue[] } {
  const parsed = manifestSchema.safeParse(document);
  if (!parsed.success) throw new ContractViolation('the manifest does not match the manifest schema', 'manifest.invalid', zodIssues(parsed.error));
  const expressionIssues = checkManifestExpressions(parsed.data).map((i) => ({
    path: `document.${i.path}`, code: i.code, message: `the ${i.block} expression is refused: ${i.reason}`,
  }));
  const patterns = parameterIssues(parsed.data);
  if (patterns.length > 0) throw new ContractViolation('a parameter pattern is refused', 'manifest.pattern_unsafe', patterns);
  // A client ID or secret is the organisation's, kept under OAuth apps or a connection's sign-in fields, never here.
  const inline = inlineClientCredentials(parsed.data, 'save');
  if (inline.length > 0) {
    throw new ContractViolation(INLINE_CLIENT_MESSAGE, 'manifest.client_inline',
      inline.map((path) => ({ path: `document.${path}`, code: 'manifest.client_inline', message: INLINE_CLIENT_MESSAGE })));
  }
  return { manifest: parsed.data, expressionIssues };
}

export async function createManifestVersion(deps: RegistryDeps, ctx: Context, connectorId: string, input: {
  document: Record<string, unknown>; parentVersionId?: string | undefined;
}): Promise<ManifestVersionView> {
  const { organisationId, membershipId, servicePrincipalId } = await builderOf(deps, ctx);
  const control = deps.databases.pool('control');
  const connector = await inTransaction(control, ctx.request, (db) => connectorRepo.findById(db, connectorId), { readOnly: true });
  if (!connector) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
  if (connector.organisationId === null) {
    throw new AppError('forbidden', 'catalogue connectors change by catalogue release; fork a private copy to repair one', {
      code: 'connector.catalogue_immutable',
    });
  }
  const current = await inTransaction(control, ctx.request, (db) => connectorManifestRepo.current(db, connectorId), { readOnly: true });
  // Spec 16.6: connector.edit is held by the connector's author and by admins, so the author
  // versions their own connector (the build routes save a version per draft) under connector.build.
  const author = membershipId !== undefined ? connector.createdByMembershipId === membershipId : connector.createdByServicePrincipalId === servicePrincipalId;
  // An Integration principal versions only the connectors it drafted.
  if (servicePrincipalId !== undefined && !author) {
    throw new AppError('forbidden', 'an AI FDE principal versions only the connectors it drafted', { code: 'connect.not_permitted', details: { permission: 'connector.edit' } });
  }
  await demand(deps, ctx, current === undefined || author ? 'connector.build' : 'connector.edit');

  const validated = validateManifest(input.document);
  const { expressionIssues } = validated;
  // ENG-768: a database's connector reads its tables through the Silo Agent or a warehouse's statement API, and nothing else.
  if (connector.sourceRoute === 'database' && (validated.manifest.protocol.kind !== 'sql'
    || validated.manifest.objects.some((o) => o.source.kind !== 'sql'))) {
    throw new AppError('validation', 'a database\'s connector reads its tables, over SQL, and nothing else', { code: 'connector.database_sql_only' });
  }
  // The scopes each guide spells out put back as {silo.scopes}, for every connector however it was written; those the
  // version before asked for included, so a scope a correction replaced is not left in the text.
  const manifest = withGuideScopes(validated.manifest, current === undefined ? [] : scopesAskedIn(current.document));
  if (expressionIssues.length > 0) {
    // Spec 14.10: a rejected expression is an audit event, recorded though nothing is saved.
    await inTransaction(control, ctx.request, (db) => recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'manifest_expression_rejected', membershipId, servicePrincipalId, resourceType: 'connector',
      resourceId: connectorId, detail: { expressions: expressionIssues.length, first_path: expressionIssues[0]!.path.slice(0, 200) },
    }));
    throw new ContractViolation('an expression in the manifest is refused', 'manifest.expression_invalid', expressionIssues);
  }
  const protocol = protocolIssues(manifest).map((i) => ({ ...i, path: `document.${i.path}` }));
  if (protocol.length > 0) throw new ContractViolation('the protocol engine refuses the manifest', 'manifest.protocol_invalid', protocol);

  const document = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  const documentHash = sha256(canonicalJsonBytes(document));
  return inTransaction(control, ctx.request, async (db) => {
    if (await connectorManifestRepo.findByConnectorIdAndVersion(db, { connectorId, version: manifest.identity.version })) {
      throw new AppError('conflict', 'that version exists; versions never change', { code: 'manifest.version_exists' });
    }
    await connectorManifestRepo.supersedeCurrent(db, connectorId);
    const row = await connectorManifestRepo.insert(db, {
      id: uuidv7(), organisationId, connectorId, version: manifest.identity.version, document: document as never, documentHash,
      schemaVersion: manifest.schemaVersion, sourceRoute: connector.sourceRoute, parentVersionId: input.parentVersionId ?? current?.id ?? null,
      createdByMembershipId: membershipId ?? null, createdByServicePrincipalId: servicePrincipalId ?? null,
    });
    if (connector.status === 'draft') await connectorRepo.update(db, connectorId, { status: 'active' });
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connector_manifest_versioned', membershipId, servicePrincipalId, resourceType: 'manifest',
      resourceId: row.id, detail: { connector_id: connectorId, version: row.version, protocol: manifest.protocol.kind },
    });
    return manifestView(row);
  });
}

/** Every scope a stored manifest's ways ask for; none where it no longer reads as a manifest. */
function scopesAskedIn(document: unknown): string[] {
  const parsed = manifestSchema.safeParse(document);
  if (!parsed.success) return [];
  return [...new Set([parsed.data.auth, ...(parsed.data.authOptions ?? []).map((o) => o.auth)].flatMap((a) => a.scopes))];
}

export async function listManifestVersions(deps: RegistryDeps, ctx: Context, connectorId: string): Promise<ManifestVersionView[]> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    if (!await connectorRepo.findById(db, connectorId)) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
    return (await connectorManifestRepo.listForConnector(db, connectorId, 200)).map(manifestView);
  }, { readOnly: true });
}

export async function getManifestVersion(deps: RegistryDeps, ctx: Context, connectorId: string, versionId: string)
  : Promise<ManifestVersionView & { document: Record<string, never> }> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await connectorManifestRepo.findById(db, versionId);
    if (!row || row.connectorId !== connectorId) throw new AppError('not_found', 'no such manifest version', { code: 'manifest.not_found' });
    return { ...manifestView(row), document: row.document as Record<string, never> };
  }, { readOnly: true });
}

/** A version's document, only of the organisation's own private connector (D262). */
export async function getOwnManifestDocument(deps: RegistryDeps, ctx: Context, connectorId: string, versionId: string)
  : Promise<ManifestVersionView & { document: Record<string, never> }> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const connector = await connectorRepo.findById(db, connectorId);
    if (!connector) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
    if (connector.kind !== 'private' || connector.organisationId !== ctx.request.organisationId) {
      throw new AppError('forbidden', 'only your organisation\'s own connectors are opened in the builder', { code: 'connector.not_own' });
    }
    const row = await connectorManifestRepo.findById(db, versionId);
    if (!row || row.connectorId !== connectorId) throw new AppError('not_found', 'no such manifest version', { code: 'manifest.not_found' });
    return { ...manifestView(row), document: row.document as Record<string, never> };
  }, { readOnly: true });
}

/** The version's setup form (W7): declared parameters, auth fields and objects (and D327, a browser connector's steps); never a value, never the manifest. */
export async function getConnectorSetup(deps: RegistryDeps, ctx: Context, connectorId: string, manifestId: string | undefined): Promise<ConnectorSetupView> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const connector = await connectorRepo.findById(db, connectorId);
    if (!connector) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
    const row = manifestId === undefined ? await connectorManifestRepo.current(db, connectorId) : await connectorManifestRepo.findById(db, manifestId);
    if (!row || row.connectorId !== connectorId) throw new AppError('not_found', 'the connector has no such version', { code: 'connector.no_version' });
    const m = manifestSchema.parse(row.document);
    // A version saved before guides were held to {silo.scopes} (or a catalogue one) shown as if it had been.
    const shown = withGuideScopes(m);
    return {
      connectorId, manifestId: row.id, version: row.version, protocol: m.protocol.kind, viaAgent: m.transport.viaAgent, sourceRoute: connector.sourceRoute,
      // A setting nothing in the connector reads is never asked for.
      params: m.params.filter((p) => usedParameters(m as never).has(p.name)).map((p) => ({ name: p.name, label: p.label, required: p.required, pattern: p.pattern ?? null })),
      objects: m.objects.map((o) => ({
        name: o.name, label: o.label ?? null, identifier: o.identifier, fields: o.fields.map((f) => ({ name: f.name, type: f.type })),
        writes: ([['create', o.writes?.create ?? o.writes?.upsert], ['update', o.writes?.update ?? o.writes?.updateFull ?? o.writes?.upsert], ['delete', o.writes?.delete]] as const)
          .filter(([, declared]) => declared !== undefined).map(([kind]) => kind),
        bulk: o.writes?.bulk === undefined ? null : o.writes.bulk.batch !== undefined ? 'batch' as const : 'job' as const,
      })),
      ...signInSetup(shown, shown.auth, shown.connectGuide),
      // D430: every way the system offers, each with what it takes, its fields, its sign-in and its steps; none chosen here.
      authOptions: shown.authOptions === undefined ? null
        : shown.authOptions.map((o) => ({ name: o.name, label: o.label, about: o.about, ...signInSetup(shown, o.auth, o.connectGuide) })),
      // D327: a browser connector's steps, for its connection's page.
      browser: m.protocol.kind !== 'browser' ? null : {
        signIn: m.protocol.signIn,
        objects: m.objects.flatMap((o) => (o.source.kind !== 'browser' ? [] : [{
          name: o.name, steps: o.source.steps, record: o.source.record ?? null,
          writes: [
            ...(['create', 'update', 'updateFull', 'delete', 'upsert'] as const).flatMap((op) => {
              const steps = o.writes?.[op]?.browser;
              return steps === undefined ? [] : [{ operation: op, steps }];
            }),
            ...(o.writes?.custom ?? []).flatMap((c) => (c.browser === undefined ? [] : [{ operation: c.label ?? c.name, steps: c.browser }])),
          ],
        }])),
      },
    };
  }, { readOnly: true });
}

/**
 * A way of signing in as the setup form shows it: its fields, its OAuth server and scopes, the scopes allowed at the
 * provider (its own, or those the other ways ask for where it asks none), and its steps outside Silo.
 */
function signInSetup(m: Manifest, auth: Manifest['auth'], guide: Manifest['connectGuide'])
  : Pick<ConnectorSetupView, 'auth' | 'signIn' | 'scopes' | 'writeScopes' | 'guide' | 'setUp' | 'cannotSetUp'> {
  const origin = tokenOrigin(auth);
  const p = auth.provision;
  return {
    setUp: p === undefined ? null : {
      tool: `${p.tool.package} ${p.tool.version}`,
      signIn: p.signIn.map((f) => ({ name: f.name, label: f.label, hint: f.hint ?? null })),
      ask: p.ask.map((a) => ({ into: a.into, field: a.field ?? null, where: a.where })),
    },
    auth: { strategy: auth.strategy, fields: auth.fields.map((f) => ({ name: f.name, kind: f.kind, label: f.label, role: f.role })) },
    signIn: origin === undefined ? null : { tokenOrigin: origin, scopes: auth.scopes },
    scopes: scopesToMake(m, auth),
    writeScopes: writeScopesToMake(m, auth),
    cannotSetUp: auth.cannotSetUp ?? null,
    guide: guide === undefined ? null : { steps: guide.steps.map((s) => ({ title: s.title, detail: s.detail, url: s.url ?? null })), source: guide.source ?? null },
  };
}

/** D367: the origin of an OAuth sign-in's token endpoint, the server an application is registered with. */
function tokenOrigin(auth: Manifest['auth']): string | undefined {
  if (!(OAUTH_STRATEGIES as readonly string[]).includes(auth.strategy) || auth.endpoints?.token === undefined) return undefined;
  try {
    return new URL(auth.endpoints.token).origin;
  } catch {
    return undefined;
  }
}

// ----------------------------------------------------------------------------- connections

export async function loadConnection(deps: RegistryDeps, ctx: Context, connectionId: string): Promise<Connection> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => connectionRepo.findById(db, connectionId), { readOnly: true });
  if (!row) throw new AppError('not_found', 'no such connection', { code: 'connection.not_found' });
  return row;
}

/** The owner manages their connection; anyone else needs the permission at its owning scope (spec 14.9). */
async function requireOwnerOr(deps: RegistryDeps, ctx: Context, connection: Connection, permission: string): Promise<void> {
  if (connection.owningMembershipId === ctx.request.membershipId) return;
  await demand(deps, ctx, permission, connection.owningScopeId, connection.id);
}

/** See getPlanRoom (D405): the gates createConnection and the builders apply, for whoever may connect a system. */
export async function planRoom(deps: RegistryDeps, ctx: Context) {
  const { organisationId } = await builderOf(deps, ctx);
  await demand(deps, ctx, 'connection.create');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const gates = await planGates(db, organisationId);
    const used = await connectionRepo.countTowardLimit(db);
    const limit = gates.connectionsLimit;
    return {
      gated: gates.gated, plan: gates.plan, connections: { used, limit }, prebuiltOnly: gates.prebuiltOnly,
      builders: { ai: !gates.gated || gates.capabilities.has('ai_connector_builder'), visual: !gates.gated || gates.capabilities.has('nocode_connector_builder') },
      upgrade: limit !== null && used >= limit ? upgradeForConnections(gates.plan, limit) : null,
    };
  }, { readOnly: true });
}

export interface ConnectionTeam { scopeId: string; name: string; organisationWide: boolean; yours: boolean }

/**
 * ENG-762 (Tommy, 26 Dec 2026): the team a new connection belongs to, and the teams its maker may give it instead. By
 * default, the maker's own team (their primary team first) where they may add connections there; a super admin may give
 * it to any team, or keep it organisation-wide (the organisation-wide team, made the first time it is needed), which is
 * where theirs goes when they are in no team. Anyone else chooses only among their own teams. The organisation's rule on
 * who adds connections is the policy service's, so the teams offered already follow it.
 */
export async function connectionTeam(deps: RegistryDeps, ctx: Context)
  : Promise<{ default: ConnectionTeam | null; choices: ConnectionTeam[]; superAdmin: boolean; rule: 'everyone' | 'team_admins' | 'super_admins' }> {
  const { organisationId, membershipId } = await builderOf(deps, ctx);
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const control = deps.databases.pool('control');
  const [{ rule, superAdmin }, mine] = await inTransaction(control, ctx.request, async (db) => [
    await organisationRepo.connectionCreatorsFor(db, organisationId, membershipId),
    membershipId === undefined ? [] : await scopeMembershipRepo.mineInOrder(db, membershipId),
  ] as const, { readOnly: true });
  const permitted = (await deps.services.call(listPermittedScopes, { body: { permission: 'connection.create' } }, call)).scopes;
  const yours = new Set(mine.map((m) => m.scopeId));
  const team = (s: { id: string; name: string }, organisationWide = false): ConnectionTeam => ({ scopeId: s.id, name: s.name, organisationWide, yours: yours.has(s.id) });
  const permittedIds = new Set(permitted.map((s) => s.id));
  const ownTeams = mine.filter((m) => permittedIds.has(m.scopeId)).map((m) => team({ id: m.scopeId, name: m.name }));
  if (superAdmin) {
    const organisation = await deps.services.call(ensureOrganisationScope, {}, call);
    const others = permitted.filter((s) => s.id !== organisation.id && !yours.has(s.id)).map((s) => team(s));
    const choices = [team(organisation, true), ...ownTeams.filter((t) => t.scopeId !== organisation.id), ...others];
    return { default: ownTeams[0] ?? choices[0]!, choices, superAdmin, rule };
  }
  // Someone not in a team who may still add one somewhere (an organisation-wide admin, say): those places.
  const choices = ownTeams.length > 0 ? ownTeams : permitted.map((s) => team(s));
  return { default: choices[0] ?? null, choices, superAdmin, rule };
}

export async function createConnection(deps: RegistryDeps, ctx: Context, input: {
  connectorId: string; manifestId?: string | undefined; name: string; owningScopeId?: string | undefined; agentPoolId?: string | undefined;
  parameters?: ConnectionParameters | undefined; credentialCustody?: 'cell' | 'agent' | undefined;
}): Promise<ConnectionView> {
  const { organisationId, membershipId, servicePrincipalId, owner } = await builderOf(deps, ctx);
  // ENG-762: no team named: the maker's own, as the page offers it. One a person names is one the page would offer: a
  // super admin's any team, anyone else's one of their own (holding connection.create organisation-wide, as a Member does
  // since ENG-777, is not a team of theirs).
  const teams = await connectionTeam(deps, ctx);
  if (input.owningScopeId === undefined) {
    const chosen = teams.default;
    if (chosen === null) {
      throw new AppError('forbidden', 'you may not add connections here: ask an admin of your organisation', { code: 'connect.not_permitted', details: { permission: 'connection.create' } });
    }
    input = { ...input, owningScopeId: chosen.scopeId };
  } else if (membershipId !== undefined && servicePrincipalId === undefined && !teams.superAdmin && !teams.choices.some((t) => t.scopeId === input.owningScopeId)) {
    // A person, not a service principal (the AI FDE's, acting for its engaging administrator, holds what its engagement gives).
    throw new AppError('forbidden', 'you may add connections only to your own teams: ask a super admin to give it to another', { code: 'connect.not_permitted', details: { permission: 'connection.create' } });
  }
  const owningScopeId = input.owningScopeId!;
  await demand(deps, ctx, 'connection.create', owningScopeId);
  const made = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const connector = await connectorRepo.findById(db, input.connectorId);
    if (!connector) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
    if (connector.status === 'withdrawn' || connector.status === 'deprecated') {
      throw new AppError('conflict', `the connector is ${connector.status}; new connections are refused`, { code: 'connector.unavailable' });
    }
    // The plan's limit and listing (D76): counted under a lock, so the last place is taken once.
    const gates = await planGates(db, organisationId);
    if (gates.connectionsLimit !== null) {
      await connectionRepo.lockForLimit(db, organisationId);
      requireConnectionRoom(gates, await connectionRepo.countTowardLimit(db));
    }
    requireListed(gates, connector);
    const manifest = input.manifestId === undefined ? await connectorManifestRepo.current(db, connector.id)
      : await connectorManifestRepo.findById(db, input.manifestId);
    if (!manifest || manifest.connectorId !== connector.id) {
      throw new AppError('conflict', 'the connector has no such version', { code: 'connector.no_version' });
    }
    const document = manifestSchema.parse(manifest.document);
    if (document.transport.viaAgent && input.agentPoolId === undefined) {
      throw new AppError('validation', 'this connector runs through the Silo Agent: name an agent pool', { code: 'connection.agent_pool_required' });
    }
    // Only a login the agent uses can be kept on the agent's host (spec 10.7).
    const custody = document.transport.viaAgent ? input.credentialCustody ?? 'cell' : 'cell';
    if (!document.transport.viaAgent && input.credentialCustody === 'agent') {
      throw new AppError('validation', 'only a connection through the Silo Agent keeps its login on the agent\'s host', { code: 'connection.custody_not_agent' });
    }
    const parameters = checkParameters(document, input.parameters ?? {});
    let row: Connection;
    try {
      row = await connectionRepo.insert(db, {
        id: uuidv7(), organisationId, connectorId: connector.id, manifestId: manifest.id, name: input.name, provider: connector.provider,
        trustTier: connector.trustTier, owningScopeId, owningMembershipId: owner,
        agentPoolId: document.transport.viaAgent ? input.agentPoolId! : null, credentialCustody: custody, createdBy: membershipId ?? null,
        createdByServicePrincipalId: servicePrincipalId ?? null, parameters,
      });
    } catch (error) {
      const mapped = isAppError(error) ? error : fromDatabaseError(error);
      if (mapped.details['sqlstate'] === '23503') throw new AppError('validation', 'the owning scope or agent pool does not exist', { code: 'connection.reference_invalid' });
      throw mapped;
    }
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_created', membershipId, servicePrincipalId, resourceType: 'connection',
      resourceId: row.id, detail: { connector_id: connector.id, manifest_id: manifest.id, owning_scope_id: owningScopeId, credential_custody: custody },
    });
    // ENG-686: where the organisation keeps a Warehouse, it is asked to keep this system, as the person who connected it,
    // by a job queued with the connection: it waits while the Warehouse is unavailable, and shows there as pending until
    // it runs. Like every job a person asks for, it runs in their session, so their authority is checked as it stands
    // then; a session that ends first leaves it not kept, shown so, for someone who may add data to the Warehouse.
    const warehouse = membershipId === undefined ? undefined : await warehouseProjectRepo.findByOrganisationId(db, organisationId);
    if (warehouse !== undefined && warehouse.status !== 'handed_over' && warehouse.status !== 'purged') {
      await enqueueJob(db, ctx.request, { kind: KEEP_SOURCE_JOB, service: 'warehouse-provisioner', subject: { connectionId: row.id } });
    }
    return connectionView(row);
  });
  return made;
}


type NotAnswering = { since: string; reason: string } | null;

export async function getConnection(deps: RegistryDeps, ctx: Context, connectionId: string): Promise<ConnectionView & { notAnswering: NotAnswering }> {
  const connection = await loadConnection(deps, ctx, connectionId);
  // ENG-818: whether it is answering Silo's light checks now.
  const open = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => connectionOutageRepo.open(db, [connection.id]), { readOnly: true });
  return { ...connectionView(connection), notAnswering: open[0] === undefined ? null : { since: open[0].startedAt, reason: open[0].reason } };
}

export async function listConnections(deps: RegistryDeps, ctx: Context, limit: number): Promise<(ConnectionView & { checksFailing: boolean; notAnswering: NotAnswering })[]> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const rows = await connectionRepo.list(db, limit);
    // Flagged for a person (10 Dec 2026): its newest re-check found it unhealthy.
    const failing = await probeRunRepo.failingChecks(db, rows.filter((r) => r.status === 'active' || r.status === 'verified').map((r) => r.id));
    // ENG-818: not answering Silo's light checks now, since when.
    const open = new Map((await connectionOutageRepo.open(db, rows.map((r) => r.id))).map((o) => [o.connectionId, { since: o.startedAt, reason: o.reason }]));
    return rows.map((r) => ({ ...connectionView(r), checksFailing: failing.has(r.id), notAnswering: r.status === 'active' ? open.get(r.id) ?? null : null }));
  }, { readOnly: true });
}

const stale = () => new AppError('conflict', 'the connection changed since you read it; read it again', { code: 'connection.version_stale' });

export async function renameConnection(deps: RegistryDeps, ctx: Context, connectionId: string, input: { name: string; version: number })
  : Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const connection = await loadConnection(deps, ctx, connectionId);
  await requireOwnerOr(deps, ctx, connection, 'connection.manage');
  if (connection.name === input.name) return connectionView(connection);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await connectionRepo.updateAtVersion(db, connectionId, input.version, { name: input.name });
    if (!row) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_renamed', membershipId, resourceType: 'connection', resourceId: row.id,
    });
    return connectionView(row);
  });
}

/** The connection's manifest, parsed, as written: every way of signing in it offers. */
async function writtenManifestOf(deps: RegistryDeps, ctx: Context, connection: Connection): Promise<Manifest> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => connectorManifestRepo.findById(db, connection.manifestId),
    { readOnly: true });
  if (!row) throw new AppError('integrity', 'the connection names a missing manifest', { code: 'connection.manifest_missing' });
  return manifestSchema.parse(row.document);
}

/** The connection's manifest, parsed, signing in the way it chose (D430). */
async function manifestOf(deps: RegistryDeps, ctx: Context, connection: Connection): Promise<Manifest> {
  return manifestForConnection(await writtenManifestOf(deps, ctx, connection), connection);
}

const sameParameters = (a: ConnectionParameters, b: ConnectionParameters): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

/**
 * Replaces the parameter set, at the version read. A change moves where data comes from, so
 * it is the owner's or needs connection.manage at the owning scope, and is audited by name,
 * never by value.
 */
export async function setConnectionParameters(deps: RegistryDeps, ctx: Context, connectionId: string, input: {
  parameters: ConnectionParameters; version: number;
}): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const connection = await loadConnection(deps, ctx, connectionId);
  await requireOwnerOr(deps, ctx, connection, 'connection.manage');
  if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no changes', { code: 'connection.revoked' });
  const parameters = checkParameters(await manifestOf(deps, ctx, connection), input.parameters);
  const before = parametersOf(connection.parameters);
  if (sameParameters(before, parameters)) return connectionView(connection);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await connectionRepo.updateAtVersion(db, connectionId, input.version, { parameters });
    if (!row) throw stale();
    const changed = [...new Set([...Object.keys(before), ...Object.keys(parameters)])].filter((k) => before[k] !== parameters[k]).sort();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_parameters_changed', membershipId, resourceType: 'connection',
      resourceId: connectionId, detail: { changed: changed.length, names: changed.join(',').slice(0, 200) },
    });
    return connectionView(row);
  });
}

type Move = (typeof CONNECTION_MOVES)[number];

const MOVES: Readonly<Record<Move, {
  from: readonly Connection['status'][]; to: Connection['status']; permission: string; ownerMay: boolean;
  event: 'connection_probing' | 'connection_verified' | 'connection_activated' | 'connection_halted' | 'connection_resumed' | 'connection_revoked';
}>> = {
  probe: { from: ['draft'], to: 'probing', permission: 'connection.manage', ownerMay: true, event: 'connection_probing' },
  confirm: { from: ['probing'], to: 'verified', permission: 'connector.verify', ownerMay: false, event: 'connection_verified' },
  activate: { from: ['verified'], to: 'active', permission: 'connector.verify', ownerMay: false, event: 'connection_activated' },
  halt: { from: ['active'], to: 'halted', permission: 'connection.manage', ownerMay: true, event: 'connection_halted' },
  resume: { from: ['halted'], to: 'active', permission: 'connection.manage', ownerMay: true, event: 'connection_resumed' },
  revoke: { from: ['draft', 'probing', 'verified', 'active', 'halted'], to: 'revoked', permission: 'connection.manage', ownerMay: true, event: 'connection_revoked' },
};

/**
 * Sets a connection's policy authority (14.7, 44.4), a super admin's decision taken
 * organisation-wide. policy_authority_changed records each change, from and to;
 * policy_authority_delegated names the admin given it, policy_authority_revoked the one it was
 * taken from (policies they wrote stand).
 */
export async function setPolicyAuthority(deps: RegistryDeps, ctx: Context, connectionId: string, input: {
  mode: 'owner_set' | 'delegated' | 'locked'; delegateMembershipId?: string | undefined; version: number;
}): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const decision = await deps.services.call(authorise, { body: { permission: 'connection.policy_authority', organisationWide: true } },
    { request: ctx.request, correlationId: ctx.correlationId });
  if (decision.decision !== 'allow') {
    throw new AppError('forbidden', 'a connection\'s policy authority is a super admin\'s to set', { code: 'connect.not_permitted', details: { permission: 'connection.policy_authority' } });
  }
  if ((input.mode === 'delegated') !== (input.delegateMembershipId !== undefined)) {
    throw new AppError('validation', 'a delegation names one admin, and only a delegation does', { code: 'connection.delegate_required' });
  }
  const connection = await loadConnection(deps, ctx, connectionId);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    if (input.delegateMembershipId !== undefined) {
      const delegate = await membershipRepo.findById(db, input.delegateMembershipId);
      if (delegate === undefined || delegate.status !== 'active') throw new AppError('validation', 'the delegate is not an active member', { code: 'connection.delegate_unknown' });
    }
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      policyAuthority: input.mode, policyAuthorityGrantedTo: input.delegateMembershipId ?? null, policyAuthoritySetBy: membershipId,
      policyAuthoritySetAt: new Date().toISOString(),
    });
    if (!updated) throw stale();
    const record = (event: 'policy_authority_changed' | 'policy_authority_delegated' | 'policy_authority_revoked', detail: Record<string, string>) =>
      recordConnectEvent(db, { organisationId, correlationId: ctx.correlationId, event, membershipId, resourceType: 'connection', resourceId: connectionId, detail });
    await record('policy_authority_changed', { from: connection.policyAuthority, to: input.mode });
    const before = connection.policyAuthorityGrantedTo;
    if (before !== null && before !== input.delegateMembershipId) await record('policy_authority_revoked', { delegate_membership_id: before });
    if (input.delegateMembershipId !== undefined && before !== input.delegateMembershipId) {
      await record('policy_authority_delegated', { delegate_membership_id: input.delegateMembershipId });
    }
    return connectionView(updated);
  });
}

/**
 * D375: whether the object types drafted from a connection need a second person to confirm and
 * approve them, a super admin's decision (spec 25.4 as amended). connection_draft_review_changed
 * records each change, from and to; who set it, and when, is kept on the connection.
 */
export async function setDraftReview(deps: RegistryDeps, ctx: Context, connectionId: string, input: { secondReviewer: boolean; version: number }): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const decision = await deps.services.call(authorise, { body: { permission: 'connection.policy_authority', organisationWide: true } },
    { request: ctx.request, correlationId: ctx.correlationId });
  if (decision.decision !== 'allow') {
    throw new AppError('forbidden', 'whether a second person reviews what is drafted from a system is a super admin\'s to set', {
      code: 'connect.not_permitted', details: { permission: 'connection.policy_authority' },
    });
  }
  const connection = await loadConnection(deps, ctx, connectionId);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      draftsNeedSecondReviewer: input.secondReviewer, draftsReviewSetBy: membershipId, draftsReviewSetAt: new Date().toISOString(),
    });
    if (!updated) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_draft_review_changed', membershipId, resourceType: 'connection', resourceId: connectionId,
      detail: { from: connection.draftsNeedSecondReviewer ? 'second_reviewer' : 'author_may_approve', to: input.secondReviewer ? 'second_reviewer' : 'author_may_approve' },
    });
    return connectionView(updated);
  });
}

/**
 * D381: whether Silo's AI may read the text of a connection's records, a super admin's decision (on by default).
 * connection_ai_text_changed records each change, from and to; who set it, and when, is kept on the connection.
 */
export async function setAiText(deps: RegistryDeps, ctx: Context, connectionId: string, input: { aiReadsText: boolean; version: number }): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const decision = await deps.services.call(authorise, { body: { permission: 'connection.policy_authority', organisationWide: true } },
    { request: ctx.request, correlationId: ctx.correlationId });
  if (decision.decision !== 'allow') {
    throw new AppError('forbidden', 'whether Silo\'s AI reads a system\'s text is a super admin\'s to set', {
      code: 'connect.not_permitted', details: { permission: 'connection.policy_authority' },
    });
  }
  const connection = await loadConnection(deps, ctx, connectionId);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      aiReadsText: input.aiReadsText, aiReadsTextSetBy: membershipId, aiReadsTextSetAt: new Date().toISOString(),
    });
    if (!updated) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_ai_text_changed', membershipId, resourceType: 'connection', resourceId: connectionId,
      detail: { from: connection.aiReadsText ? 'ai_reads_text' : 'never', to: input.aiReadsText ? 'ai_reads_text' : 'never' },
    });
    return connectionView(updated);
  });
}

/**
 * D376: who signs in to a connection, a super admin's decision. Not for a system reached through
 * the Silo Agent (its login is one). Every sign-in it has is revoked with the change, so nobody's
 * carries over into the other way; connection_sign_in_changed records it, from and to.
 */
export async function setSignIn(deps: RegistryDeps, ctx: Context, connectionId: string, input: { mode: 'shared' | 'per_person'; version: number }): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const decision = await deps.services.call(authorise, { body: { permission: 'connection.policy_authority', organisationWide: true } },
    { request: ctx.request, correlationId: ctx.correlationId });
  if (decision.decision !== 'allow') {
    throw new AppError('forbidden', 'who signs in to a system is a super admin\'s to set', { code: 'connect.not_permitted', details: { permission: 'connection.policy_authority' } });
  }
  const connection = await loadConnection(deps, ctx, connectionId);
  if (input.mode === 'per_person' && connection.agentPoolId !== null) {
    throw new AppError('validation', 'a system reached through the Silo Agent has one login: each person cannot sign in with their own', { code: 'connection.per_person_agent' });
  }
  if (connection.signIn !== input.mode) {
    await deps.services.call(revokeConnectionCredentials, { body: { connectionId } }, { request: ctx.request, correlationId: ctx.correlationId });
  }
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      signIn: input.mode, signInSetBy: membershipId, signInSetAt: new Date().toISOString(),
    });
    if (!updated) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_sign_in_changed', membershipId, resourceType: 'connection', resourceId: connectionId,
      detail: { from: connection.signIn, to: input.mode },
    });
    return connectionView(updated);
  });
}

/**
 * D430: how a connection signs in, of the ways its system offers, chosen by the person connecting it: whoever may give it
 * its secrets (its maker while it is a draft, else its owner or connection.credential.rotate). Choosing another way than
 * the one it signs in by revokes every credential it has, which belonged to that way; connection_auth_option_chosen
 * records it, from and to.
 */
export async function setAuthOption(deps: RegistryDeps, ctx: Context, connectionId: string, input: { authOption: string; version: number }): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const connection = await loadConnection(deps, ctx, connectionId);
  if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no changes', { code: 'connection.revoked' });
  if (!(connection.status === 'draft' && connection.createdBy === membershipId)) {
    await requireOwnerOr(deps, ctx, connection, 'connection.credential.rotate');
  }
  const written = await writtenManifestOf(deps, ctx, connection);
  const chosen = written.authOptions?.find((o) => o.name === input.authOption);
  if (chosen === undefined) {
    throw new AppError('validation', written.authOptions === undefined ? 'this system signs in one way only' : 'the system offers no such way of signing in', {
      code: 'connection.auth_option_unknown', details: { offered: (written.authOptions ?? []).map((o) => o.name).join(',').slice(0, 200) },
    });
  }
  // The way it signed in by until now: the one chosen, else the first (a connection made before its system offered a choice).
  const before = chosenAuthOption(written, connection.authOption)?.name ?? null;
  if (before === input.authOption) return connectionView(connection);
  if ((before ?? written.authOptions![0]!.name) !== input.authOption) {
    await deps.services.call(revokeConnectionCredentials, { body: { connectionId } }, { request: ctx.request, correlationId: ctx.correlationId });
  }
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      authOption: input.authOption, authOptionSetBy: membershipId, authOptionSetAt: new Date().toISOString(),
    });
    if (!updated) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_auth_option_chosen', membershipId, resourceType: 'connection', resourceId: connectionId,
      detail: { from: before ?? 'none', to: input.authOption },
    });
    return connectionView(updated);
  });
}

/**
 * D434: the scopes a connection connects without, which its system withholds from its app or account until it allows
 * them: decided by whoever may give it its secrets (as D430). Each newly left out is one its connector asks for, by some
 * way of signing in; one already left out may stay, or be asked for again, whatever the connector now says. Nothing it
 * signed in with is revoked: what it holds already keeps what it was granted. connection_scopes_left_out records it,
 * from and to.
 */
export async function setScopesLeftOut(deps: RegistryDeps, ctx: Context, connectionId: string, input: { scopes: string[]; version: number }): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const connection = await loadConnection(deps, ctx, connectionId);
  if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no changes', { code: 'connection.revoked' });
  if (!(connection.status === 'draft' && connection.createdBy === membershipId)) {
    await requireOwnerOr(deps, ctx, connection, 'connection.credential.rotate');
  }
  const written = await writtenManifestOf(deps, ctx, connection);
  const asked = new Set([written.auth, ...(written.authOptions ?? []).map((o) => o.auth)].flatMap((a) => [...a.scopes, ...a.writeScopes]));
  const next = [...new Set(input.scopes)].sort();
  const unknown = next.filter((s) => !asked.has(s) && !connection.scopesLeftOut.includes(s));
  if (unknown.length > 0) {
    throw new AppError('validation', 'the connector asks for no such scope', { code: 'connection.scope_unknown', details: { scopes: unknown.join(' ').slice(0, 200) } });
  }
  const before = [...connection.scopesLeftOut].sort();
  if (JSON.stringify(before) === JSON.stringify(next)) return connectionView(connection);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      scopesLeftOut: next, scopesLeftOutSetBy: membershipId, scopesLeftOutSetAt: new Date().toISOString(),
    });
    if (!updated) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_scopes_left_out', membershipId, resourceType: 'connection', resourceId: connectionId,
      detail: { from: before.join(' ').slice(0, 1_000) || 'none', to: next.join(' ').slice(0, 1_000) || 'none' },
    });
    return connectionView(updated);
  });
}

/**
 * D440: whether a connection is allowed to write, so asks for its connector's write scopes too (manifestForConnection):
 * decided by whoever may give it its secrets (as D430). Only a connector some way of whose asks for write scopes has any
 * to allow. Allowing enables no write (the write test still earns that); stopping disables writes, which the system would
 * refuse without the scopes. Nothing signed in already is revoked: the scopes are asked for when it next signs in.
 * connection_write_access records it, from and to.
 */
export async function setWriteAccess(deps: RegistryDeps, ctx: Context, connectionId: string, input: { allowed: boolean; version: number }): Promise<ConnectionView> {
  const { organisationId, membershipId } = actor(ctx);
  const connection = await loadConnection(deps, ctx, connectionId);
  if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no changes', { code: 'connection.revoked' });
  if (!(connection.status === 'draft' && connection.createdBy === membershipId)) {
    await requireOwnerOr(deps, ctx, connection, 'connection.credential.rotate');
  }
  if (connection.writeAccess === input.allowed) return connectionView(connection);
  const written = await writtenManifestOf(deps, ctx, connection);
  if (input.allowed && [written.auth, ...(written.authOptions ?? []).map((o) => o.auth)].every((a) => a.writeScopes.length === 0)) {
    throw new AppError('validation', 'its connector asks for no scopes to write: nothing more is allowed for writing', { code: 'connection.no_write_scopes' });
  }
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
      writeAccess: input.allowed, writeAccessSetBy: membershipId, writeAccessSetAt: new Date().toISOString(),
      ...(input.allowed ? {} : { writesEnabled: false }),
    });
    if (!updated) throw stale();
    await recordConnectEvent(db, {
      organisationId, correlationId: ctx.correlationId, event: 'connection_write_access', membershipId, resourceType: 'connection', resourceId: connectionId,
      detail: { from: connection.writeAccess ? 'allowed' : 'read_only', to: input.allowed ? 'allowed' : 'read_only', writes: connection.writesEnabled && !input.allowed ? 'disabled' : 'unchanged' },
    });
    return connectionView(updated);
  });
}

export async function changeConnectionStatus(deps: RegistryDeps, ctx: Context, connectionId: string, input: {
  move: Move; version: number; reason?: string | undefined;
}): Promise<ConnectionView> {
  const rule = MOVES[input.move];
  // An AI FDE's Integration principal probes a draft it built (51.4), under connector.build; every other move is a member's.
  const { organisationId, membershipId, servicePrincipalId } = input.move === 'probe' ? await builderOf(deps, ctx) : { ...actor(ctx), servicePrincipalId: undefined };
  const connection = await loadConnection(deps, ctx, connectionId);
  if (servicePrincipalId !== undefined) {
    if (connection.createdByServicePrincipalId !== servicePrincipalId) {
      throw new AppError('forbidden', 'an AI FDE principal probes only the connections it drafted', { code: 'connect.not_permitted', details: { permission: rule.permission } });
    }
    await demand(deps, ctx, 'connector.build', connection.owningScopeId, connection.id);
  } else if (rule.ownerMay) await requireOwnerOr(deps, ctx, connection, rule.permission);
  else await demand(deps, ctx, rule.permission, connection.owningScopeId, connection.id);

  let row: Connection;
  if (input.move === 'revoke' && connection.status === 'revoked') {
    row = connection; // Revoking again only makes sure the credentials are gone (below).
  } else {
    if (!rule.from.includes(connection.status)) {
      throw new AppError('conflict', `a ${connection.status} connection cannot ${input.move}`, {
        code: 'connection.status_move', details: { from: connection.status, move: input.move },
      });
    }
    if (input.move === 'halt' && input.reason === undefined) {
      throw new AppError('validation', 'a halt says why', { code: 'connection.halt_reason_required' });
    }
    // An email connection reads nothing (spec 14.4): its notifications are checked rule by rule as
    // they arrive, so the suite's read, pagination and error classes do not apply to it. Nor to an
    // HL7 connection (D308): its feed's messages arrive, and what it sends is verified by the write
    // class's training message.
    const kind = input.move === 'confirm' ? (await manifestOf(deps, ctx, connection)).protocol.kind : undefined;
    if (input.move === 'confirm' && kind !== 'email' && kind !== 'hl7v2') {
      // Spec 17.1, 17.2: confirmation follows a conformance run on this version that passed
      // the read, pagination and error classes.
      const run = await inTransaction(deps.databases.pool('control'), ctx.request,
        (db) => conformanceRunRepo.latestCompleted(db, connection.id, connection.manifestId), { readOnly: true });
      const gate = run === undefined ? undefined : gateOf(run);
      if (gate === undefined || !gate.verified) {
        const CLASS_WORDS: Readonly<Record<string, string>> = { read: 'reading', pagination: 'paging', error: 'errors', filter_pushdown: 'filtering at the source' };
        const failed = gate?.failedClasses.map((c) => CLASS_WORDS[c] ?? c).join(', ');
        throw new AppError('conflict', run === undefined
          ? 'its tests have not run yet: run them from Tests and writes, and confirm it once they pass'
          : `its last tests did not pass (${failed}): Tests and writes says what to do; run them again, and confirm it once they pass`, {
          code: 'connection.conformance_required',
          details: { ...(run === undefined ? { run: 'none' } : { runId: run.id, failedClasses: gate!.failedClasses.join(',') }) },
        });
      }
    }
    // ENG-783: a database described only by its catalogue (the first version, before its tables are read) is never
    // confirmed or made live as that: Silo would make object types of its catalogue views, not of its tables.
    if (input.move === 'confirm' || input.move === 'activate') {
      const objects = (await manifestOf(deps, ctx, connection)).objects.map((o) => o.name);
      if (objects.includes(CATALOGUE_OBJECTS.columns)) {
        throw new AppError('conflict', 'its tables have not been read yet: read its tables, then test and connect it', {
          code: 'connection.tables_unread',
        });
      }
    }
    if (input.move === 'probe') {
      const missing = missingParameters(await manifestOf(deps, ctx, connection), parametersOf(connection.parameters));
      if (missing.length > 0) {
        throw new AppError('validation', 'set every required parameter before probing', {
          code: 'connection.parameter_missing', details: { parameter: missing[0]!, missing: missing.length },
        });
      }
    }
    const now = new Date().toISOString();
    row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      // Spec 14.7: revoking a connection revokes its credentials in the same transaction.
      // The trigger connect.connections_revoke_credentials does it, since only the credential
      // service writes that table; the count is taken first for the audit event.
      const live = input.move === 'revoke' ? await connectionCredentialRepo.countLive(db, connectionId) : 0;
      const updated = await connectionRepo.updateAtVersion(db, connectionId, input.version, {
        status: rule.to,
        ...(input.move === 'halt' ? { haltedReason: input.reason!, haltedAt: now } : {}),
        ...(input.move === 'resume' ? { haltedReason: null, haltedAt: null } : {}),
        ...(input.move === 'revoke' ? { revokedAt: now, writesEnabled: false } : {}),
        ...(input.move === 'activate' ? { lastHealthyAt: now } : {}),
      });
      if (!updated) throw stale();
      await recordConnectEvent(db, {
        organisationId, correlationId: ctx.correlationId, event: rule.event, membershipId, servicePrincipalId, resourceType: 'connection', resourceId: connectionId,
        detail: { from: connection.status, to: rule.to },
      });
      if (live > 0) {
        await recordConnectEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'credential_revoked', membershipId, resourceType: 'connection',
          resourceId: connectionId, detail: { credentials: live },
        });
      }
      return updated;
    });
  }
  if (input.move === 'revoke' && row === connection) {
    // Revoking again: make sure nothing live is left, through the credential service.
    await deps.services.call(revokeConnectionCredentials, { body: { connectionId } }, { request: ctx.request, correlationId: ctx.correlationId });
  }
  // D406: a connector the organisation built, live now, offered to the catalogue (which decides: a commercial cell, the
  // organisation's switch, an address that names no one). Never a reason the connection does not go live.
  if (input.move === 'activate' && row.trustTier === 'private') {
    try {
      await deps.services.call(shareConnector, { body: { connectorId: row.connectorId } }, { request: ctx.request, correlationId: ctx.correlationId });
    } catch (error) {
      deps.logger.failure('a live connector could not be offered to the catalogue', error, { event: 'connect.share_failed', organisationId, resourceId: row.connectorId });
    }
  }
  // ENG-751: a connection a person activates is modelled at once, as them: its object types made in the background, and
  // C.H.A.O.S finds and tests how it links to the other systems. Nothing waits on another click. Where they may not
  // change the model, or someone is already making its types, it is left for the connection's page to say; never a reason
  // the connection does not go live.
  if (input.move === 'activate' && row !== connection && ctx.request.membershipId !== undefined) {
    try {
      await deps.services.call(startDeriveAndApply, { body: { connectionId, automatic: true } }, { request: ctx.request, correlationId: ctx.correlationId });
    } catch (error) {
      deps.logger.warn('a live connection was not modelled at once', {
        event: 'connect.model_not_started', organisationId, resourceType: 'connection', resourceId: connectionId,
        reason: error instanceof Error ? error.message.slice(0, 200) : 'refused',
      });
    }
  }
  return connectionView(row);
}

export async function setConnectionSecrets(deps: RegistryDeps, ctx: Context, connectionId: string, values: Record<string, string>) {
  const connection = await loadConnection(deps, ctx, connectionId);
  if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no new secrets', { code: 'connection.revoked' });
  // The person creating a connection supplies its first secrets; after that, a new secret is a rotation.
  if (!(connection.status === 'draft' && connection.createdBy === ctx.request.membershipId)) {
    await requireOwnerOr(deps, ctx, connection, 'connection.credential.rotate');
  }
  return deps.services.call(storeConnectionCredentials, { body: { connectionId, values } },
    { request: ctx.request, correlationId: ctx.correlationId });
}

/** The connector a version belongs to, for replaying a keyed version creation. */
export async function getManifestConnector(deps: RegistryDeps, ctx: Context, versionId: string): Promise<string> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => connectorManifestRepo.findById(db, versionId), { readOnly: true });
  if (!row) throw new AppError('not_found', 'no such manifest version', { code: 'manifest.not_found' });
  return row.connectorId;
}

// ----------------------------------------------------------------------------- outbound webhook targets (spec 20.4)

/** A target as its manager sees it: never its secret. */
const outboundView = (e: WebhookEndpoint, viaAgent: boolean): OutboundWebhookView => ({
  id: e.id, connectionId: e.connectionId, targetUrl: e.targetUrl!, statusUrl: e.statusUrl, sentFrom: viaAgent ? 'agent' : 'cell',
  riskClass: e.riskClass as OutboundWebhookView['riskClass'], actionName: e.actionName, status: e.status, lastDeliveryAt: e.lastDeliveryAt, createdAt: e.createdAt, revokedAt: e.revokedAt,
});

/** webhook.outbound.manage at the connection's owning scope: a target and its signing secret, shown once. */
/**
 * A physical connection is enabled only once someone holds actuation.approve through the
 * organisation's physical-operations role (47.8; decision 2026-11-18), so the two-person
 * physical approval (47.2) can always be met.
 */
export async function demandPhysicalOperations(databases: RegistryDeps['databases'], ctx: Pick<Context, 'request'>): Promise<void> {
  const holders = await inTransaction(databases.pool('control'), ctx.request, (db) => roleAssignmentRepo.holdersOf(db, 'actuation.approve', 1), { readOnly: true });
  if (holders.length === 0) {
    throw new AppError('conflict', 'nobody holds actuation.approve yet: assign the Physical operations role before enabling a physical connection', {
      code: 'connection.physical_operations_unstaffed', details: { role: 'Physical operations' },
    });
  }
}

export async function registerOutboundWebhook(deps: RegistryDeps, ctx: Context, connectionId: string,
  input: { targetUrl: string; statusUrl?: string | undefined; riskClass: 'external' | 'physical'; actionName?: string | undefined }) {
  const connection = await loadConnection(deps, ctx, connectionId);
  await demand(deps, ctx, 'webhook.outbound.manage', connection.owningScopeId, connection.id);
  if (connection.status === 'revoked') throw new AppError('conflict', 'a revoked connection takes no webhook target', { code: 'connection.revoked' });
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined) throw new AppError('forbidden', 'a person registers a webhook target', { code: 'webhook.member_required' });
  if (input.riskClass === 'physical') await demandPhysicalOperations(deps.databases, ctx);
  const taken = () => new AppError('conflict', 'another live target of the connection has that action name', { code: 'webhook.action_taken' });
  if (input.actionName !== undefined && await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => webhookEndpointRepo.liveAction(db, connectionId, input.actionName!), { readOnly: true }) !== undefined) throw taken();
  const secret = await deps.services.call(createOutboundWebhookSecret, { body: { connectionId } }, { request: ctx.request, correlationId: ctx.correlationId });
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const inserted = await webhookEndpointRepo.insert(db, {
      id: uuidv7(), organisationId: connection.organisationId, connectionId, direction: 'outbound', targetUrl: input.targetUrl, riskClass: input.riskClass,
      actionName: input.actionName ?? null, statusUrl: input.statusUrl ?? null, secretCredentialId: secret.credentialId, createdBy: membershipId,
    }).catch((error: unknown) => {
      const mapped = fromDatabaseError(error);
      if (mapped.details['constraint'] === 'webhook_endpoints_action') throw taken();
      throw mapped;
    });
    // A physical target declares the connection's webhooks physical (47.7): its allow-list is kept from now on.
    if (input.riskClass === 'physical' && !connection.physicalWebhook) await connectionRepo.update(db, connectionId, { physicalWebhook: true });
    await recordConnectEvent(db, {
      organisationId: connection.organisationId, correlationId: ctx.correlationId, event: 'outbound_webhook_registered', membershipId,
      resourceType: 'connection', resourceId: connection.id,
      detail: { endpoint_id: inserted.id, risk_class: input.riskClass, status_endpoint: input.statusUrl !== undefined, sent_from: connection.agentPoolId === null ? 'cell' : 'agent' },
    });
    return inserted;
  });
  return { endpoint: outboundView(row, connection.agentPoolId !== null), secret: secret.secret };
}

export async function listOutboundWebhooks(deps: RegistryDeps, ctx: Context, connectionId: string): Promise<OutboundWebhookView[]> {
  const connection = await loadConnection(deps, ctx, connectionId);
  await demand(deps, ctx, 'webhook.outbound.manage', connection.owningScopeId, connection.id);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => (await webhookEndpointRepo.listOutbound(db, connectionId))
    .map((e) => outboundView(e, connection.agentPoolId !== null)), { readOnly: true });
}

/** Revoked, never deleted: notify fails its pending deliveries and sends it nothing more. */
export async function revokeOutboundWebhook(deps: RegistryDeps, ctx: Context, endpointId: string): Promise<OutboundWebhookView> {
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => webhookEndpointRepo.findById(db, endpointId), { readOnly: true });
  if (!found || found.direction !== 'outbound') throw new AppError('not_found', 'no such webhook target', { code: 'webhook.not_found' });
  const connection = await loadConnection(deps, ctx, found.connectionId);
  await demand(deps, ctx, 'webhook.outbound.manage', connection.owningScopeId, connection.id);
  if (found.status === 'revoked') return outboundView(found, connection.agentPoolId !== null);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = (await webhookEndpointRepo.update(db, endpointId, { status: 'revoked', revokedAt: new Date().toISOString() }))!;
    await recordConnectEvent(db, {
      organisationId: connection.organisationId, correlationId: ctx.correlationId, event: 'outbound_webhook_revoked', membershipId: ctx.request.membershipId ?? null,
      resourceType: 'connection', resourceId: connection.id, detail: { endpoint_id: endpointId },
    });
    return outboundView(row, connection.agentPoolId !== null);
  });
}
