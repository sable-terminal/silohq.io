// Developer Mode's OAuth 2.0 (ENG-723, contracts/auth/developerOAuth.contract.ts; docs/siloDeveloperMode.doc.md 2.2).
//
// - The consent page (readAuthorisation, decideAuthorisation): the request is checked as RFC 6749 4.1.2.1 orders it. With
//   no known client or no registered redirect there is nowhere safe to send the person, so the page says why; anything
//   else wrong is told to the tool at its redirect. Only a person holding developer.use may allow a tool, and only an
//   organisation's own people its applications. Allowing issues a code (redis-data, OAUTH_CODE_SECONDS, used once).
// - The device flow (RFC 8628): the device starts it with its client id; the person types the code on Silo's page and
//   allows it; the device polls, told to slow down when it polls faster than its interval.
// - The token endpoint: an authorisation code with its PKCE verifier (S256, every client) and the same redirect; a device
//   code once allowed; a refresh token, which rotates; client credentials for a person's developer credential or an API
//   client. A code redeemed twice, or a refresh token presented twice, revokes its grant and every session it made, and
//   the second is audited (developer_refresh_reuse_detected).
// - Each grant's access session is the person's own (sessions.issueDeveloper), narrowed to its scopes, for at most
//   DEVELOPER_SESSION_MINUTES and never past the grant. The gateway resolves it as a developer credential's
//   (developerCredentials.resolveBearer): live while the grant is, its application is, and its person is an active member.
// - Revocation (RFC 7009) and self-registration (RFC 7591), as the gateway's oauth controller receives them.
// - The organisation's controls (developerPolicy.service.ts, ENG-725): the scopes its policy allows each kind of client
//   narrow what a tool may be given on the consent and device pages and what an application may ask for; a kind turned
//   off cannot be allowed or refreshed; a grant lasts no longer than the policy allows; tokens are issued only to the
//   addresses it allows.

import {
  DEVELOPER_SCOPES, DEVELOPER_SESSION_MINUTES, type DeveloperScope,
} from '../../contracts/auth/developerCredential.contract.ts';
import {
  DEVICE_CODE, FIRST_PARTY_CLIENTS, OAUTH_APP_SECRET, OAUTH_CODE, OAUTH_CODE_SECONDS, OAUTH_DEVICE_INTERVAL_SECONDS,
  OAUTH_DEVICE_SECONDS, OAUTH_GRANT_DAYS, OAUTH_REFRESH_DAYS, REFRESH_TOKEN, USER_CODE_LETTERS,
  type AuthorisationRequest, type OAuthApplicationView, type OAuthClientView, type OAuthGrantView, type OAuthTokenRequest,
  type OAuthTokenResponse,
} from '../../contracts/auth/developerOAuth.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { oauthCodeKeys, oauthCodeUsedKeys, oauthDeviceKeys, oauthUserCodeKeys } from '../../infra/keyspaces.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { OauthApplication } from '../../models/iam/oauthApplication.model.ts';
import type { OauthGrant } from '../../models/iam/oauthGrant.model.ts';
import {
  developerCredentialRepo, membershipRepo, oauthApplicationRepo, oauthGrantRepo, oauthRefreshTokenRepo, oauthRegisteredClientRepo,
  organisationRepo, sessionRepo,
} from '../../repos/iam/index.repo.ts';
import { base64url, constantTimeEqual, randomBytes, sha256 } from '../../utils/crypto.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { isUuid, uuidv7 } from '../../utils/id.util.ts';
import { redirectKind, redirectMatches, redirectPlace, redirectWith } from '../../utils/oauthRedirect.util.ts';
import { hashToken, issueToken, parseSessionToken } from '../../utils/token.util.ts';
import { recordAuthEvent } from './authEvents.service.ts';
import { issueClientSession } from './clientSessions.service.ts';
import type { AuthDeps } from './deps.service.ts';
import { demand, holds, issueDeveloperSession, requireTerms } from './developerCredentials.service.ts';
import {
  kindOfGrant, kindRefusal, narrowScopes, noScopesLeft, requireAddress, requireGrantCurrent, requireKind, requireScopesAllowed, rulesIn,
} from './developerPolicy.service.ts';

const DAY_MS = 86_400_000;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** Scopes other servers use that mean nothing here: a tool asking for them is not refused for it. */
const IGNORED_SCOPES = new Set(['offline_access', 'openid', 'profile', 'email']);
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

type OAuthError =
  | 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unauthorized_client' | 'unsupported_grant_type' | 'invalid_scope'
  | 'authorization_pending' | 'slow_down' | 'access_denied' | 'expired_token' | 'invalid_target' | 'invalid_redirect_uri'
  | 'invalid_client_metadata';

/** A refusal in OAuth's terms: the gateway answers it as { error, error_description }. */
const oauthError = (error: OAuthError, description: string): AppError =>
  new AppError(error === 'invalid_client' ? 'unauthenticated' : 'validation', description, { code: `oauth.${error}` });

const sessionGone = (): AppError => oauthError('invalid_grant', 'this sign-in has ended: sign in to the application again');

// ----------------------------------------------------------------------------- clients

type ClientKind = OAuthClientView['kind'];
interface Client {
  kind: ClientKind;
  id: string;
  name: string;
  /** An organisation's application: only its own people may allow it. */
  organisationId: string | null;
  application: OauthApplication | undefined;
  ownerName: string | null;
  /** 'loopback': any loopback address (Silo's own clients). */
  redirects: readonly string[] | 'loopback';
  allowed: DeveloperScope[];
}

const ref = (c: Client): { kind: ClientKind; id: string; name: string } => ({ kind: c.kind, id: c.id, name: c.name });

