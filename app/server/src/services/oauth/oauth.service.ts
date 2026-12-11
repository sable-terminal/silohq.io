// The OAuth engine (catalogue: oauth; spec 15.3, 15.4). One implementation for every provider.
//
// Start: the state is 32 random bytes, single use, short-lived and bound to the initiating
//   session; only its hash is stored, against the pending connection, organisation,
//   connector and membership. With PKCE, the verifier is sealed by the credential service
//   into the pending flow. The authorisation URL comes from the manifest.
// Callback: one per cell, encoding nothing about connector or tenant. The flow is found and
//   consumed in one statement by the state's hash; the session must be the one that
//   started it. The credential service exchanges the code, checks the scopes and seals the
//   tokens; this service never sees them.
// Refresh: serialised per connection by a lock in redis-data (lock:{org}:oauth:<id>). A
//   caller that waited for another refresh uses its result rather than refreshing again,
//   so a provider that rotates refresh tokens never sees a stale one.
// Clients (spec 15.4): the organisation's own client for the connector first; otherwise the
//   cell's Silo-registered client, held by the system organisation, whose secret the
//   credential service opens in that organisation.

import { discoverOAuthMetadata, registerOAuthDynamicClient, revokeOAuthClientSecret, type OAuthMetadata } from '../../contracts/credential/oauthCredential.contract.ts';
import { exchangeAuthorisationCode, refreshAccessToken, sealOAuthVerifier, storeOAuthClientSecret, type OAuthClientRef } from '../../contracts/credential/oauthCredential.contract.ts';
import { manifestForConnection, manifestSchema, needsAuthOption, type Manifest } from '../../contracts/connect/manifest.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { ConnectConfig } from '../../config/connect.config.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { lockKeys } from '../../infra/keyspaces.infra.ts';
import type { RequestContext } from '../../infra/postgres.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { RedisStore } from '../../infra/redis.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { Connection } from '../../models/connect/connection.model.ts';
import type { OauthClient } from '../../models/connect/oauthClient.model.ts';
import { connectionCredentialRepo, connectionRepo, connectorManifestRepo, connectorRepo, oauthClientRepo, oauthPendingFlowRepo } from '../../repos/connect/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { base64url, randomBytes, sha256 } from '../../utils/crypto.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';
import { recordConnectEvent } from '../connect-registry/connectEvents.service.ts';
import { repairSignIn } from '../../contracts/connector-builder/build.contract.ts';
import { PERSON_FIX, providerWords, scopesNamed, signInFault, withheldFix } from '../../utils/signInFault.util.ts';

export interface OAuthDeps {
  databases: Databases;
  services: ServiceClient;
  /** redis-data: the refresh locks. */
  data: RedisStore;
  config: Pick<ConnectConfig, 'oauthRedirectUri' | 'oauthFlowSeconds'>;
}

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

const LOCK_SECONDS = 30;

// One form for a timestamp, whether it came from the database or was just computed.
const iso = (at: string | null): string | null => (at === null ? null : new Date(at).toISOString());
const LOCK_WAIT_MS = 20_000;

function redirectUri(deps: OAuthDeps): string {
  if (deps.config.oauthRedirectUri === undefined) {
    throw new AppError('configuration', 'the cell has no OAuth callback configured', { code: 'config.oauth_redirect_uri' });
  }
  return deps.config.oauthRedirectUri;
}

async function loadConnection(deps: OAuthDeps, request: RequestContext, connectionId: string): Promise<{ connection: Connection; manifest: Manifest }> {
  return inTransaction(deps.databases.pool('control'), request, async (db) => {
    const connection = await connectionRepo.findById(db, connectionId);
    if (!connection) throw new AppError('not_found', 'no such connection', { code: 'connection.not_found' });
    const row = await connectorManifestRepo.findById(db, connection.manifestId);
    if (!row) throw new AppError('integrity', 'the connection names a missing manifest', { code: 'connection.manifest_missing' });
    return { connection, manifest: manifestForConnection(manifestSchema.parse(row.document), connection) };
  }, { readOnly: true });
}

const clientRef = (row: OauthClient): OAuthClientRef => ({
  id: row.id, organisationId: row.organisationId, clientId: row.clientId, secretCredentialId: row.clientSecretCredentialId,
});

