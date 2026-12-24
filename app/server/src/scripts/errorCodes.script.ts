// The error code reference (Developer Mode, ENG-724): every code the server can answer with, in an error's `code` or
// inside an answer (a refusal, a finding, a check), found in the source, with the categories it is raised under (and so
// its HTTP status) where the source says, and the message where it is written out. Generated into
// src/contracts/gateway/errorCodes.generated.ts, which the gateway serves at /api/v1/error-codes.json and the API's
// documentation lists; tests/architecture/errorCodes.test.ts fails until it is current, so a code thrown anywhere is in
// the reference.
//
// What it finds, in every .ts file under src:
// - a code written out where an error is built: `code: 'area.reason'` within an AppError (or a subclass's super), and a
//   ContractViolation's code;
// - a code written out in an object: a refusal or finding an answer carries, which may also become an error's code
//   (`code: refusal.code`), or a constant an error takes its code from (`code: NOT_JSON.code`, then its category);
// - a code built from a value, such as `oauth.${error}`, as a pattern: `oauth.<error>`;
// - a code passed to a helper in the same file whose first parameter becomes the code of the AppError it builds
//   (`refuse('area.reason', ...)`, `new Refusal('reason', ...)`), with the helper's prefix;
// - an error with no code: its code is its category.
// A code taken from another error at run time (`code: error.code`) is that error's, found where it was raised.
//
// Usage: node src/scripts/errorCodes.script.ts          writes the file
//        node src/scripts/errorCodes.script.ts --check  fails if the file is not current

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CATEGORIES, httpStatusFor, type ErrorCategory } from '../utils/errors.util.ts';
import { scan, type Literal } from '../utils/sourceScan.util.ts';

const SERVER_DIR = path.resolve(import.meta.dirname, '../..');
const SRC = path.join(SERVER_DIR, 'src');
export const ERROR_CODES_FILE = path.join(SRC, 'contracts/gateway/errorCodes.generated.ts');

/** A code: lower-case words joined by dots, at least two, a pattern's placeholders as <name>. */
const CODE = /^[a-z][a-z0-9_]*(?:\.(?:[a-z0-9_]+|<[a-zA-Z]+>|[a-z0-9_]*<[a-zA-Z]+>[a-z0-9_]*))+$/;
const CATEGORIES: ReadonlySet<string> = new Set(ERROR_CATEGORIES);

/**
 * Codes made from a value the source cannot show, by the family's own rule: each is listed in full.
 * Rate limits are `<listener>.rate_limited.<limit>` (middleware/rateLimit.middleware.ts).
 */
const COMPUTED: readonly { code: string; category: ErrorCategory; message: string }[] = [
  ...['edge_address', 'edge_session', 'edge_session_organisation'].map((limit) => ({
    code: `gateway.rate_limited.${limit}`, category: 'rate_limited' as const, message: 'too many requests; wait and try again',
  })),
  ...['staff_address', 'staff_session'].map((limit) => ({
    code: `admin_portal.rate_limited.${limit}`, category: 'rate_limited' as const, message: 'too many requests; wait and try again',
  })),
  // Developer Mode's windows, where an organisation sets them (ENG-725).
  ...['developer_organisation', 'developer_person', 'developer_credential'].map((limit) => ({
    code: `gateway.rate_limited.${limit}`, category: 'rate_limited' as const,
    message: 'too many requests for your organisation\'s Developer Mode limits; wait and try again',
  })),
];

export interface ErrorCodeEntry {
  code: string;
  categories: ErrorCategory[];
  message: string | undefined;
}

interface Found {
  code: string;
  category: ErrorCategory | undefined;
  message: string | undefined;
}

/**
 * Every server source file. The SDKs' runtimes (services/gateway/sdkRuntime) are left out: they run in a customer's
 * program, and the codes they raise (sdk.timeout when an attempt takes too long, sdk.unreachable when Silo cannot be
 * reached) never come from Silo.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'sdkRuntime' ? [] : files(full);
    return full.endsWith('.ts') && !full.endsWith('.generated.ts') ? [full] : [];
  });
}

/** The name a placeholder takes from its expression: `frame.reason ?? 'refused'` is reason. */
function placeholder(expression: string): string {
  const head = expression.split(/\?\?|\|\||\(/)[0]!;
  const words = head.match(/[A-Za-z_$][\w$]*/g) ?? ['value'];
  return words[words.length - 1]!.replace(/\$/g, '');
}

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };

