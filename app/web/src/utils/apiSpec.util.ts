// The API as this Silo describes it (/api/v1/openapi.json), for the API explorer (Developer Mode, DM9, ENG-730): each
// operation with its parameters, its body and whether it changes things; a body to start from, made from its schema;
// and code for one call, filled in as the person filled the form, for curl, Silo's CLI and the SDKs this Silo serves.
// The SDKs' names are the generator's (app/server services/gateway/sdk*.service.ts): camelCase in TypeScript,
// snake_case in Python, the operation's route in Go.

type Json = Record<string, any>;

export interface ApiParam {
  name: string;
  in: 'path' | 'query';
  required: boolean;
  /** string, integer, number or boolean; an enum's values where it has them. */
  type: string;
  values: readonly string[] | undefined;
  description: string | undefined;
}

export interface ApiOperation {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  area: string;
  scope: string | null;
  description: string;
  params: readonly ApiParam[];
  /** The body's schema, its references resolved where reached; undefined for an operation with no body. */
  body: Json | undefined;
  bodyRequired: boolean;
  keyed: boolean;
  signedIn: boolean;
  deprecated: string | undefined;
}

export interface ApiSpec {
  operations: readonly ApiOperation[];
  /** Each area's label, as the document's tags describe it. */
  areas: ReadonlyMap<string, string>;
  schemas: Json;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export function resolve(schema: Json | undefined, schemas: Json): Json | undefined {
  let at = schema;
  for (let i = 0; i < 8 && at !== undefined && typeof at['$ref'] === 'string'; i += 1) at = schemas[String(at['$ref']).split('/').pop()!] as Json | undefined;
  return at;
}

function typeOf(schema: Json | undefined): { type: string; values: string[] | undefined } {
  if (schema === undefined) return { type: 'string', values: undefined };
  if (Array.isArray(schema['enum'])) return { type: 'string', values: (schema['enum'] as unknown[]).map(String) };
  const choices = (schema['anyOf'] ?? schema['oneOf']) as Json[] | undefined;
  if (Array.isArray(choices)) {
    const consts = choices.map((c) => c['const']).filter((c) => typeof c === 'string') as string[];
    if (consts.length === choices.length) return { type: 'string', values: consts };
    const first = choices.find((c) => c['type'] !== 'null');
    return typeOf(first);
  }
  const t = Array.isArray(schema['type']) ? (schema['type'] as string[]).find((x) => x !== 'null') : schema['type'];
  return { type: typeof t === 'string' ? t : 'string', values: undefined };
}

/** The operations of the document, in path order. */
export function parseSpec(document: Json): ApiSpec {
  const schemas = (document['components']?.['schemas'] ?? {}) as Json;
  const areas = new Map<string, string>((document['tags'] ?? []).map((t: Json) => [String(t['name']), String(t['description'] ?? t['name'])]));
  const operations: ApiOperation[] = [];
  for (const [path, item] of Object.entries((document['paths'] ?? {}) as Json)) {
    for (const method of METHODS) {
      const op = (item as Json)[method] as Json | undefined;
      // Operations of the route table only: the OAuth endpoints, MCP and the reference documents are described elsewhere.
      if (op === undefined || op['x-silo-idempotency'] === undefined) continue;
      const params: ApiParam[] = [];
      let keyed = false;
      for (const p of (op['parameters'] ?? []) as Json[]) {
        if (typeof p['$ref'] === 'string' && String(p['$ref']).endsWith('/IdempotencyKey')) { keyed = true; continue; }
        if (p['in'] !== 'path' && p['in'] !== 'query') continue;
        const { type, values } = typeOf(p['schema'] as Json | undefined);
        params.push({
          name: String(p['name']), in: p['in'], required: p['in'] === 'path' || p['required'] === true, type, values,
          description: typeof p['schema']?.['description'] === 'string' ? p['schema']['description'] : undefined,
        });
      }
      const deprecation = op['x-silo-deprecation'] as Json | undefined;
      operations.push({
        name: String(op['operationId']), method: method.toUpperCase() as ApiOperation['method'], path, area: String((op['tags'] ?? ['other'])[0]),
        scope: (op['x-silo-scope'] ?? null) as string | null, description: String(op['description'] ?? ''), params,
        body: resolve(op['requestBody']?.['content']?.['application/json']?.['schema'] as Json | undefined, schemas),
        bodyRequired: op['requestBody']?.['required'] === true, keyed, signedIn: Array.isArray(op['security']) && op['security'].length > 0,
        deprecated: deprecation === undefined ? undefined
          : `Deprecated since ${deprecation['since']}; served until ${deprecation['sunset']}${deprecation['successor'] !== undefined ? `: use ${deprecation['successor']}` : ''}.`,
      });
    }
  }
  operations.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
  return { operations, areas, schemas };
}

/** Whether calling it changes something in Silo. */
export const changes = (op: ApiOperation): boolean => op.method !== 'GET';

/** Operations whose name, path, area or description holds every word of the search. */
export function search(spec: ApiSpec, text: string): ApiOperation[] {
  const words = text.toLowerCase().split(/\s+/).filter((w) => w !== '');
  if (words.length === 0) return [...spec.operations];
  const haystack = (op: ApiOperation) => `${op.name} ${spaced(op.name)} ${op.path} ${op.area} ${op.description}`.toLowerCase();
  return spec.operations.filter((op) => words.every((w) => haystack(op).includes(w)));
}

/** A name in words: listWebhookEvents is "list webhook events". */
export const spaced = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();

/** A body to start from: each required field with a value of its kind, and nothing optional. */
export function skeleton(schema: Json | undefined, schemas: Json, depth = 0): unknown {
  const s = resolve(schema, schemas);
  if (s === undefined || depth > 4) return {};
  if (s['default'] !== undefined) return s['default'];
  if (s['const'] !== undefined) return s['const'];
  if (Array.isArray(s['enum'])) return s['enum'][0];
  const choices = (s['anyOf'] ?? s['oneOf']) as Json[] | undefined;
  if (Array.isArray(choices)) return skeleton(choices.find((c) => c['type'] !== 'null'), schemas, depth + 1);
  const t = Array.isArray(s['type']) ? (s['type'] as string[]).find((x) => x !== 'null') : s['type'];
  switch (t) {
    case 'object': {
      const out: Record<string, unknown> = {};
      const required = new Set<string>((s['required'] ?? []) as string[]);
      for (const [name, field] of Object.entries((s['properties'] ?? {}) as Json)) {
        if (required.has(name)) out[name] = skeleton(field as Json, schemas, depth + 1);
      }
      return out;
    }
    case 'array': return [];
    case 'integer': case 'number': return typeof s['minimum'] === 'number' ? s['minimum'] : 0;
    case 'boolean': return false;
    case 'string': return s['format'] === 'uuid' ? '00000000-0000-7000-8000-000000000000' : '';
    default: return null;
  }
}

/** What a person filled in for one call. */
export interface CallInput {
  /** Each parameter's text as typed; empty leaves it out. */
  values: Readonly<Record<string, string>>;
  /** The body, parsed, or undefined. */
  body: unknown;
}

/** A parameter's value as its kind: a number for an integer, true or false for a boolean. */
export function paramValue(param: ApiParam, text: string): string | number | boolean {
  if ((param.type === 'integer' || param.type === 'number') && text.trim() !== '' && Number.isFinite(Number(text))) return Number(text);
  if (param.type === 'boolean' && (text === 'true' || text === 'false')) return text === 'true';
  return text;
}

/** The URL a call goes to: path parameters filled in, the query after. */
export function callPath(op: ApiOperation, values: Readonly<Record<string, string>>): string {
  let path = op.path;
  const query = new URLSearchParams();
  for (const p of op.params) {
    const v = values[p.name] ?? '';
    if (p.in === 'path') path = path.replace(`{${p.name}}`, encodeURIComponent(v === '' ? `{${p.name}}` : v));
    else if (v !== '') query.set(p.name, v);
  }
  const q = query.toString();
  return `${path}${q === '' ? '' : `?${q}`}`;
}

const filled = (op: ApiOperation, input: CallInput) => op.params.filter((p) => (input.values[p.name] ?? '') !== '');
const hasBody = (op: ApiOperation, input: CallInput) => op.body !== undefined && input.body !== undefined;
const shell = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export function curlCode(op: ApiOperation, input: CallInput, origin: string): string {
  const lines = [
    '# A token for a developer credential (Developer › Credentials and tools): its id and secret, as client credentials.',
    `SILO_TOKEN=$(curl -s -X POST ${origin}/api/v1/oauth/token -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" -d grant_type=client_credentials | sed -E 's/.*"access_token":"([^"]+)".*/\\1/')`,
    '',
    `curl -X ${op.method} ${shell(`${origin}${callPath(op, input.values)}`)} \\`,
  ];
  const options = ['-H "Authorization: Bearer $SILO_TOKEN"'];
  if (op.keyed) options.push('-H "Idempotency-Key: $(uuidgen)"');
  if (hasBody(op, input)) options.push("-H 'content-type: application/json'", `-d ${shell(JSON.stringify(input.body))}`);
  return [...lines, ...options.map((o, i) => `  ${o}${i < options.length - 1 ? ' \\' : ''}`)].join('\n');
}

export function cliCode(op: ApiOperation, input: CallInput, origin: string): string {
  const parts = [`silo api ${op.name}`];
  for (const p of filled(op, input)) parts.push(`-f ${shell(`${p.name}=${input.values[p.name]}`)}`);
  if (hasBody(op, input) && input.body !== null && typeof input.body === 'object' && !Array.isArray(input.body)) {
    for (const [k, v] of Object.entries(input.body as Record<string, unknown>)) {
      parts.push(typeof v === 'string' ? `-f ${shell(`${k}=${v}`)}` : `-F ${shell(`${k}=${JSON.stringify(v)}`)}`);
    }
  }
  return [`# Once: silo login ${origin}`, parts.join(' \\\n  ')].join('\n');
}

/** A JSON value as TypeScript (and JavaScript) source. */
function tsLiteral(value: unknown, indent = ''): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.map((v) => tsLiteral(v, indent)).join(', ')}]`;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return '{}';
  const inner = `${indent}  `;
  const key = (k: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k));
  return `{\n${entries.map(([k, v]) => `${inner}${key(k)}: ${tsLiteral(v, inner)},`).join('\n')}\n${indent}}`;
}

export function typescriptCode(op: ApiOperation, input: CallInput): string {
  const args: string[] = [];
  const params = filled(op, input);
  if (op.params.length > 0 && (params.length > 0 || hasBody(op, input) || op.params.some((p) => p.required))) {
    const fields = Object.fromEntries(params.map((p) => [p.name, paramValue(p, input.values[p.name]!)]));
    args.push(tsLiteral(fields));
  }
  if (hasBody(op, input)) args.push(tsLiteral(input.body));
  return [
    "import { Silo } from './silo.ts';",
    '',
    '// A developer credential\'s id and secret (Developer › Credentials and tools), or an API client\'s.',
    "const silo = new Silo({ credentials: { clientId: process.env['SILO_CLIENT_ID']!, clientSecret: process.env['SILO_CLIENT_SECRET']! } });",
    `const answer = await silo.${op.name}(${args.join(', ')});`,
    'console.log(JSON.stringify(answer, null, 2));',
  ].join('\n');
}

const PY_KEYWORDS = new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else',
  'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while',
  'with', 'yield', 'match', 'case', 'type', 'self', 'body', 'idempotency_key']);

/** A name in Python, as the Python SDK names it. */
export function pyName(name: string): string {
  let n = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toLowerCase().replace(/^_+|_+$/g, '');
  if (n === '') n = 'value';
  if (/^[0-9]/.test(n)) n = `_${n}`;
  return PY_KEYWORDS.has(n) ? `${n}_` : n;
}

function pyLiteral(value: unknown): string {
  if (value === null) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(', ')}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([k, v]) => `${JSON.stringify(k)}: ${pyLiteral(v)}`).join(', ')}}`;
}