async function systemOrganisation(deps: OAuthDeps): Promise<string | undefined> {
  return inTransaction(deps.databases.pool('control'), {}, (db) => organisationRepo.systemOrganisationId(db), { readOnly: true });
}

/** D365: the origin (scheme and host) of a manifest's token endpoint: the sign-in server a client is registered with. */
export function tokenOriginOf(auth: Manifest['auth']): string | undefined {
  try {
    return auth.endpoints?.token === undefined ? undefined : new URL(auth.endpoints.token).origin;
  } catch {
    return undefined;
  }
}

/**
 * The organisation's own client for the connector, then its own for the connector's sign-in
 * server (D365: one application the organisation registers with a provider serves every
 * connector of theirs that signs in there, built by hand or by the AI builder), then the cell's
 * Silo-registered one, which exists for catalogue connectors only (Tommy, 2026-11-30: "the
 * customer should always create their own oauth apps unless the apps are in our catalogue, we
 * are not a directory"); for a provider none is registered with (15.4), its discovery document
 * then dynamic registration where it implements it (a client registered in the organisation's
 * own name), a fast path attempted and fallen back from: failing it, the organisation brings its
 * own client. Starting, completing and refreshing resolve alike, so a code is always exchanged,
 * and a token refreshed, by the client that asked for it.
 */
async function resolveClient(deps: OAuthDeps, request: RequestContext, connectorId: string, auth: Manifest['auth'],
  dynamic?: { correlationId: string }): Promise<OAuthClientRef> {
  const control = deps.databases.pool('control');
  const origin = tokenOriginOf(auth);
  const own = await inTransaction(control, request, async (db) =>
    await oauthClientRepo.activeForConnector(db, connectorId) ?? (origin === undefined ? undefined : await oauthClientRepo.activeForTokenOrigin(db, origin)), { readOnly: true });
  if (own) return clientRef(own);
  const system = await systemOrganisation(deps);
  const silo = system === undefined ? undefined
    : await inTransaction(control, { organisationId: system }, (db) => oauthClientRepo.siloRegisteredForConnector(db, connectorId), { readOnly: true });
  if (silo) return clientRef(silo);
  const metadataUrl = auth.endpoints?.metadata;
  if (dynamic !== undefined && metadataUrl !== undefined && request.membershipId !== undefined) {
    const registered = await registerDynamically(deps, request, connectorId, metadataUrl, auth, dynamic.correlationId);
    if (registered !== undefined) return clientRef(registered);
  }
  throw new AppError('configuration', `no OAuth client is registered for this connector${origin === undefined ? '' : ` or for sign-in at ${origin}`}; register one under OAuth apps first`, {
    code: 'oauth.client_missing', details: { ...(origin === undefined ? {} : { tokenOrigin: origin }) },
  });
}

/** Discovery, then RFC 7591 registration, recorded; undefined where the provider does not register clients or refuses. */
async function registerDynamically(deps: OAuthDeps, request: RequestContext, connectorId: string, metadataUrl: string, auth: Manifest['auth'],
  correlationId: string): Promise<OauthClient | undefined> {
  const call = { request, correlationId };
  let registration;
  try {
    const metadata = await deps.services.call(discoverOAuthMetadata, { body: { url: metadataUrl } }, call);
    await event(deps, request, correlationId, 'oauth_metadata_discovered', 'connector', connectorId, {
      registration: metadata.registrationEndpoint !== null, scopes: metadata.scopesSupported.length,
    });
    if (metadata.registrationEndpoint === null) return undefined;
    registration = await deps.services.call(registerOAuthDynamicClient, { body: {
      registrationEndpoint: metadata.registrationEndpoint, clientName: 'Silo', redirectUri: redirectUri(deps), scopes: auth.scopes,
      tokenEndpointAuthMethod: auth.clientAuthentication,
    } }, call);
  } catch (error) {
    if (isAppError(error) && error.category !== 'unavailable' && error.category !== 'validation' && error.category !== 'not_found') throw error;
    return undefined;
  }
  return inTransaction(deps.databases.pool('control'), request, async (db) => {
    const row = await oauthClientRepo.insert(db, {
      id: uuidv7(), organisationId: request.organisationId!, connectorId, origin: 'dynamic_registration', clientId: registration.clientId,
      clientSecretCredentialId: registration.clientSecretCredentialId, registrationAccessTokenCredentialId: registration.registrationTokenCredentialId,
      metadataUrl, redirectUri: redirectUri(deps), createdBy: request.membershipId!,
    });
    await recordConnectEvent(db, { service: 'oauth',
      organisationId: row.organisationId, correlationId, event: 'oauth_client_registered', membershipId: request.membershipId, resourceType: 'oauth_client',
      resourceId: row.id, detail: { connector_id: connectorId, origin: row.origin, confidential: row.clientSecretCredentialId !== null },
    });
    return row;
  });
}