async function findClient(deps: AuthDeps, clientId: string | undefined): Promise<Client | undefined> {
  if (clientId === undefined || clientId === '') return undefined;
  const control = deps.databases.pool('control');
  if (Object.hasOwn(FIRST_PARTY_CLIENTS, clientId)) {
    const name = FIRST_PARTY_CLIENTS[clientId as keyof typeof FIRST_PARTY_CLIENTS].name;
    return { kind: 'first_party', id: clientId, name, organisationId: null, application: undefined, ownerName: null, redirects: 'loopback',
      allowed: [...DEVELOPER_SCOPES] };
  }
  if (!isUuid(clientId)) return undefined;
  const organisationId = await inTransaction(control, {}, (db) => oauthApplicationRepo.organisationOfClient(db, clientId), { readOnly: true });
  if (organisationId !== null) {
    const found = await inTransaction(control, { organisationId }, async (db) => {
      const application = await oauthApplicationRepo.findById(db, clientId);
      return application === undefined ? undefined : { application, ownerName: await developerCredentialRepo.ownerName(db, application.membershipId) };
    }, { readOnly: true });
    if (found === undefined || found.application.revokedAt !== null) return undefined;
    const { application } = found;
    return { kind: 'application', id: application.id, name: application.name, organisationId, application, ownerName: found.ownerName,
      redirects: application.redirectUris, allowed: application.scopes as DeveloperScope[] };
  }
  const registered = await inTransaction(control, {}, (db) => oauthRegisteredClientRepo.findById(db, clientId), { readOnly: true });
  if (registered === undefined) return undefined;
  return { kind: 'registered', id: registered.id, name: registered.name, organisationId: null, application: undefined, ownerName: null,
    redirects: registered.redirectUris, allowed: [...DEVELOPER_SCOPES] };
}

/** The kind of client as the organisation's policy names it. */
const policyKind = (client: Client) => (client.kind === 'first_party' ? 'firstParty' as const : client.kind);

/** A client as the organisation's policy allows it (ENG-725): its scopes narrowed; undefined when the policy turns its kind off. */
async function underPolicy(deps: AuthDeps, organisationId: string, client: Client): Promise<Client | undefined> {
  const rules = await inTransaction(deps.databases.pool('control'), { organisationId }, (db) => rulesIn(db, organisationId), { readOnly: true });
  const allowed = narrowScopes(client.allowed, rules, policyKind(client));
  return allowed.length === 0 ? undefined : { ...client, allowed };
}

const redirectAllowed = (client: Client, uri: string): boolean =>
  client.redirects === 'loopback' ? redirectKind(uri) === 'loopback' : redirectMatches(client.redirects, uri);

/** A confidential application proves itself with its secret; every other client is public and has none. */
function authenticate(client: Client, secret: string | undefined): void {
  const application = client.application;
  if (application?.kind !== 'confidential') return;
  if (secret === undefined || !OAUTH_APP_SECRET.test(secret) || !constantTimeEqual(application.secretHash!, hashToken(secret))) {
    throw oauthError('invalid_client', 'the application\'s client id or secret is not right');
  }
}

/** A client named at the token endpoint: it must be the one the code, device code or grant was issued to. */
async function clientFor(deps: AuthDeps, issuedTo: string, request: { clientId?: string | undefined; clientSecret?: string | undefined })
  : Promise<Client> {
  if (request.clientId === undefined || request.clientId !== issuedTo) {
    throw oauthError('invalid_client', 'send the client id this was issued to');
  }
  const client = await findClient(deps, issuedTo);
  if (client === undefined) throw oauthError('invalid_client', 'this application is no longer registered');
  authenticate(client, request.clientSecret);
  return client;
}

// ----------------------------------------------------------------------------- scopes

/** The scopes a request names: null when it names none; refused when it names one Silo does not have or the client may not. */
function requestedScopes(scope: string | undefined, allowed: readonly DeveloperScope[]): DeveloperScope[] | null {
  const named = [...new Set((scope ?? '').split(' ').filter((s) => s !== '' && !IGNORED_SCOPES.has(s)))];
  if (named.length === 0) return null;
  const unknown = named.filter((s) => !(DEVELOPER_SCOPES as readonly string[]).includes(s));
  if (unknown.length > 0) throw oauthError('invalid_scope', `Silo has no scope ${unknown[0]!.slice(0, 60)}`);
  const refused = named.filter((s) => !allowed.includes(s as DeveloperScope));
  if (refused.length > 0) throw oauthError('invalid_scope', `this application may not ask for ${refused[0]}`);
  return named as DeveloperScope[];
}

/** Without a choice: what the tool asked for, or else reading everything it may read. */
const defaultScopes = (requested: DeveloperScope[] | null, allowed: readonly DeveloperScope[]): DeveloperScope[] => {
  if (requested !== null) return requested;
  const reads = allowed.filter((s) => s.endsWith(':read'));
  return reads.length > 0 ? reads : [...allowed];
};

function chosenScopes(chosen: readonly DeveloperScope[] | undefined, requested: DeveloperScope[] | null, allowed: readonly DeveloperScope[]) {
  const scopes = chosen === undefined ? defaultScopes(requested, allowed) : [...chosen];
  if (scopes.length === 0 || !scopes.every((s) => allowed.includes(s))) {
    throw new AppError('validation', 'choose only scopes this application may have', { code: 'oauth.scope_not_allowed' });
  }
  return scopes;
}

// ----------------------------------------------------------------------------- the consent page

type Checked =
  | { outcome: 'refused'; error: string; description: string }
  | { outcome: 'redirect'; redirectUrl: string }
  | { outcome: 'ok'; client: Client; redirectUri: string; requested: DeveloperScope[] | null; codeChallenge: string; state: string | undefined };

/** The request checked in RFC 6749 4.1.2.1's order: the client and redirect first, since errors go to the redirect. */
async function checkRequest(deps: AuthDeps, ctx: HandlerContext, request: AuthorisationRequest): Promise<Checked> {
  const client = await findClient(deps, request.clientId);
  if (client === undefined) {
    return { outcome: 'refused', error: 'invalid_client', description: 'Silo does not know the application this sign-in link names. Start again from the application.' };
  }
  if (request.redirectUri === undefined || !redirectAllowed(client, request.redirectUri)) {
    return { outcome: 'refused', error: 'invalid_redirect_uri',
      description: 'This sign-in link would send you somewhere the application did not register. Nothing was shared; start again from the application.' };
  }
  if (client.organisationId !== null && client.organisationId !== ctx.request.organisationId) {
    return { outcome: 'refused', error: 'access_denied',
      description: 'This application belongs to another organisation. Sign in to that organisation, then start again from the application.' };
  }
  const redirectUri = request.redirectUri;
  const back = (error: string, description: string): Checked =>
    ({ outcome: 'redirect', redirectUrl: redirectWith(redirectUri, { error, error_description: description, state: request.state }) });
  if (request.responseType !== 'code') return back('unsupported_response_type', 'only response_type=code is supported');
  if (request.codeChallenge === undefined || request.codeChallengeMethod !== 'S256' || !CHALLENGE.test(request.codeChallenge)) {
    return back('invalid_request', 'PKCE is required: send code_challenge with code_challenge_method=S256');
  }
  if (request.resource !== undefined) {
    let url: URL | undefined;
    try {
      url = new URL(request.resource);
    } catch {
      url = undefined;
    }
    if (url === undefined || !['http:', 'https:'].includes(url.protocol) || url.hash !== '') return back('invalid_target', 'resource must be an absolute URL');
  }
  let requested: DeveloperScope[] | null;
  try {
    requested = requestedScopes(request.scope, client.allowed);
  } catch (error) {
    return back('invalid_scope', (error as AppError).message);
  }
  // The organisation's policy: what it does not allow this kind of tool is not offered; a kind it turns off is explained.
  const allowedHere = await underPolicy(deps, ctx.request.organisationId!, client);
  if (allowedHere === undefined) return { outcome: 'refused', error: 'access_denied', description: `${kindRefusal(policyKind(client)).message}.` };
  const narrowed = requested?.filter((scope) => allowedHere.allowed.includes(scope)) ?? null;
  return {
    outcome: 'ok', client: allowedHere, redirectUri, requested: narrowed !== null && narrowed.length > 0 ? narrowed : null,
    codeChallenge: request.codeChallenge, state: request.state,
  };
}

