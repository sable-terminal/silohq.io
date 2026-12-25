// A person's SQL, read only for where its statements end (ENG-687). The Data Silo's engine runs every statement it is
// sent in one request, even when the client asked for one (checked on 4.2.0, 21 December 2026: "set …; select …"
// ran both), so a second statement could change the session's limits before the first is read. Silo sends a
// person's text only when it holds exactly one statement.
//
// The engine's reading, which this follows (checked on 4.2.0, 21 December 2026): '…' and "…" strings take a backslash
// escape and a doubled quote; `…` names take a doubled backtick; -- (with or without a space) runs to the end of the
// line, /* … */ to its end; # is not a comment. A semicolon inside a comment is refused as well, so a difference in
// how a comment is read can never hide a second statement. Nothing is rewritten.

export interface ScriptReading {
  /** Each statement's own text, trimmed; whitespace and comments alone are left out. */
  statements: string[];
  /** A semicolon inside a comment. */
  semicolonInComment: boolean;
  /** The whole text with every comment (optimiser hints too) a space, for reading what kind of statement it is. */
  uncommented: string;
}

export function readScript(script: string): ScriptReading {
  const statements: string[] = [];
  let semicolonInComment = false;
  let uncommented = '';
  let copied = 0;
  const skip = (from: number, to: number) => {
    uncommented += `${script.slice(copied, from)} `;
    copied = to;
  };
  let start = 0;
  let i = 0;
  let meaningful = false;
  const push = (end: number) => {
    const text = script.slice(start, end).trim();
    if (meaningful && text !== '') statements.push(text);
    meaningful = false;
  };
  while (i < script.length) {
    const c = script[i]!;
    const next = script[i + 1];
    if (c === '-' && next === '-') {
      const end = script.indexOf('\n', i);
      const stop = end < 0 ? script.length : end + 1;
      if (script.slice(i, stop).includes(';')) semicolonInComment = true;
      skip(i, stop);
      i = stop;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = script.indexOf('*/', i + 2);
      const stop = end < 0 ? script.length : end + 2;
      if (script.slice(i, stop).includes(';')) semicolonInComment = true;
      // An optimiser hint (/*+ … */) is part of the statement.
      if (script[i + 2] === '+') meaningful = true;
      skip(i, stop);
      i = stop;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      meaningful = true;
      i += 1;
      while (i < script.length) {
        if (script[i] === '\\' && c !== '`') { i += 2; continue; }
        if (script[i] === c) {
          if (script[i + 1] === c) { i += 2; continue; }
          break;
        }
        i += 1;
      }
      i += 1;
      continue;
    }
    if (c === ';') {
      push(i);
      start = i + 1;
      i += 1;
      continue;
    }
    if (!/\s/.test(c)) meaningful = true;
    i += 1;
  }
  push(script.length);
  uncommented += script.slice(copied);
  return { statements, semicolonInComment, uncommented };
}