/** A provider's discovery document for a person writing a manifest (15.4 step 1), recorded as discovered. */
export async function discoverProvider(deps: OAuthDeps, ctx: Context, url: string): Promise<OAuthMetadata> {
  if (ctx.request.membershipId === undefined || !await allowed(deps, ctx, 'oauth_client.manage')) {
    throw new AppError('forbidden', 'you may not discover OAuth providers', { code: 'connect.not_permitted', details: { permission: 'oauth_client.manage' } });
  }
  const metadata = await deps.services.call(discoverOAuthMetadata, { body: { url } }, { request: ctx.request, correlationId: ctx.correlationId });
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordConnectEvent(db, { service: 'oauth',
    organisationId: ctx.request.organisationId!, correlationId: ctx.correlationId, event: 'oauth_metadata_discovered', membershipId: ctx.request.membershipId,
    resourceType: 'connector', resourceId: ctx.request.organisationId!,
    detail: { registration: metadata.registrationEndpoint !== null, scopes: metadata.scopesSupported.length, by_person: true },
  }));
  return metadata;
}

async function event(deps: OAuthDeps, request: RequestContext, correlationId: string, name: Parameters<typeof recordConnectEvent>[1]['event'],
  resourceType: 'connection' | 'oauth_client' | 'connector', resourceId: string, detail: Record<string, string | number | boolean> = {}): Promise<void> {
  await inTransaction(deps.databases.pool('control'), request, (db) => recordConnectEvent(db, { service: 'oauth',
    organisationId: request.organisationId!, correlationId, event: name, membershipId: request.membershipId, resourceType, resourceId, detail,
  }));
}

async function allowed(deps: OAuthDeps, ctx: Context, permission: string, scopeId?: string): Promise<boolean> {
  const decision = await deps.services.call(authorise, { body: { permission, ...(scopeId === undefined ? {} : { scopeId }) } },
    { request: ctx.request, correlationId: ctx.correlationId });
  return decision.decision === 'allow';
}

/** D367: who may connect a connection: the person creating it, its owner, or connection.reconnect at its owning scope (spec 15.6). */
async function mayConnect(deps: OAuthDeps, ctx: Context, connection: Connection): Promise<void> {
  // D376: on a connection each person signs in to, any member signs in with their own account: it
  // reads only their own data, and what they may read through it is still decided when they read.
  if (connection.signIn === 'per_person' && ctx.request.membershipId !== undefined) return;
  const creating = connection.status === 'draft' && connection.createdBy === ctx.request.membershipId;
  if (!creating && connection.owningMembershipId !== ctx.request.membershipId && !await allowed(deps, ctx, 'connection.reconnect', connection.owningScopeId)) {
    throw new AppError('forbidden', 'you may not reconnect this connection', { code: 'connect.not_permitted', details: { permission: 'connection.reconnect' } });
  }
}

/**
 * D367: the client a sign-in would use, found as resolveClient finds it, with nothing registered
 * or started; and what the connection holds now (how many credentials, when its access token
 * lapses, whether refreshing it has failed), never a value, for the connection's setup steps.
 */
