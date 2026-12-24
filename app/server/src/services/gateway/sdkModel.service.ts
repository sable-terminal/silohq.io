// Developer Mode, DM7 (ENG-728; docs/siloDeveloperMode.doc.md 2.9): the one model of the API the SDKs are generated
// from, read from the OpenAPI document (openApi.service.ts) in one pass, so every SDK has every operation the document
// lists and nothing else. It needs nothing outside this process, so an air-gapped cell builds its own SDKs.
//
// Types: each JSON Schema becomes a small language-neutral type. Every object with properties is hoisted to a named
// type (a component keeps its name; an inline object is named from where it sits: CreateWebhookResponse, its field
// webhook gives CreateWebhookResponseWebhook, an array's items ...Item, a union's variants by their discriminating
// constant or their place), so a language without anonymous structs (Go, Rust) has a name for each. Validation keywords
// (patterns, lengths, bounds) are left to the server, which checks them and names what failed.
//
// Operations: each route's name, method and path; its path and query parameters as one Params type; its body and
// response; whether it takes an Idempotency-Key; whether it needs a token; its deprecation; the codes the gateway may
// refuse it with; and, for a route that pages, where the next page's position is (paging below).

import { createHash } from 'node:crypto';
import { CATEGORY_STATUS, ERROR_CODES } from '../../contracts/gateway/errorCodes.generated.ts';

type Json = Record<string, any>;

/** The SDKs' version: the API is version 1, which only grows; the SDKs follow it. */
export const SDK_VERSION = '1.0.0';

/**
 * What the SDKs and the CLI may be used for (D-41, 24 December 2026; design 2.13), in each README: Developer Mode is for
 * a customer's internal organisational use.
 */
export const USE_TERMS = [
  '## Use',
  '',
  'For your organisation\'s own use. Developer Mode, this SDK and the CLI let your organisation\'s people, scripts and',
  'internal tools work with your Silo, as the person or credential signed in. They do not grant permission to build',
  'products or services for others on Silo, or to resell, redistribute or white-label it.',
  '',
].join('\n');

export type SdkType =
  | { kind: 'string'; enum?: readonly string[] }
  | { kind: 'integer' }
  | { kind: 'number' }
  | { kind: 'boolean' }
  | { kind: 'null' }
  | { kind: 'unknown' }
  | { kind: 'literal'; value: string | number | boolean }
  | { kind: 'array'; items: SdkType }
  | { kind: 'tuple'; items: readonly SdkType[] }
  | { kind: 'map'; values: SdkType }
  | { kind: 'ref'; name: string }
  | { kind: 'union'; variants: readonly SdkType[] }
  | { kind: 'nullable'; inner: SdkType };

export interface SdkField {
  /** The name on the wire. */
  name: string;
  type: SdkType;
  required: boolean;
  description?: string;
  /** For an operation's parameters: where it goes. */
  location?: 'path' | 'query';
}

export type SdkNamed =
  | { kind: 'object'; name: string; description?: string; fields: SdkField[] }
  | { kind: 'alias'; name: string; description?: string; type: SdkType };

export interface SdkPaging {
  /** The response field holding the next page's position: null or absent on the last page. */
  next: string;
  /** 'query': the position is an object of query parameters; otherwise the query parameter it is sent as. */
  into: string;
}

export interface SdkOperation {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The path with {name} for each path parameter. */
  path: string;
  tag: string;
  description: string;
  scope: string | null;
  /** The named Params type (path and query parameters), or null where it takes none. */
  params: { type: string; required: boolean } | null;
  body: { type: SdkType; required: boolean } | null;
  response: { status: number; type: SdkType | null };
  keyed: boolean;
  /** Whether a token is sent: false for the routes that issue one. */
  signedIn: boolean;
  deprecated: { since: string; sunset: string; successor?: string } | null;
  errorCodes: readonly string[];
  paging: SdkPaging | null;
}

export interface SdkErrorCode { code: string; categories: readonly string[]; message?: string }

export interface SdkModel {
  version: string;
  /** The Silo the SDK talks to unless told otherwise. */
  origin: string;
  /** The document's digest: which version of the API this SDK was made from. */
  digest: string;
  title: string;
  types: SdkNamed[];
  operations: SdkOperation[];
  scopes: readonly string[];
  /** Codes without a part filled at run time, each with its categories. */
  errorCodes: readonly SdkErrorCode[];
  categories: Readonly<Record<string, number>>;
  /** The OAuth endpoints and the credential exchanges, as paths. */
  auth: { token: string; revoke: string; device: string; authorise: string };
}