export function pythonCode(op: ApiOperation, input: CallInput): string {
  const args: string[] = [];
  for (const p of op.params.filter((x) => x.in === 'path')) args.push(pyLiteral(paramValue(p, input.values[p.name] ?? '')));
  if (hasBody(op, input)) args.push(pyLiteral(input.body));
  for (const p of filled(op, input).filter((x) => x.in === 'query')) args.push(`${pyName(p.name)}=${pyLiteral(paramValue(p, input.values[p.name]!))}`);
  return [
    'import json',
    'import os',
    '',
    'from silo import ClientCredentials, Silo',
    '',
    '# A developer credential\'s id and secret (Developer › Credentials and tools), or an API client\'s.',
    'silo = Silo(ClientCredentials(os.environ["SILO_CLIENT_ID"], os.environ["SILO_CLIENT_SECRET"]))',
    `answer = silo.${pyName(op.name)}(${args.join(', ')})`,
    'print(json.dumps(answer, indent=2))',
  ].join('\n');
}

function goLiteral(value: unknown): string {
  if (value === null) return 'nil';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return `[]any{${value.map(goLiteral).join(', ')}}`;
  return `map[string]any{${Object.entries(value as Record<string, unknown>).map(([k, v]) => `${JSON.stringify(k)}: ${goLiteral(v)}`).join(', ')}}`;
}