export async function readiness(deps: OAuthDeps, ctx: Context, connectionId: string)
  : Promise<{ signsIn: boolean; client: 'connector' | 'server' | 'silo' | 'dynamic' | 'none'; redirectUri: string; tokenOrigin: string | null;
    credentials: { fields: number; expiresAt: string | null; refreshFailures: number }; signIn: 'shared' | 'per_person'; peopleSignedIn: number | null }> {
  const { connection, manifest } = await loadConnection(deps, ctx.request, connectionId);
  await mayConnect(deps, ctx, connection);
  const { auth } = manifest;
  const origin = tokenOriginOf(auth);
  const control = deps.databases.pool('control');
  // D376: on a connection each person signs in to, the asking person's own sign-in, and how many people have signed in.
  const whose = connection.signIn === 'per_person' ? ctx.request.membershipId ?? null : null;
  const [held, people] = await inTransaction(control, ctx.request, async (db) => [
    await connectionCredentialRepo.liveMetadata(db, connectionId, whose),
    connection.signIn === 'per_person' ? (await connectionCredentialRepo.peopleSignedIn(db, connectionId)).length : null,
  ] as const, { readOnly: true });
  const access = held.find((m) => m.fieldName === 'access_token');
  const credentials = {
    fields: held.length, expiresAt: access?.expiresAt == null ? null : iso(access.expiresAt),
    refreshFailures: Math.max(0, ...held.map((m) => m.refreshFailureCount ?? 0)),
  };
  const base = { redirectUri: redirectUri(deps), tokenOrigin: origin ?? null, credentials, signIn: connection.signIn, peopleSignedIn: people };
  // D430: until the person chooses how it signs in, it signs in no way yet.
  if (needsAuthOption(manifest, connection.authOption)) return { signsIn: false, client: 'none', ...base, tokenOrigin: null };
  if (auth.strategy !== 'oauth2_code' && auth.strategy !== 'oauth2_code_pkce') return { signsIn: false, client: 'none', ...base };
  const own = await inTransaction(control, ctx.request, async (db) => {
    if (await oauthClientRepo.activeForConnector(db, connection.connectorId)) return 'connector' as const;
    return origin !== undefined && await oauthClientRepo.activeForTokenOrigin(db, origin) ? 'server' as const : undefined;
  }, { readOnly: true });
  if (own !== undefined) return { signsIn: true, client: own, ...base };
  const system = await systemOrganisation(deps);
  const silo = system === undefined ? false : await inTransaction(control, { organisationId: system },
    async (db) => await oauthClientRepo.siloRegisteredForConnector(db, connection.connectorId) !== undefined, { readOnly: true });
  if (silo) return { signsIn: true, client: 'silo', ...base };
  return { signsIn: true, client: auth.endpoints?.metadata !== undefined ? 'dynamic' : 'none', ...base };
}

export async function startFlow(deps: OAuthDeps, ctx: Context, connectionId: string): Promise<{ authorisationUrl: string; expiresAt: string }> {
  const { organisationId, membershipId, sessionId } = ctx.request;
  if (membershipId === undefined || sessionId === undefined) {
    throw new AppError('forbidden', 'an OAuth flow is started by a signed-in member', { code: 'oauth.member_required' });
  }
  const { connection, manifest } = await loadConnection(deps, ctx.request, connectionId);
  // D430: a system offering several ways to sign in is signed in to the way its person chose, once they have.
  if (needsAuthOption(manifest, connection.authOption)) {
    throw new AppError('conflict', 'choose how this connection signs in first', { code: 'connection.auth_option_needed' });
  }
  const { auth } = manifest;
  if (auth.strategy !== 'oauth2_code' && auth.strategy !== 'oauth2_code_pkce') {
    throw new AppError('validation', 'the connection does not use an authorisation code strategy', { code: 'oauth.strategy' });
  }
  if (connection.status === 'revoked' || connection.status === 'halted') {
    throw new AppError('conflict', `a ${connection.status} connection cannot be connected`, { code: 'oauth.connection_unavailable' });
  }
  // The person creating the connection connects it; reconnecting is connection.reconnect (spec 15.6).
  await mayConnect(deps, ctx, connection);
  const client = await resolveClient(deps, ctx.request, connection.connectorId, auth, { correlationId: ctx.correlationId });
  const redirect = redirectUri(deps);

  const state = base64url(randomBytes(32));
  const stateHash = sha256(state);
  let challenge: string | undefined;
  let sealed: Buffer | null = null;
  if (auth.strategy === 'oauth2_code_pkce') {
    const verifier = base64url(randomBytes(32));
    challenge = base64url(sha256(verifier));
    sealed = Buffer.from((await deps.services.call(sealOAuthVerifier, { body: { stateHash: stateHash.toString('hex'), verifier } },
      { request: ctx.request, correlationId: ctx.correlationId })).sealed, 'base64');
  }
  const expiresAt = new Date(Date.now() + deps.config.oauthFlowSeconds * 1000).toISOString();
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await oauthPendingFlowRepo.insert(db, {
      stateHash, organisationId: organisationId!, connectionId, connectorId: connection.connectorId, membershipId, sessionId,
      pkceVerifierSealed: sealed, expiresAt,
    });
    await recordConnectEvent(db, { service: 'oauth',
      organisationId: organisationId!, correlationId: ctx.correlationId, event: 'oauth_flow_started', membershipId, resourceType: 'connection',
      resourceId: connectionId, detail: { pkce: sealed !== null, oauth_client_id: client.id },
    });
  });

  const url = new URL(auth.endpoints!.authorise!);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', client.clientId);
  url.searchParams.set('redirect_uri', redirect);
  if (auth.scopes.length > 0) url.searchParams.set('scope', auth.scopes.join(auth.scopeSeparator));
  url.searchParams.set('state', state);
  if (challenge !== undefined) {
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return { authorisationUrl: url.toString(), expiresAt };
}

