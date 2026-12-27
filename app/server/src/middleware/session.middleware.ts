// Who is signed in, on the browser-facing listeners.
//
// The public API (spec 60.3): the session from the cookie, resolved by the auth service
// as the person's activity (it refuses an unknown, revoked or expired one); an
// MFA-pending session reaches only the MFA routes (spec 55.4); a route that writes is refused
// while the organisation's writes are paused (spec 6.4; auth checks it with the session); then
// the rate limit per session. The browser can send any header it likes; none of them becomes identity.
//
// The staff console (spec 13.3): the staff session from its own cookie, resolved now, so a
// suspended or removed member of staff is signed out on their next request; then the rate
// limit per staff session.
//
// The token is kept either way: the public API ends the session a sign-in replaces, and
// the staff console's sign-out names it.

import type { RequestHandler, Response } from 'express';
import type { StaffRoute } from '../contracts/admin-portal/staffApi.contract.ts';
import type { EdgeSession, PublicRoute } from '../contracts/gateway/publicRoute.contract.ts';
import type { ServiceClient } from '../infra/serviceClient.infra.ts';
import type { Staff } from '../services/admin-portal/deps.service.ts';
import { sessionToken as sessionTokenSchema } from '../contracts/auth/session.contract.ts';
import { refusalError, resolveBearerSession, type BearerSessionView } from '../contracts/auth/developerCredential.contract.ts';
import { EVERY_TOKEN_ROUTES } from '../contracts/gateway/developerScopes.contract.ts';
import { authorise } from '../contracts/policy/decision.contract.ts';
import type { DeveloperRequestRecorder } from '../services/gateway/developerRequests.service.ts';
import { requireComplete, resolveEdgeSession, sessionRequired } from '../services/gateway/forwarding.service.ts';
import { AppError, isAppError } from '../utils/errors.util.ts';
import { sessionTokenOf, staffTokenOf } from './cookies.middleware.ts';
import { addressAllowed } from '../utils/cidr.util.ts';
import { limitSession, showWindow, type EdgeLimiter, type InFlightBound, type RequestLimiter } from './rateLimit.middleware.ts';
import { localsOf } from './request.middleware.ts';

/** The token of an Authorization: Bearer header, if there is one. */
export function bearerOf(header: string | undefined): string | undefined {
  if (header === undefined || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length).trim();
  if (!sessionTokenSchema.safeParse(token).success) {
    throw new AppError('unauthenticated', 'the access token is not valid; exchange the client secret again', { code: 'auth.session_invalid' });
  }
  return token;
}

/** What a developer credential's request needs to know of its route (ENG-722). */
export interface DeveloperRouteInfo {
  /** The route's name and method, for the request history. */
  name: string;
  method: PublicRoute['method'];
  /** Never through a credential (PublicRoute.browserOnly). */
  browserOnly: boolean;
  /** The scope the route belongs to; undefined for a service with no area, which no credential reaches. */
  scope: string | undefined;
  recorder?: DeveloperRequestRecorder | undefined;
}

/** An error code as the request history keeps it. */
const ERROR_CODE = /^[a-z][a-z0-9_.]{0,119}$/;

const memberRequired = (): AppError =>
  new AppError('forbidden', 'an API client cannot use this route: it acts for a signed-in person', { code: 'gateway.member_required' });

/**
 * principals: whether an API client may call the route (a complete session's route that
 * names a permission or lets the forwarded service decide); never a person's own records
 * or session routes. writes: the route writes in the organisation (PublicRoute.writes).
 * developer: the route as a developer credential's session sees it (ENG-722); without it, no credential reaches the route.
 *
 * A bearer token is an API client's access session or a person's through a developer credential. A developer session is
 * the person's own session, so the route sees the person, narrowed: refused on a browser-only route, on a route outside
 * the credential's scopes, and once the person no longer holds developer.use. Each such request
 * is noted for the request history when its response finishes, refused ones included.
 */
export type DeveloperBearer = Extract<BearerSessionView, { kind: 'developer' }>;

/** How long a developer request holds its slot in flight at most, if its response never closes (a replica lost). */
const IN_FLIGHT_LEASE_MS = 15 * 60_000;

/**
 * A person's developer session (a credential's, ENG-722, or an OAuth grant's, ENG-723) admitted to a route, here and in
 * the MCP server: noted for the request history when the response finishes, refused ones included; refused from an
 * address the organisation or the credential does not allow (ENG-725), on a browser-only route (and one that needs less
 * than a complete session), outside its scopes, and once the person no longer holds developer.use; then limited as any
 * session is, and by the organisation's Developer Mode limits: requests per minute and in flight. Returns the session as
 * the route sees it.
 */