export function goCode(op: ApiOperation, input: CallInput): string {
  const path = op.params.filter((p) => p.in === 'path');
  const query = filled(op, input).filter((p) => p.in === 'query');
  const pathArg = path.length === 0 ? 'nil' : `map[string]string{${path.map((p) => `${JSON.stringify(p.name)}: ${JSON.stringify(input.values[p.name] ?? '')}`).join(', ')}}`;
  const queryArg = query.length === 0 ? 'nil' : `url.Values{${query.map((p) => `${JSON.stringify(p.name)}: {${JSON.stringify(input.values[p.name])}}`).join(', ')}}`;
  const bodyArg = hasBody(op, input) ? goLiteral(input.body) : 'nil';
  const imports = ['"context"', '"fmt"', ...(query.length > 0 ? ['"net/url"'] : []), '"os"'];
  return [
    'package main',
    '',
    'import (',
    ...imports.map((i) => `\t${i}`),
    '',
    '\tsilo "silohq.io/sdk/silo"',
    ')',
    '',
    'func main() {',
    '\t// A developer credential\'s id and secret (Developer › Credentials and tools), or an API client\'s.',
    '\tclient := silo.New(silo.Options{Credentials: silo.ClientCredentials{ClientID: os.Getenv("SILO_CLIENT_ID"), ClientSecret: os.Getenv("SILO_CLIENT_SECRET")}})',
    `\troute := silo.Route{Name: ${JSON.stringify(op.name)}, Method: ${JSON.stringify(op.method)}, Path: ${JSON.stringify(op.path)}, Keyed: ${op.keyed}, SignedIn: true}`,
    `\tanswer, err := client.Call(context.Background(), route, ${pathArg}, ${queryArg}, ${bodyArg})`,
    '\tif err != nil {',
    '\t\tfmt.Fprintln(os.Stderr, err)',
    '\t\tos.Exit(1)',
    '\t}',
    '\tfmt.Println(string(answer))',
    '}',
  ].join('\n');
}