export async function completeFlow(deps: OAuthDeps, ctx: Context, input: { state: string; code?: string | undefined; error?: string | undefined; errorDescription?: string | undefined })
  : Promise<{ organisationId: string; connectionId: string; grantedScopes: string[] }> {
  const invalid = new AppError('unauthenticated', 'this sign-in link is not valid; start connecting again', { code: 'oauth.state_invalid' });
  const stateHash = sha256(input.state);
  const consumed = await inTransaction(deps.databases.pool('control'), {}, (db) => oauthPendingFlowRepo.consume(db, stateHash));
  if (!consumed) throw invalid;
  if (consumed.sessionId !== ctx.request.sessionId) {
    // Bound to the session that started it (spec 15.3): another browser cannot complete it.
    throw new AppError('forbidden', 'this sign-in was started in another session', { code: 'oauth.session_mismatch' });
  }
  const flow = await inTransaction(deps.databases.pool('control'), { organisationId: consumed.organisationId },
    (db) => oauthPendingFlowRepo.findByKey(db, { organisationId: consumed.organisationId, stateHash }), { readOnly: true });
  if (!flow) throw invalid;
  const request: RequestContext = { organisationId: flow.organisationId, membershipId: flow.membershipId, sessionId: flow.sessionId };
  const { manifest } = await loadConnection(deps, request, flow.connectionId);
  if (input.error !== undefined || input.code === undefined) {
    const error = /^[a-z_]{1,40}$/.test(input.error ?? '') ? input.error! : 'unknown';
    throw await refused(deps, request, ctx.correlationId, flow.connectionId, {
      error, said: providerWords({ error_description: input.errorDescription, error: input.error }), source: 'authorise', asked: manifest.auth.scopes, provider: manifest.identity.provider,
    });
  }
  const client = await resolveClient(deps, request, flow.connectorId, manifest.auth);
  let result;
  try {
    result = await deps.services.call(exchangeAuthorisationCode, {
      body: {
        connectionId: flow.connectionId, code: input.code, redirectUri: redirectUri(deps), stateHash: stateHash.toString('hex'),
        verifierSealed: flow.pkceVerifierSealed === null ? null : flow.pkceVerifierSealed.toString('base64'), client,
      },
    }, { request, correlationId: ctx.correlationId });
  } catch (e) {
    // D431: a token endpoint that refused the grant, read for whose it is to put right.
    if (!isAppError(e) || e.code !== 'oauth.grant_refused') throw e;
    const error = typeof e.details['error'] === 'string' && /^[a-z_]{1,40}$/.test(e.details['error']) ? e.details['error'] : 'unknown';
    throw await refused(deps, request, ctx.correlationId, flow.connectionId, {
      error, said: typeof e.details['said'] === 'string' ? e.details['said'] : undefined, source: 'token', asked: manifest.auth.scopes, provider: manifest.identity.provider,
    });
  }
  await event(deps, request, ctx.correlationId, 'oauth_flow_completed', 'connection', flow.connectionId, {
    outcome: 'connected', scopes: result.grantedScopes.length,
  });
  return { organisationId: flow.organisationId, connectionId: flow.connectionId, grantedScopes: result.grantedScopes };
}

