// Developer Mode, DM7 (ENG-728): the TypeScript SDK, from the SDK model (sdkModel.service.ts). One file, silo.ts: the
// runtime (sdkRuntime/typescript.runtime.ts) with this Silo's address, then a type for each named type and a class,
// Silo, with a method for every operation and, for those that page, one that yields each page. silo.js is the same
// file with its types stripped by Node, for JavaScript.

import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { pascal, summaryOf, USE_TERMS, type SdkModel, type SdkNamed, type SdkOperation, type SdkType } from './sdkModel.service.ts';

const RUNTIME = readFileSync(new URL('./sdkRuntime/typescript.runtime.ts', import.meta.url), 'utf8');

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const property = (name: string): string => (IDENT.test(name) ? name : JSON.stringify(name));
/** Text made safe inside a block comment. */
export const commentText = (s: string): string => s.replace(/\*\//g, '*\\/').replace(/\s+/g, ' ').trim();

function docBlock(lines: readonly string[], indent: string): string {
  const kept = lines.map(commentText).filter((l) => l !== '');
  if (kept.length === 0) return '';
  return `${indent}/**\n${kept.map((l) => `${indent} * ${l}`).join('\n')}\n${indent} */\n`;
}

/** The runtime with this Silo's address, version and OAuth paths, its own opening comment left out. */
export function runtimeSource(model: Pick<SdkModel, 'origin' | 'version' | 'auth'>): string {
  const lines = RUNTIME.split('\n');
  const start = lines.findIndex((l) => !l.startsWith('//') && l.trim() !== '');
  return lines.slice(start).join('\n')
    .replace(/^export const SILO_URL: string = .*$/m, `export const SILO_URL: string = ${JSON.stringify(model.origin)};`)
    .replace(/^export const SDK_VERSION: string = .*$/m, `export const SDK_VERSION: string = ${JSON.stringify(model.version)};`)
    .replace(/^export const OAUTH = \{[\s\S]*?\}; \/\/ @generated:oauth$/m, `export const OAUTH = ${JSON.stringify(model.auth)};`);
}

const grouped = (t: SdkType): boolean => t.kind === 'union' || t.kind === 'nullable' || (t.kind === 'string' && (t.enum?.length ?? 0) > 1);

export function tsType(t: SdkType): string {
  switch (t.kind) {
    case 'string': return t.enum === undefined ? 'string' : t.enum.length === 0 ? 'never' : t.enum.map((v) => JSON.stringify(v)).join(' | ');
    case 'integer': case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'null': return 'null';
    case 'unknown': return 'unknown';
    case 'literal': return JSON.stringify(t.value);
    case 'array': return grouped(t.items) ? `(${tsType(t.items)})[]` : `${tsType(t.items)}[]`;
    case 'tuple': return `[${t.items.map(tsType).join(', ')}]`;
    case 'map': return `{ [key: string]: ${tsType(t.values)} }`;
    case 'ref': return t.name;
    case 'union': return t.variants.map(tsType).join(' | ');
    case 'nullable': return `${tsType(t.inner)} | null`;
  }
}

function declaration(t: SdkNamed): string {
  const doc = docBlock(t.description === undefined ? [] : [t.description], '');
  if (t.kind === 'alias') return `${doc}export type ${t.name} = ${tsType(t.type)};\n`;
  const fields = t.fields.map((f) => `${docBlock(f.description === undefined ? [] : [f.description], '  ')}  ${property(f.name)}${f.required ? '' : '?'}: ${tsType(f.type)};`);
  return `${doc}export interface ${t.name} {\n${fields.join('\n')}${fields.length > 0 ? '\n' : ''}}\n`;
}

function opDoc(op: SdkOperation): string[] {
  const lines = [`${op.method} ${op.path}`, ...summaryOf(op)];
  if (op.deprecated !== null) {
    lines.push(`@deprecated Since ${op.deprecated.since}; served until ${op.deprecated.sunset}${op.deprecated.successor === undefined ? '' : `: use ${op.deprecated.successor}`}.`);
  }
  return lines;
}

function method(op: SdkOperation): string {
  const spec = `{ name: ${JSON.stringify(op.name)}, method: ${JSON.stringify(op.method)}, path: ${JSON.stringify(op.path)}, keyed: ${op.keyed}, signedIn: ${op.signedIn}${
    op.paging === null ? '' : `, paging: ${JSON.stringify(op.paging)}`} }`;
  const args: string[] = [];
  if (op.params !== null) args.push(`params${op.params.required || op.body?.required ? '' : '?'}: ${op.params.type}`);
  if (op.body !== null) args.push(`body${op.body.required ? '' : '?'}: ${tsType(op.body.type)}`);
  args.push('options?: CallOptions');
  const out = op.response.type === null ? 'void' : tsType(op.response.type);
  const call = `this.request<${out}>(${spec}, ${op.params === null ? 'undefined' : 'params'}, ${op.body === null ? 'undefined' : 'body'}, options)`;
  let text = `${docBlock(opDoc(op), '  ')}  ${op.name}(${args.join(', ')}): Promise<${out}> {\n    return ${call};\n  }\n`;
  if (op.paging !== null) {
    const pageArgs = [`params${op.params!.required ? '' : '?'}: ${op.params!.type}`, 'options?: CallOptions'];
    text += `\n${docBlock([`Each page of ${op.name}, from the one params ask for until the last.`], '  ')}  ${op.name}Pages(${pageArgs.join(', ')}): AsyncGenerator<${out}> {\n    return this.pages<${out}>(${spec}, params, options);\n  }\n`;
  }
  return text;
}

/** silo.ts. */
export function typescriptSource(model: SdkModel): string {
  const header = [
    `// ${model.title}: the TypeScript SDK ${model.version}, made from the API's document ${model.digest} at ${model.origin}.`,
    '// Generated by Silo: do not edit; download it again for a newer API. No dependencies; Node 20 or later, Deno, Bun or a browser.',
    `// Every operation: ${model.origin}/api/v1/openapi.json. Every error code: ${model.origin}/api/v1/error-codes.json.`,
    '',
  ].join('\n');
  const codes = model.errorCodes.map((e) => JSON.stringify(e.code));
  return [
    header,
    runtimeSource(model),
    '',
    '// The API\'s types.',
    '',
    ...model.types.map(declaration),
    '/** Every error code Silo may answer with (those with parts filled at run time are in errorCodes()). */',
    `export type ErrorCode =\n  | ${codes.join('\n  | ')};`,
    '',
    '/** Each error category\'s HTTP status. */',
    `export const CATEGORY_STATUS: Readonly<Record<string, number>> = ${JSON.stringify(model.categories)};`,
    '',
    '/** The scopes a token may be given. */',
    `export const SCOPES = ${JSON.stringify(model.scopes)} as const;`,
    '',
    '/** Silo\'s API: a method for every operation, each as the person or client signed in may do it. */',
    'export class Silo extends SiloClient {',
    model.operations.map(method).join('\n'),
    '}',
    '',
  ].join('\n');
}

/** The SDK's files: the source, the same as JavaScript, a package file and a README. */
export function typescriptFiles(model: SdkModel): { path: string; body: string }[] {
  const source = typescriptSource(model);
  const js = stripTypeScriptTypes(source, { mode: 'strip' });
  const example = model.operations.find((o) => o.name === 'listWebhookEvents') ?? model.operations[0]!;
  return [
    { path: 'silo.ts', body: source },
    { path: 'silo.js', body: js },
    {
      path: 'package.json',
      body: `${JSON.stringify({
        name: '@silohq/sdk', version: model.version, description: `${model.title}: the TypeScript SDK`, type: 'module',
        exports: { '.': { types: './silo.ts', default: './silo.js' } }, main: './silo.js', types: './silo.ts',
        files: ['silo.ts', 'silo.js', 'README.md'], engines: { node: '>=20' }, sideEffects: false, license: 'UNLICENSED',
      }, null, 2)}\n`,
    },
    {
      path: 'README.md',
      body: [
        `# ${model.title}: TypeScript SDK ${model.version}`,
        '',
        `Made from ${model.origin}/api/v1/openapi.json (${model.digest}). Every operation is a method of \`Silo\`, each taking its`,
        'path and query parameters as one object and its body after; a route that pages also has a method ending in `Pages`',
        'that yields each page. Refusals throw a `SiloError` with the code that names them.',
        '',
        '```ts',
        "import { Silo, isSiloError } from './silo.ts';",
        '',
        '// A developer credential (Developer, Credentials and tools) or an API client: its id and secret.',
        `const silo = new Silo({ credentials: { clientId: process.env.SILO_CLIENT_ID!, clientSecret: process.env.SILO_CLIENT_SECRET! } });`,
        `const answer = await silo.${example.name}(${example.params?.required ? '{ /* … */ }' : ''});`,
        '```',
        '',
        'A person signs in with `signInWithBrowser` (PKCE, a loopback redirect) or `signInWithDevice` (a code entered on',
        'Silo\'s page); keep `onTokens`\' refresh token, which replaces itself each time it is used. Requests refused for',
        'load (429, 503) are sent again after `Retry-After`; a route that takes an Idempotency-Key is given one, kept across',
        'its retries.',
        '',
        USE_TERMS,
      ].join('\n'),
    },
  ];
}

export { pascal };
