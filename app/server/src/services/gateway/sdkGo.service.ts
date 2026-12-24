// Developer Mode, DM7 (ENG-728): the Go SDK, from the SDK model (sdkModel.service.ts). A module, package silo: the
// runtime (sdkRuntime/go.runtime.go) as runtime.go, a struct for each named object and an alias for each other named
// type, and a method of Client for every operation taking a context, its Params, its body and call options; a route
// that pages also has a method ending Pages that ranges over each page (iter.Seq2). Go has no unions: a field that may
// hold one of several shapes is `any` (decode it into the variant's struct, which is generated too). The standard
// library only; Go 1.23 or later.

import { readFileSync } from 'node:fs';
import { pascal, summaryOf, USE_TERMS, words, type SdkField, type SdkModel, type SdkNamed, type SdkOperation, type SdkType } from './sdkModel.service.ts';

const RUNTIME = readFileSync(new URL('./sdkRuntime/go.runtime.go', import.meta.url), 'utf8');

/** The module path the SDK is imported by. */
export const GO_MODULE = 'silohq.io/sdk/silo';

/** A wire name as an exported Go identifier. */
export function goName(wire: string): string {
  const name = words(wire).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  if (name === '') return 'Value';
  return /^[0-9]/.test(name) ? `N${name}` : name;
}

const goString = (s: string): string => JSON.stringify(s);

/** Whether a Go type can already be nil. */
const nilable = (go: string): boolean => go.startsWith('*') || go.startsWith('[]') || go.startsWith('map[') || go === 'any';

export function goType(t: SdkType, named: ReadonlyMap<string, SdkNamed>): string {
  switch (t.kind) {
    case 'string': return 'string';
    case 'integer': return 'int64';
    case 'number': return 'float64';
    case 'boolean': return 'bool';
    case 'null': case 'unknown': case 'union': return 'any';
    case 'literal': return typeof t.value === 'string' ? 'string' : typeof t.value === 'boolean' ? 'bool' : 'float64';
    case 'array': return `[]${goType(t.items, named)}`;
    case 'tuple': {
      const kinds = [...new Set(t.items.map((i) => goType(i, named)))];
      return kinds.length === 1 ? `[]${kinds[0]}` : '[]any';
    }
    case 'map': return `map[string]${goType(t.values, named)}`;
    case 'ref': {
      const target = named.get(t.name);
      return target?.kind === 'alias' && goType(target.type, named) === 'any' ? 'any' : t.name;
    }
    case 'nullable': {
      const inner = goType(t.inner, named);
      return nilable(inner) ? inner : `*${inner}`;
    }
  }
}

function comment(lines: readonly string[], indent = ''): string {
  return lines.map((l) => (l === '' ? `${indent}//` : `${indent}// ${l.replace(/\s+/g, ' ')}`)).join('\n');
}

interface GoField { doc: string; name: string; type: string; tag: string }

function field(f: SdkField, named: ReadonlyMap<string, SdkNamed>, taken: Set<string>): GoField {
  let name = goName(f.name);
  for (let n = 2; taken.has(name); n += 1) name = `${goName(f.name)}${n}`;
  taken.add(name);
  let type = goType(f.type, named);
  const optional = !f.required;
  if (optional && !nilable(type)) type = `*${type}`;
  const doc = f.description === undefined ? '' : comment([f.description], '\t');
  const tag = f.location !== undefined ? `\`silo:"${f.name},${f.location}" json:"-"\`` : `\`json:"${f.name}${optional ? ',omitempty' : ''}"\``;
  return { doc, name, type, tag };
}

/** Fields laid out as gofmt lays them out: names and types padded to the widest in each run a comment does not break. */
function fieldLines(fields: readonly GoField[]): string[] {
  const lines: string[] = [];
  let run: GoField[] = [];
  const flush = () => {
    const nameWidth = Math.max(...run.map((f) => f.name.length));
    const typeWidth = Math.max(...run.map((f) => f.type.length));
    for (const f of run) lines.push(`\t${f.name.padEnd(nameWidth)} ${f.type.padEnd(typeWidth)} ${f.tag}`);
    run = [];
  };
  for (const f of fields) {
    if (f.doc !== '') {
      if (run.length > 0) flush();
      lines.push(f.doc);
    }
    run.push(f);
  }
  if (run.length > 0) flush();
  return lines;
}

