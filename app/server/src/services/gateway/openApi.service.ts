// The published API (Developer Mode, ENG-724; docs/siloDeveloperMode.doc.md 2.5): an OpenAPI 3.1 document of the
// public routes, generated from the route table, so it cannot drift from what the gateway serves. The gateway serves it
// at /api/v1/openapi.json; the SDKs (DM7) and the CLI (DM8) are generated from it.
//
// It lists every route a developer may call: each route that is not browser-only, and the token exchanges API clients
// and developer credentials use. Each operation carries its own schemas (zod's JSON Schema output: the input a request
// may send, the output a response holds), its scope and what decides who may call it, whether it takes an
// Idempotency-Key, whether an API client may call it, the codes the gateway itself may refuse it with, and, for a route
// due to go, its sunset. The OAuth endpoints, the MCP server and the reference documents are added beside the table.
//
// Version 1 only grows. A response may gain fields, so response objects are left open; a request is checked against its
// schema exactly, so request objects stay closed. apiSurface() reduces the document to one line per operation and per
// field, the snapshot tests/architecture/apiSpecification.test.ts keeps (src/contracts/gateway/apiV1.snapshot.txt), and
// breakingChanges() names what a change would break for a caller written against the snapshot.

import { z } from 'zod';
import { DEVELOPER_AREA_LABELS, EVERY_TOKEN_ROUTES, routeScope } from '../../contracts/gateway/developerScopes.contract.ts';
import type { PublicRoute } from '../../contracts/gateway/publicRoute.contract.ts';
import { CORRELATION_HEADER, errorBody } from '../../contracts/endpoint.contract.ts';
import { DEVELOPER_AREAS, DEVELOPER_SCOPES, type DeveloperArea } from '../../contracts/auth/developerCredential.contract.ts';
import { CLI_PATH, CLI_PLATFORMS, ERROR_CODES_PATH, OPENAPI_PATH, SDKS_PATH, type SideEndpoints } from '../../contracts/gateway/sideEndpoints.contract.ts';

type Json = Record<string, any>;

/** Codes the gateway may answer any route with before it reaches the service. */
export const COMMON_ERROR_CODES = [
  'contract.request_invalid', 'request.content_type', 'request.json_invalid', 'request.encoding', 'request.encoding_unsupported',
  'gateway.session_required', 'auth.session_invalid', 'gateway.ambiguous_credentials', 'gateway.not_in_this_silo',
  'gateway.rate_limited.edge_address', 'gateway.rate_limited.edge_session', 'gateway.rate_limited.edge_session_organisation',
  'developer.scope_missing', 'developer.access_removed', 'route.not_found', 'capacity.shed',
] as const;

/** The codes the gateway may refuse this route with, beyond the common ones. */
export function routeErrorCodes(route: PublicRoute): string[] {
  const codes: string[] = [];
  if (route.permission !== undefined) codes.push('gateway.not_permitted');
  if (route.session === 'complete' && route.permission === undefined && route.decidedByService === undefined) codes.push('gateway.member_required');
  if (route.forwards?.idempotency === 'keyed') codes.push('idempotency.key_missing', 'idempotency.key_reused');
  if (route.writes) codes.push('tenant_migrations.writes_paused');
  if (route.writes && !route.paying) codes.push('billing.payment_required');
  return codes;
}

/** Whether the specification lists the route: a developer may call it. */
export const published = (route: PublicRoute): boolean => route.webhook === undefined && (!route.browserOnly || route.apiClient);

const pascal = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);
const openApiPath = (path: string): string => path.replace(/:([A-Za-z0-9]+)/g, '{$1}');
const STATUS_TEXT: Record<number, string> = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No content' };

/** Every `additionalProperties: false` removed: a response may gain fields. */
function opened(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(opened);
  if (schema === null || typeof schema !== 'object') return schema;
  const out: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties' && value === false) continue;
    out[key] = opened(value);
  }
  return out;
}

function rewriteRefs(schema: unknown, names: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(schema)) return schema.map((s) => rewriteRefs(s, names));
  if (schema === null || typeof schema !== 'object') return schema;
  const out: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    out[key] = key === '$ref' && typeof value === 'string' && names.has(value) ? names.get(value) : rewriteRefs(value, names);
  }
  return out;
}

class Components {
  readonly schemas: Json = {};