/**
 * D431: a sign-in the provider refused, read for whose it is to put right. The connector's (a scope the system no longer
 * has, say) goes to the builder, which corrects a connector Silo wrote while its connection is being set up; the person's
 * is said to them, with what to change. Recorded either way, with the closed-set reason.
 */
async function refused(deps: OAuthDeps, request: RequestContext, correlationId: string, connectionId: string, input: {
  error: string; said: string | undefined; source: 'authorise' | 'token'; asked: readonly string[]; provider: string;
}): Promise<AppError> {
  const fault = signInFault({ error: input.error, said: input.said, asked: input.asked });
  let repair: { outcome: string; fix: string | null } | undefined;
  if (fault.whose === 'connector') {
    try {
      repair = await deps.services.call(repairSignIn, {
        params: { connectionId },
        body: { said: input.said ?? input.error, ...(input.error === 'unknown' ? {} : { error: input.error }), source: input.source },
      }, { request, correlationId });
    } catch (error) {
      if (!isAppError(error)) throw error;
      repair = undefined;
    }
  }
  const repairing = repair?.outcome === 'repairing';
  await event(deps, request, correlationId, 'oauth_flow_completed', 'connection', connectionId, {
    outcome: 'provider_error', error: input.error, fault: fault.why, repairing,
  });
  const details = { error: input.error, why: fault.why, connectionId, repairing, ...(input.said === undefined ? {} : { said: input.said }) };
  if (fault.whose === 'connector') {
    return new AppError('forbidden', repairing ? 'Silo is correcting how this connector signs in; it tells you when to sign in again'
      : repair?.fix ?? 'The connector asks for something the system refused: raise a ticket with what it said', { code: 'oauth.connector_refused', details });
  }
  // D434: a scope it withholds until it allows it, named: the person may ask it for access, or sign in without it.
  const withheld = fault.why === 'restricted' && input.said !== undefined ? scopesNamed(input.said, input.asked) : [];
  if (withheld.length > 0) {
    return new AppError('forbidden', withheldFix(input.provider, withheld, 'sign in'), { code: 'oauth.provider_error', details: { ...details, withheld: withheld.join(' ') } });
  }
  return new AppError('forbidden', PERSON_FIX[fault.why as keyof typeof PERSON_FIX], { code: 'oauth.provider_error', details });
}

export async function refreshToken(deps: OAuthDeps, ctx: Context, connectionId: string): Promise<{ expiresAt: string | null }> {
  const organisationId = ctx.request.organisationId!;
  const requestedAt = Date.now();
  const { connection, manifest } = await loadConnection(deps, ctx.request, connectionId);
  const key = lockKeys.key(organisationId, { purpose: 'oauth', resourceId: connectionId });
  let token = await deps.data.acquireLock(lockKeys, key, LOCK_SECONDS);
  while (token === undefined) {
    if (Date.now() - requestedAt > LOCK_WAIT_MS) {
      throw new AppError('unavailable', 'another refresh of this connection is taking too long', { code: 'oauth.refresh_busy', retryable: true, retryAfterSeconds: 1 });
    }
    await sleep(50);
    token = await deps.data.acquireLock(lockKeys, key, LOCK_SECONDS);
  }
  try {
    // A refresh that finished while this one waited is the answer.
    const whose = connection.signIn === 'per_person' ? ctx.request.membershipId ?? connection.owningMembershipId : null;
    const access = (await inTransaction(deps.databases.pool('control'), ctx.request, (db) => connectionCredentialRepo.liveMetadata(db, connectionId, whose),
      { readOnly: true })).find((m) => m.fieldName === 'access_token');
    if (access?.refreshedAt != null && Date.parse(access.refreshedAt) > requestedAt) return { expiresAt: iso(access.expiresAt) };

    // A connection's own credentials (client credentials, or a key that signs an assertion) need no registered client.
    const ownGrant = manifest.auth.strategy === 'oauth2_client_credentials' || manifest.auth.strategy === 'jwt_bearer';
    const client = ownGrant ? null : await resolveClient(deps, ctx.request, connection.connectorId, manifest.auth);
    try {
      const out = await deps.services.call(refreshAccessToken, { body: { connectionId, client } }, { request: ctx.request, correlationId: ctx.correlationId });
      await event(deps, ctx.request, ctx.correlationId, 'token_refreshed', 'connection', connectionId, { rotated: out.rotated });
      return { expiresAt: iso(out.expiresAt) };
    } catch (error) {
      if (isAppError(error)) {
        await event(deps, ctx.request, ctx.correlationId, 'token_refresh_failed', 'connection', connectionId, { reason: error.code.slice(0, 64) });
      }
      throw error;
    }
  } finally {
    await deps.data.releaseLock(lockKeys, key, token);
  }
}

