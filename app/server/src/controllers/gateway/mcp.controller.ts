// D425: the ontology as an API for AI agents and code. Two doors at the public origin, beside the REST API:
//
// - POST /api/mcp: the Model Context Protocol (services/gateway/mcp.service.ts), for a bearer access session only (spec
//   60.5: never a browser, never a cookie): an API client's, or a person's through a developer credential or an OAuth
//   grant (ENG-723), which an MCP client gets by signing in itself: a 401 names the protected resource metadata (RFC 9728,
//   controllers/gateway/oauth), which names Silo as the authorisation server. A person's tool call is refused on a
//   browser-only route or outside the session's scopes, and kept in the request history as a REST call is. Each tool
//   calls a public route as the REST API does: the
//   route's own input schemas, the route's permission decided by the policy service for the client's principal (a route
//   with neither a permission nor a service deciding is refused to a principal, as at the edge), the forward with the
//   principal's context, and the reply checked against the route's schema. A write re-resolves the session as a write, so
//   an organisation's paused writes refuse it. GET and DELETE answer 405: there is no event stream and no session to end.
// - GET /api/v1/developer/typescript-sdk: the typed SDK (services/gateway/sdk.service.ts) for the model as the caller
//   (a person, or an API client) may see it, as a file.

import type { Express, RequestHandler, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { EdgeContext, EdgePrincipal, EdgeSession, PublicRoute } from '../../contracts/gateway/publicRoute.contract.ts';
import { jsonBody } from '../../middleware/body.middleware.ts';
import { apiClientOnly, jsonOnly, sameSiteOrClient } from '../../middleware/crossSite.middleware.ts';
import { limitPerAddress, limitSession } from '../../middleware/rateLimit.middleware.ts';
import { TYPESCRIPT_SDK_PATH } from '../../contracts/gateway/sideEndpoints.contract.ts';
import { localsOf, requestLog } from '../../middleware/request.middleware.ts';
import {
  addressRefusal, bearerOf, browserOnlyRefusal, userAgentOf, developerSessionOf, edgeSession, historyCode, limitDeveloper, requireDeveloperUse, scopeMissing,
  type DeveloperBearer,
} from '../../middleware/session.middleware.ts';
import { refusalError, resolveBearerSession } from '../../contracts/auth/developerCredential.contract.ts';
import { addressAllowed } from '../../utils/cidr.util.ts';
import { routeScope } from '../../contracts/gateway/developerScopes.contract.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { mcpChallenge } from './oauth.controller.ts';
import { checkedReply, issuesOf } from '../../middleware/validate.middleware.ts';
import { authoriseRoute, forwardRoute, resolveEdgePrincipal } from '../../services/gateway/forwarding.service.ts';
import { handleMessage, MCP_VERSIONS, type RouteCall } from '../../services/gateway/mcp.service.ts';
import { readModel, typescriptSdk } from '../../services/gateway/sdk.service.ts';
import { AppError, ContractViolation, type Issue } from '../../utils/errors.util.ts';
import type { EdgeDeps } from './edge.controller.ts';

const MCP_BODY_BYTES = 256 * 1024;

/** A public route called by name as the REST API calls it, as this session or principal. */
function routeCaller(deps: EdgeDeps, res: Response,
  who: { session?: EdgeSession; principal?: EdgePrincipal; token?: string; bearer?: DeveloperBearer }): RouteCall {
  const byName = new Map(deps.routes.map((r) => [r.name, r]));
  const locals = localsOf(res);
  return async (name, raw) => {
    const route: PublicRoute | undefined = byName.get(name);
    if (route === undefined) throw new AppError('internal', 'a tool names a route Silo does not have', { code: 'mcp.route_unknown' });
    // An API client reaches only a route whose permission the policy service decides, or whose service decides (as at the edge).
    if (who.principal !== undefined && route.permission === undefined && route.decidedByService === undefined) {
      throw new AppError('forbidden', 'an API client cannot use this', { code: 'gateway.member_required' });
    }
    const input: Record<string, unknown> = {};
    const issues: Issue[] = [];
    for (const [part, value] of [['params', raw.params ?? {}], ['query', raw.query ?? {}], ['body', raw.body]] as const) {
      const parsed = (route as unknown as Record<string, { safeParse(v: unknown): { success: boolean; data?: unknown; error?: never } }>)[part]!.safeParse(value);
      if (parsed.success) input[part] = parsed.data;
      else issues.push(...issuesOf(part, parsed.error!));
    }
    if (issues.length > 0) throw new ContractViolation('the request does not match its contract', 'contract.request_invalid', issues);
    let principal = who.principal;
    // A write as the session's write: a paused organisation refuses it.
    if (principal !== undefined && route.writes === true && who.token !== undefined) {
      principal = await resolveEdgePrincipal(deps.services, who.token, { correlationId: locals.correlationId, writes: true, paying: route.paying });
    }
    const developer = who.session?.developer;
    const started = Date.now();
    const record = (failure: unknown): void => {
      if (developer === undefined || who.session === undefined) return;
      deps.developerRequests?.record({
        organisationId: who.session.organisationId!, credentialId: developer.credentialId, grantId: developer.grantId,
        membershipId: who.session.membershipId!, route: route.name, method: route.method,
        status: failure === undefined ? 200 : isAppError(failure) ? failure.httpStatus : 500, errorCode: historyCode(failure),
        durationMs: Date.now() - started, correlationId: locals.correlationId, address: locals.client?.address?.slice(0, 64) ?? null,
        userAgent: userAgentOf(locals.client?.userAgent),
        occurredAt: new Date(started).toISOString(),
      });
    };
    try {
      // A person's session reaches what it would at the edge: only from an address the organisation and the credential
      // allow, never once the organisation's controls refuse it, never a browser-only route, never outside its scopes, and
      // within the organisation's Developer Mode limits (ENG-725, ENG-726).
      if (developer !== undefined && who.bearer !== undefined) {
        const bearer = who.bearer;
        if (!addressAllowed(locals.client?.address, [bearer.controls.ipAllow, bearer.controls.credentialIpAllow])) throw addressRefusal();
        if (bearer.refusal !== null) throw refusalError(bearer.refusal);
        if (route.browserOnly) throw browserOnlyRefusal();
        const scope = routeScope(route);
        if (scope === undefined || !developer.scopes.includes(scope)) throw scopeMissing(scope);
        await limitDeveloper(deps.limiter, bearer, res, randomUUID());
        if (route.writes === true && who.token !== undefined) {
          const again = await deps.services.call(resolveBearerSession, {
            body: { accessToken: who.token, writes: true, ...(route.paying ? { paying: true } : {}) },
          }, { correlationId: locals.correlationId });
          if (again.kind === 'developer' && again.refusal !== null) throw refusalError(again.refusal);
        }
      }
      const actor = (who.session ?? principal)!;
      await authoriseRoute(deps.services, route, input as never, actor, { correlationId: locals.correlationId });
      const ctx: EdgeContext = { session: who.session as never, principal, client: locals.client! };
      const forwarded = await forwardRoute(deps.services, route, input as never, ctx, {
        correlationId: locals.correlationId,
        // Each call its own: a keyed route is never replayed from an earlier tool call.
        idempotencyKey: `mcp_${randomUUID().replaceAll('-', '')}`,
      });
      const reply = checkedReply(route.response, forwarded.body, locals.log, 'a tool\'s route response');
      record(undefined);
      return reply;
    } catch (error) {
      record(error);
      throw error;
    }
  };
}

function mcp(deps: EdgeDeps): RequestHandler {
  return async (req, res) => {
    const locals = localsOf(res);
    const asked = req.headers['mcp-protocol-version'];
    if (typeof asked === 'string' && !(MCP_VERSIONS as readonly string[]).includes(asked)) {
      res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `protocol version ${asked.slice(0, 40)} is not spoken here; ${MCP_VERSIONS.join(', ')} are` } });
      return;
    }
    let token: string | undefined;
    try {
      token = bearerOf(req.headers.authorization);
    } catch (error) {
      res.setHeader('www-authenticate', mcpChallenge(deps.publicOrigin));
      throw error;
    }
    if (token === undefined) {
      // Where an MCP client finds how to sign in (RFC 9728 5.1, MCP authorization).
      res.setHeader('www-authenticate', mcpChallenge(deps.publicOrigin));
      throw new AppError('unauthenticated', 'sign in: send an access token as a bearer token', { code: 'gateway.session_required' });
    }
    const who = await deps.services.call(resolveBearerSession, { body: { accessToken: token } }, { correlationId: locals.correlationId })
      .catch((error: unknown) => {
        if (isAppError(error) && error.category === 'unauthenticated') res.setHeader('www-authenticate', mcpChallenge(deps.publicOrigin));
        throw error;
      });
    await limitSession(deps.limiter, res, who.sessionId, who.organisationId);
    let caller: RouteCall;
    if (who.kind === 'api_client') {
      const principal = await resolveEdgePrincipal(deps.services, token, { correlationId: locals.correlationId });
      locals.principal = principal;
      locals.log = locals.log.child({ organisationId: principal.organisationId, sessionId: principal.sessionId });
      caller = routeCaller(deps, res, { principal, token });
    } else {
      await requireDeveloperUse(deps.services, who, locals.correlationId);
      const session = developerSessionOf(who, token);
      locals.session = session;
      locals.log = locals.log.child({ organisationId: who.organisationId, membershipId: who.membershipId, sessionId: who.sessionId });
      caller = routeCaller(deps, res, { session, token, bearer: who });
    }
    const reply = await handleMessage(req.body, caller, { version: deps.config.release });
    if (reply === undefined) {
      res.status(202).end();
      return;
    }
    res.status(200).json(reply);
  };
}

