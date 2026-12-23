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

import type { RequestHandler } from 'express';
import type { StaffRoute } from '../contracts/admin-portal/staffApi.contract.ts';
import type { PublicRoute } from '../contracts/gateway/publicRoute.contract.ts';
import type { ServiceClient } from '../infra/serviceClient.infra.ts';
import type { Staff } from '../services/admin-portal/deps.service.ts';
import { sessionToken as sessionTokenSchema } from '../contracts/auth/session.contract.ts';
import { resolveBearerSession } from '../contracts/auth/developerCredential.contract.ts';
import { authorise } from '../contracts/policy/decision.contract.ts';
import type { DeveloperRequestRecorder } from '../services/gateway/developerRequests.service.ts';
import { requireComplete, resolveEdgeSession, sessionRequired } from '../services/gateway/forwarding.service.ts';
import { AppError, isAppError } from '../utils/errors.util.ts';
import { sessionTokenOf, staffTokenOf } from './cookies.middleware.ts';
import type { RequestLimiter } from './rateLimit.middleware.ts';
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
export function edgeSession(need: PublicRoute['session'], services: ServiceClient, limiter: RequestLimiter,
  options: { principals?: boolean; writes?: boolean; developer?: DeveloperRouteInfo } = {})
  : RequestHandler {
  return async (req, res, next) => {
    const locals = localsOf(res);
    const bearer = need === 'none' ? undefined : bearerOf(req.headers.authorization);
    if (bearer !== undefined) {
      const who = await services.call(resolveBearerSession, {
        body: { accessToken: bearer, ...(options.writes === true ? { writes: true } : {}) },
      }, { correlationId: locals.correlationId });
      if (who.kind === 'api_client') {
        if (need !== 'complete' || options.principals !== true) throw memberRequired();
        const principal = { sessionId: who.sessionId, organisationId: who.organisationId, servicePrincipalId: who.servicePrincipalId,
          expiresAt: who.expiresAt, token: bearer };
        await limiter.perSession(principal.sessionId);
        await limiter.perOrganisation(principal.organisationId);
        locals.principal = principal;
        locals.log = locals.log.child({ organisationId: principal.organisationId, sessionId: principal.sessionId });
        next();
        return;
      }
      const route = options.developer;
      const started = Date.now();
      if (route?.recorder !== undefined) {
        const recorder = route.recorder;
        res.on('finish', () => {
          const failure = localsOf(res).failure;
          const code = isAppError(failure) ? failure.code : undefined;
          recorder.record({
            organisationId: who.organisationId, credentialId: who.credentialId, membershipId: who.membershipId, route: route.name,
            method: route.method, status: res.statusCode,
            errorCode: code === undefined ? (failure === undefined ? null : 'internal') : ERROR_CODE.test(code) ? code : 'unrecognised',
            durationMs: Date.now() - started, correlationId: locals.correlationId,
            address: locals.client?.address?.slice(0, 64) ?? null, occurredAt: new Date(started).toISOString(),
          });
        });
      }
      locals.log = locals.log.child({ organisationId: who.organisationId, membershipId: who.membershipId, sessionId: who.sessionId });
      if (need !== 'complete' || route === undefined || route.browserOnly) {
        throw new AppError('forbidden', 'a developer credential cannot use this route: do it in Silo in a browser', { code: 'developer.browser_only' });
      }
      if (route.scope === undefined || !who.scopes.includes(route.scope as typeof who.scopes[number])) {
        throw new AppError('forbidden', `this credential does not have the ${route.scope ?? 'needed'} scope: make one that does`, {
          code: 'developer.scope_missing', details: { scope: route.scope ?? 'none' },
        });
      }
      await limiter.perSession(who.sessionId);
      await limiter.perOrganisation(who.organisationId);
      const decision = await services.call(authorise, { body: { permission: 'developer.use' } }, {
        request: { organisationId: who.organisationId, membershipId: who.membershipId, userId: who.userId, sessionId: who.sessionId },
        correlationId: locals.correlationId,
      });
      if (decision.decision !== 'allow') {
        throw new AppError('forbidden', 'you no longer have Developer Mode: an admin can give you the Developer role again', {
          code: 'developer.access_removed',
        });
      }
      const session = {
        sessionId: who.sessionId, userId: who.userId, organisationId: who.organisationId, membershipId: who.membershipId,
        authMethod: 'developer' as const, mfa: who.mfa, idleExpiresAt: who.idleExpiresAt, absoluteExpiresAt: who.absoluteExpiresAt,
        token: bearer, developer: { credentialId: who.credentialId, scopes: who.scopes },
      };
      requireComplete(session);
      locals.session = session;
      next();
      return;
    }
    const token = sessionTokenOf(req.headers.cookie);
    if (token !== undefined) locals.token = token;
    if (need !== 'none') {
      if (token === undefined) throw sessionRequired();
      const session = await resolveEdgeSession(services, token, 'http_request', { correlationId: locals.correlationId, writes: options.writes === true });
      if (need === 'complete') requireComplete(session);
      await limiter.perSession(session.sessionId);
      await limiter.perOrganisation(session.organisationId);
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