function clientView(client: Client, redirectUri: string | null): OAuthClientView {
  return { kind: client.kind, id: client.id, name: client.name, ownerName: client.ownerName, returnsTo: redirectUri === null ? null : redirectPlace(redirectUri) };
}

const DEVELOPER_NEEDED = 'You need Developer Mode to sign in to tools as yourself. An admin can give you the Developer role.';

export async function readAuthorisation(deps: AuthDeps, ctx: HandlerContext, request: AuthorisationRequest) {
  const checked = await checkRequest(deps, ctx, request);
  if (checked.outcome !== 'ok') return checked;
  if (!await holds(deps, ctx, 'developer.use')) return { outcome: 'refused' as const, error: 'access_denied', description: DEVELOPER_NEEDED };
  return { outcome: 'ask' as const, client: clientView(checked.client, checked.redirectUri), requested: checked.requested, allowed: checked.client.allowed };
}

export async function decideAuthorisation(deps: AuthDeps, ctx: HandlerContext, input: {
  request: AuthorisationRequest; allow: boolean; scopes?: DeveloperScope[] | undefined;
}): Promise<{ redirectUrl: string }> {
  const checked = await checkRequest(deps, ctx, input.request);
  if (checked.outcome === 'redirect') return { redirectUrl: checked.redirectUrl };
  if (checked.outcome === 'refused') throw new AppError('validation', checked.description, { code: `oauth.${checked.error}` });
  const { client, redirectUri, state } = checked;
  if (!input.allow) return { redirectUrl: redirectWith(redirectUri, { error: 'access_denied', error_description: 'the person did not allow it', state }) };
  const membershipId = await demand(deps, ctx, 'developer.use');
  const scopes = chosenScopes(input.scopes, checked.requested, client.allowed);
  const { token, hash } = issueToken('oauth_code');
  await deps.flows.put(oauthCodeKeys, oauthCodeKeys.key({ codeHash: hash.toString('hex') }), {
    organisationId: ctx.request.organisationId!, membershipId, client: ref(client), redirectUri,
    codeChallenge: checked.codeChallenge, scopes,
  }, { ttlSeconds: OAUTH_CODE_SECONDS });
  return { redirectUrl: redirectWith(redirectUri, { code: token, state }) };
}

// ----------------------------------------------------------------------------- the device flow

const normaliseUserCode = (typed: string): string | undefined => {
  const letters = typed.toUpperCase().replace(/[\s-]/g, '');
  return /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(letters) ? `${letters.slice(0, 4)}-${letters.slice(4)}` : undefined;
};
const userCodeHash = (code: string): string => sha256(code).toString('hex');

function newUserCode(): string {
  const bytes = randomBytes(8);
  const letters = [...bytes].map((b) => USER_CODE_LETTERS[b % USER_CODE_LETTERS.length]).join('');
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

export async function startDevice(deps: AuthDeps, input: {
  clientId: string; scope?: string | undefined; client?: { address?: string | undefined; userAgent?: string | undefined } | undefined;
}) {
  const { security } = deps.config;
  const ipHash = deps.guard.addressHash(input.client?.address);
  if (ipHash) await deps.guard.limit('oauth_device_address', ipHash, security.rateLimits.loginAttemptsPerAddress, security.rateLimits.windowSeconds);
  const client = await findClient(deps, input.clientId);
  if (client === undefined) throw oauthError('invalid_client', 'Silo does not know this client id');
  const requested = requestedScopes(input.scope, client.allowed);
  const { token, hash } = issueToken('device_code');
  const deviceCodeHash = hash.toString('hex');
  // A typed code is short: a clash with one in use is possible, so another is drawn.
  let userCode = '';
  for (let attempt = 0; attempt < 5 && userCode === ''; attempt += 1) {
    const candidate = newUserCode();
    if (await deps.flows.put(oauthUserCodeKeys, oauthUserCodeKeys.key({ userCodeHash: userCodeHash(candidate) }), deviceCodeHash,
      { ttlSeconds: OAUTH_DEVICE_SECONDS, ifAbsent: true })) userCode = candidate;
  }
  if (userCode === '') throw new AppError('unavailable', 'no code could be drawn; try again', { code: 'oauth.device_busy', retryable: true });
  await deps.flows.put(oauthDeviceKeys, oauthDeviceKeys.key({ deviceCodeHash }), {
    client: ref(client), organisationId: client.organisationId, requested, userCodeHash: userCodeHash(userCode), status: 'pending',
    decided: null, interval: OAUTH_DEVICE_INTERVAL_SECONDS, lastPolledAt: null, expiresAt: Date.now() + OAUTH_DEVICE_SECONDS * 1000,
  }, { ttlSeconds: OAUTH_DEVICE_SECONDS });
  if (client.kind === 'registered') {
    await inTransaction(deps.databases.pool('control'), {}, (db) => oauthRegisteredClientRepo.markUsed(db, client.id));
  }
  return { deviceCode: token, userCode, expiresIn: OAUTH_DEVICE_SECONDS, interval: OAUTH_DEVICE_INTERVAL_SECONDS };
}

const remainingSeconds = (expiresAt: number): number => Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));

