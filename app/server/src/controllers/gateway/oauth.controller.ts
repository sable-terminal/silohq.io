// Developer Mode's OAuth 2.0 endpoints at the public origin (ENG-723, contracts/auth/developerOAuth.contract.ts). They
// speak OAuth's own shapes, not the JSON API's, so they are mounted here rather than in the route table:
//
// - POST /api/v1/oauth/token (RFC 6749 3.2): a form; the client's id and secret by HTTP Basic or in the form, never both.
//   Answers carry Cache-Control: no-store; refusals are { error, error_description } (RFC 6749 5.2), invalid_client a 401.
//   A resource (RFC 8707) must be this origin's.
// - POST /api/v1/oauth/revoke (RFC 7009): a form; always 200 unless the client fails to prove itself.
// - POST /api/v1/oauth/device_authorization (RFC 8628 3.1): a form; the person goes to /oauth/device/ to type the code.
// - POST /api/v1/oauth/register (RFC 7591): JSON; a public client for an AI tool, which a person then lets in.
// - GET /.well-known/oauth-authorization-server (RFC 8414) and /.well-known/oauth-protected-resource[/api/mcp]
//   (RFC 9728, which MCP clients read first): public documents, readable from any origin.
//
// None of them is for a browser: code and AI tools call them (spec 60.5), so a browser's request is refused and no
// cross-origin request is answered. The consent page (/oauth/authorize/) and the device page (/oauth/device/) are the web
// client's, behind sign-in, and call the JSON routes in developerRoutes.contract.ts.

import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { DEVELOPER_SCOPES } from '../../contracts/auth/developerCredential.contract.ts';
import { issueOAuthToken, registerOAuthClient, revokeOAuthToken, startDeviceAuthorisation } from '../../contracts/auth/developerOAuth.contract.ts';
import { clientOf } from '../../contracts/gateway/sessions.contract.ts';
import { jsonBody } from '../../middleware/body.middleware.ts';
import { apiClientOnly } from '../../middleware/crossSite.middleware.ts';
import { limitPerAddress } from '../../middleware/rateLimit.middleware.ts';
import { localsOf, requestLog } from '../../middleware/request.middleware.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import type { EdgeDeps } from './edge.controller.ts';

export const OAUTH_PATHS = {
  token: '/api/v1/oauth/token',
  revoke: '/api/v1/oauth/revoke',
  device: '/api/v1/oauth/device_authorization',
  register: '/api/v1/oauth/register',
  authorise: '/oauth/authorize/',
  devicePage: '/oauth/device/',
  serverMetadata: '/.well-known/oauth-authorization-server',
  resourceMetadata: '/.well-known/oauth-protected-resource',
} as const;
export const MCP_PATH = '/api/mcp';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const FORM_BYTES = 16 * 1024;

