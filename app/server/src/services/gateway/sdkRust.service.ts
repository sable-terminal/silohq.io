// Developer Mode, DM7 (ENG-728): the Rust SDK, from the SDK model (sdkModel.service.ts). A crate, silo-sdk (imported
// as silo): the runtime (sdkRuntime/rust.runtime.rs) as src/runtime.rs, reqwest's transport behind the default
// `reqwest` feature (sdkRuntime/rust.transport.rs), a struct for each named object and an alias for each other named
// type in src/models.rs, and a method of Client for every operation in src/client.rs; a route that pages also has a
// method ending _pages, an iterator of pages. Blocking calls. A field that may hold one of several shapes is a
// serde_json::Value (read it into the variant's struct, which is generated too). A type that holds itself, directly or
// through others, is boxed where the cycle closes.

import { readFileSync } from 'node:fs';
import { snake, summaryOf, USE_TERMS, type SdkField, type SdkModel, type SdkNamed, type SdkOperation, type SdkType } from './sdkModel.service.ts';

const RUNTIME = readFileSync(new URL('./sdkRuntime/rust.runtime.rs', import.meta.url), 'utf8');
const TRANSPORT = readFileSync(new URL('./sdkRuntime/rust.transport.rs', import.meta.url), 'utf8');

const KEYWORDS = new Set([
  'as', 'break', 'const', 'continue', 'else', 'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
  'move', 'mut', 'pub', 'ref', 'return', 'static', 'struct', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while', 'async', 'await',
  'dyn', 'abstract', 'become', 'box', 'do', 'final', 'macro', 'override', 'priv', 'typeof', 'unsized', 'virtual', 'yield', 'try', 'gen',
]);
/** Keywords that cannot be raw identifiers. */
const UNRAW = new Set(['crate', 'self', 'super', 'Self']);
/** The runtime's own methods on Client, never an operation's name. */
const CLIENT_METHODS = new Set(['new', 'with_transport', 'url', 'tokens', 'access_token', 'sign_out', 'call', 'send', 'pages', 'mcp']);

/** A wire name as a Rust field or method name. */
export function rustName(wire: string): string {
  let name = snake(wire) || 'value';
  if (/^[0-9]/.test(name)) name = `n_${name}`;
  if (UNRAW.has(name)) return `${name}_`;
  return KEYWORDS.has(name) ? `r#${name}` : name;
}

const rsString = (s: string): string => JSON.stringify(s);

/** The named types each named type reaches without a Vec or map between (where a cycle needs a Box). */
function directEdges(t: SdkType, out: Set<string>): void {
  switch (t.kind) {
    case 'ref': out.add(t.name); return;
    case 'nullable': directEdges(t.inner, out); return;
    case 'tuple': t.items.forEach((i) => directEdges(i, out)); return;
    default: return;
  }
}