/** The pending device authorisation a person's typed code names, for that person. */
async function deviceFor(deps: AuthDeps, ctx: HandlerContext, typed: string) {
  const { security } = deps.config;
  await deps.guard.limit('oauth_device_entry', ctx.request.membershipId ?? 'none', security.rateLimits.loginAttemptsPerEmail, security.rateLimits.windowSeconds);
  const code = normaliseUserCode(typed);
  const unknown = () => new AppError('not_found', 'that code is not right, or it has expired: start again on the device', { code: 'oauth.device_code_unknown' });
  if (code === undefined) throw unknown();
  const deviceCodeHash = await deps.flows.read(oauthUserCodeKeys, oauthUserCodeKeys.key({ userCodeHash: userCodeHash(code) }));
  if (deviceCodeHash === undefined) throw unknown();
  const key = oauthDeviceKeys.key({ deviceCodeHash });
  const device = await deps.flows.read(oauthDeviceKeys, key);
  if (device === undefined || device.status !== 'pending') throw unknown();
  if (device.organisationId !== null && device.organisationId !== ctx.request.organisationId) {
    throw new AppError('forbidden', 'this application belongs to another organisation: sign in to that organisation to allow it', {
      code: 'oauth.other_organisation',
    });
  }
  const found = await findClient(deps, device.client.id);
  if (found === undefined) throw unknown();
  const client = await underPolicy(deps, ctx.request.organisationId!, found);
  if (client === undefined) throw kindRefusal(policyKind(found));
  return { key, device, client };
}

export async function readDevice(deps: AuthDeps, ctx: HandlerContext, typed: string) {
  const { device, client } = await deviceFor(deps, ctx, typed);
  await demand(deps, ctx, 'developer.use');
  return { client: clientView(client, null), requested: device.requested as DeveloperScope[] | null, allowed: client.allowed };
}

export async function decideDevice(deps: AuthDeps, ctx: HandlerContext, input: { userCode: string; allow: boolean; scopes?: DeveloperScope[] | undefined }) {
  const { key, device, client } = await deviceFor(deps, ctx, input.userCode);
  if (!input.allow) {
    await deps.flows.put(oauthDeviceKeys, key, { ...device, status: 'denied' }, { ttlSeconds: remainingSeconds(device.expiresAt) });
    return { decision: 'denied' as const };
  }
  const membershipId = await demand(deps, ctx, 'developer.use');
  const scopes = chosenScopes(input.scopes, device.requested as DeveloperScope[] | null, client.allowed);
  await deps.flows.put(oauthDeviceKeys, key, {
    ...device, status: 'allowed', decided: { organisationId: ctx.request.organisationId!, membershipId, scopes },
  }, { ttlSeconds: remainingSeconds(device.expiresAt) });
  return { decision: 'allowed' as const };
}

// ----------------------------------------------------------------------------- grants and their tokens

interface Caller { ipHash: Buffer | undefined; userAgentHash: Buffer | undefined; address: string | undefined }

/** A grant's refresh token and access session, issued together in the caller's transaction; the session's hot copy after. */
async function issueTokens(deps: AuthDeps, db: Queryable, grant: OauthGrant, userId: string, caller: Caller, correlationId: string,
  sessionScopes: readonly string[] = grant.scopes) {
  const now = Date.now();
  // The organisation's controls as they are now (ENG-725), told the tool as OAuth refusals.
  const rules = await rulesIn(db, grant.organisationId);
  const kind = kindOfGrant(grant);
  try {
    requireKind(rules, kind);
    requireGrantCurrent(rules, grant, now);
    requireAddress(rules, [], caller.address);
  } catch (error) {
    throw oauthError('invalid_grant', (error as AppError).message);
  }
  sessionScopes = narrowScopes(sessionScopes, rules, kind);
  if (sessionScopes.length === 0) throw oauthError('invalid_grant', noScopesLeft(kind).message);
  const refresh = issueToken('refresh_token');
  await oauthRefreshTokenRepo.insert(db, {
    id: uuidv7(), organisationId: grant.organisationId, grantId: grant.id, tokenHash: refresh.hash,
    expiresAt: new Date(Math.min(now + OAUTH_REFRESH_DAYS * DAY_MS, Date.parse(grant.expiresAt))).toISOString(),
  });
  const expiresAt = new Date(Math.min(now + DEVELOPER_SESSION_MINUTES * 60_000, Date.parse(grant.expiresAt))).toISOString();
  const session = await deps.sessions.issueDeveloper(db, {
    organisationId: grant.organisationId, userId, membershipId: grant.membershipId, grantId: grant.id, scopes: sessionScopes, expiresAt,
    ipHash: caller.ipHash, userAgentHash: caller.userAgentHash,
  });
  await oauthGrantRepo.markUsed(db, grant.id);
  await recordAuthEvent(db, {
    organisationId: grant.organisationId, correlationId, event: 'session_issued', membershipId: grant.membershipId, ipHash: caller.ipHash,
    detail: { kind: 'developer', grant_id: grant.id },
  });
  const response: OAuthTokenResponse = {
    accessToken: session.token, tokenType: 'Bearer', expiresIn: Math.max(1, Math.round((Date.parse(expiresAt) - now) / 1000)),
    refreshToken: refresh.token, scope: sessionScopes.join(' '),
  };
  return { response, cache: session.cache };
}

/** Whether a person may still be issued tokens: an active member of an active organisation. */
async function personActive(db: Queryable, organisationId: string, membershipId: string): Promise<boolean> {
  const organisation = await organisationRepo.findById(db, organisationId);
  return organisation?.status === 'active' && await developerCredentialRepo.ownerActive(db, membershipId);
}