function sdk(deps: EdgeDeps): RequestHandler {
  return async (_req, res) => {
    const locals = localsOf(res);
    const who = locals.principal !== undefined ? { principal: locals.principal } : { session: locals.session as EdgeSession };
    const model = await readModel(routeCaller(deps, res, who));
    const organisationId = (locals.principal ?? (locals.session as EdgeSession)).organisationId!;
    const source = typescriptSdk(model, { origin: deps.publicOrigin, organisationId, generatedAt: new Date().toISOString() });
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="silo.ts"');
    res.status(200).send(source);
  };
}

export function mountMcp(app: Express, deps: EdgeDeps): void {
  const { config, limiter, services } = deps;
  const log = requestLog(deps.logger, { id: 'mcp', method: 'POST', event: 'gateway.request', message: 'request' });
  app.post('/api/mcp', log, apiClientOnly(), limitPerAddress(limiter, config.http.trustProxyHops), jsonOnly(), jsonBody(Math.min(MCP_BODY_BYTES, config.http.maxBodyBytes)), mcp(deps));
  for (const method of ['get', 'delete'] as const) {
    app[method]('/api/mcp', (_req, res) => {
      res.setHeader('allow', 'POST');
      res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'POST one JSON-RPC message: Silo\'s MCP server is stateless and sends no event stream' } });
    });
  }
  app.get(TYPESCRIPT_SDK_PATH,
    requestLog(deps.logger, { id: 'typescriptSdk', method: 'GET', event: 'gateway.request', message: 'request' }),
    sameSiteOrClient(deps.publicOrigin), limitPerAddress(limiter, config.http.trustProxyHops),
    edgeSession('complete', services, limiter, { principals: true }), sdk(deps));
}