export async function admitDeveloper(services: ServiceClient, limiter: EdgeLimiter, who: DeveloperBearer, bearer: string,
  route: DeveloperRouteInfo | undefined, res: Response, complete = true): Promise<EdgeSession> {
  const locals = localsOf(res);
  const started = Date.now();
  if (route?.recorder !== undefined) {
    const recorder = route.recorder;
    res.on('finish', () => {
      recorder.record({
        organisationId: who.organisationId, credentialId: who.credentialId, grantId: who.grantId, membershipId: who.membershipId,
        route: route.name, method: route.method, status: res.statusCode, errorCode: historyCode(localsOf(res).failure),
        durationMs: Date.now() - started, correlationId: locals.correlationId,
        address: locals.client?.address?.slice(0, 64) ?? null, userAgent: userAgentOf(locals.client?.userAgent),
        occurredAt: new Date(started).toISOString(),
      });
    });
  }
  locals.log = locals.log.child({ organisationId: who.organisationId, membershipId: who.membershipId, sessionId: who.sessionId });
  if (!addressAllowed(locals.client?.address, [who.controls.ipAllow, who.controls.credentialIpAllow])) throw addressRefusal();
  if (who.refusal !== null) throw refusalError(who.refusal);
  if (!complete || route === undefined || route.browserOnly) throw browserOnlyRefusal();
  if (!EVERY_TOKEN_ROUTES.has(route.name) && (route.scope === undefined || !who.scopes.includes(route.scope as typeof who.scopes[number]))) {
    throw scopeMissing(route.scope);
  }
  await limitSession(limiter, res, who.sessionId, who.organisationId);
  await limitDeveloper(limiter, who, res, locals.correlationId);
  await requireDeveloperUse(services, who, locals.correlationId);
  return developerSessionOf(who, bearer);
}

/**
 * The organisation's Developer Mode limits (ENG-725), where it set them: requests per minute for its credentials and
 * signed-in tools together, for the person and for the credential or sign-in, each window shown; then a slot in flight
 * per credential or sign-in and per person, given back when the response closes.
 */
export async function limitDeveloper(limiter: EdgeLimiter, who: DeveloperBearer, res: Response, requestId: string): Promise<void> {
  const { requestsPerMinute: rpm, concurrent } = who.controls;
  const own = who.credentialId !== null ? { kind: 'credential' as const, id: who.credentialId } : { kind: 'grant' as const, id: who.grantId! };
  if (rpm.organisation !== null) showWindow(res, await limiter.perDeveloper('developer_organisation', who.organisationId, rpm.organisation));
  if (rpm.person !== null) showWindow(res, await limiter.perDeveloper('developer_person', who.membershipId, rpm.person));
  if (rpm.credential !== null) showWindow(res, await limiter.perDeveloper('developer_credential', own.id, rpm.credential));
  const bounds: InFlightBound[] = [];
  if (concurrent.credential !== null) bounds.push({ kind: own.kind, subjectId: own.id, max: concurrent.credential });
  if (concurrent.person !== null) bounds.push({ kind: 'person', subjectId: who.membershipId, max: concurrent.person });
  if (bounds.length === 0) return;
  const release = await limiter.holdInFlight(who.organisationId, requestId, bounds, IN_FLIGHT_LEASE_MS);
  res.once('close', () => { release().catch(() => undefined); });
}

/** The refusal of a developer session from an address the organisation or its credential does not allow (ENG-725). */
export function addressRefusal(): AppError {
  return new AppError('forbidden', 'this credential may not be used from this address: an admin sets the addresses allowed in Settings, Developer Mode', {
    code: 'developer.ip_not_allowed',
  });
}

/** Refused once the person no longer holds developer.use: the policy service decides on every request. */
export async function requireDeveloperUse(services: ServiceClient, who: DeveloperBearer, correlationId: string): Promise<void> {
  const decision = await services.call(authorise, { body: { permission: 'developer.use' } }, {
    request: { organisationId: who.organisationId, membershipId: who.membershipId, userId: who.userId, sessionId: who.sessionId },
    correlationId,
  });
  if (decision.decision !== 'allow') {
    throw new AppError('forbidden', 'you no longer have Developer Mode: an admin can give you the Developer role again', {
      code: 'developer.access_removed',
    });
  }
}