/** A new grant, from an allowed code or device code, and its first tokens. */
async function grantAndIssue(deps: AuthDeps, decided: { organisationId: string; membershipId: string; scopes: readonly string[] },
  client: Client, flow: OauthGrant['flow'], caller: Caller, correlationId: string) {
  const control = deps.databases.pool('control');
  const issued = await inTransaction(control, { organisationId: decided.organisationId }, async (db) => {
    const membership = await membershipRepo.findById(db, decided.membershipId);
    if (membership === undefined || !await personActive(db, decided.organisationId, decided.membershipId)) throw sessionGone();
    const rules = await rulesIn(db, decided.organisationId);
    const grant = await oauthGrantRepo.insert(db, {
      id: uuidv7(), organisationId: decided.organisationId, membershipId: decided.membershipId, clientKind: client.kind,
      applicationId: client.application?.id ?? null, clientId: client.id, clientName: client.name, scopes: [...decided.scopes], flow,
      expiresAt: new Date(Date.now() + Math.min(OAUTH_GRANT_DAYS, rules.lifetime.maxGrantDays) * DAY_MS).toISOString(),
    });
    await recordAuthEvent(db, {
      organisationId: decided.organisationId, correlationId, event: 'oauth_grant_created', membershipId: decided.membershipId,
      detail: { grant_id: grant.id, client_kind: client.kind, flow, scope_count: decided.scopes.length,
        may_write: decided.scopes.some((s) => s.endsWith(':write')) },
    });
    return { grant, ...await issueTokens(deps, db, grant, membership.userId, caller, correlationId) };
  });
  await issued.cache();
  if (client.kind === 'registered') await inTransaction(control, {}, (db) => oauthRegisteredClientRepo.markUsed(db, client.id));
  return issued;
}

/** Revokes grants and the sessions they made; their hot copies go after. */
async function revokeGrants(deps: AuthDeps, db: Queryable, grantIds: readonly string[]): Promise<string[]> {
  return sessionRepo.revokeForOauthGrants(db, grantIds);
}

/** A code redeemed twice, or a refresh token presented twice: the grant ends, and that is audited. */
async function revokeForReuse(deps: AuthDeps, organisationId: string, grantId: string, reason: 'code_reused' | 'refresh_reused',
  correlationId: string, caller: Caller): Promise<void> {
  const ended = await inTransaction(deps.databases.pool('control'), { organisationId }, async (db) => {
    const grant = await oauthGrantRepo.findById(db, grantId);
    if (grant === undefined) return [];
    const revoked = await oauthGrantRepo.revoke(db, grantId, reason, null);
    const sessions = await revokeGrants(deps, db, [grantId]);
    if (revoked) {
      await recordAuthEvent(db, {
        organisationId, correlationId, event: 'developer_refresh_reuse_detected', membershipId: grant.membershipId, ipHash: caller.ipHash,
        detail: { grant_id: grantId, reason, sessions_ended: sessions.length },
      });
    }
    return sessions;
  });
  await deps.sessions.dropCopies(organisationId, ended);
}

// ----------------------------------------------------------------------------- the token endpoint

export async function issueOAuthToken(deps: AuthDeps, request: OAuthTokenRequest, correlationId: string): Promise<OAuthTokenResponse> {
  const { security } = deps.config;
  const caller: Caller = {
    ipHash: deps.guard.addressHash(request.client?.address), userAgentHash: deps.guard.userAgentHash(request.client?.userAgent), address: request.client?.address,
  };
  if (caller.ipHash) await deps.guard.limit('oauth_token_address', caller.ipHash, security.rateLimits.loginAttemptsPerAddress * 10, security.rateLimits.windowSeconds);
  switch (request.grantType) {
    case 'authorization_code': return redeemCode(deps, request, caller, correlationId);
    case DEVICE_GRANT: return redeemDevice(deps, request, caller, correlationId);
    case 'refresh_token': return refresh(deps, request, caller, correlationId);
    case 'client_credentials': return clientCredentials(deps, request, correlationId);
    default: throw oauthError('unsupported_grant_type', 'grant_type must be authorization_code, refresh_token, client_credentials or the device code grant');
  }
}

async function redeemCode(deps: AuthDeps, request: OAuthTokenRequest, caller: Caller, correlationId: string): Promise<OAuthTokenResponse> {
  if (request.code === undefined || !OAUTH_CODE.test(request.code)) throw oauthError('invalid_request', 'send the code the consent page gave');
  const codeHash = hashToken(request.code).toString('hex');
  const key = oauthCodeKeys.key({ codeHash });
  const held = await deps.flows.read(oauthCodeKeys, key);
  if (held === undefined || await deps.flows.remove(oauthCodeKeys, key) !== 1) {
    const used = await deps.flows.read(oauthCodeUsedKeys, oauthCodeUsedKeys.key({ codeHash }));
    if (used !== undefined) await revokeForReuse(deps, used.organisationId, used.grantId, 'code_reused', correlationId, caller);
    throw oauthError('invalid_grant', 'this code is not right, has expired or was used already');
  }
  const client = await clientFor(deps, held.client.id, request);
  if (request.redirectUri !== held.redirectUri) throw oauthError('invalid_grant', 'redirect_uri must be the one the code was asked for with');
  if (request.codeVerifier === undefined || !VERIFIER.test(request.codeVerifier)
    || !constantTimeEqual(Buffer.from(base64url(sha256(request.codeVerifier))), Buffer.from(held.codeChallenge))) {
    throw oauthError('invalid_grant', 'the PKCE code_verifier does not match the code_challenge');
  }
  const issued = await grantAndIssue(deps, held, client, 'authorization_code', caller, correlationId);
  await deps.flows.put(oauthCodeUsedKeys, oauthCodeUsedKeys.key({ codeHash }), { organisationId: held.organisationId, grantId: issued.grant.id },
    { ttlSeconds: OAUTH_CODE_SECONDS * 5 });
  return issued.response;
}

async function redeemDevice(deps: AuthDeps, request: OAuthTokenRequest, caller: Caller, correlationId: string): Promise<OAuthTokenResponse> {
  if (request.deviceCode === undefined || !DEVICE_CODE.test(request.deviceCode)) throw oauthError('invalid_request', 'send the device_code');
  const key = oauthDeviceKeys.key({ deviceCodeHash: hashToken(request.deviceCode).toString('hex') });
  const device = await deps.flows.read(oauthDeviceKeys, key);
  if (device === undefined) throw oauthError('expired_token', 'this device code has expired: start again');
  const client = await clientFor(deps, device.client.id, request);
  const now = Date.now();
  if (device.status === 'pending') {
    const tooSoon = device.lastPolledAt !== null && now - device.lastPolledAt < device.interval * 1000;
    const interval = tooSoon ? Math.min(120, device.interval + 5) : device.interval;
    await deps.flows.put(oauthDeviceKeys, key, { ...device, interval, lastPolledAt: now }, { ttlSeconds: remainingSeconds(device.expiresAt) });
    if (tooSoon) throw oauthError('slow_down', `ask at most every ${interval} seconds`);
    throw oauthError('authorization_pending', 'the person has not allowed it yet');
  }
  const userCodeKey = oauthUserCodeKeys.key({ userCodeHash: device.userCodeHash });
  if (device.status === 'denied') {
    await deps.flows.remove(oauthDeviceKeys, key);
    await deps.flows.remove(oauthUserCodeKeys, userCodeKey);
    throw oauthError('access_denied', 'the person did not allow it');
  }
  // Allowed: the one poll that removes it is issued tokens.
  if (await deps.flows.remove(oauthDeviceKeys, key) !== 1 || device.decided === null) throw oauthError('expired_token', 'this device code was used already');
  await deps.flows.remove(oauthUserCodeKeys, userCodeKey);
  return (await grantAndIssue(deps, device.decided, client, 'device', caller, correlationId)).response;
}