/** A hint that sets the session for one statement: it would lift the row cap and time limit Silo sets. */
export const SESSION_HINT = /\bset_var\s*\(/i;

// What a person's own statement may not reach (ENG-696): the engine lets any ordinary user read and write storage and
// make network requests named in the statement itself, and see its own addresses (found on 4.2.0, 22 December 2026).
// A person's SQL reads and writes only the organisation's own databases; files and buckets come in through the Data
// Silo's loads, under credentials Silo holds. Silo refuses these in plain words, and the engine refuses them again
// through one rule bound to each person's engine user (generator/doris.generator.ts PERSON_BOUNDS), which holds the
// three patterns below joined, so it can never drift from them (tests/utils/sqlScript.test.ts).

// Between two words, what the engine reads as nothing: space, a block comment, a line comment. The patterns allow it
// wherever the engine does, and a name in backticks, so neither Silo's check nor the engine's rule is passed by a
// table function's name in backticks, or with a comment before its bracket.
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|--[^\n]*\n)`;

/** Table functions that read storage or make requests outside the engine, or describe the engine's own nodes. */
export const OUTSIDE_REACH = new RegExp(
  String.raw`\x60?\b(?:s3|hdfs|http|file|local|query|frontends|frontends_disks|backends|iceberg_meta|hudi_meta|paimon_meta)\b\x60?${GAP}*\(`, 'i');
/** Storage named in the statement: results written out, tables exported, loads from inline storage, storage settings. */
export const INLINE_STORAGE = new RegExp(
  String.raw`\binto${GAP}+outfile\b|\bexport${GAP}+table\b|\bwith${GAP}+(?:s3|hdfs|broker)\b|\b(?:s3|aws|azure|gcs|hadoop)\.[a-z_]+|\bfs\.defaultfs\b|\baws_(?:endpoint|access_key|secret_key|region)\b`, 'i');
/** The engine's own nodes and everyone's running queries. */
export const CLUSTER_VIEW = new RegExp(String.raw`\bshow${GAP}+(?:frontends|backends|proc|broker)\b|\bactive_queries\b|\bbackend_active_tasks\b`, 'i');

/** The three as the engine's rule holds them: case-insensitive, joined. */
export const PERSON_BOUNDS_PATTERN = `(?i)${[OUTSIDE_REACH, INLINE_STORAGE, CLUSTER_VIEW].map((r) => r.source).join('|')}`;

// What a person's own statement may be (ENG-696): the engine's rules hold only queries (found on 4.2.0, 22 December
// 2026: INSERT … SELECT, CREATE TABLE … AS SELECT, EXPORT and LOAD pass a rule that refuses SELECT and OUTFILE), so
// Silo admits only these kinds of statement, read with comments and backticks taken out, and the bounds above are read
// the same way, so `s3`(…) or s3 /* … */ (…) cannot pass for anything else.
const KINDS: readonly [RegExp, string][] = [
  [/^(?:select|with|values)\b/, 'query'],
  [/^(?:insert|update|delete|merge)\b/, 'change'],
  [/^(?:create|alter|drop)\s+(?:temporary\s+)?(?:table|view|materialized\s+view|index)\b/, 'definition'],
  [/^(?:truncate|recover)\s+table\b/, 'definition'],
  [/^cancel\s+alter\s+table\b/, 'definition'],
  [/^analyze\s+table\b/, 'definition'],
  // ENG-689: a materialised view refreshed when asked, and its refresh job paused and resumed or a refresh stopped.
  [/^refresh\s+materialized\s+view\b/, 'definition'],
  [/^(?:pause|resume)\s+materialized\s+view\s+job\s+on\b/, 'definition'],
  [/^cancel\s+materialized\s+view\s+task\b/, 'definition'],
  [/^(?:desc|describe|explain)\b/, 'description'],
  [/^show\s+(?:full\s+)?(?:tables|databases|schemas|columns|fields|views|create\s+(?:table|view|materialized\s+view|database)|index|indexes|keys|partitions|table\s+status|alter\s+table|processlist|data|variables|warnings|errors)\b/, 'description'],
];

/** A statement as its kind is read: comments and backticks out, spaces single, leading brackets gone, lower case. */
const kindText = (statement: string): string =>
  readScript(statement).uncommented.replaceAll('`', '').replace(/\s+/g, ' ').trim().replace(/^\(+\s*/, '').toLowerCase();

/** The kind of a person's statement, or undefined where it is none Silo runs for them. */
export function statementKind(statement: string): string | undefined {
  const text = kindText(statement);
  return KINDS.find(([pattern]) => pattern.test(text))?.[1];
}

/** Whether a statement makes or changes a view or materialised view: what it reads is checked after it runs (ENG-697). */
export function makesView(statement: string): boolean {
  return /^(?:create|alter) (?:view|materialized view)\b/.test(kindText(statement));
}

/** The word a statement starts with, as a person wrote it (letters only, at most 30), to name it when it is refused. */
export function firstWord(statement: string): string {
  return /[a-z_]+/i.exec(readScript(statement).uncommented)?.[0]?.slice(0, 30) ?? '';
}

/** The statement as the bounds read it: comments and backticks taken out. */
export const forBounds = (statement: string): string => readScript(statement).uncommented.replaceAll('`', '');

/** A statement that makes or drops a function (ENG-694, D-15): those are made by Silo from the page, never in SQL. */
export const makesFunction = (statement: string): boolean =>
  /^\s*(create|drop)\s+(or\s+replace\s+)?(global\s+)?(alias\s+)?(tables\s+)?(aggregate\s+)?function\b/i.test(forBounds(statement));

// ----------------------------------------------------------------------------- a tool's prepared statement (ENG-716)
// A person's own statement with values bound: authored SQL, so here beside the rest of what reads a person's SQL, not in
// the SQL builder, which only Silo's protocol engines and warehouse generator use.

/** A value a tool bound to a prepared statement's placeholder, as the MySQL protocol carried it. */
export type BoundValue = null | string | number | bigint | boolean | Buffer | { readonly decimal: string };

/**
 * Where a person's own statement holds its placeholders: each ? outside quoted text, quoted names and comments, as the
 * engine (MySQL's grammar) reads them. Their offsets, in order.
 */
export function placeholderOffsets(text: string): number[] {
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"' || c === '`') {
      // Quoted: a backslash escapes in '...' and "..." (MySQL's rule), and a doubled quote stands for one.
      for (i++; i < text.length; i++) {
        if (text[i] === '\\' && c !== '`') { i++; continue; }
        if (text[i] === c) {
          if (text[i + 1] === c) { i++; continue; }
          break;
        }
      }
    } else if (c === '#' || (c === '-' && text[i + 1] === '-' && (i + 2 >= text.length || /\s/.test(text[i + 2]!)))) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else if (c === '?') {
      at.push(i);
    }
  }
  return at;
}

/** A bound value as the engine reads it in a statement: by MySQL's rules, so no value can end its quotes or add a clause. */
function boundLiteral(value: BoundValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('a bound number must be finite');
    return String(value);
  }
  if (Buffer.isBuffer(value)) return value.length === 0 ? "''" : `X'${value.toString('hex')}'`;
  if (typeof value === 'object') {
    if (!/^-?\d{1,65}(\.\d{1,30})?$/.test(value.decimal)) throw new TypeError('a bound decimal is digits with at most one point');
    return value.decimal;
  }
  if (value.includes('\u0000')) return `X'${Buffer.from(value, 'utf8').toString('hex')}'`;
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}

/**
 * A person's prepared statement with its values bound, for the Data Silo's engine (MySQL's grammar): each placeholder
 * replaced by its value written as the engine reads one. The statement around them is the person's own, as they wrote it;
 * only Silo writes the values. Refused unless there is exactly one value for each placeholder.
 */
export function bindPlaceholders(text: string, values: readonly BoundValue[]): string {
  const offsets = placeholderOffsets(text);
  if (offsets.length !== values.length) throw new TypeError(`the statement has ${offsets.length} placeholders and ${values.length} values were bound`);
  let out = '';
  let from = 0;
  offsets.forEach((at, i) => {
    out += text.slice(from, at) + boundLiteral(values[i]!);
    from = at + 1;
  });
  return out + text.slice(from);
}