/** D365: what a client is registered for: one connector, or every connector signing in at a token endpoint's origin. */
type ClientFor = { connectorId?: string | undefined; tokenEndpoint?: string | undefined };

const originOf = (tokenEndpoint: string): string => new URL(tokenEndpoint).origin;

export async function registerClient(deps: OAuthDeps, ctx: Context, input: ClientFor & { clientId: string; clientSecret?: string | undefined })
  : Promise<OauthClient> {
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined || !await allowed(deps, ctx, 'oauth_client.manage')) {
    throw new AppError('forbidden', 'you may not register OAuth clients', { code: 'connect.not_permitted', details: { permission: 'oauth_client.manage' } });
  }
  const connector = input.connectorId === undefined ? undefined
    : await inTransaction(deps.databases.pool('control'), ctx.request, (db) => connectorRepo.findById(db, input.connectorId!), { readOnly: true });
  if (input.connectorId !== undefined && !connector) throw new AppError('not_found', 'no such connector', { code: 'connector.not_found' });
  const tokenOrigin = input.tokenEndpoint === undefined ? null : originOf(input.tokenEndpoint);
  const secretCredentialId = input.clientSecret === undefined ? null
    : (await deps.services.call(storeOAuthClientSecret, { body: { secret: input.clientSecret } }, { request: ctx.request, correlationId: ctx.correlationId })).credentialId;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await oauthClientRepo.insert(db, {
      id: uuidv7(), organisationId: ctx.request.organisationId!, connectorId: connector?.id ?? null, tokenOrigin, origin: 'bring_your_own', clientId: input.clientId,
      clientSecretCredentialId: secretCredentialId, redirectUri: redirectUri(deps), createdBy: membershipId,
    });
    await recordConnectEvent(db, { service: 'oauth',
      organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'oauth_client_registered', membershipId, resourceType: 'oauth_client',
      resourceId: row.id, detail: { ...(connector === undefined ? { token_origin: tokenOrigin ?? '' } : { connector_id: connector.id }), origin: row.origin, confidential: secretCredentialId !== null },
    });
    return row;
  });
}

/** The organisation's OAuth clients, newest first (D260): live ones, or the revoked too. */
export async function listClients(deps: OAuthDeps, ctx: Context, includeRevoked: boolean): Promise<OauthClient[]> {
  if (ctx.request.membershipId === undefined || !await allowed(deps, ctx, 'oauth_client.manage')) {
    throw new AppError('forbidden', 'you may not see OAuth clients', { code: 'connect.not_permitted', details: { permission: 'oauth_client.manage' } });
  }
  return inTransaction(deps.databases.pool('control'), ctx.request, (db) => oauthClientRepo.listForOrganisation(db, includeRevoked), { readOnly: true });
}

/**
 * Revokes an organisation's own OAuth client (spec 15.6): it is no longer used to start a
 * sign-in, and its sealed secret is shredded. Silo's own clients are Silo's to withdraw.
 */