async function refresh(deps: AuthDeps, request: OAuthTokenRequest, caller: Caller, correlationId: string): Promise<OAuthTokenResponse> {
  if (request.refreshToken === undefined || !REFRESH_TOKEN.test(request.refreshToken)) throw oauthError('invalid_request', 'send the refresh_token');
  const control = deps.databases.pool('control');
  const found = await inTransaction(control, {}, (db) => oauthRefreshTokenRepo.resolveByHash(db, hashToken(request.refreshToken!)), { readOnly: true });
  if (found === undefined) throw oauthError('invalid_grant', 'this refresh token is not right or has expired');
  const { organisationId } = found;
  const state = await inTransaction(control, { organisationId }, async (db) => ({
    token: await oauthRefreshTokenRepo.findById(db, found.id),
    grant: await oauthGrantRepo.findById(db, found.grantId),
  }), { readOnly: true });
  const { token, grant } = state;
  if (token === undefined || grant === undefined) throw oauthError('invalid_grant', 'this refresh token is not right or has expired');
  // Presented again: whoever holds it now may not be the tool it was issued to (OAuth 2.0 Security BCP 4.14).
  if (token.usedAt !== null) {
    await revokeForReuse(deps, organisationId, grant.id, 'refresh_reused', correlationId, caller);
    throw oauthError('invalid_grant', 'this refresh token was used already, so the sign-in has ended: sign in again');
  }
  await clientFor(deps, grant.clientId, request);
  if (Date.parse(token.expiresAt) <= Date.now()) throw oauthError('invalid_grant', 'this refresh token has expired: sign in again');
  const sessionScopes = request.scope === undefined ? grant.scopes : requestedScopes(request.scope, grant.scopes as DeveloperScope[]) ?? grant.scopes;
  const issued = await inTransaction(control, { organisationId }, async (db) => {
    if (!await oauthGrantRepo.live(db, grant.id) || !await personActive(db, organisationId, grant.membershipId)) throw sessionGone();
    if (!await oauthRefreshTokenRepo.use(db, token.id)) return undefined;
    const membership = await membershipRepo.findById(db, grant.membershipId);
    if (membership === undefined) throw sessionGone();
    return issueTokens(deps, db, grant, membership.userId, caller, correlationId, sessionScopes);
  });
  if (issued === undefined) {
    // Two presentations at once: one won, so this one is the second.
    await revokeForReuse(deps, organisationId, grant.id, 'refresh_reused', correlationId, caller);
    throw oauthError('invalid_grant', 'this refresh token was used already, so the sign-in has ended: sign in again');
  }
  await issued.cache();
  return issued.response;
}

/** A person's developer credential or an API client, by its own id and secret, for an access session without a refresh token. */
async function clientCredentials(deps: AuthDeps, request: OAuthTokenRequest, correlationId: string): Promise<OAuthTokenResponse> {
  const { clientId, clientSecret } = request;
  if (clientId === undefined || clientSecret === undefined || !isUuid(clientId)) throw oauthError('invalid_client', 'send the client id and secret');
  const organisationId = await inTransaction(deps.databases.pool('control'), {}, (db) => oauthApplicationRepo.organisationOfClient(db, clientId),
    { readOnly: true });
  if (organisationId === null) throw oauthError('invalid_client', 'the client id or secret is not right');
  const expiresIn = (expiresAt: string): number => Math.max(1, Math.round((Date.parse(expiresAt) - Date.now()) / 1000));
  try {
    if (clientSecret.startsWith('silo_dev_')) {
      const scopes = request.scope === undefined ? undefined : requestedScopes(request.scope, DEVELOPER_SCOPES) ?? undefined;
      const issued = await issueDeveloperSession(deps, { organisationId, clientId, clientSecret, client: request.client, scopes }, correlationId);
      return { accessToken: issued.accessToken, tokenType: 'Bearer', expiresIn: expiresIn(issued.expiresAt), scope: issued.scopes.join(' ') };
    }
    if (clientSecret.startsWith('silo_api_')) {
      if (request.scope !== undefined && request.scope.trim() !== '') throw oauthError('invalid_scope', 'an API client acts by its roles, not scopes');
      const issued = await issueClientSession(deps, { organisationId, clientId, clientSecret, client: request.client }, correlationId);
      return { accessToken: issued.accessToken, tokenType: 'Bearer', expiresIn: expiresIn(issued.expiresAt), scope: '' };
    }
  } catch (error) {
    if (error instanceof AppError && (error.code === 'auth.developer_credential_invalid' || error.code === 'auth.client_invalid'
      || error.category === 'unauthenticated')) {
      throw oauthError('invalid_client', 'the client id or secret is not right, or it is revoked or expired');
    }
    // The organisation's controls (ENG-725): the credential is right, but may not be used now or from here.
    if (error instanceof AppError && error.code.startsWith('developer.')) throw oauthError('unauthorized_client', error.message);
    throw error;
  }
  throw oauthError('unauthorized_client', 'client credentials are for a developer credential or an API client');
}

// ----------------------------------------------------------------------------- revocation (RFC 7009)

