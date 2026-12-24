// Developer Mode, DM7 (ENG-728): the Python SDK, from the SDK model (sdkModel.service.ts). A package, silo: the runtime
// (sdkRuntime/python.runtime.py) as silo/_runtime.py, a TypedDict for each named object and an alias for each other
// named type in silo/models.py, and silo/client.py's Silo, with a method for every operation (path parameters in order,
// query parameters by keyword, the body after the path) and, for those that page, one ending _pages that yields each
// page. The standard library only; Python 3.9 or later.

import { readFileSync } from 'node:fs';
import { snake, summaryOf, USE_TERMS, type SdkModel, type SdkNamed, type SdkOperation, type SdkType } from './sdkModel.service.ts';

const RUNTIME = readFileSync(new URL('./sdkRuntime/python.runtime.py', import.meta.url), 'utf8');

const KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try',
  'while', 'with', 'yield', 'match', 'case', 'type', 'self', 'body', 'idempotency_key',
]);

/** A wire name as a Python parameter or method name. */
export function pyName(wire: string): string {
  let name = snake(wire) || 'value';
  if (/^[0-9]/.test(name)) name = `_${name}`;
  return KEYWORDS.has(name) ? `${name}_` : name;
}

const pyString = (s: string): string => JSON.stringify(s);
const docText = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');

function pyLiteral(value: string | number | boolean): string {
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return typeof value === 'string' ? pyString(value) : String(value);
}

export function pyType(t: SdkType): string {
  switch (t.kind) {
    case 'string': return t.enum === undefined || t.enum.length === 0 ? 'str' : `Literal[${t.enum.map(pyString).join(', ')}]`;
    case 'integer': return 'int';
    case 'number': return 'float';
    case 'boolean': return 'bool';
    case 'null': return 'None';
    case 'unknown': return 'Any';
    case 'literal': return `Literal[${pyLiteral(t.value)}]`;
    case 'array': return `List[${pyType(t.items)}]`;
    case 'tuple': return t.items.length === 0 ? 'Tuple[()]' : `Tuple[${t.items.map(pyType).join(', ')}]`;
    case 'map': return `Dict[str, ${pyType(t.values)}]`;
    case 'ref': return pyString(t.name);
    case 'union': return `Union[${t.variants.map(pyType).join(', ')}]`;
    case 'nullable': return `Optional[${pyType(t.inner)}]`;
  }
}

function fieldsDict(fields: readonly { name: string; type: SdkType }[]): string {
  return `{${fields.map((f) => `${pyString(f.name)}: ${pyType(f.type)}`).join(', ')}}`;
}

function model(t: SdkNamed): string {
  const doc = t.description === undefined ? '' : `# ${t.description.replace(/\s+/g, ' ')}\n`;
  if (t.kind === 'alias') return `${doc}${t.name} = ${t.type.kind === 'ref' ? `Union[${pyType(t.type)}]` : pyType(t.type)}\n`;
  const required = t.fields.filter((f) => f.required);
  const optional = t.fields.filter((f) => !f.required);
  if (optional.length === 0) return `${doc}${t.name} = TypedDict(${pyString(t.name)}, ${fieldsDict(required)})\n`;
  if (required.length === 0) return `${doc}${t.name} = TypedDict(${pyString(t.name)}, ${fieldsDict(optional)}, total=False)\n`;
  return [
    `_${t.name}Required = TypedDict(${pyString(`_${t.name}Required`)}, ${fieldsDict(required)})`,
    `_${t.name}Optional = TypedDict(${pyString(`_${t.name}Optional`)}, ${fieldsDict(optional)}, total=False)`,
    `${doc}class ${t.name}(_${t.name}Required, _${t.name}Optional):`,
    '    pass',
    '',
  ].join('\n');
}

function method(op: SdkOperation, types: ReadonlyMap<string, SdkNamed>): string {
  const params = op.params === null ? [] : (types.get(op.params.type) as Extract<SdkNamed, { kind: 'object' }>).fields;
  const path = params.filter((p) => p.location === 'path');
  const query = [...params.filter((p) => p.location === 'query')].sort((a, b) => Number(b.required) - Number(a.required));
  const args = ['self', ...path.map((p) => `${pyName(p.name)}: ${pyType(p.type)}`)];
  if (op.body !== null) args.push(op.body.required ? `body: ${pyType(op.body.type)}` : `body: Optional[${pyType(op.body.type)}] = None`);
  const keywords = query.map((p) => (p.required ? `${pyName(p.name)}: ${pyType(p.type)}` : `${pyName(p.name)}: Optional[${pyType(p.type)}] = None`));
  const pageKeywords = [...keywords];
  if (op.keyed) keywords.push('idempotency_key: Optional[str] = None');
  const signature = (name: string, kw: string[], out: string) => `    def ${name}(${[...args.slice(0, op.body === null || name.endsWith('_pages') ? 1 + path.length : args.length), ...(kw.length > 0 ? ['*', ...kw] : [])].join(', ')}) -> ${out}:`;
  const spec = `{"name": ${pyString(op.name)}, "method": ${pyString(op.method)}, "path": ${pyString(op.path)}, "keyed": ${op.keyed ? 'True' : 'False'}, "signed_in": ${op.signedIn ? 'True' : 'False'}, "paging": ${
    op.paging === null ? 'None' : `{"next": ${pyString(op.paging.next)}, "into": ${pyString(op.paging.into)}}`}}`;
  const values = params.length === 0 ? 'None' : `{${params.map((p) => `${pyString(p.name)}: ${pyName(p.name)}`).join(', ')}}`;
  const out = op.response.type === null ? 'None' : pyType(op.response.type);
  const lines = [`${op.method} ${op.path}`, '', ...summaryOf(op).flatMap((l) => [l, ''])];
  if (op.deprecated !== null) lines.push(`Deprecated since ${op.deprecated.since}; served until ${op.deprecated.sunset}${op.deprecated.successor === undefined ? '' : `: use ${pyName(op.deprecated.successor)}`}.`, '');
  const doc = `        """${docText(lines.join('\n        ').trimEnd())}\n        """`;
  const call = `self._request(${spec}, ${values}, ${op.body === null ? 'None' : 'body'}${op.keyed ? ', idempotency_key=idempotency_key' : ''})`;
  let text = `${signature(pyName(op.name), keywords, out)}\n${doc}\n        return ${call}\n`;
  if (op.paging !== null) {
    text += `\n${signature(`${pyName(op.name)}_pages`, pageKeywords, `Iterator[${out}]`)}\n        """Each page of ${pyName(op.name)}, from the one asked for until the last."""\n        return self._pages(${spec}, ${values})\n`;
  }
  return text;
}