/** The authorisation server's metadata (RFC 8414). */
export function serverMetadata(origin: string): Record<string, unknown> {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${OAUTH_PATHS.authorise}`,
    token_endpoint: `${origin}${OAUTH_PATHS.token}`,
    revocation_endpoint: `${origin}${OAUTH_PATHS.revoke}`,
    device_authorization_endpoint: `${origin}${OAUTH_PATHS.device}`,
    registration_endpoint: `${origin}${OAUTH_PATHS.register}`,
    scopes_supported: DEVELOPER_SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials', DEVICE_GRANT],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    code_challenge_methods_supported: ['S256'],
  };
}

/** A protected resource's metadata (RFC 9728): the whole API, or the MCP server. */
export function resourceMetadata(origin: string, resource: string): Record<string, unknown> {
  return {
    resource, authorization_servers: [origin], scopes_supported: DEVELOPER_SCOPES, bearer_methods_supported: ['header'], resource_name: 'Silo',
  };
}

/** Where an MCP client finds how to sign in, in a 401's WWW-Authenticate (RFC 9728 5.1). */
export const mcpChallenge = (origin: string): string =>
  `Bearer realm="silo", resource_metadata="${origin}${OAUTH_PATHS.resourceMetadata}${MCP_PATH}"`;

const formField = (body: unknown, name: string): string | undefined => {
  const value = (body as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
};

/** The client's id and secret from HTTP Basic (RFC 6749 2.3.1: each form-urlencoded) or the form, never both. */
function clientCredentials(req: Request): { clientId?: string; clientSecret?: string; basic: boolean } {
  const header = req.headers.authorization;
  const formId = formField(req.body, 'client_id');
  const formSecret = formField(req.body, 'client_secret');
  if (header === undefined) return { ...(formId !== undefined ? { clientId: formId } : {}), ...(formSecret !== undefined ? { clientSecret: formSecret } : {}), basic: false };
  if (!header.startsWith('Basic ')) throw new AppError('validation', 'client authentication is HTTP Basic or the form', { code: 'oauth.invalid_client' });
  if (formSecret !== undefined) throw new AppError('validation', 'send the client secret one way, not two', { code: 'oauth.invalid_request' });
  const decoded = Buffer.from(header.slice('Basic '.length).trim(), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) throw new AppError('unauthenticated', 'HTTP Basic must be client_id:client_secret', { code: 'oauth.invalid_client' });
  let clientId: string;
  let clientSecret: string;
  try {
    clientId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, ' '));
    clientSecret = decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, ' '));
  } catch {
    throw new AppError('unauthenticated', 'HTTP Basic must be client_id:client_secret, each form-urlencoded', { code: 'oauth.invalid_client' });
  }
  if (formId !== undefined && formId !== clientId) throw new AppError('validation', 'client_id differs from HTTP Basic\'s', { code: 'oauth.invalid_request' });
  return { clientId, clientSecret, basic: true };
}

/** An error in OAuth's shape: oauth.<error> codes as they are, anything else as the nearest OAuth error. */
function oauthFailure(error: unknown, res: Response, basic: boolean): void {
  const locals = localsOf(res);
  locals.failure = error;
  res.setHeader('cache-control', 'no-store');
  if (isAppError(error) && error.code.startsWith('oauth.')) {
    const code = error.code.slice('oauth.'.length);
    if (code === 'invalid_client') res.setHeader('www-authenticate', basic ? 'Basic realm="silo"' : 'Bearer realm="silo"');
    res.status(code === 'invalid_client' ? 401 : 400).json({ error: code, error_description: error.message });
    return;
  }
  if (isAppError(error) && error.category === 'rate_limited') {
    if (error.retryAfterSeconds !== undefined) res.setHeader('retry-after', String(error.retryAfterSeconds));
    res.status(429).json({ error: 'slow_down', error_description: 'too many requests; wait and try again' });
    return;
  }
  if (isAppError(error) && error.httpStatus < 500) {
    res.status(400).json({ error: 'invalid_request', error_description: error.message });
    return;
  }
  locals.log.failure('an OAuth request failed', error, { event: 'gateway.oauth_failed' });
  res.status(error instanceof AppError && error.httpStatus === 503 ? 503 : 500)
    .json({ error: 'server_error', error_description: 'Silo could not answer; try again' });
}

function handled(run: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res) => {
    let basic = false;
    void (async () => {
      try {
        basic = (req.headers.authorization ?? '').startsWith('Basic ');
        await run(req, res);
      } catch (error) {
        oauthFailure(error, res, basic);
      }
    })();
  };
}

/** A form body only (application/x-www-form-urlencoded), as OAuth sends it. */
function formOnly(): RequestHandler[] {
  const parse = express.urlencoded({ extended: false, limit: FORM_BYTES, parameterLimit: 30 });
  return [
    (req, res, next) => {
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) {
        oauthFailure(new AppError('validation', 'send the request as application/x-www-form-urlencoded', { code: 'oauth.invalid_request' }), res, false);
        return;
      }
      parse(req, res, (error?: unknown) => {
        if (error !== undefined) oauthFailure(new AppError('validation', 'the form could not be read', { code: 'oauth.invalid_request' }), res, false);
        else next();
      });
    },
  ];
}

/** The origin a resource indicator must name (RFC 8707): this one, its API or its MCP server. */
function checkResource(origin: string, resource: string | undefined): void {
  if (resource === undefined) return;
  let url: URL | undefined;
  try {
    url = new URL(resource);
  } catch {
    url = undefined;
  }
  if (url === undefined || url.origin !== origin || url.hash !== '') {
    throw new AppError('validation', `resource must be ${origin} or a path of it`, { code: 'oauth.invalid_target' });
  }
}

export function mountOAuth(app: Express, deps: EdgeDeps): void {
  const { config, limiter, services, publicOrigin } = deps;
  const log = (id: string, method: 'GET' | 'POST') => requestLog(deps.logger, { id, method, event: 'gateway.request', message: 'request' });
  const front = [apiClientOnly(), limitPerAddress(limiter, config.http.trustProxyHops)];

  app.post(OAUTH_PATHS.token, log('oauthToken', 'POST'), ...front, ...formOnly(), handled(async (req, res) => {
    const locals = localsOf(res);
    const body = req.body as Record<string, unknown>;
    const credentials = clientCredentials(req);
    checkResource(publicOrigin, formField(body, 'resource'));
    const field = (name: string) => {
      const value = formField(body, name);
      return value === undefined ? {} : { [name.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())]: value };
    };
    const issued = await services.call(issueOAuthToken, {
      body: {
        grantType: formField(body, 'grant_type') ?? '', ...field('code'), ...field('redirect_uri'), ...field('code_verifier'),
        ...field('refresh_token'), ...field('device_code'), ...field('scope'),
        ...(credentials.clientId !== undefined ? { clientId: credentials.clientId } : {}),
        ...(credentials.clientSecret !== undefined ? { clientSecret: credentials.clientSecret } : {}),
        client: clientOf(locals.client!),
      },
    }, { correlationId: locals.correlationId });
    res.setHeader('cache-control', 'no-store');
    res.setHeader('pragma', 'no-cache');
    res.status(200).json({
      access_token: issued.accessToken, token_type: issued.tokenType, expires_in: issued.expiresIn,
      ...(issued.refreshToken !== undefined ? { refresh_token: issued.refreshToken } : {}),
      ...(issued.scope !== '' ? { scope: issued.scope } : {}),
    });
  }));

  app.post(OAUTH_PATHS.revoke, log('oauthRevoke', 'POST'), ...front, ...formOnly(), handled(async (req, res) => {
    const locals = localsOf(res);
    const credentials = clientCredentials(req);
    const token = formField(req.body, 'token');
    if (token === undefined || token === '') throw new AppError('validation', 'send the token to revoke', { code: 'oauth.invalid_request' });
    const hint = formField(req.body, 'token_type_hint');
    await services.call(revokeOAuthToken, {
      body: {
        token: token.slice(0, 300), ...(hint !== undefined ? { tokenTypeHint: hint.slice(0, 40) } : {}),
        ...(credentials.clientId !== undefined ? { clientId: credentials.clientId } : {}),
        ...(credentials.clientSecret !== undefined ? { clientSecret: credentials.clientSecret } : {}),
        client: clientOf(locals.client!),
      },
    }, { correlationId: locals.correlationId });
    res.setHeader('cache-control', 'no-store');
    res.status(200).end();
  }));

  app.post(OAUTH_PATHS.device, log('oauthDeviceAuthorisation', 'POST'), ...front, ...formOnly(), handled(async (req, res) => {
    const locals = localsOf(res);
    const { clientId } = clientCredentials(req);
    if (clientId === undefined) throw new AppError('validation', 'send the client_id', { code: 'oauth.invalid_request' });
    const scope = formField(req.body, 'scope');
    const started = await services.call(startDeviceAuthorisation, {
      body: { clientId, ...(scope !== undefined ? { scope } : {}), client: clientOf(locals.client!) },
    }, { correlationId: locals.correlationId });
    const page = `${publicOrigin}${OAUTH_PATHS.devicePage}`;
    res.setHeader('cache-control', 'no-store');
    res.status(200).json({
      device_code: started.deviceCode, user_code: started.userCode, verification_uri: page,
      verification_uri_complete: `${page}?code=${encodeURIComponent(started.userCode)}`, expires_in: started.expiresIn, interval: started.interval,
    });
  }));

  app.post(OAUTH_PATHS.register, log('oauthRegister', 'POST'), ...front,
    (req, res, next) => {
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        oauthFailure(new AppError('validation', 'send the registration as application/json', { code: 'oauth.invalid_client_metadata' }), res, false);
        return;
      }
      next();
    },
    jsonBody(32 * 1024),
    handled(async (req, res) => {
      const locals = localsOf(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const strings = (value: unknown): string[] | undefined =>
        Array.isArray(value) && value.every((v) => typeof v === 'string') ? value as string[] : undefined;
      const redirectUris = strings(body['redirect_uris']);
      if (redirectUris === undefined) throw new AppError('validation', 'redirect_uris is required', { code: 'oauth.invalid_redirect_uri' });
      const text = (name: string) => (typeof body[name] === 'string' ? body[name] : undefined);
      const grantTypes = strings(body['grant_types']);
      const responseTypes = strings(body['response_types']);
      const registered = await services.call(registerOAuthClient, {
        body: {
          redirectUris: redirectUris.slice(0, 20).map((u) => u.slice(0, 2000)),
          ...(text('client_name') !== undefined ? { clientName: text('client_name')!.slice(0, 200) } : {}),
          ...(text('client_uri') !== undefined ? { clientUri: text('client_uri')!.slice(0, 2000) } : {}),
          ...(text('token_endpoint_auth_method') !== undefined ? { tokenEndpointAuthMethod: text('token_endpoint_auth_method')!.slice(0, 60) } : {}),
          ...(grantTypes !== undefined ? { grantTypes: grantTypes.slice(0, 10).map((g) => g.slice(0, 100)) } : {}),
          ...(responseTypes !== undefined ? { responseTypes: responseTypes.slice(0, 10).map((r) => r.slice(0, 40)) } : {}),
          client: clientOf(locals.client!),
        },
      }, { correlationId: locals.correlationId });
      res.setHeader('cache-control', 'no-store');
      res.status(201).json({
        client_id: registered.clientId, client_name: registered.clientName, redirect_uris: registered.redirectUris,
        client_id_issued_at: registered.clientIdIssuedAt, grant_types: registered.grantTypes, response_types: registered.responseTypes,
        token_endpoint_auth_method: registered.tokenEndpointAuthMethod,
      });
    }));

  // Public documents: no session, readable from any page (they hold nothing but addresses).
  const document = (body: () => Record<string, unknown>): RequestHandler => (_req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'public, max-age=300');
    res.status(200).json(body());
  };
  app.get(OAUTH_PATHS.serverMetadata, document(() => serverMetadata(publicOrigin)));
  app.get(OAUTH_PATHS.resourceMetadata, document(() => resourceMetadata(publicOrigin, publicOrigin)));
  app.get(`${OAUTH_PATHS.resourceMetadata}${MCP_PATH}`, document(() => resourceMetadata(publicOrigin, `${publicOrigin}${MCP_PATH}`)));
}