/** Each named type's strongly connected component (Tarjan's), so a reference inside one is boxed. */
function components(types: readonly SdkNamed[]): Map<string, number> {
  const edges = new Map<string, string[]>();
  for (const t of types) {
    const out = new Set<string>();
    if (t.kind === 'object') t.fields.forEach((f) => directEdges(f.type, out));
    else directEdges(t.type, out);
    edges.set(t.name, [...out]);
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const component = new Map<string, number>();
  let counter = 0;
  let next = 0;
  for (const root of edges.keys()) {
    if (index.has(root)) continue;
    // Iterative Tarjan: each frame is a node and the position in its edges.
    const frames: [string, number][] = [[root, 0]];
    index.set(root, counter); low.set(root, counter); counter += 1; stack.push(root); onStack.add(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const [node, at] = frame;
      const out = edges.get(node) ?? [];
      if (at < out.length) {
        frame[1] += 1;
        const to = out[at]!;
        if (!edges.has(to)) continue;
        if (!index.has(to)) {
          index.set(to, counter); low.set(to, counter); counter += 1; stack.push(to); onStack.add(to);
          frames.push([to, 0]);
        } else if (onStack.has(to)) {
          low.set(node, Math.min(low.get(node)!, index.get(to)!));
        }
        continue;
      }
      frames.pop();
      if (frames.length > 0) {
        const parent = frames[frames.length - 1]![0];
        low.set(parent, Math.min(low.get(parent)!, low.get(node)!));
      }
      if (low.get(node) === index.get(node)) {
        for (;;) {
          const member = stack.pop()!;
          onStack.delete(member);
          component.set(member, next);
          if (member === node) break;
        }
        next += 1;
      }
    }
  }
  return component;
}

interface Context { named: ReadonlyMap<string, SdkNamed>; component: ReadonlyMap<string, number>; owner: string }

function rsType(t: SdkType, ctx: Context, direct = true): string {
  switch (t.kind) {
    case 'string': return 'String';
    case 'integer': return 'i64';
    case 'number': return 'f64';
    case 'boolean': return 'bool';
    case 'null': case 'unknown': case 'union': return 'Value';
    case 'literal': return typeof t.value === 'string' ? 'String' : typeof t.value === 'boolean' ? 'bool' : 'f64';
    case 'array': return `Vec<${rsType(t.items, ctx, false)}>`;
    case 'tuple': return t.items.length === 0 ? '()' : `(${t.items.map((i) => rsType(i, ctx, direct)).join(', ')}${t.items.length === 1 ? ',' : ''})`;
    case 'map': return `BTreeMap<String, ${rsType(t.values, ctx, false)}>`;
    case 'ref': {
      const target = ctx.named.get(t.name);
      if (target?.kind === 'alias' && rsType(target.type, { ...ctx, owner: t.name }, false) === 'Value') return 'Value';
      const cyclic = ctx.component.has(t.name) && ctx.component.get(t.name) === ctx.component.get(ctx.owner);
      return direct && cyclic ? `Box<${t.name}>` : t.name;
    }
    case 'nullable': {
      const inner = rsType(t.inner, ctx, direct);
      return inner.startsWith('Option<') ? inner : `Option<${inner}>`;
    }
  }
}

function docLines(lines: readonly string[], indent: string): string {
  return lines.map((l) => (l === '' ? `${indent}///` : `${indent}/// ${l.replace(/\s+/g, ' ')}`)).join('\n');
}

function structField(f: SdkField, ctx: Context, taken: Set<string>): string {
  let name = rustName(f.name);
  for (let n = 2; taken.has(name); n += 1) name = `${rustName(f.name).replace(/^r#/, '')}_${n}`;
  taken.add(name);
  let type = rsType(f.type, ctx);
  const attrs: string[] = [];
  if (name.replace(/^r#/, '') !== f.name) attrs.push(`rename = ${rsString(f.name)}`);
  if (!f.required) {
    if (!type.startsWith('Option<')) type = `Option<${type}>`;
    attrs.push('skip_serializing_if = "Option::is_none"');
  }
  const doc = f.description === undefined ? '' : `${docLines([f.description], '    ')}\n`;
  return `${doc}${attrs.length > 0 ? `    #[serde(${attrs.join(', ')})]\n` : ''}    pub ${name}: ${type},`;
}

const SCALARS = new Set(['String', 'i64', 'f64', 'bool', 'Value']);

function paramsStruct(t: Extract<SdkNamed, { kind: 'object' }>, ctx: Context): string {
  const taken = new Set<string>();
  const fields: string[] = [];
  const encode: string[] = [];
  for (const f of t.fields) {
    let name = rustName(f.name);
    for (let n = 2; taken.has(name); n += 1) name = `${rustName(f.name).replace(/^r#/, '')}_${n}`;
    taken.add(name);
    const base = rsType(f.type, ctx);
    const inner = base.startsWith('Option<') ? base.slice(7, -1) : base;
    const text = (v: string) => (SCALARS.has(inner) ? `ParamText::param_text(${v})` : `serde_json::to_value(${v}).unwrap_or_default().param_text()`);
    const required = f.required && !base.startsWith('Option<');
    fields.push(`    pub ${name}: ${required ? inner : `Option<${inner}>`},`);
    const into = f.location === 'path' ? `path.push((${rsString(f.name)}, VALUE))` : `query.push((${rsString(f.name)}.to_string(), VALUE))`;
    encode.push(required ? `        ${into.replace('VALUE', text(`&self.${name}`))};`
      : `        if let Some(v) = &self.${name} {\n            ${into.replace('VALUE', text('v'))};\n        }`);
  }
  return `/// ${t.name}: the path and query parameters.\n#[derive(Debug, Clone, PartialEq, Default)]\npub struct ${t.name} {\n${fields.join('\n')}\n}\n\n`
    + `impl Params for ${t.name} {\n    fn encode(&self, path: &mut Vec<(&'static str, String)>, query: &mut Vec<(String, String)>) {\n${encode.join('\n')}\n        let _ = (&path, &query);\n    }\n}\n`;
}

function declaration(t: SdkNamed, named: ReadonlyMap<string, SdkNamed>, component: ReadonlyMap<string, number>): string {
  const ctx: Context = { named, component, owner: t.name };
  if (t.kind === 'object' && t.fields.some((f) => f.location !== undefined)) return paramsStruct(t, ctx);
  const doc = docLines([t.description ?? `${t.name}: one of the API's types.`], '');
  if (t.kind === 'alias') return `${doc}\npub type ${t.name} = ${rsType(t.type, { ...ctx, owner: '' }, false)};\n`;
  const taken = new Set<string>();
  return `${doc}\n#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]\n#[serde(default)]\npub struct ${t.name} {\n${t.fields.map((f) => structField(f, ctx, taken)).join('\n')}${t.fields.length > 0 ? '\n' : ''}}\n`;
}

function method(op: SdkOperation, named: ReadonlyMap<string, SdkNamed>): string {
  let name = rustName(op.name).replace(/^r#/, '');
  if (CLIENT_METHODS.has(name)) name = `${name}_op`;
  const ctx: Context = { named, component: new Map(), owner: '' };
  const spec = `Operation { name: ${rsString(op.name)}, method: ${rsString(op.method)}, path: ${rsString(op.path)}, keyed: ${op.keyed}, signed_in: ${op.signedIn}, paging: ${
    op.paging === null ? 'None' : `Some((${rsString(op.paging.next)}, ${rsString(op.paging.into)}))`} }`;
  const args = ['&self'];
  if (op.params !== null) args.push(`params: &${op.params.type}`);
  let bodyType = '()';
  if (op.body !== null) {
    bodyType = rsType(op.body.type, ctx, false);
    args.push(op.body.required ? `body: &${bodyType}` : `body: Option<&${bodyType}>`);
  }
  if (op.keyed) args.push('idempotency_key: Option<&str>');
  const out = op.response.type === null ? '()' : rsType(op.response.type, ctx, false);
  const lines = [`\`${op.method} ${op.path}\``, '', ...summaryOf(op).flatMap((l) => [l, ''])];
  while (lines.at(-1) === '') lines.pop();
  const deprecated = op.deprecated === null ? '' : `    #[deprecated(since = ${rsString(op.deprecated.since)}, note = ${rsString(`served until ${op.deprecated.sunset}${op.deprecated.successor === undefined ? '' : `: use ${rustName(op.deprecated.successor)}`}`)})]\n`;
  const params = op.params === null ? 'None' : 'Some(params)';
  const body = op.body === null ? 'None' : op.body.required ? 'Some(body)' : 'body';
  let text = `${docLines(lines, '    ')}\n${deprecated}    pub fn ${name}(${args.join(', ')}) -> Result<${out}, Error> {\n        self.send::<${bodyType}, ${out}>(&${spec}, ${params}, ${body}, ${op.keyed ? 'idempotency_key' : 'None'})\n    }\n`;
  if (op.paging !== null) {
    text += `\n    /// Each page of ${name}, from the one params ask for until the last.\n    pub fn ${name}_pages(&self, params: &${op.params!.type}) -> Pages<'_, ${out}> {\n        self.pages(${spec}, params)\n    }\n`;
  }
  return text;
}

/** The crate's files. */
export function rustFiles(model: SdkModel): { path: string; body: string }[] {
  const named = new Map(model.types.map((t) => [t.name, t]));
  const component = components(model.types);
  const header = `// ${model.title}: the Rust SDK ${model.version}, made from the API's document ${model.digest} at ${model.origin}.\n// Generated by Silo: do not edit; download it again for a newer API.\n`;
  const runtime = RUNTIME.split('\n').filter((_l, i, all) => i >= all.findIndex((l) => l.startsWith('use '))).join('\n')
    .replace(/^pub const SILO_URL: &str = .*$/m, `pub const SILO_URL: &str = ${rsString(model.origin)};`)
    .replace(/^pub const SDK_VERSION: &str = .*$/m, `pub const SDK_VERSION: &str = ${rsString(model.version)};`)
    .replace(/^const OAUTH: \[&str; 4\] = .*$/m, `const OAUTH: [&str; 4] = [${[model.auth.token, model.auth.revoke, model.auth.device, model.auth.authorise].map(rsString).join(', ')}];`);
  const transport = TRANSPORT.split('\n').filter((_l, i, all) => i >= all.findIndex((l) => l.startsWith('use '))).join('\n');
  return [
    {
      path: 'Cargo.toml',
      body: [
        '[package]', 'name = "silo-sdk"', `version = "${model.version}"`, 'edition = "2021"', 'rust-version = "1.80"', `description = "${model.title}: the Rust SDK"`,
        'publish = false', '', '[lib]', 'name = "silo"', 'path = "src/lib.rs"', '', '[features]', 'default = ["reqwest"]', 'reqwest = ["dep:reqwest"]', '',
        '[dependencies]', 'serde = { version = "1", features = ["derive"] }', 'serde_json = "1"',
        'reqwest = { version = "0.12", default-features = false, features = ["blocking", "rustls-tls"], optional = true }', '',
      ].join('\n'),
    },
    {
      path: 'src/lib.rs',
      body: `${header}\n//! Silo's API: a method of Client for every operation, each as the person or client signed in may do it.\n//! Sign in with Credentials::ClientCredentials (a developer credential or an API client), or as a person with\n//! sign_in_with_browser or sign_in_with_device; refusals are an Error whose code names them.\n\n#![allow(clippy::all, unused_imports, deprecated)]\n\nmod runtime;\npub use runtime::*;\n#[cfg(feature = "reqwest")]\nmod transport;\n#[cfg(feature = "reqwest")]\npub use transport::ReqwestTransport;\npub mod models;\npub use models::*;\nmod client;\npub mod codes;\n`,
    },
    { path: 'src/runtime.rs', body: `${header}\n${runtime}` },
    { path: 'src/transport.rs', body: `${header}\n${transport}` },
    {
      path: 'src/models.rs',
      body: `${header}\nuse crate::runtime::{ParamText, Params};\nuse serde::{Deserialize, Serialize};\nuse serde_json::Value;\nuse std::collections::BTreeMap;\n\n${model.types.map((t) => declaration(t, named, component)).join('\n')}`,
    },
    {
      path: 'src/client.rs',
      body: `${header}\nuse crate::models::*;\nuse crate::runtime::{Client, Error, Operation, Pages, Params};\nuse serde_json::Value;\nuse std::collections::BTreeMap;\n\nimpl Client {\n${model.operations.map((op) => method(op, named)).join('\n')}}\n`,
    },
    {
      path: 'src/codes.rs',
      body: `${header}\n/// Every error code Silo may answer with and its categories (those with parts filled at run time are in the error code reference).\npub const ERROR_CODES: &[(&str, &[&str])] = &[\n${model.errorCodes.map((e) => `    (${rsString(e.code)}, &[${e.categories.map(rsString).join(', ')}]),`).join('\n')}\n];\n\n/// Each error category's HTTP status.\npub const CATEGORY_STATUS: &[(&str, u16)] = &[${Object.entries(model.categories).map(([k, v]) => `(${rsString(k)}, ${v})`).join(', ')}];\n\n/// The scopes a token may be given.\npub const SCOPES: &[&str] = &[${model.scopes.map(rsString).join(', ')}];\n`,
    },
    {
      path: 'README.md',
      body: [
        `# ${model.title}: Rust SDK ${model.version}`,
        '',
        `Made from ${model.origin}/api/v1/openapi.json (${model.digest}). Blocking calls over reqwest (the default \`reqwest\` feature), or`,
        'your own `Transport` with `default-features = false`. Add it with `silo-sdk = { path = "silo-sdk" }`.',
        '',
        '```rust',
        'let client = silo::Client::new(silo::Options::new(silo::Credentials::ClientCredentials {',
        '    client_id: std::env::var("SILO_CLIENT_ID")?, client_secret: std::env::var("SILO_CLIENT_SECRET")?, scopes: vec![],',
        '}));',
        'let events = client.list_webhook_events()?;',
        '```',
        '',
        'A route that pages also has a method ending `_pages`, an iterator of pages. A person signs in with',
        '`sign_in_with_browser` or `sign_in_with_device`; keep `on_tokens`\' refresh token, which replaces itself each time it',
        'is used.',
        '',
        '## Blocking calls and async programs',
        '',
        'Calls block, on reqwest\'s blocking client. Call them from ordinary threads. Inside an async runtime such as tokio,',
        'reqwest\'s blocking client panics: there, run the call in `tokio::task::spawn_blocking`, or give the client your own',
        '`Transport`. An async client may follow (D-40).',
        '',
        USE_TERMS,
      ].join('\n'),
    },
  ];
}