/** A literal's text as it reads at run time: its escapes undone. */
const unescape = (text: string): string =>
  text.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_m, e: string) =>
    e.startsWith('u{') ? String.fromCodePoint(parseInt(e.slice(2, -1), 16))
      : e.length > 1 ? String.fromCodePoint(parseInt(e.slice(1), 16)) : ESCAPES[e] ?? e);

/** A literal's text with each interpolation as <name>. */
function textOf(source: string, literal: Literal): string {
  if (literal.kind === 'string' || !literal.interpolated) return unescape(literal.text);
  const raw = source.slice(literal.start + 1, literal.end - 1);
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '\\') {
      out += unescape(raw.slice(i, i + 2));
      i += 2;
    } else if (raw[i] === '$' && raw[i + 1] === '{') {
      let depth = 0;
      let j = i + 2;
      for (; j < raw.length; j++) {
        if (raw[j] === '{') depth += 1;
        else if (raw[j] === '}') {
          if (depth === 0) break;
          depth -= 1;
        }
      }
      out += `<${placeholder(raw.slice(i + 2, j))}>`;
      i = j + 1;
    } else {
      out += raw[i];
      i += 1;
    }
  }
  return out;
}

/** The category and message of the error being built just before `at`: new AppError('cat', 'message', or super(. */
function errorBefore(blank: string, literals: readonly Literal[], source: string, at: number):
  { category: ErrorCategory | undefined; message: string | undefined } | undefined {
  const window = blank.slice(Math.max(0, at - 1200), at);
  const matches = [...window.matchAll(/\bnew\s+AppError\s*\(|\bsuper\s*\(|\bnew\s+ContractViolation\s*\(/g)];
  const last = matches[matches.length - 1];
  if (last === undefined) return undefined;
  const start = Math.max(0, at - 1200) + last.index + last[0].length;
  // The call must still be open at the code: no closing of its parentheses between.
  let depth = 0;
  for (let k = start; k < at; k++) {
    const ch = blank[k];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) return undefined;
      depth -= 1;
    }
  }
  if (last[0].includes('ContractViolation')) {
    const message = literals.find((l) => l.start >= start && l.start < at);
    return { category: 'validation', message: message === undefined ? undefined : textOf(source, message) };
  }
  const args = literals.filter((l) => l.start >= start && l.start < at);
  const first = args[0];
  const leading = first === undefined ? '' : blank.slice(start, first.start).trim();
  const category = first !== undefined && leading === '' && CATEGORIES.has(first.text) ? first.text as ErrorCategory : undefined;
  const second = args[1];
  const message = category !== undefined && second !== undefined && blank.slice(first!.end, second.start).trim() === ',' ? textOf(source, second) : undefined;
  return { category, message };
}

interface Helper {
  name: string;
  isClass: boolean;
  prefix: string;
  suffix: string;
  category: ErrorCategory | undefined;
}

/**
 * Helpers in a file whose first parameter becomes the code of the AppError they build: a function or arrow
 * (`const refuse = (code: string, message: string) => new AppError('validation', message, { code })`), or a class whose
 * constructor's first parameter does (`super('conflict', message, { code: \`tenant_migrations.${refusal}\` })`).
 */
function helpersOf(source: string, blank: string, literals: readonly Literal[]): Helper[] {
  const helpers: Helper[] = [];
  const definitions = [
    ...[...blank.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(\s*([A-Za-z_$][\w$]*)\s*[:,)]/g)]
      .map((m) => ({ name: m[1]!, param: m[2]!, at: m.index + m[0].length, isClass: false })),
    ...[...blank.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*[:,)]/g)]
      .map((m) => ({ name: m[1]!, param: m[2]!, at: m.index + m[0].length, isClass: false })),
    ...[...blank.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+AppError\s*\{[\s\S]*?\bconstructor\s*\(\s*([A-Za-z_$][\w$]*)\s*[:,)]/g)]
      .map((m) => ({ name: m[1]!, param: m[2]!, at: m.index + m[0].length, isClass: true })),
  ];
  for (const { name, param, at, isClass } of definitions) {
    const body = blank.slice(at, at + 700);
    const built = /\bnew\s+AppError\s*\(|\bsuper\s*\(/.exec(body);
    if (built === undefined || built === null) continue;
    const callStart = at + built.index;
    const shorthand = new RegExp(`\\{\\s*code\\s*[,}]|[,{]\\s*code\\s*[,}]|\\bcode:\\s*${param.replace(/\$/g, '\\$')}\\b`);
    const window = blank.slice(callStart, callStart + 500);
    const opened = callStart + built[0].length;
    const first = literals.find((l) => l.start >= opened);
    const category = first !== undefined && blank.slice(opened, first.start).trim() === '' && CATEGORIES.has(first.text)
      ? first.text as ErrorCategory : undefined;
    let prefix: string | undefined;
    let suffix = '';
    if (param === 'code' && shorthand.test(window)) prefix = '';
    else if (new RegExp(`\\bcode:\\s*${param.replace(/\$/g, '\\$')}\\b`).test(window)) prefix = '';
    else {
      const template = literals.find((l) => l.kind === 'template' && l.interpolated && l.start > callStart && l.start < callStart + 500
        && /\bcode:\s*$/.test(blank.slice(Math.max(0, l.start - 20), l.start)));
      if (template !== undefined) {
        const raw = source.slice(template.start + 1, template.end - 1);
        const m = new RegExp(`^([a-z0-9_.]*)\\$\\{\\s*${param.replace(/\$/g, '\\$')}\\s*\\}([a-z0-9_.]*)$`).exec(raw);
        if (m !== null) {
          prefix = m[1]!;
          suffix = m[2]!;
        }
      }
    }
    if (prefix === undefined) continue;
    helpers.push({ name, isClass, prefix, suffix, category });
  }
  return helpers;
}

function foundIn(source: string): Found[] {
  const { blank, literals } = scan(source);
  const found: Found[] = [];
  const add = (code: string, category: ErrorCategory | undefined, message: string | undefined): void => {
    if (CODE.test(code)) found.push({ code, category, message });
  };
  for (const literal of literals) {
    const before = blank.slice(Math.max(0, literal.start - 160), literal.start);
    // `code: 'x.y'`, or one side of a ternary after `code:`.
    if (/\bcode:\s*$/.test(before) || /\bcode:\s*[^,;{}()]*\?\s*$/.test(before) || /\bcode:\s*[^,;{}()]*\?[^,;{}()]*:\s*$/.test(before)) {
      const error = errorBefore(blank, literals, source, literal.start);
      if (error !== undefined) {
        add(textOf(source, literal), error.category, error.message);
        continue;
      }
      // Kept in an object first: a refusal, finding or check in an answer, or a constant an error takes its code from
      // later (`const NOT_JSON = { code: '...', message }` and then `code: NOT_JSON.code`). Its message is the object's.
      const sibling = literals.find((l) => l.start > literal.end && l.start < literal.end + 400
        && /\b(?:message|reason):\s*$/.test(blank.slice(Math.max(0, l.start - 20), l.start))
        && !/[{}]/.test(blank.slice(literal.end, l.start)));
      const holder = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\{[^{}]*$/.exec(blank.slice(Math.max(0, literal.start - 300), literal.start));
      let category: ErrorCategory | undefined;
      if (holder !== null) {
        const use = new RegExp(`\\bcode:\\s*${holder[1]!.replace(/\$/g, '\\$')}\\.code\\b`).exec(blank);
        if (use !== null) category = errorBefore(blank, literals, source, use.index)?.category;
      }
      add(textOf(source, literal), category, sibling === undefined ? undefined : textOf(source, sibling));
      continue;
    }
    // new ContractViolation('message', 'code', issues): the code is the second argument.
    if (/\bnew\s+ContractViolation\s*\(\s*(['`])[^'`]*\1\s*,\s*$/.test(blank.slice(Math.max(0, literal.start - 600), literal.start))) {
      const message = literals.filter((l) => l.end <= literal.start).at(-1);
      add(textOf(source, literal), 'validation', message === undefined ? undefined : textOf(source, message));
    }
  }
  for (const helper of helpersOf(source, blank, literals)) {
    const call = new RegExp(`${helper.isClass ? '\\bnew\\s+' : '(?<![\\w$.])'}${helper.name.replace(/\$/g, '\\$')}\\s*\\(\\s*$`);
    for (const literal of literals) {
      if (!call.test(blank.slice(Math.max(0, literal.start - 80), literal.start))) continue;
      const args = literals.filter((l) => l.start > literal.end && l.start < literal.end + 400);
      const second = args[0];
      const message = second !== undefined && blank.slice(literal.end, second.start).trim() === ',' ? textOf(source, second) : undefined;
      add(`${helper.prefix}${textOf(source, literal)}${helper.suffix}`, helper.category, message);
    }
  }
  return found;
}

/** Every code in the source, sorted, with the categories it is raised under. */
export function errorCodeEntries(): ErrorCodeEntry[] {
  const byCode = new Map<string, { categories: Set<ErrorCategory>; message: string | undefined }>();
  const note = (code: string, category: ErrorCategory | undefined, message: string | undefined): void => {
    const entry = byCode.get(code) ?? { categories: new Set<ErrorCategory>(), message: undefined };
    if (category !== undefined) entry.categories.add(category);
    if (entry.message === undefined && message !== undefined && message.trim() !== '') entry.message = message;
    byCode.set(code, entry);
  };
  for (const file of files(SRC).sort()) {
    for (const { code, category, message } of foundIn(readFileSync(file, 'utf8'))) note(code, category, message);
  }
  for (const { code, category, message } of COMPUTED) note(code, category, message);
  return [...byCode.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([code, { categories, message }]) => ({
      code, categories: ERROR_CATEGORIES.filter((c) => categories.has(c)), message,
    }));
}

const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

export async function errorCodes(): Promise<string> {
  const entries = errorCodeEntries();
  const lines = [
    '// Generated by app/server: node src/scripts/errorCodes.script.ts. Do not edit; regenerate when an error code is',
    '// added, changed or removed (tests/architecture/errorCodes.test.ts fails until it is current).',
    '',
    'export interface ErrorCodeReference {',
    '  /** The code, or a pattern whose <name> parts are filled at run time. */',
    '  readonly code: string;',
    '  /** The categories it is raised under as an error; each answers with its own HTTP status. Empty where the source does not say, or where the code is carried inside an answer (a refusal, a finding). */',
    '  readonly categories: readonly string[];',
    '  /** The message, where it is written out; <name> parts are filled at run time. */',
    '  readonly message?: string;',
    '}',
    '',
    '/** An error with no code of its own carries its category as its code. */',
    `export const CATEGORY_STATUS: Readonly<Record<string, number>> = {`,
    ...ERROR_CATEGORIES.map((c) => `  ${c}: ${httpStatusFor(c)},`),
    '};',
    '',
    'export const ERROR_CODES: readonly ErrorCodeReference[] = [',
    ...entries.map(({ code, categories, message }) =>
      `  { code: ${quote(code)}, categories: [${categories.map(quote).join(', ')}]${message === undefined ? '' : `, message: ${quote(message)}`} },`),
    '];',
    '',
  ];
  return lines.join('\n');
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = await errorCodes();
  if (process.argv.includes('--check')) {
    const current = await readFile(ERROR_CODES_FILE, 'utf8').catch(() => '');
    if (current !== text) {
      process.stderr.write(`${path.relative(process.cwd(), ERROR_CODES_FILE)} is not current: run node src/scripts/errorCodes.script.ts in app/server\n`);
      process.exit(1);
    }
  } else {
    await writeFile(ERROR_CODES_FILE, text);
    process.stdout.write(`wrote ${path.relative(process.cwd(), ERROR_CODES_FILE)} (${errorCodeEntries().length} codes)\n`);
  }
}