  /**
   * A zod schema as JSON Schema under components, its own definitions (a recursive schema's) moved beside it, since
   * `#/$defs/...` in a schema inside an OpenAPI document would name the document's root.
   */
  convert(schema: z.ZodType, io: 'input' | 'output', name: string | undefined): Json {
    const raw = z.toJSONSchema(schema, { io, unrepresentable: 'any', cycles: 'ref', reused: 'inline' }) as Json;
    delete raw['$schema'];
    const defs = (raw['$defs'] ?? {}) as Json;
    delete raw['$defs'];
    const names = new Map<string, string>();
    const base = name ?? 'Schema';
    for (const key of Object.keys(defs)) names.set(`#/$defs/${key}`, `#/components/schemas/${base}_${key.replace(/[^A-Za-z0-9_]/g, '')}`);
    const shape = (s: unknown): Json => {
      const rewritten = rewriteRefs(s, names) as Json;
      return (io === 'output' ? opened(rewritten) : rewritten) as Json;
    };
    for (const [key, value] of Object.entries(defs)) this.schemas[`${base}_${key.replace(/[^A-Za-z0-9_]/g, '')}`] = shape(value);
    const converted = shape(raw);
    if (name === undefined) return converted;
    this.schemas[name] = converted;
    return { $ref: `#/components/schemas/${name}` };
  }
}

function parameters(schema: Json, where: 'path' | 'query'): Json[] {
  const properties = (schema['properties'] ?? {}) as Json;
  const required = new Set<string>((schema['required'] ?? []) as string[]);
  return Object.entries(properties).map(([name, property]) => ({
    name, in: where, required: where === 'path' || required.has(name), schema: property,
  }));
}

const RESPONSE_HEADERS: Json = {
  'RateLimit-Limit': { $ref: '#/components/headers/RateLimitLimit' },
  'RateLimit-Remaining': { $ref: '#/components/headers/RateLimitRemaining' },
  'RateLimit-Reset': { $ref: '#/components/headers/RateLimitReset' },
  'RateLimit-Policy': { $ref: '#/components/headers/RateLimitPolicy' },
  'X-Correlation-Id': { $ref: '#/components/headers/CorrelationId' },
};

const ERROR_RESPONSES: Json = {
  '4XX': { $ref: '#/components/responses/Refused' },
  '429': { $ref: '#/components/responses/RateLimited' },
  '5XX': { $ref: '#/components/responses/Failed' },
};

function access(route: PublicRoute): { text: string; extension: Json } {
  if (route.permission !== undefined) {
    return { text: `Needs the ${route.permission.permission} permission, as you hold it.`, extension: { permission: route.permission.permission } };
  }
  if (route.ownRecords) return { text: 'Reaches only your own records.', extension: { ownRecords: true } };
  if (route.decidedByService !== undefined) {
    return { text: `The service decides who may: ${route.decidedByService}`, extension: { decidedByService: route.decidedByService } };
  }
  return { text: 'Takes no session: the credentials are in the request.', extension: { session: 'none' } };
}

function operation(route: PublicRoute, components: Components, routes: readonly PublicRoute[]): Json {
  const everyToken = EVERY_TOKEN_ROUTES.has(route.name);
  const scope = route.apiClient || everyToken ? undefined : routeScope(route);
  const area = (everyToken ? routeScope(route) : scope)?.split(':')[0];
  const who = access(route);
  const keyed = route.forwards?.idempotency === 'keyed';
  const apiClients = route.session === 'complete' && (route.permission !== undefined || route.decidedByService !== undefined);
  const id = pascal(route.name);
  const params = [
    ...parameters(components.convert(route.params, 'input', undefined), 'path'),
    ...parameters(components.convert(route.query, 'input', undefined), 'query'),
    ...(keyed ? [{ $ref: '#/components/parameters/IdempotencyKey' }] : []),
  ];
  const lines = [
    scope === undefined ? undefined : `Scope: \`${scope}\`.`,
    everyToken ? 'Any token may call it, whatever its scopes.' : undefined,
    who.text,
    apiClients ? 'API clients may call it.' : route.session === 'complete' ? 'For a person: an API client is refused.' : undefined,
    keyed ? 'Send an Idempotency-Key: a retry with the same key returns the first result.' : undefined,
    route.writes ? 'Refused while your organisation\'s changes are paused (a move to another cell).' : undefined,
    route.writes && !route.paying ? 'Refused until your organisation\'s plan is paid for.' : undefined,
    route.deprecated === undefined ? undefined
      : `Deprecated since ${route.deprecated.since}; served until ${route.deprecated.sunset}${route.deprecated.successor === undefined ? '' : `: use ${route.deprecated.successor}`}.`,
  ].filter((l) => l !== undefined);
  const successor = route.deprecated?.successor === undefined ? undefined : routes.find((r) => r.name === route.deprecated!.successor);
  const op: Json = {
    operationId: route.name,
    tags: [area ?? 'authentication'],
    description: lines.join('\n\n'),
    ...(params.length === 0 ? {} : { parameters: params }),
  };
  if (!(route.body instanceof z.ZodUndefined)) {
    op['requestBody'] = {
      required: !route.body.safeParse(undefined).success,
      content: { 'application/json': { schema: components.convert(route.body, 'input', `${id}Body`) } },
    };
  }
  const success: Json = { description: STATUS_TEXT[route.status] ?? 'OK', headers: RESPONSE_HEADERS };
  if (route.status !== 204) success['content'] = { 'application/json': { schema: components.convert(route.response, 'output', `${id}Response`) } };
  op['responses'] = { [String(route.status)]: success, ...ERROR_RESPONSES };
  op['security'] = route.apiClient ? [] : everyToken ? [{ oauth2: [] }, { bearer: [] }] : [{ oauth2: [scope] }, { bearer: [scope] }];
  if (route.deprecated !== undefined) op['deprecated'] = true;
  op['x-silo-scope'] = scope ?? null;
  op['x-silo-access'] = who.extension;
  op['x-silo-api-clients'] = apiClients;
  op['x-silo-idempotency'] = keyed ? 'keyed' : 'none';
  op['x-silo-writes'] = route.writes;
  op['x-silo-error-codes'] = routeErrorCodes(route);
  if (route.deprecated !== undefined) {
    op['x-silo-deprecation'] = {
      since: route.deprecated.since, sunset: route.deprecated.sunset,
      ...(successor === undefined ? {} : { successor: successor.name, successorPath: openApiPath(successor.path) }),
    };
  }
  return op;
}