function declaration(t: SdkNamed, named: ReadonlyMap<string, SdkNamed>): string {
  const doc = comment([`${t.name}${t.description === undefined ? ' is one of the API\'s types.' : `: ${t.description}`}`]);
  if (t.kind === 'alias') return `${doc}\ntype ${t.name} = ${goType(t.type, named)}\n`;
  const taken = new Set<string>();
  const fields = fieldLines(t.fields.map((f) => field(f, named, taken)));
  return `${doc}\ntype ${t.name} struct {\n${fields.join('\n')}${fields.length > 0 ? '\n' : ''}}\n`;
}

function opDoc(op: SdkOperation, name: string): string {
  const lines = [`${name} calls ${op.method} ${op.path}.`, '', ...summaryOf(op).flatMap((l) => [l, ''])];
  if (op.deprecated !== null) {
    lines.push(`Deprecated: since ${op.deprecated.since}; served until ${op.deprecated.sunset}${op.deprecated.successor === undefined ? '' : `: use ${goName(op.deprecated.successor)}`}.`);
  }
  while (lines.at(-1) === '') lines.pop();
  return comment(lines);
}

function method(op: SdkOperation, named: ReadonlyMap<string, SdkNamed>): string {
  const name = goName(op.name);
  const spec = `operation{name: ${goString(op.name)}, method: ${goString(op.method)}, path: ${goString(op.path)}, keyed: ${op.keyed}, signedIn: ${op.signedIn}${
    op.paging === null ? '' : `, pagingNext: ${goString(op.paging.next)}, pagingInto: ${goString(op.paging.into)}`}}`;
  const args = ['ctx context.Context'];
  if (op.params !== null) args.push(`params ${op.params.type}`);
  let bodyType = '';
  if (op.body !== null) {
    bodyType = goType(op.body.type, named);
    if (!op.body.required && !nilable(bodyType)) bodyType = `*${bodyType}`;
    args.push(`body ${bodyType}`);
  }
  args.push('opts ...CallOption');
  const payload = op.body === null ? 'nil' : 'payload';
  const prelude = op.body === null ? '' : nilable(bodyType) && bodyType !== 'any'
    ? '\tvar payload any\n\tif body != nil {\n\t\tpayload = body\n\t}\n' : '\tpayload := any(body)\n';
  const params = op.params === null ? 'nil' : 'params';
  let text: string;
  if (op.response.type === null) {
    text = `${opDoc(op, name)}\nfunc (c *Client) ${name}(${args.join(', ')}) error {\n${prelude}\treturn c.do(ctx, ${spec}, ${params}, ${payload}, nil, opts)\n}\n`;
  } else {
    const out = goType(op.response.type, named);
    const pointer = op.response.type.kind === 'ref' && named.get(op.response.type.name)?.kind === 'object';
    text = pointer
      ? `${opDoc(op, name)}\nfunc (c *Client) ${name}(${args.join(', ')}) (*${out}, error) {\n${prelude}\tvar out ${out}\n\tif err := c.do(ctx, ${spec}, ${params}, ${payload}, &out, opts); err != nil {\n\t\treturn nil, err\n\t}\n\treturn &out, nil\n}\n`
      : `${opDoc(op, name)}\nfunc (c *Client) ${name}(${args.join(', ')}) (${out}, error) {\n${prelude}\tvar out ${out}\n\terr := c.do(ctx, ${spec}, ${params}, ${payload}, &out, opts)\n\treturn out, err\n}\n`;
    if (op.paging !== null && pointer) {
      text += `\n${comment([`${name}Pages ranges over each page of ${name}, from the one params ask for until the last.`])}\nfunc (c *Client) ${name}Pages(ctx context.Context, params ${op.params!.type}, opts ...CallOption) iter.Seq2[*${out}, error] {\n`
        + `\treturn func(yield func(*${out}, error) bool) {\n\t\tc.pages(ctx, ${spec}, params, opts, func(raw []byte, err error) bool {\n\t\t\tif err != nil {\n\t\t\t\treturn yield(nil, err)\n\t\t\t}\n`
        + `\t\t\tvar out ${out}\n\t\t\tif err := json.Unmarshal(raw, &out); err != nil {\n\t\t\t\treturn yield(nil, err)\n\t\t\t}\n\t\t\treturn yield(&out, nil)\n\t\t})\n\t}\n}\n`;
    }
  }
  return text;
}