/** The package's files. */
export function pythonFiles(model_: SdkModel): { path: string; body: string }[] {
  const header = `# ${model_.title}: the Python SDK ${model_.version}, made from the API's document ${model_.digest} at ${model_.origin}.\n# Generated by Silo: do not edit; download it again for a newer API.\n`;
  const runtime = RUNTIME.replace(/^SILO_URL = .*$/m, `SILO_URL = ${pyString(model_.origin)}`)
    .replace(/^SDK_VERSION = .*$/m, `SDK_VERSION = ${pyString(model_.version)}`)
    .replace(/^OAUTH = .*$/m, `OAUTH = ${JSON.stringify(model_.auth)}`);
  const types = new Map(model_.types.map((t) => [t.name, t]));
  const typing = 'from typing import Any, Dict, Iterator, List, Literal, Optional, Tuple, TypedDict, Union  # noqa: F401\n';
  return [
    {
      path: 'silo/__init__.py',
      body: [
        `"""${model_.title}: the Python SDK ${model_.version}.`,
        '',
        'Every operation is a method of Silo. Sign in with a developer credential or an API client (ClientCredentials), or',
        'as a person with sign_in_with_browser or sign_in_with_device; refusals raise SiloError with the code that names them.',
        '"""',
        '',
        'from ._runtime import *  # noqa: F401,F403',
        'from ._codes import CATEGORY_STATUS, ERROR_CODES, SCOPES  # noqa: F401',
        'from .client import Silo  # noqa: F401',
        '',
      ].join('\n'),
    },
    { path: 'silo/_runtime.py', body: `${header}#\n${runtime}` },
    {
      path: 'silo/_codes.py',
      body: `${header}\n# Every error code Silo may answer with (those with parts filled at run time are in error_codes()).\nERROR_CODES = frozenset([\n${model_.errorCodes.map((e) => `    ${pyString(e.code)},`).join('\n')}\n])\n\n# Each error category's HTTP status.\nCATEGORY_STATUS = ${JSON.stringify(model_.categories)}\n\n# The scopes a token may be given.\nSCOPES = (${model_.scopes.map(pyString).join(', ')},)\n`,
    },
    { path: 'silo/models.py', body: `${header}\n${typing}\n\n${model_.types.map(model).join('\n')}` },
    {
      path: 'silo/client.py',
      body: `${header}\n${typing}\nfrom ._runtime import SiloClient\nfrom .models import *  # noqa: F401,F403\n\n\nclass Silo(SiloClient):\n    """Silo's API: a method for every operation, each as the person or client signed in may do it."""\n\n${model_.operations.map((op) => method(op, types)).join('\n')}`,
    },
    { path: 'silo/py.typed', body: '' },
    {
      path: 'pyproject.toml',
      body: [
        '[build-system]', 'requires = ["setuptools>=61"]', 'build-backend = "setuptools.build_meta"', '',
        '[project]', 'name = "silo-sdk"', `version = "${model_.version}"`, `description = "${model_.title}: the Python SDK"`, 'requires-python = ">=3.9"', 'readme = "README.md"', '',
        '[tool.setuptools]', 'packages = ["silo"]', '', '[tool.setuptools.package-data]', 'silo = ["py.typed"]', '',
      ].join('\n'),
    },
    {
      path: 'README.md',
      body: [
        `# ${model_.title}: Python SDK ${model_.version}`,
        '',
        `Made from ${model_.origin}/api/v1/openapi.json (${model_.digest}). Python 3.9 or later; the standard library only.`,
        'Install with `pip install .`, or put the `silo` folder beside your code.',
        '',
        '```python',
        'import os',
        'from silo import ClientCredentials, Silo, is_silo_error',
        '',
        'silo = Silo(ClientCredentials(os.environ["SILO_CLIENT_ID"], os.environ["SILO_CLIENT_SECRET"]))',
        'events = silo.list_webhook_events()',
        '```',
        '',
        'Each method takes path parameters in order, query parameters by keyword and the body after the path. A route that',
        'pages also has a method ending `_pages` that yields each page. A person signs in with `sign_in_with_browser` or',
        '`sign_in_with_device`; keep `on_tokens`\' refresh token, which replaces itself each time it is used.',
        '',
        USE_TERMS,
      ].join('\n'),
    },
  ];
}