export async function revokeClient(deps: OAuthDeps, ctx: Context, id: string): Promise<{ revoked: boolean }> {
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined || !await allowed(deps, ctx, 'oauth_client.manage')) {
    throw new AppError('forbidden', 'you may not revoke OAuth clients', { code: 'connect.not_permitted', details: { permission: 'oauth_client.manage' } });
  }
  const row = await getClient(deps, ctx, id);
  if (row.revokedAt !== null) return { revoked: false };
  if (row.clientSecretCredentialId !== null) {
    await deps.services.call(revokeOAuthClientSecret, { params: { credentialId: row.clientSecretCredentialId } }, { request: ctx.request, correlationId: ctx.correlationId });
  }
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await oauthClientRepo.update(db, row.id, { revokedAt: new Date().toISOString() });
    await recordConnectEvent(db, { service: 'oauth',
      organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'oauth_client_revoked', membershipId, resourceType: 'oauth_client',
      resourceId: row.id, detail: { ...(row.connectorId === null ? { token_origin: row.tokenOrigin ?? '' } : { connector_id: row.connectorId }), origin: row.origin },
    });
  });
  return { revoked: true };
}

/**
 * Sign-ins started and never finished (spec 15.3): each pending flow past its expiry is marked
 * expired and recorded once (oauth_flow_expired), in its organisation. Returns how many.
 */
export async function expireFlows(deps: Pick<OAuthDeps, 'databases'>, limit = 200): Promise<number> {
  const control = deps.databases.pool('control');
  const due = await inTransaction(control, {}, (db) => oauthPendingFlowRepo.expiredAcross(db, limit), { readOnly: true });
  let expired = 0;
  for (const flow of due) {
    await inTransaction(control, { organisationId: flow.organisationId }, async (db) => {
      const marked = await oauthPendingFlowRepo.markExpired(db, flow.stateHash);
      if (marked === undefined) return;
      expired += 1;
      await recordConnectEvent(db, { service: 'oauth', organisationId: flow.organisationId, correlationId: uuidv7(), event: 'oauth_flow_expired',
        resourceType: 'connection', resourceId: marked.connectionId, detail: { connector_id: marked.connectorId, started_by: marked.membershipId } });
    });
  }
  return expired;
}

export async function getClient(deps: OAuthDeps, ctx: Context, id: string): Promise<OauthClient> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => oauthClientRepo.findById(db, id), { readOnly: true });
  if (!row) throw new AppError('not_found', 'no such OAuth client', { code: 'oauth.client_not_found' });
  return row;
}

/**
 * Silo's own client for a catalogue connector (spec 15.4, 15.5), registered by a Silo operator
 * through admin-portal. It belongs to the system organisation, as does its sealed secret.
 */
/** Silo's own application with a provider, for a catalogue connector only: Silo is not a directory (Tommy, 2026-11-30). */
export async function registerSiloClient(deps: OAuthDeps, ctx: Pick<HandlerContext, 'correlationId'>, input: {
  operatorId: string; connectorId: string; clientId: string; clientSecret?: string | undefined;
}): Promise<OauthClient> {
  const system = await systemOrganisation(deps);
  if (system === undefined) throw new AppError('configuration', 'the cell has no system organisation', { code: 'oauth.system_organisation_missing' });
  const request: RequestContext = { organisationId: system };
  const control = deps.databases.pool('control');
  const connector = await inTransaction(control, request, (db) => connectorRepo.findById(db, input.connectorId), { readOnly: true });
  if (!connector || connector.organisationId !== null) {
    throw new AppError('not_found', 'Silo registers clients for catalogue connectors only', { code: 'oauth.catalogue_connector_required' });
  }
  const secretCredentialId = input.clientSecret === undefined ? null
    : (await deps.services.call(storeOAuthClientSecret, { body: { secret: input.clientSecret } }, { request, correlationId: ctx.correlationId })).credentialId;
  return inTransaction(control, request, async (db) => {
    const row = await oauthClientRepo.insert(db, {
      id: uuidv7(), organisationId: system, connectorId: connector.id, origin: 'silo_registered', clientId: input.clientId,
      clientSecretCredentialId: secretCredentialId, redirectUri: redirectUri(deps),
    });
    await recordConnectEvent(db, {
      service: 'oauth', organisationId: system, correlationId: ctx.correlationId, event: 'oauth_client_registered', resourceType: 'oauth_client',
      resourceId: row.id, detail: { connector_id: connector.id, origin: row.origin, confidential: secretCredentialId !== null, operator_id: input.operatorId },
    });
    return row;
  });
}