/** The module's files. */
export function goFiles(model: SdkModel): { path: string; body: string }[] {
  const named = new Map(model.types.map((t) => [t.name, t]));
  const header = `// ${model.title}: the Go SDK ${model.version}, made from the API's document ${model.digest} at ${model.origin}.\n// Code generated by Silo. DO NOT EDIT.\n`;
  const runtime = RUNTIME.split('\n').filter((_l, i, all) => i >= all.findIndex((l) => l.startsWith('package '))).join('\n')
    .replace(/^const SiloURL = .*$/m, `const SiloURL = ${goString(model.origin)}`)
    .replace(/^const SDKVersion = .*$/m, `const SDKVersion = ${goString(model.version)}`)
    .replace(/^var oauthPaths = (struct\{[^}]*\})\{.*$/m, `var oauthPaths = $1{${[model.auth.token, model.auth.revoke, model.auth.device, model.auth.authorise].map(goString).join(', ')}}`);
  const methods = model.operations.map((op) => method(op, named)).join('\n');
  const imports = ['"context"', ...(methods.includes('json.Unmarshal') ? ['"encoding/json"'] : []), ...(methods.includes('iter.Seq2') ? ['"iter"'] : [])];
  return [
    { path: 'go.mod', body: `module ${GO_MODULE}\n\ngo 1.23\n` },
    { path: 'runtime.go', body: `${header}\n${runtime}` },
    {
      path: 'silo.go',
      body: `${header}\n// Package silo is Silo's API: a method of Client for every operation, each as the person or client signed in may do it.\npackage silo\n\nimport (\n${imports.map((i) => `\t${i}`).join('\n')}\n)\n\n${model.types.map((t) => declaration(t, named)).join('\n')}\n${methods}`,
    },
    {
      path: 'codes.go',
      body: (() => {
        const width = Math.max(...Object.keys(model.categories).map((k) => goString(k).length + 1));
        return `${header}\npackage silo\n\n// ErrorCodeInfo is one error code Silo may answer with, and the categories it is raised under.\ntype ErrorCodeInfo struct {\n\tCode       string\n\tCategories []string\n}\n\n`
          + `// ErrorCodes holds every error code Silo may answer with (those with parts filled at run time are in the error code reference).\nvar ErrorCodes = []ErrorCodeInfo{\n${model.errorCodes.map((e) => `\t{${goString(e.code)}, []string{${e.categories.map(goString).join(', ')}}},`).join('\n')}\n}\n\n`
          + `// CategoryStatus is each error category's HTTP status.\nvar CategoryStatus = map[string]int{\n${Object.entries(model.categories).map(([k, v]) => `\t${`${goString(k)}:`.padEnd(width)} ${v},`).join('\n')}\n}\n\n`
          + `// Scopes are the scopes a token may be given.\nvar Scopes = []string{${model.scopes.map(goString).join(', ')}}\n`;
      })(),
    },
    {
      path: 'README.md',
      body: [
        `# ${model.title}: Go SDK ${model.version}`,
        '',
        `Made from ${model.origin}/api/v1/openapi.json (${model.digest}). Go 1.23 or later; the standard library only.`,
        `Put the folder in your module (or \`go mod edit -replace ${GO_MODULE}=./silo\`) and import \`${GO_MODULE}\`.`,
        '',
        '```go',
        'client := silo.New(silo.Options{Credentials: silo.ClientCredentials{ClientID: os.Getenv("SILO_CLIENT_ID"), ClientSecret: os.Getenv("SILO_CLIENT_SECRET")}})',
        'events, err := client.ListWebhookEvents(ctx)',
        'if silo.IsCode(err, "developer.scope_missing") { /* … */ }',
        '```',
        '',
        'Each method takes a context, its Params (path and query parameters), its body and call options. A route that pages',
        'also has a method ending `Pages` to range over. A person signs in with `SignInWithBrowser` or `SignInWithDevice`;',
        'keep `OnTokens`\' refresh token, which replaces itself each time it is used.',
        '',
        USE_TERMS,
      ].join('\n'),
    },
  ];
}

export { pascal };