const form = (properties: Json, required: string[]): Json => ({
  required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties, required } } },
});
const oauthError: Json = {
  description: 'Refused, in OAuth\'s shape (RFC 6749 5.2): invalid_client answers 401, the others 400; slow_down 429.',
  content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthError' } } },
};
const tokenScopes = { type: 'string', description: 'Space-separated scopes.' };

/** The endpoints beside the route table, each in its own shape. */
function sideOperations(side: SideEndpoints, origin: string): Json {
  const tags = (tag: string) => ({ tags: [tag] });
  return {
    [side.token]: {
      post: {
        operationId: 'oauthToken', ...tags('oauth'), security: [],
        description: 'Exchanges a grant for an access token of fifteen minutes (RFC 6749 3.2). Grants: authorization_code with PKCE '
          + '(S256), refresh_token (each refresh token is used once and replaced; a second use revokes the grant), client_credentials '
          + '(a developer credential\'s or an API client\'s id and secret) and urn:ietf:params:oauth:grant-type:device_code (RFC 8628). '
          + 'The client authenticates by HTTP Basic or in the form, never both. Answers carry Cache-Control: no-store.',
        requestBody: form({
          grant_type: { type: 'string', enum: ['authorization_code', 'refresh_token', 'client_credentials', 'urn:ietf:params:oauth:grant-type:device_code'] },
          code: { type: 'string' }, redirect_uri: { type: 'string' }, code_verifier: { type: 'string' }, refresh_token: { type: 'string' },
          device_code: { type: 'string' }, scope: tokenScopes, client_id: { type: 'string' }, client_secret: { type: 'string' },
          resource: { type: 'string', description: `RFC 8707: ${origin} or a path of it.` },
        }, ['grant_type']),
        responses: {
          200: {
            description: 'An access token, and for a person\'s grant a refresh token of thirty days.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthToken' } } },
          },
          400: oauthError, 401: oauthError, 429: oauthError,
        },
        'x-silo-scope': null,
      },
    },
    [side.revoke]: {
      post: {
        operationId: 'oauthRevoke', ...tags('oauth'), security: [],
        description: 'Revokes a refresh token, and with it its grant, or an access token (RFC 7009). An unknown or revoked token is not an error.',
        requestBody: form({ token: { type: 'string' }, token_type_hint: { type: 'string', enum: ['refresh_token', 'access_token'] }, client_id: { type: 'string' }, client_secret: { type: 'string' } }, ['token']),
        responses: { 200: { description: 'Revoked, or nothing to revoke.' }, 400: oauthError, 401: oauthError },
        'x-silo-scope': null,
      },
    },
    [side.device]: {
      post: {
        operationId: 'oauthDeviceAuthorisation', ...tags('oauth'), security: [],
        description: `Starts device sign-in (RFC 8628 3.1): show the person the user code and ${origin}${side.devicePage}, then ask ${side.token} with the device code no more often than the interval.`,
        requestBody: form({ client_id: { type: 'string' }, scope: tokenScopes }, ['client_id']),
        responses: {
          200: {
            description: 'The codes and where the person enters the user code.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthDeviceAuthorisation' } } },
          },
          400: oauthError, 401: oauthError, 429: oauthError,
        },
        'x-silo-scope': null,
      },
    },
    [side.register]: {
      post: {
        operationId: 'oauthRegister', ...tags('oauth'), security: [],
        description: 'Registers a public client for an AI tool (RFC 7591), as MCP clients do. The person signing in is told Silo cannot vouch for it; only someone with the Developer role can let it in. A client unused for thirty days goes.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object', required: ['redirect_uris'],
                properties: {
                  redirect_uris: { type: 'array', items: { type: 'string' }, maxItems: 20 }, client_name: { type: 'string' }, client_uri: { type: 'string' },
                  token_endpoint_auth_method: { type: 'string', enum: ['none'] }, grant_types: { type: 'array', items: { type: 'string' } },
                  response_types: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'The client.', content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthClient' } } } },
          400: oauthError,
        },
        'x-silo-scope': null,
      },
    },
    [side.serverMetadata]: {
      get: {
        operationId: 'oauthServerMetadata', ...tags('oauth'), security: [],
        description: 'The authorisation server\'s metadata (RFC 8414): its endpoints, scopes, grants and PKCE method.',
        responses: { 200: { description: 'The metadata.', content: { 'application/json': { schema: { type: 'object' } } } } },
        'x-silo-scope': null,
      },
    },
    [side.resourceMetadata]: {
      get: {
        operationId: 'oauthResourceMetadata', ...tags('oauth'), security: [],
        description: `The API's protected resource metadata (RFC 9728). The MCP server's is at ${side.resourceMetadata}${side.mcp}.`,
        responses: { 200: { description: 'The metadata.', content: { 'application/json': { schema: { type: 'object' } } } } },
        'x-silo-scope': null,
      },
    },
    [side.mcp]: {
      post: {
        operationId: 'mcp', ...tags('mcp'),
        description: 'Silo\'s MCP server (Model Context Protocol, streamable HTTP, stateless): one JSON-RPC message per request. '
          + 'Each tool call is checked as the route it calls: its scope, its permission, and the browser-only rule. An unsigned '
          + 'request is answered 401 with where to sign in (WWW-Authenticate, RFC 9728).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { const: '2.0' }, method: { type: 'string' } } } } } },
        responses: { 200: { description: 'The JSON-RPC answer.', content: { 'application/json': { schema: { type: 'object' } } } }, ...ERROR_RESPONSES },
        security: [{ oauth2: [] }, { bearer: [] }],
        'x-silo-scope': null,
      },
    },
    [side.typescriptSdk]: {
      get: {
        operationId: 'typescriptSdk', ...tags('reference'),
        description: 'A TypeScript client typed to your organisation\'s model (silo.ts).',
        responses: { 200: { description: 'The source.', content: { 'text/plain': { schema: { type: 'string' } } } }, ...ERROR_RESPONSES },
        security: [{ oauth2: ['model:read'] }, { bearer: ['model:read'] }],
        'x-silo-scope': 'model:read',
      },
    },
    [OPENAPI_PATH]: {
      get: {
        operationId: 'openApiDocument', ...tags('reference'), security: [],
        description: 'This document.',
        responses: { 200: { description: 'The OpenAPI document.', content: { 'application/json': { schema: { type: 'object' } } } } },
        'x-silo-scope': null,
      },
    },
    [`${SDKS_PATH}/{language}`]: {
      get: {
        operationId: 'downloadSdk', ...tags('reference'), security: [],
        description: 'An SDK generated from this document for this Silo: every operation typed, sign-in by client credentials, PKCE or '
          + 'device authorisation, tokens refreshed with rotation, retries that honour Retry-After, idempotency keys and paging. A .tar.gz '
          + 'of its files under one folder: TypeScript (fetch), Python (the standard library, 3.9 or later), Go (the standard library, '
          + '1.23 or later) or Rust (reqwest and serde, blocking).',
        parameters: [{ name: 'language', in: 'path', required: true, schema: { type: 'string', enum: ['typescript', 'python', 'go', 'rust'] } }],
        responses: { 200: { description: 'The SDK.', content: { 'application/gzip': { schema: { type: 'string', contentEncoding: 'binary' } } } } },
        'x-silo-scope': null,
      },
    },
    [CLI_PATH]: {
      get: {
        operationId: 'listCliBuilds', ...tags('reference'), security: [],
        description: 'The builds of Silo\'s CLI this Silo serves, each with its platform, size and SHA-256 (an empty list where none was built).',
        responses: {
          200: {
            description: 'The builds.',
            content: {
              'application/json': {
                schema: {
                  type: 'object', required: ['version', 'builds'],
                  properties: {
                    version: { type: ['string', 'null'] },
                    builds: {
                      type: 'array',
                      items: {
                        type: 'object', required: ['platform', 'name', 'file', 'bytes', 'sha256', 'signed', 'notarised'],
                        properties: {
                          platform: { type: 'string' }, name: { type: 'string' }, file: { type: 'string' }, bytes: { type: 'integer' }, sha256: { type: 'string' },
                          signed: { type: 'boolean', description: 'Signed when it was built (ENG-740): Developer ID on macOS, Authenticode on Windows.' },
                          notarised: { type: 'boolean', description: 'macOS only: notarised by Apple.' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        'x-silo-scope': null,
      },
    },
    [`${CLI_PATH}/{platform}`]: {
      get: {
        operationId: 'downloadCli', ...tags('reference'), security: [],
        description: 'One build of Silo\'s CLI, `silo` (or `silo.exe`); its SHA-256 is in X-Content-SHA256. Not found where this Silo has no build for the platform.',
        parameters: [{ name: 'platform', in: 'path', required: true, schema: { type: 'string', enum: CLI_PLATFORMS.map((p) => p.platform) } }],
        responses: {
          200: { description: 'The binary.', content: { 'application/octet-stream': { schema: { type: 'string', contentEncoding: 'binary' } } } },
          404: { $ref: '#/components/responses/Refused' },
        },
        'x-silo-scope': null,
      },
    },
    [ERROR_CODES_PATH]: {
      get: {
        operationId: 'errorCodes', ...tags('reference'), security: [],
        description: 'Every error code the server can answer with, its categories (each with its HTTP status) and its message where the message is fixed.',
        responses: { 200: { description: 'The error code reference.', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorCodeReference' } } } } },
        'x-silo-scope': null,
      },
    },
  };
}

/** The OpenAPI 3.1 document for the routes, at the origin. */
export function openApiDocument(routes: readonly PublicRoute[], origin: string, side: SideEndpoints): Json {
  const components = new Components();
  const paths: Json = {};
  for (const route of routes.filter(published).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.method < b.method ? -1 : 1))) {
    const at = (paths[openApiPath(route.path)] ??= {});
    at[route.method.toLowerCase()] = operation(route, components, routes);
  }
  Object.assign(paths, sideOperations(side, origin));
  const scopes = Object.fromEntries(DEVELOPER_SCOPES.map((scope) => {
    const [area, kind] = scope.split(':') as [DeveloperArea, 'read' | 'write'];
    const { label, what } = DEVELOPER_AREA_LABELS[area];
    return [scope, `${kind === 'read' ? 'Read' : 'Change'} ${label.toLowerCase()}: ${what}.`];
  }));
  components.convert(errorBody, 'output', 'ErrorBody');
  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'Silo API',
      version: '1',
      description: [
        'Everything you can do in Silo, as yourself: each route is the one Silo\'s own pages call, under the same permissions, markings, approvals, audit and limits.',
        'Sign in with OAuth 2.0 (authorisation code with PKCE, device sign-in, refresh tokens that rotate) or exchange a developer credential at POST /api/v1/developer/sessions; an API client exchanges its id and secret at POST /api/v1/api-clients/sessions. Send the access token as a bearer token.',
        'A token\'s scopes narrow what it may do; they never widen what you may do. A few routes are for Silo\'s pages only (signing in, passwords, making credentials) and are not listed.',
        'Errors are `{ "error": { "category", "code", "message", "retryable", "retryAfterSeconds"?, "details"?, "issues"? } }`; every code is in GET /api/v1/error-codes.json. Each response carries RateLimit-* headers; a refusal for too many requests answers 429 with Retry-After.',
        'Version 1 only grows: routes, optional inputs and response fields are added; nothing is removed or changed. A route due to go is marked deprecated, answers with Deprecation and Sunset headers, and is served for at least twelve months.',
      ].join('\n\n'),
    },
    servers: [{ url: origin }],
    tags: [
      ...DEVELOPER_AREAS.map((area) => ({ name: area, description: `${DEVELOPER_AREA_LABELS[area].label}: ${DEVELOPER_AREA_LABELS[area].what}.` })),
      { name: 'authentication', description: 'Exchanging a developer credential or an API client\'s secret for an access token.' },
      { name: 'oauth', description: 'OAuth 2.0: tokens, revocation, device sign-in, registration and metadata.' },
      { name: 'mcp', description: 'The MCP server for AI tools.' },
      { name: 'reference', description: 'This document, the error codes and the typed TypeScript client.' },
    ],
    paths,
    components: {
      schemas: {
        ...components.schemas,
        OAuthToken: {
          type: 'object', required: ['access_token', 'token_type', 'expires_in'],
          properties: { access_token: { type: 'string' }, token_type: { const: 'Bearer' }, expires_in: { type: 'integer' }, refresh_token: { type: 'string' }, scope: tokenScopes },
        },
        OAuthDeviceAuthorisation: {
          type: 'object', required: ['device_code', 'user_code', 'verification_uri', 'expires_in', 'interval'],
          properties: {
            device_code: { type: 'string' }, user_code: { type: 'string' }, verification_uri: { type: 'string' },
            verification_uri_complete: { type: 'string' }, expires_in: { type: 'integer' }, interval: { type: 'integer' },
          },
        },
        OAuthClient: {
          type: 'object', required: ['client_id', 'redirect_uris'],
          properties: {
            client_id: { type: 'string' }, client_name: { type: 'string' }, redirect_uris: { type: 'array', items: { type: 'string' } },
            client_id_issued_at: { type: 'integer' }, grant_types: { type: 'array', items: { type: 'string' } },
            response_types: { type: 'array', items: { type: 'string' } }, token_endpoint_auth_method: { type: 'string' },
          },
        },
        OAuthError: { type: 'object', required: ['error'], properties: { error: { type: 'string' }, error_description: { type: 'string' } } },
        ErrorCodeReference: {
          type: 'object', required: ['codes', 'categories'],
          properties: {
            categories: { type: 'object', additionalProperties: { type: 'integer' }, description: 'Each category\'s HTTP status. An error with no code of its own carries its category as its code.' },
            codes: {
              type: 'array',
              items: {
                type: 'object', required: ['code', 'categories'],
                properties: { code: { type: 'string' }, categories: { type: 'array', items: { type: 'string' } }, message: { type: 'string' } },
              },
            },
          },
        },
      },
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key', in: 'header', required: true,
          description: 'Your key for this request: a retry with the same key returns the first result; the same key for a different request is refused.',
          schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,128}$' },
        },
      },
      headers: {
        RateLimitLimit: { description: 'Requests allowed in the tightest window this request counted against.', schema: { type: 'integer' } },
        RateLimitRemaining: { description: 'Requests left in that window.', schema: { type: 'integer' } },
        RateLimitReset: { description: 'Seconds until that window ends.', schema: { type: 'integer' } },
        RateLimitPolicy: { description: 'The window: `<limit>;w=<seconds>`.', schema: { type: 'string' } },
        CorrelationId: { description: `The request's correlation id (${CORRELATION_HEADER}): quote it when asking about a request.`, schema: { type: 'string' } },
        RetryAfter: { description: 'Seconds to wait before asking again.', schema: { type: 'integer' } },
        Deprecation: { description: 'When the route was deprecated (RFC 9745).', schema: { type: 'string' } },
        Sunset: { description: 'When the route goes (RFC 8594).', schema: { type: 'string' } },
      },
      responses: {
        Refused: {
          description: 'Refused: the request, the session, a scope or a permission. The code says which.',
          headers: { 'X-Correlation-Id': { $ref: '#/components/headers/CorrelationId' } },
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorBody' } } },
        },
        RateLimited: {
          description: 'Too many requests: wait for Retry-After.',
          headers: { 'Retry-After': { $ref: '#/components/headers/RetryAfter' }, ...RESPONSE_HEADERS },
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorBody' } } },
        },
        Failed: {
          description: 'Silo could not answer: busy, a source unreachable, or a failure. Retry when retryable; quote the correlation id if it persists.',
          headers: { 'X-Correlation-Id': { $ref: '#/components/headers/CorrelationId' }, 'Retry-After': { $ref: '#/components/headers/RetryAfter' } },
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorBody' } } },
        },
      },
      securitySchemes: {
        oauth2: {
          type: 'oauth2',
          description: `OAuth 2.0 (metadata at ${origin}${side.serverMetadata}). Device sign-in (RFC 8628) is at ${origin}${side.device}.`,
          flows: {
            authorizationCode: { authorizationUrl: `${origin}${side.authorise}`, tokenUrl: `${origin}${side.token}`, refreshUrl: `${origin}${side.token}`, scopes },
            clientCredentials: { tokenUrl: `${origin}${side.token}`, scopes },
          },
        },
        bearer: {
          type: 'http', scheme: 'bearer',
          description: 'An access token from POST /api/v1/developer/sessions, POST /api/v1/api-clients/sessions or the OAuth token endpoint.',
        },
      },
    },
    'x-silo-common-error-codes': [...COMMON_ERROR_CODES],
  };
}

// ----------------------------------------------------------------------------- the surface and breaking changes

const MAX_DEPTH = 16;

function resolve(document: Json, schema: Json, seen: readonly string[]): { schema: Json; ref?: string; cycle?: boolean } {
  const ref = schema['$ref'];
  if (typeof ref !== 'string') return { schema };
  if (seen.includes(ref)) return { schema, ref, cycle: true };
  const target = ref.replace(/^#\//, '').split('/').reduce<any>((at, part) => at?.[part], document) as Json | undefined;
  return target === undefined ? { schema } : { ...resolve(document, target, [...seen, ref]), ref };
}

/** A schema's type in one word, with format or const value, and whether it takes null. */
function typeOf(schema: Json): { type: string; nullable: boolean; branches?: Json[] } {
  const alternatives = (schema['anyOf'] ?? schema['oneOf']) as Json[] | undefined;
  if (alternatives !== undefined) {
    const others = alternatives.filter((a) => a['type'] !== 'null');
    const nullable = others.length < alternatives.length;
    if (others.length === 1) {
      const inner = typeOf(others[0]!);
      return { ...inner, nullable: nullable || inner.nullable };
    }
    return { type: 'union', nullable, branches: others };
  }
  let type = schema['type'];
  let nullable = false;
  if (Array.isArray(type)) {
    nullable = type.includes('null');
    const rest = type.filter((t: string) => t !== 'null');
    type = rest.length === 1 ? rest[0] : rest.join('|');
  }
  if (schema['const'] !== undefined) return { type: `const:${encodeURIComponent(JSON.stringify(schema['const']))}`, nullable };
  if (type === undefined) type = schema['allOf'] !== undefined || schema['properties'] !== undefined ? 'object' : schema['enum'] !== undefined ? 'enum' : 'any';
  return { type: `${type}${typeof schema['format'] === 'string' ? `:${schema['format']}` : ''}`, nullable };
}

/** An allOf's parts as one object's properties and required names. */
function merged(document: Json, schema: Json, seen: readonly string[]): { properties: Json; required: string[]; additional?: Json } {
  const properties: Json = { ...(schema['properties'] ?? {}) };
  const required = [...((schema['required'] ?? []) as string[])];
  const additional = typeof schema['additionalProperties'] === 'object' ? schema['additionalProperties'] as Json : undefined;
  for (const part of (schema['allOf'] ?? []) as Json[]) {
    const inner = merged(document, resolve(document, part, seen).schema, seen);
    Object.assign(properties, inner.properties);
    required.push(...inner.required);
  }
  return { properties, required, ...(additional === undefined ? {} : { additional }) };
}

function surfaceOf(document: Json, lines: string[], name: string, schema: Json, required: boolean, depth: number, seen: readonly string[]): void {
  const indent = '  '.repeat(depth);
  const resolved = resolve(document, schema, seen);
  if (resolved.cycle === true) {
    lines.push(`${indent}${name} ref:${resolved.ref!.split('/').pop()}${required ? '!' : ''}`);
    return;
  }
  const at = resolved.schema;
  const path = resolved.ref === undefined ? seen : [...seen, resolved.ref];
  if (depth > MAX_DEPTH) {
    lines.push(`${indent}${name} deep${required ? '!' : ''}`);
    return;
  }
  const { type, nullable, branches } = typeOf(at);
  const values = Array.isArray(at['enum']) ? ` enum=${(at['enum'] as unknown[]).map((v) => encodeURIComponent(String(v))).sort().join('|')}` : '';
  lines.push(`${indent}${name} ${type}${required ? '!' : ''}${nullable ? '?' : ''}${values}`);
  if (branches !== undefined) {
    branches.forEach((branch, i) => {
      const inner = resolve(document, branch, path).schema;
      const tag = Object.entries((inner['properties'] ?? {}) as Json).find(([, v]) => (v as Json)['const'] !== undefined);
      surfaceOf(document, lines, `|${tag === undefined ? i : `${encodeURIComponent(tag[0])}=${encodeURIComponent(String((tag[1] as Json)['const']))}`}`, branch, true, depth + 1, path);
    });
    return;
  }
  const alternatives = (at['anyOf'] ?? at['oneOf']) as Json[] | undefined;
  const object = alternatives === undefined ? at : resolve(document, alternatives.find((a) => a['type'] !== 'null')!, path).schema;
  if (type.startsWith('object')) {
    const { properties, required: needed, additional } = merged(document, object, path);
    for (const key of Object.keys(properties).sort()) surfaceOf(document, lines, encodeURIComponent(key), properties[key] as Json, needed.includes(key), depth + 1, path);
    if (additional !== undefined) surfaceOf(document, lines, '{*}', additional, false, depth + 1, path);
  } else if (type.startsWith('array') && typeof object['items'] === 'object') {
    surfaceOf(document, lines, '[]', object['items'] as Json, true, depth + 1, path);
  }
}

/** The document as one line per operation and per field: the snapshot a breaking change is found against. */
export function apiSurface(document: Json): string {
  const lines: string[] = [];
  const paths = document['paths'] as Json;
  for (const path of Object.keys(paths).sort()) {
    for (const method of Object.keys(paths[path]).sort()) {
      const op = paths[path][method] as Json;
      const responses = op['responses'] as Json;
      const status = Object.keys(responses).find((s) => /^2\d\d$/.test(s)) ?? '-';
      const sunset = (op['x-silo-deprecation'] as Json | undefined)?.['sunset'];
      lines.push(`op ${method.toUpperCase()} ${path} ${op['operationId']} ${status} ${op['x-silo-scope'] ?? '-'}${sunset === undefined ? '' : ` sunset=${sunset}`}`);
      for (const p of (op['parameters'] ?? []) as Json[]) {
        const param = resolve(document, p, []).schema;
        surfaceOf(document, lines, `${param['in']}.${param['name']}`, param['schema'] as Json, param['required'] === true, 1, []);
      }
      const body = op['requestBody'] as Json | undefined;
      if (body !== undefined) {
        const content = body['content'] as Json;
        const media = Object.keys(content)[0]!;
        surfaceOf(document, lines, 'body', content[media]['schema'] as Json, body['required'] === true, 1, []);
      }
      const ok = responses[status] as Json | undefined;
      const content = ok?.['content'] as Json | undefined;
      if (content !== undefined) {
        const media = Object.keys(content)[0]!;
        surfaceOf(document, lines, 'response', content[media]['schema'] as Json, true, 1, []);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

interface Field {
  type: string;
  required: boolean;
  nullable: boolean;
  values: string[] | undefined;
  parent: string | undefined;
}

interface Operation {
  id: string;
  status: string;
  scope: string;
  sunset: string | undefined;
  fields: Map<string, Field>;
}

function parseSurface(text: string): Map<string, Operation> {
  const operations = new Map<string, Operation>();
  let current: Operation | undefined;
  const stack: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    if (line.startsWith('op ')) {
      const [, method, path, id, status, scope, extra] = line.split(' ');
      current = { id: id!, status: status!, scope: scope!, sunset: extra?.startsWith('sunset=') ? extra.slice('sunset='.length) : undefined, fields: new Map() };
      operations.set(`${method} ${path}`, current);
      stack.length = 0;
      continue;
    }
    if (current === undefined) continue;
    const depth = (line.length - line.trimStart().length) / 2;
    const [name, sig, extra] = line.trim().split(' ');
    stack.length = depth - 1;
    const parent = depth > 1 ? stack[depth - 2] : undefined;
    const joined = parent === undefined ? name! : name!.startsWith('[') || name!.startsWith('|') ? `${parent}${name}` : `${parent}.${name}`;
    stack[depth - 1] = joined;
    const flags = /^(.*?)(!?)(\??)$/.exec(sig!)!;
    current.fields.set(joined, {
      type: flags[1]!, required: flags[2] === '!', nullable: flags[3] === '?',
      values: extra?.startsWith('enum=') ? extra.slice('enum='.length).split('|') : undefined, parent,
    });
  }
  return operations;
}

/** What the change from one surface to the next would break for a caller written against the first. */
export function breakingChanges(before: string, after: string, today: string): string[] {
  const old = parseSurface(before);
  const now = parseSurface(after);
  const broken: string[] = [];
  for (const [key, was] of old) {
    const is = now.get(key);
    if (is === undefined) {
      if (was.sunset === undefined || was.sunset > today) broken.push(`${key} (${was.id}) was removed${was.sunset === undefined ? '' : ` before its sunset, ${was.sunset}`}`);
      continue;
    }
    if (is.status !== was.status) broken.push(`${key}: its success status changed from ${was.status} to ${is.status}`);
    if (is.scope !== was.scope) broken.push(`${key}: its scope changed from ${was.scope} to ${is.scope}`);
    for (const [path, field] of was.fields) {
      const response = path.startsWith('response');
      const next = is.fields.get(path);
      if (next === undefined) {
        if (field.parent === undefined || is.fields.has(field.parent)) broken.push(`${key}: ${path} was removed`);
        continue;
      }
      if (next.type !== field.type) broken.push(`${key}: ${path} changed from ${field.type} to ${next.type}`);
      if (response) {
        if (field.required && !next.required) broken.push(`${key}: ${path} may now be missing`);
        if (!field.nullable && next.nullable) broken.push(`${key}: ${path} may now be null`);
      } else {
        if (!field.required && next.required) broken.push(`${key}: ${path} became required`);
        if (field.nullable && !next.nullable) broken.push(`${key}: ${path} no longer takes null`);
        const gone = (field.values ?? []).filter((v) => next.values !== undefined && !next.values.includes(v));
        if (gone.length > 0) broken.push(`${key}: ${path} no longer takes ${gone.join(', ')}`);
      }
    }
    for (const [path, field] of is.fields) {
      if (was.fields.has(path) || path.startsWith('response') || !field.required) continue;
      if (field.parent === undefined || was.fields.has(field.parent)) broken.push(`${key}: ${path} is new and required`);
    }
  }
  return broken;
}