export const pascal = (s: string): string => s.split(/[^A-Za-z0-9]+/).filter((p) => p !== '')
  .map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');

/** Words of a name: camelCase, snake_case, kebab-case and dotted alike. */
export const words = (s: string): string[] =>
  s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter((w) => w !== '')
    .map((w) => w.toLowerCase());
export const snake = (s: string): string => words(s).join('_');

const PAGE_PARAMS = ['cursor', 'after', 'from', 'offset', 'page'];
/** Names the SDKs' own code uses in one language or another, never given to a generated type. */
const RESERVED = [
  'Silo', 'SiloClient', 'SiloError', 'Tokens', 'Credentials', 'ClientOptions', 'CallOptions', 'Operation', 'SignedIn', 'DevicePrompt',
  'SignInOptions', 'Client', 'Error', 'ErrorCode', 'Page', 'Pages', 'Transport', 'Request', 'Response', 'Result', 'Option', 'Value',
  'Map', 'String', 'Vec', 'Box', 'Any', 'Dict', 'List', 'Optional', 'Union', 'Literal', 'TypedDict', 'Context', 'Object', 'Self',
  'Config', 'Options', 'HttpRequest', 'HttpResponse', 'Json', 'RawMessage', 'Time', 'Duration', 'Iterator', 'Number', 'Boolean',
  'Route', 'SignIn', 'BrowserSignIn', 'Authorisation', 'Tokens', 'AccessToken', 'ClientCredentials', 'RefreshCredentials', 'ErrorCodeInfo',
];
const DISCRIMINATORS = ['kind', 'type', 'outcome', 'status', 'scope', 'op', 'state', 'mode', 'strategy', 'source', 'event'];

class Builder {
  readonly named = new Map<string, SdkNamed>();
  readonly #taken = new Set<string>(RESERVED);
  readonly #components = new Map<string, string>();

  readonly schemas: Json;

  constructor(schemas: Json) {
    this.schemas = schemas;
  }