export async function revokeOAuthToken(deps: AuthDeps, input: {
  token: string; clientId?: string | undefined; clientSecret?: string | undefined;
}, correlationId: string): Promise<void> {
  const control = deps.databases.pool('control');
  if (REFRESH_TOKEN.test(input.token)) {
    const found = await inTransaction(control, {}, (db) => oauthRefreshTokenRepo.resolveByHash(db, hashToken(input.token)), { readOnly: true });
    if (found === undefined) return;
    const grant = await inTransaction(control, { organisationId: found.organisationId }, (db) => oauthGrantRepo.findById(db, found.grantId), { readOnly: true });
    if (grant === undefined || input.clientId !== grant.clientId) return;
    const client = await findClient(deps, grant.clientId);
    if (client !== undefined) authenticate(client, input.clientSecret);
    const ended = await inTransaction(control, { organisationId: found.organisationId }, async (db) => {
      if (!await oauthGrantRepo.revoke(db, grant.id, 'revoked', null)) return [];
      const sessions = await revokeGrants(deps, db, [grant.id]);
      await recordAuthEvent(db, {
        organisationId: grant.organisationId, correlationId, event: 'oauth_grant_revoked', membershipId: grant.membershipId,
        detail: { grant_id: grant.id, reason: 'revoked', by: 'application', sessions_ended: sessions.length },
      });
      return sessions;
    });
    await deps.sessions.dropCopies(found.organisationId, ended);
    return;
  }
  const parsed = parseSessionToken(input.token);
  if (!parsed) return;
  const row = await inTransaction(control, {}, (db) => sessionRepo.resolveDeveloperByTokenHash(db, parsed.hash), { readOnly: true });
  if (row === undefined || row.id !== parsed.sessionId) return;
  if (row.credentialId !== null) {
    if (input.clientId !== row.credentialId) return;
  } else {
    const grant = await inTransaction(control, { organisationId: row.organisationId }, (db) => oauthGrantRepo.findById(db, row.grantId!), { readOnly: true });
    if (grant === undefined || input.clientId !== grant.clientId) return;
    const client = await findClient(deps, grant.clientId);
    if (client !== undefined) authenticate(client, input.clientSecret);
  }
  const revoked = await inTransaction(control, { organisationId: row.organisationId }, (db) => sessionRepo.revoke(db, row.id));
  if (revoked) await deps.sessions.dropCopies(row.organisationId, [row.id]);
}

// ----------------------------------------------------------------------------- registration (RFC 7591)

const REGISTERED_GRANTS = new Set(['authorization_code', 'refresh_token', DEVICE_GRANT]);

export async function registerClient(deps: AuthDeps, input: {
  clientName?: string | undefined; redirectUris: string[]; clientUri?: string | undefined; tokenEndpointAuthMethod?: string | undefined;
  grantTypes?: string[] | undefined; responseTypes?: string[] | undefined;
  client?: { address?: string | undefined; userAgent?: string | undefined } | undefined;
}) {
  const { security } = deps.config;
  const ipHash = deps.guard.addressHash(input.client?.address);
  if (ipHash) await deps.guard.limit('oauth_register_address', ipHash, security.rateLimits.loginAttemptsPerAddress, security.rateLimits.windowSeconds);
  if (input.tokenEndpointAuthMethod !== undefined && input.tokenEndpointAuthMethod !== 'none') {
    throw oauthError('invalid_client_metadata', 'an application that registers itself is public: token_endpoint_auth_method must be none');
  }
  const grantTypes = input.grantTypes ?? ['authorization_code', 'refresh_token'];
  if (!grantTypes.every((g) => REGISTERED_GRANTS.has(g))) throw oauthError('invalid_client_metadata', 'grant_types may be authorization_code, refresh_token and the device code grant');
  const responseTypes = input.responseTypes ?? ['code'];
  if (!responseTypes.every((r) => r === 'code')) throw oauthError('invalid_client_metadata', 'response_types may be code only');
  const redirectUris = [...new Set(input.redirectUris)];
  if (redirectUris.length === 0 || redirectUris.length > 10 || !redirectUris.every((uri) => redirectKind(uri) !== undefined)) {
    throw oauthError('invalid_redirect_uri', 'redirect_uris: one to ten, each https, a loopback address, or a private-use scheme');
  }
  const clientUri = input.clientUri !== undefined && redirectKind(input.clientUri) === 'https' ? input.clientUri : null;
  const name = (input.clientName ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) || 'An application with no name';
  const row = await inTransaction(deps.databases.pool('control'), {}, (db) => oauthRegisteredClientRepo.insert(db, {
    id: uuidv7(), name, redirectUris, clientUri, ipHash: ipHash ?? null,
  }));
  return {
    clientId: row.id, clientName: row.name, redirectUris: row.redirectUris, clientIdIssuedAt: Math.floor(Date.parse(row.registeredAt) / 1000),
    grantTypes, responseTypes, tokenEndpointAuthMethod: 'none' as const,
  };
}

// ----------------------------------------------------------------------------- applications and grants, in Developer › Credentials and tools

const appStatus = (row: OauthApplication): OAuthApplicationView['status'] => (row.revokedAt === null ? 'active' : 'revoked');

function applicationView(row: OauthApplication, ownerName: string): OAuthApplicationView {
  return {
    id: row.id, name: row.name, kind: row.kind, redirectUris: row.redirectUris, scopes: row.scopes as DeveloperScope[], membershipId: row.membershipId,
    ownerName, status: appStatus(row), createdAt: row.createdAt, rotatedAt: row.rotatedAt, revokedAt: row.revokedAt,
  };
}

const grantStatus = (row: OauthGrant): OAuthGrantView['status'] =>
  row.revokedAt !== null ? 'revoked' : Date.parse(row.expiresAt) <= Date.now() ? 'expired' : 'active';

function grantView(row: OauthGrant, ownerName: string): OAuthGrantView {
  return {
    id: row.id, clientKind: row.clientKind, clientId: row.clientId, clientName: row.clientName, applicationId: row.applicationId,
    scopes: row.scopes as DeveloperScope[], flow: row.flow, membershipId: row.membershipId, ownerName, status: grantStatus(row),
    revokedReason: row.revokedReason, createdAt: row.createdAt, expiresAt: row.expiresAt, lastUsedAt: row.lastUsedAt, revokedAt: row.revokedAt,
  };
}

const memberOnly = (ctx: HandlerContext): string => {
  if (ctx.request.membershipId === undefined) throw new AppError('forbidden', 'sign in as a member', { code: 'auth.not_permitted' });
  return ctx.request.membershipId;
};