/** A developer bearer as the session a route sees: the person's own, carrying its credential or grant and scopes. */
export function developerSessionOf(who: DeveloperBearer, bearer: string): EdgeSession {
  const session: EdgeSession = {
    sessionId: who.sessionId, userId: who.userId, organisationId: who.organisationId, membershipId: who.membershipId,
    authMethod: 'developer', mfa: who.mfa, idleExpiresAt: who.idleExpiresAt, absoluteExpiresAt: who.absoluteExpiresAt,
    token: bearer, developer: { credentialId: who.credentialId, grantId: who.grantId, scopes: who.scopes },
  };
  requireComplete(session);
  return session;
}

/** The refusal of a developer session on a route outside its scopes, at the edge and in the MCP server. */
export function scopeMissing(scope: string | undefined): AppError {
  return new AppError('forbidden', `this credential does not have the ${scope ?? 'needed'} scope: make one that does`, {
    code: 'developer.scope_missing', details: { scope: scope ?? 'none' },
  });
}

/** The refusal of a developer session on a browser-only route. */
export function browserOnlyRefusal(): AppError {
  return new AppError('forbidden', 'a developer credential cannot use this route: do it in Silo in a browser', { code: 'developer.browser_only' });
}

/** The client's User-Agent as the request history keeps it (ENG-726): at most 200 characters, none if empty. */
export function userAgentOf(userAgent: string | undefined): string | null {
  const kept = userAgent?.trim().slice(0, 200);
  return kept === undefined || kept === '' ? null : kept;
}

/** An error code as the request history keeps it. */
export function historyCode(failure: unknown): string | null {
  if (failure === undefined) return null;
  const code = isAppError(failure) ? failure.code : undefined;
  return code === undefined ? 'internal' : ERROR_CODE.test(code) ? code : 'unrecognised';
}

export function edgeSession(need: PublicRoute['session'], services: ServiceClient, limiter: EdgeLimiter,
  options: { principals?: boolean; writes?: boolean; paying?: boolean; developer?: DeveloperRouteInfo } = {})
  : RequestHandler {
  return async (req, res, next) => {
    const locals = localsOf(res);
    const bearer = need === 'none' ? undefined : bearerOf(req.headers.authorization);
    if (bearer !== undefined) {
      const who = await services.call(resolveBearerSession, {
        body: { accessToken: bearer, ...(options.writes === true ? { writes: true } : {}), ...(options.paying === true ? { paying: true } : {}) },
      }, { correlationId: locals.correlationId });
      if (who.kind === 'api_client') {
        if (need !== 'complete' || options.principals !== true) throw memberRequired();
        const principal = { sessionId: who.sessionId, organisationId: who.organisationId, servicePrincipalId: who.servicePrincipalId,
          expiresAt: who.expiresAt, token: bearer };
        await limitSession(limiter, res, principal.sessionId, principal.organisationId);
        locals.principal = principal;
        locals.log = locals.log.child({ organisationId: principal.organisationId, sessionId: principal.sessionId });
        next();
        return;
      }
      const session = await admitDeveloper(services, limiter, who, bearer, options.developer, res, need === 'complete');
      locals.session = session;
      next();
      return;
    }
    const token = sessionTokenOf(req.headers.cookie);
    if (token !== undefined) locals.token = token;
    if (need !== 'none') {
      if (token === undefined) throw sessionRequired();
      const session = await resolveEdgeSession(services, token, 'http_request', {
        correlationId: locals.correlationId, writes: options.writes === true, paying: options.paying === true,
      });
      if (need === 'complete') requireComplete(session);
      await limitSession(limiter, res, session.sessionId, session.organisationId);
      locals.session = session;
      locals.log = locals.log.child({ organisationId: session.organisationId, membershipId: session.membershipId, sessionId: session.sessionId });
    }
    next();
  };
}

export function staffSession(access: StaffRoute['access'], resolve: (token: string | undefined) => Promise<Staff>, limiter: RequestLimiter)
  : RequestHandler {
  return async (req, res, next) => {
    const locals = localsOf(res);
    const token = staffTokenOf(req.headers.cookie);
    if (token !== undefined) locals.token = token;
    if (access.kind !== 'public') {
      const staff = await resolve(token);
      await limiter.perSession(staff.sessionKey);
      locals.staff = staff;
      locals.log = locals.log.child({ resourceType: 'operator', resourceId: staff.operator.id });
    }
    next();
  };
}