  /** A name not yet used, from a hint. */
  claim(hint: string): string {
    const base = pascal(hint) || 'Value';
    const start = /^[0-9]/.test(base) ? `T${base}` : base;
    let name = start;
    for (let n = 2; this.#taken.has(name); n += 1) name = `${start}${n}`;
    this.#taken.add(name);
    return name;
  }

  /** A component's named type, converted once. */
  component(key: string): string {
    const known = this.#components.get(key);
    if (known !== undefined) return known;
    const schema = this.schemas[key] as Json | undefined;
    const name = this.claim(key.replace(/_+schema/g, 'Schema'));
    this.#components.set(key, name);
    if (schema === undefined) {
      this.named.set(name, { kind: 'alias', name, type: { kind: 'unknown' } });
      return name;
    }
    if (isObject(schema)) this.object(schema, name);
    else this.named.set(name, { kind: 'alias', name, ...described(schema), type: this.type(schema, name) });
    return name;
  }

  /** An object with properties as a named type. */
  object(schema: Json, name: string): void {
    const required = new Set<string>((schema['required'] ?? []) as string[]);
    const named: SdkNamed = { kind: 'object', name, ...described(schema), fields: [] };
    this.named.set(name, named);
    for (const [field, property] of Object.entries((schema['properties'] ?? {}) as Json)) {
      named.fields.push({ name: field, type: this.type(property as Json, `${name} ${field}`), required: required.has(field), ...described(property as Json) });
    }
  }

  type(schema: Json | boolean | undefined, hint: string): SdkType {
    if (schema === undefined || schema === true || schema === false) return { kind: 'unknown' };
    if (typeof schema['$ref'] === 'string') return { kind: 'ref', name: this.component(String(schema['$ref']).split('/').pop()!) };
    if (schema['const'] !== undefined) {
      const value = schema['const'];
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? { kind: 'literal', value } : { kind: 'unknown' };
    }
    if (Array.isArray(schema['enum'])) {
      const values = schema['enum'] as unknown[];
      if (values.every((v) => typeof v === 'string')) return { kind: 'string', enum: values as string[] };
      return union(values.map((v) => (v === null ? { kind: 'null' } : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? { kind: 'literal', value: v } : { kind: 'unknown' })));
    }
    const choices = (schema['anyOf'] ?? schema['oneOf']) as Json[] | undefined;
    if (Array.isArray(choices)) {
      const real = choices.filter((c) => c['type'] !== 'null');
      return union(choices.map((choice, i) => this.type(choice, real.length === 1 ? hint : `${hint} ${variantName(choice, i)}`)));
    }
    if (Array.isArray(schema['allOf'])) {
      const members = (schema['allOf'] as Json[]).map((m) => (typeof m['$ref'] === 'string' ? this.schemas[String(m['$ref']).split('/').pop()!] as Json : m));
      if (members.every(isObject)) {
        return this.type({ type: 'object', properties: Object.assign({}, ...members.map((m) => m['properties'])), required: members.flatMap((m) => m['required'] ?? []) }, hint);
      }
      const { allOf: _drop, ...rest } = schema;
      return rest['type'] !== undefined ? this.type(rest, hint) : this.type(members[0], hint);
    }
    const kinds = schema['type'];
    if (Array.isArray(kinds)) return union((kinds as string[]).map((k) => this.type({ ...schema, type: k }, hint)));
    switch (kinds) {
      case 'string': return { kind: 'string' };
      case 'integer': return { kind: 'integer' };
      case 'number': return { kind: 'number' };
      case 'boolean': return { kind: 'boolean' };
      case 'null': return { kind: 'null' };
      case 'array':
        if (Array.isArray(schema['prefixItems'])) return { kind: 'tuple', items: (schema['prefixItems'] as Json[]).map((s, i) => this.type(s, `${hint} ${i + 1}`)) };
        return { kind: 'array', items: this.type(schema['items'] as Json | undefined, `${hint} item`) };
      case 'object': {
        if (isObject(schema)) {
          const name = this.claim(hint);
          this.object(schema, name);
          return { kind: 'ref', name };
        }
        const values = schema['additionalProperties'];
        return { kind: 'map', values: values !== null && typeof values === 'object' ? this.type(values as Json, `${hint} value`) : { kind: 'unknown' } };
      }
      default: return { kind: 'unknown' };
    }
  }
}

/** An object with fields of its own (an empty closed object counts: it is a type with no fields, not a map). */
function isObject(schema: Json | undefined): schema is Json {
  if (schema === undefined || schema['type'] !== 'object') return false;
  const properties = schema['properties'] as Json | undefined;
  if (properties !== undefined && Object.keys(properties).length > 0) return true;
  return schema['additionalProperties'] === false && schema['propertyNames'] === undefined;
}

function described(schema: Json): { description?: string } {
  const text = schema['description'];
  return typeof text === 'string' && text.trim() !== '' ? { description: text.trim() } : {};
}

/** A union variant's name: the constant that tells it apart, or its place. */
function variantName(choice: Json, i: number): string {
  const properties = (choice['properties'] ?? {}) as Json;
  for (const key of DISCRIMINATORS) {
    const value = properties[key]?.['const'];
    if (typeof value === 'string') return value;
  }
  for (const property of Object.values(properties) as Json[]) if (typeof property?.['const'] === 'string') return property['const'];
  return `variant ${i + 1}`;
}

const same = (a: SdkType, b: SdkType): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A union, simplified: flattened, duplicates gone, null as nullable, literal strings as an enum of string. */
export function union(types: readonly SdkType[]): SdkType {
  const flat: SdkType[] = [];
  let nullable = false;
  const add = (t: SdkType): void => {
    if (t.kind === 'union') { t.variants.forEach(add); return; }
    if (t.kind === 'nullable') { nullable = true; add(t.inner); return; }
    if (t.kind === 'null') { nullable = true; return; }
    if (!flat.some((f) => same(f, t))) flat.push(t);
  };
  types.forEach(add);
  let variants = flat;
  if (variants.some((v) => v.kind === 'unknown')) variants = [{ kind: 'unknown' }];
  const strings = variants.filter((v) => v.kind === 'string' || (v.kind === 'literal' && typeof v.value === 'string'));
  if (strings.length > 1) {
    const open = strings.some((s) => s.kind === 'string' && s.enum === undefined);
    const values = [...new Set(strings.flatMap((s) => (s.kind === 'literal' ? [String(s.value)] : s.kind === 'string' ? [...(s.enum ?? [])] : [])))];
    const merged: SdkType = open ? { kind: 'string' } : { kind: 'string', enum: values };
    variants = [merged, ...variants.filter((v) => !strings.includes(v))];
  }
  if (variants.some((v) => v.kind === 'number')) variants = variants.filter((v) => v.kind !== 'integer');
  const inner: SdkType = variants.length === 0 ? { kind: 'unknown' } : variants.length === 1 ? variants[0]! : { kind: 'union', variants };
  return nullable && inner.kind !== 'unknown' ? { kind: 'nullable', inner } : inner;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
/** The side operations an SDK offers as methods; the OAuth endpoints are its sign-in, MCP its mcp(). */
const SIDE_KEPT = new Set(['openApiDocument', 'errorCodes']);

/** The model of the document, for the Silo at origin. */
export function sdkModel(document: Json): SdkModel {
  const schemas = (document['components']?.['schemas'] ?? {}) as Json;
  const builder = new Builder(schemas);
  const operations: SdkOperation[] = [];
  const resolve = (t: SdkType): SdkNamed | undefined => (t.kind === 'ref' ? builder.named.get(t.name) : undefined);

  for (const [path, item] of Object.entries((document['paths'] ?? {}) as Json)) {
    for (const method of METHODS) {
      const op = (item as Json)[method] as Json | undefined;
      if (op === undefined) continue;
      const name = String(op['operationId']);
      const tag = String((op['tags'] ?? ['reference'])[0]);
      const fromTable = op['x-silo-idempotency'] !== undefined;
      if (!fromTable && !SIDE_KEPT.has(name)) continue;
      const Name = pascal(name);

      const parameters = ((op['parameters'] ?? []) as Json[]);
      const keyed = parameters.some((p) => p['$ref'] === '#/components/parameters/IdempotencyKey');
      const fields: SdkField[] = parameters.filter((p) => p['in'] === 'path' || p['in'] === 'query').map((p) => ({
        name: String(p['name']), required: p['in'] === 'path' || p['required'] === true, location: p['in'] as 'path' | 'query',
        type: builder.type(p['schema'] as Json, `${Name} params ${p['name']}`),
      }));
      let params: SdkOperation['params'] = null;
      if (fields.length > 0) {
        const type = builder.claim(`${Name}Params`);
        builder.named.set(type, { kind: 'object', name: type, fields });
        params = { type, required: fields.some((f) => f.required) };
      }

      const json = op['requestBody']?.['content']?.['application/json']?.['schema'] as Json | undefined;
      const body = json === undefined ? null : { type: builder.type(json, `${Name}Body`), required: op['requestBody']['required'] === true };

      const [status, success] = (Object.entries((op['responses'] ?? {}) as Json).find(([code]) => /^2\d\d$/.test(code)) ?? ['200', {}]) as [string, Json];
      const out = success?.['content']?.['application/json']?.['schema'] as Json | undefined;
      const response = { status: Number(status), type: out === undefined ? null : builder.type(out, `${Name}Response`) };

      const deprecation = op['x-silo-deprecation'] as Json | undefined;
      const operation: SdkOperation = {
        name, method: method.toUpperCase() as SdkOperation['method'], path, tag, description: String(op['description'] ?? ''),
        scope: (op['x-silo-scope'] ?? null) as string | null, params, body, response, keyed,
        signedIn: Array.isArray(op['security']) && op['security'].length > 0,
        deprecated: deprecation === undefined ? null : {
          since: String(deprecation['since']), sunset: String(deprecation['sunset']),
          ...(deprecation['successor'] !== undefined ? { successor: String(deprecation['successor']) } : {}),
        },
        errorCodes: (op['x-silo-error-codes'] ?? []) as string[],
        paging: null,
      };
      operation.paging = paging(operation, fields, resolve);
      operations.push(operation);
    }
  }
  operations.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  merge(builder.named, operations);

  const flows = document['components']?.['securitySchemes']?.['oauth2']?.['flows'] ?? {};
  const pathOf = (url: unknown): string => (typeof url === 'string' ? new URL(url).pathname : '');
  const servers = (document['servers'] ?? []) as Json[];
  return {
    version: SDK_VERSION,
    origin: String(servers[0]?.['url'] ?? ''),
    digest: createHash('sha256').update(JSON.stringify(document)).digest('hex').slice(0, 16),
    title: String(document['info']?.['title'] ?? 'Silo API'),
    types: [...builder.named.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    operations,
    scopes: Object.keys(flows['clientCredentials']?.['scopes'] ?? flows['authorizationCode']?.['scopes'] ?? {}),
    errorCodes: ERROR_CODES.filter((e) => /^[a-z0-9_]+(\.[a-z0-9_]+)*$/.test(e.code))
      .map((e) => ({ code: e.code, categories: e.categories, ...(e.message !== undefined ? { message: e.message } : {}) })),
    categories: CATEGORY_STATUS,
    auth: {
      token: pathOf(flows['authorizationCode']?.['tokenUrl']),
      revoke: '/api/v1/oauth/revoke',
      device: '/api/v1/oauth/device_authorization',
      authorise: pathOf(flows['authorizationCode']?.['authorizationUrl']),
    },
  };
}

/** A type with each named type it refers to renamed. */
function renamed(type: SdkType, names: ReadonlyMap<string, string>): SdkType {
  switch (type.kind) {
    case 'ref': return names.has(type.name) ? { kind: 'ref', name: names.get(type.name)! } : type;
    case 'array': return { kind: 'array', items: renamed(type.items, names) };
    case 'tuple': return { kind: 'tuple', items: type.items.map((t) => renamed(t, names)) };
    case 'map': return { kind: 'map', values: renamed(type.values, names) };
    case 'union': return { kind: 'union', variants: type.variants.map((t) => renamed(t, names)) };
    case 'nullable': return { kind: 'nullable', inner: renamed(type.inner, names) };
    default: return type;
  }
}

/**
 * Inline objects of the same shape kept once, under the shortest of their names: the same view (a webhook, an
 * attempt) appears in every response that carries it, and one type for it reads better and builds faster. The types an
 * operation names itself (its Params, Body and Response) keep their names. Repeated until nothing more merges, since
 * merging inner types makes their parents the same.
 */
function merge(named: Map<string, SdkNamed>, operations: SdkOperation[]): void {
  const own = new Set<string>();
  for (const op of operations) {
    if (op.params !== null) own.add(op.params.type);
    for (const t of [op.body?.type, op.response.type]) if (t?.kind === 'ref') own.add(t.name);
  }
  for (;;) {
    const groups = new Map<string, string[]>();
    for (const t of named.values()) {
      if (t.kind !== 'object' || own.has(t.name)) continue;
      const shape = JSON.stringify(t.fields.map((f) => [f.name, f.required, f.type, f.location ?? null]));
      groups.set(shape, [...(groups.get(shape) ?? []), t.name]);
    }
    const names = new Map<string, string>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const [keep, ...others] = [...group].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
      for (const other of others) names.set(other, keep!);
    }
    if (names.size === 0) return;
    for (const gone of names.keys()) named.delete(gone);
    for (const t of named.values()) {
      if (t.kind === 'object') t.fields = t.fields.map((f) => ({ ...f, type: renamed(f.type, names) }));
      else t.type = renamed(t.type, names);
    }
    for (const op of operations) {
      if (op.body !== null) op.body = { ...op.body, type: renamed(op.body.type, names) };
      if (op.response.type !== null) op.response = { ...op.response, type: renamed(op.response.type, names) };
    }
  }
}

/**
 * Where a route's next page is, when its response says. Routes page in one of two ways: the response's next (or
 * nextCursor) is an object of the query parameters that ask for the next page (beforeCreatedAt and beforeId), or a value
 * for the first of cursor, after, from, offset or page the route takes.
 */
function paging(op: SdkOperation, fields: readonly SdkField[], resolve: (t: SdkType) => SdkNamed | undefined): SdkPaging | null {
  if (op.method !== 'GET' || op.response.type === null) return null;
  const response = resolve(op.response.type);
  if (response?.kind !== 'object') return null;
  const next = response.fields.find((f) => f.name === 'next' || f.name === 'nextCursor');
  if (next === undefined) return null;
  const query = new Set(fields.filter((f) => f.location === 'query').map((f) => f.name));
  const inner = next.type.kind === 'nullable' ? next.type.inner : next.type;
  const position = resolve(inner);
  if (position?.kind === 'object') return position.fields.every((f) => query.has(f.name)) ? { next: next.name, into: 'query' } : null;
  const param = PAGE_PARAMS.find((p) => query.has(p));
  return param === undefined ? null : { next: next.name, into: param };
}

/** Every operation's text kept to its first paragraphs, for doc comments. */
export const summaryOf = (op: SdkOperation): string[] => op.description.split(/\n\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l !== '');