export async function createApplication(deps: AuthDeps, ctx: HandlerContext, input: {
  name: string; kind: 'confidential' | 'public'; redirectUris: string[]; scopes: DeveloperScope[]; acceptTerms?: true | undefined;
}): Promise<{ application: OAuthApplicationView; secret: string | null }> {
  const membershipId = await demand(deps, ctx, 'developer.use');
  const redirectUris = [...new Set(input.redirectUris)];
  const wrong = redirectUris.find((uri) => redirectKind(uri) === undefined);
  if (wrong !== undefined) {
    throw new AppError('validation', 'each redirect must be https, a loopback address (http://127.0.0.1/…) or an app\'s own scheme (com.example.tool:/…), with no #', {
      code: 'oauth.redirect_not_allowed', details: { redirect: wrong.slice(0, 200) },
    });
  }
  const secret = input.kind === 'confidential' ? issueToken('oauth_app_secret') : undefined;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await requireTerms(db, ctx, membershipId, input.acceptTerms);
    requireScopesAllowed(input.scopes, await rulesIn(db, ctx.request.organisationId!), 'application');
    const row = await oauthApplicationRepo.insert(db, {
      id: uuidv7(), organisationId: ctx.request.organisationId!, membershipId, name: input.name, kind: input.kind,
      secretHash: secret?.hash ?? null, redirectUris, scopes: input.scopes, createdBy: membershipId,
    });
    await recordAuthEvent(db, {
      organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'oauth_application_created', membershipId,
      detail: { application_id: row.id, kind: row.kind, redirect_count: redirectUris.length, scope_count: input.scopes.length,
        may_write: input.scopes.some((s) => s.endsWith(':write')) },
    });
    return { application: applicationView(row, await developerCredentialRepo.ownerName(db, membershipId)), secret: secret?.token ?? null };
  });
}

export async function listApplications(deps: AuthDeps, ctx: HandlerContext, every: boolean) {
  const membershipId = memberOnly(ctx);
  if (every) await demand(deps, ctx, 'developer.manage');
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => oauthApplicationRepo.listWithOwners(db, every ? null : membershipId), { readOnly: true });
  return { applications: rows.map((row) => applicationView(row, row.ownerName)) };
}

const applicationNotFound = (): AppError => new AppError('not_found', 'no such application', { code: 'oauth.application_not_found' });

async function ownOrManagedApplication(deps: AuthDeps, ctx: HandlerContext, applicationId: string, ownerOnly: boolean): Promise<OauthApplication> {
  const membershipId = memberOnly(ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => oauthApplicationRepo.findById(db, applicationId), { readOnly: true });
  if (row === undefined) throw applicationNotFound();
  if (row.membershipId === membershipId) return row;
  if (ownerOnly || !await holds(deps, ctx, 'developer.manage')) throw applicationNotFound();
  return row;
}

export async function revokeApplication(deps: AuthDeps, ctx: HandlerContext, applicationId: string) {
  const row = await ownOrManagedApplication(deps, ctx, applicationId, false);
  const by = ctx.request.membershipId!;
  const { view, ended } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    let current = row;
    let sessions: string[] = [];
    if (row.revokedAt === null) {
      current = (await oauthApplicationRepo.update(db, row.id, { revokedAt: new Date().toISOString(), revokedBy: by, version: row.version + 1 }))!;
      const grants = await oauthGrantRepo.revokeForApplication(db, row.id, by);
      sessions = await revokeGrants(deps, db, grants);
      await recordAuthEvent(db, {
        organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'oauth_application_revoked', membershipId: by,
        detail: { application_id: row.id, owner_membership_id: row.membershipId, grants_ended: grants.length, sessions_ended: sessions.length },
      });
    }
    return { view: applicationView(current, await developerCredentialRepo.ownerName(db, row.membershipId)), ended: sessions };
  });
  await deps.sessions.dropCopies(row.organisationId, ended);
  return { application: view };
}

export async function rotateApplicationSecret(deps: AuthDeps, ctx: HandlerContext, applicationId: string) {
  await demand(deps, ctx, 'developer.use');
  const row = await ownOrManagedApplication(deps, ctx, applicationId, true);
  if (row.revokedAt !== null) throw new AppError('conflict', 'this application is revoked: register a new one', { code: 'oauth.application_revoked' });
  if (row.kind !== 'confidential') throw new AppError('conflict', 'a public application has no secret', { code: 'oauth.application_public' });
  const secret = issueToken('oauth_app_secret');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const updated = (await oauthApplicationRepo.update(db, row.id, { secretHash: secret.hash, rotatedAt: new Date().toISOString(), version: row.version + 1 }))!;
    await recordAuthEvent(db, {
      organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'oauth_application_rotated', membershipId: row.membershipId,
      detail: { application_id: row.id },
    });
    return { application: applicationView(updated, await developerCredentialRepo.ownerName(db, row.membershipId)), secret: secret.token };
  });
}

export async function listGrants(deps: AuthDeps, ctx: HandlerContext, every: boolean) {
  const membershipId = memberOnly(ctx);
  if (every) await demand(deps, ctx, 'developer.manage');
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => oauthGrantRepo.listWithOwners(db, every ? null : membershipId), { readOnly: true });
  return { grants: rows.map((row) => grantView(row, row.ownerName)) };
}

export async function revokeGrant(deps: AuthDeps, ctx: HandlerContext, grantId: string) {
  const membershipId = memberOnly(ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => oauthGrantRepo.findById(db, grantId), { readOnly: true });
  const notFound = () => new AppError('not_found', 'no such signed-in application', { code: 'oauth.grant_not_found' });
  if (row === undefined) throw notFound();
  // A person may always end their own sign-ins; anyone else's needs developer.manage, and is not found otherwise.
  if (row.membershipId !== membershipId && !await holds(deps, ctx, 'developer.manage')) throw notFound();
  const { view, ended } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    let sessions: string[] = [];
    if (await oauthGrantRepo.revoke(db, row.id, 'revoked', membershipId)) {
      sessions = await revokeGrants(deps, db, [row.id]);
      await recordAuthEvent(db, {
        organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'oauth_grant_revoked', membershipId,
        detail: { grant_id: row.id, reason: 'revoked', by: row.membershipId === membershipId ? 'owner' : 'manager', sessions_ended: sessions.length },
      });
    }
    const current = (await oauthGrantRepo.findById(db, row.id))!;
    return { view: grantView(current, await developerCredentialRepo.ownerName(db, row.membershipId)), ended: sessions };
  });
  await deps.sessions.dropCopies(row.organisationId, ended);
  return { grant: view };
}
