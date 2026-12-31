// Pipeline steps (D235): a table transformed step by step, the same for a preview and a run. A
// table is named columns and rows of values. The steps are a closed set: filter rows by a CEL
// condition; compute a column from a CEL expression; select columns (renaming, reordering, dropping);
// join another input on equal keys (inner or left); aggregate by columns (count, count distinct, sum,
// average, minimum, maximum); dedupe on columns; sort; limit. CEL is compiled by the caller (the
// expression evaluator, server-side), so this module stays pure: no I/O, nothing but the steps.
//
// The general steps any analysis needs (D319; never one scenario's):
// - series: each row repeated once for every period (day, week from Monday, month, quarter,
//   year) its range [from, to] touches, the period's start in a new column: a maintenance window
//   becomes its weeks; with no range columns, from and to are CEL, so a horizon is a calendar.
// - window: over partitions in an order, row numbers and ranks, the value a number of rows
//   before or after (lag, lead), running sums and counts, and moving sums and averages over the
//   rows before and including this one; first and last in the partition.
// - as_of_join: each row joined to the other input's latest row at or before its time (or the
//   earliest at or after it), on equal keys: a reading as it stood when a job ran.
// - traverse: from each row's node, the edges of another input walked down (parent to child) or
//   up (child to parent) to every level, a row per node reached with its depth, its root and the
//   product of the quantities on its path: a bill of materials exploded, or where a part is used.
//   A cycle ends its path and is counted; depth and rows are bounded.
// - unnest: a column holding a list becomes a row per item.
// - union: another input's rows appended, columns matched by name, missing ones empty.
// - optimise (D322): a plan chosen by an integer programme over the table, solved by HiGHS. Rows
//   with equal key columns share one decision variable (binary, integer or continuous, its bounds
//   CEL over the key's first row); each constraint is one per group of rows (none grouped: one over
//   all), the sum over the group's variables (each once, its coefficient CEL over its first row there,
//   default 1) against
//   a right-hand side (CEL over the group's first row); the objective minimises or maximises the sum
//   of each key's variable times its coefficient. The variable's value goes into a new column on
//   every row of its key, and the plan's standing (optimal, or the best found in the time allowed)
//   into another. A plan no assignment meets, or one with no bound, fails the step and says so.
// - code (D323): what no closed step expresses, written in TypeScript, Python, Rust, C, C++ or Go (ENG-624) and run
//   in the sandbox (utils/sandbox): main(rows) (Go's Main) is given the table as a list of row objects (column to
//   value) and returns rows the same way (columns in the order first seen), or { columns, rows }
//   to name its columns even when it returns no rows. Lists and objects in a value are kept as
//   JSON, as unnest reads them. Its time limit is the step's; a fault fails the step with the line
//   and what the code printed last. The sandbox is injected (StepTools), so this module stays pure.
// - extract (D383): values read from each row's text by Silo's AI: the step's columns, labelled by
//   name, given to the injected reader (StepTools.extract), which answers each row's values or
//   fails the whole step. Each value becomes a column of its type, empty where the text does not
//   state it or where the row has no text; a value the AI gives that is not of its type is empty too.
// - block (ENG-622): a block of the capability registry, run by the injected runner (StepTools.block) under its
//   contract: given the table so far and the other inputs it names, it gives the table from then on.

import { MAX_HIERARCHY_DEPTH } from '../../utils/hierarchy.util.ts';
import { readableText } from '../../utils/readableText.util.ts';
import type { CodeLanguage, RunCode, RunTrace, SandboxResult } from '../../utils/sandbox.util.ts';
import type { Solve } from '../../utils/solver.util.ts';
import { COMPILED_LANGUAGES, ENTRY_NAMES } from '../../utils/codeLanguages.util.ts';

export type Cell = string | number | boolean | null;
export interface Table { columns: string[]; rows: Cell[][] }

export type Step =
  | { op: 'filter'; cel: string }
  | { op: 'compute'; as: string; cel: string }
  | { op: 'select'; columns: { from: string; as?: string | undefined }[] }
  | { op: 'join'; input: string; on: [string, string][]; kind: 'inner' | 'left' }
  | { op: 'aggregate'; by: string[]; measures: { as: string; fn: 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max'; column?: string | undefined }[] }
  | { op: 'dedupe'; by: string[]; keepEmpty?: boolean | undefined }
  | { op: 'sort'; by: { column: string; direction: 'asc' | 'desc' }[] }
  | { op: 'limit'; rows: number }
  | { op: 'series'; from: string; to: string; period: Period; as: string }
  | { op: 'window'; partition: string[]; order: { column: string; direction: 'asc' | 'desc' }[]; functions: WindowFunction[] }
  | { op: 'as_of_join'; input: string; on: [string, string][]; time: [string, string]; direction: 'backward' | 'forward' }
  | { op: 'traverse'; input: string; node: string; parent: string; child: string; quantity?: string | undefined; direction: 'down' | 'up'; maxDepth: number }
  | { op: 'unnest'; column: string; as?: string | undefined }
  | { op: 'union'; input: string }
  | {
    op: 'optimise'; as: string; key: string[]; type: 'binary' | 'integer' | 'continuous'; lower?: string | undefined; upper?: string | undefined;
    objective: { sense: 'minimise' | 'maximise'; coefficient: string };
    constraints: { name: string; group: string[]; coefficient?: string | undefined; op: '<=' | '>=' | '='; rhs: string }[];
    seconds: number;
  }
  | { op: 'code'; language: CodeLanguage; source: string; seconds: number }
  | { op: 'extract'; from: string[]; fields: ExtractField[] }
  | { op: 'block'; block: string; version?: number | undefined; params?: Record<string, unknown> | undefined; inputs?: Record<string, string> | undefined };

export type ExtractType = 'string' | 'integer' | 'decimal' | 'date' | 'boolean';
export interface ExtractField { as: string; type: ExtractType; find: string }
/**
 * Reads the step's fields from each row's text (its columns labelled by name), answering each row's values by field name
 * in the order given; null where the row has no text. It throws (a StepError's message) where the step cannot be done whole.
 */
export type ReadText = (step: { from: readonly string[]; fields: readonly ExtractField[] }, texts: readonly (string | null)[], at: number) => Promise<Record<string, unknown>[]>;

export type { RunCode, Solve };

/** ENG-622: runs a registry block as a step, given the table so far and the pipeline's inputs; throws why it cannot. */
export type RunBlock = (step: Extract<Step, { op: 'block' }>, table: Table, inputs: ReadonlyMap<string, Table>) => Promise<Table>;

/** What the steps that reach outside the table use: the solver (optimise), the sandbox (code), Silo's AI (extract) and the registry (block). */
export interface StepTools {
  solve?: Solve | undefined; code?: RunCode | undefined; extract?: ReadText | undefined; block?: RunBlock | undefined;
  /** ENG-624: told how each code step ran (where, on what, how long, what it tried to reach), for a preview to show. */
  onCodeRun?: ((step: number, trace: RunTrace) => void) | undefined;
}

/** A code step returns at most this many columns. */
export const MAX_CODE_COLUMNS = 500;

/** An optimisation's bounds: a larger programme is refused, never cut. */
export const MAX_VARIABLES = 20_000;
export const MAX_CONSTRAINTS = 20_000;
export const MAX_TERMS = 500_000;

export type Period = 'day' | 'week' | 'month' | 'quarter' | 'year';
export type WindowFunction =
  | { as: string; fn: 'row_number' | 'rank' | 'dense_rank' | 'running_count' }
  | { as: string; fn: 'lag' | 'lead'; column: string; offset: number }
  | { as: string; fn: 'running_sum' | 'first' | 'last'; column: string }
  | { as: string; fn: 'moving_sum' | 'moving_avg'; column: string; rows: number };

/** A CEL expression compiled over the table's columns: a row's columns by name in, a value out. */
export type Compile = (expression: string, columns: readonly string[]) => (row: Readonly<Record<string, Cell>>) => unknown;

export class StepError extends Error {
  readonly step: number;
  /** ENG-839: where a column named is not there, the columns that are (for whoever writes the step again). */
  readonly columns: readonly string[] | undefined;
  constructor(step: number, message: string, columns?: readonly string[]) { super(message); this.step = step; this.name = 'StepError'; this.columns = columns; }
}

const MAX_ROWS = 200_000;
/** A series makes at most this many periods from one row's range. */
export const MAX_PERIODS = 5_000;
/** A traversal walks at most this deep. */
/** The same bound the relationship map measures hierarchies to (utils/hierarchy.util.ts). */
export const MAX_DEPTH = MAX_HIERARCHY_DEPTH;
const record = (columns: readonly string[], row: readonly Cell[]): Record<string, Cell> => Object.fromEntries(columns.map((c, i) => [c, row[i] ?? null]));
const cell = (v: unknown): Cell => (v === null || v === undefined ? null : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v
  : typeof v === 'bigint' ? Number(v) : JSON.stringify(v));
const keyOf = (values: readonly Cell[]) => JSON.stringify(values);
const compare = (a: Cell, b: Cell): number => {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

function index(t: Table, column: string, step: number): number {
  const i = t.columns.indexOf(column);
  if (i < 0) throw new StepError(step, `there is no column ${column} at this step`, t.columns);
  return i;
}

// ----------------------------------------------------------------------------- dates

const DAY = 86_400_000;

/** A cell as a UTC calendar day (milliseconds at its midnight): a date, or a timestamp's day; undefined where it is not one. */
function dayOf(v: Cell): number | undefined {
  if (typeof v !== 'string') return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m === null) return undefined;
  const t = v.length > 10 ? Date.parse(v) : Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(t)) return undefined;
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** The start of the period holding a day. Weeks start on Monday (ISO 8601). */
export function periodStart(day: number, period: Period): number {
  const d = new Date(day);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  switch (period) {
    case 'day': return day;
    case 'week': return day - ((d.getUTCDay() + 6) % 7) * DAY;
    case 'month': return Date.UTC(y, m, 1);
    case 'quarter': return Date.UTC(y, m - (m % 3), 1);
    case 'year': return Date.UTC(y, 0, 1);
  }
}

function nextPeriod(start: number, period: Period): number {
  const d = new Date(start);
  switch (period) {
    case 'day': return start + DAY;
    case 'week': return start + 7 * DAY;
    case 'month': return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    case 'quarter': return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, 1);
    case 'year': return Date.UTC(d.getUTCFullYear() + 1, 0, 1);
  }
}

const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** The starts of every period [from, to] touches, both ends included. */
export function periodsBetween(from: number, to: number, period: Period): string[] | 'too_many' {
  const out: string[] = [];
  for (let p = periodStart(from, period); p <= to; p = nextPeriod(p, period)) {
    out.push(isoDay(p));
    if (out.length > MAX_PERIODS) return 'too_many';
  }
  return out;
}

const asNumber = (v: Cell): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);

const startOf = (inputs: ReadonlyMap<string, Table>, first: string): Table => ({ columns: [...inputs.get(first)!.columns], rows: inputs.get(first)!.rows.map((r) => [...r]) });

/** The steps run over the first input, others joined by name; each step's error names the step. No code step (see runStepsWith). */
export function runSteps(inputs: ReadonlyMap<string, Table>, first: string, steps: readonly Step[], compile: Compile, solve?: Solve): Table {
  return applySteps(startOf(inputs, first), inputs, steps, 0, compile, solve);
}

/** The steps with every tool they may need: the closed steps between code and extract steps, each of those with its tool. */
export async function runStepsWith(inputs: ReadonlyMap<string, Table>, first: string, steps: readonly Step[], compile: Compile, tools: StepTools): Promise<Table> {
  let t = startOf(inputs, first);
  let from = 0;
  for (let i = 0; i <= steps.length; i++) {
    const s = steps[i];
    if (s !== undefined && s.op !== 'code' && s.op !== 'extract' && s.op !== 'block') continue;
    t = applySteps(t, inputs, steps.slice(from, i), from, compile, tools.solve);
    if (s?.op === 'code') t = await codeStep(t, s, i + 1, tools.code, tools.onCodeRun);
    else if (s?.op === 'extract') t = await extractStep(t, s, i + 1, tools.extract);
    else if (s?.op === 'block') t = await blockStep(t, s, i + 1, inputs, tools.block);
    from = i + 1;
  }
  return t;
}

function applySteps(start: Table, inputs: ReadonlyMap<string, Table>, steps: readonly Step[], offset: number, compile: Compile, solve?: Solve): Table {
  let t = start;
  steps.forEach((s, n) => {
    const step = offset + n + 1;
    switch (s.op) {
      case 'filter': {
        let test: ReturnType<Compile>;
        try { test = compile(s.cel, t.columns); } catch (e) { throw new StepError(step, `the condition does not compile: ${(e as Error).message}`); }
        t = { columns: t.columns, rows: t.rows.filter((r) => { try { return test(record(t.columns, r)) === true; } catch { return false; } }) };
        break;
      }
      case 'compute': {
        if (t.columns.includes(s.as)) throw new StepError(step, `there is already a column ${s.as}`);
        let f: ReturnType<Compile>;
        try { f = compile(s.cel, t.columns); } catch (e) { throw new StepError(step, `the expression does not compile: ${(e as Error).message}`); }
        t = { columns: [...t.columns, s.as], rows: t.rows.map((r) => { let v: Cell = null; try { v = cell(f(record(t.columns, r))); } catch { v = null; } return [...r, v]; }) };
        break;
      }
      case 'select': {
        const at = s.columns.map((c) => index(t, c.from, step));
        const names = s.columns.map((c) => c.as ?? c.from);
        if (new Set(names).size !== names.length) throw new StepError(step, 'two selected columns would have the same name');
        t = { columns: names, rows: t.rows.map((r) => at.map((i) => r[i] ?? null)) };
        break;
      }
      case 'join': {
        const other = inputs.get(s.input);
        if (other === undefined) throw new StepError(step, `there is no input ${s.input}`);
        const left = s.on.map(([l]) => index(t, l, step));
        const right = s.on.map(([, r]) => { const i = other.columns.indexOf(r); if (i < 0) throw new StepError(step, `${s.input} has no column ${r}`); return i; });
        const kept = other.columns.map((c, i) => ({ c: `${s.input}_${c}`, i })).filter((x) => !right.includes(x.i));
        const byKey = new Map<string, Cell[][]>();
        for (const r of other.rows) {
          const k = keyOf(right.map((i) => r[i] ?? null));
          byKey.set(k, [...(byKey.get(k) ?? []), r]);
        }
        const rows: Cell[][] = [];
        for (const r of t.rows) {
          const matches = byKey.get(keyOf(left.map((i) => r[i] ?? null))) ?? [];
          if (matches.length === 0 && s.kind === 'left') rows.push([...r, ...kept.map(() => null)]);
          for (const m of matches) rows.push([...r, ...kept.map((x) => m[x.i] ?? null)]);
          if (rows.length > MAX_ROWS) throw new StepError(step, `the join makes more than ${MAX_ROWS} rows`);
        }
        t = { columns: [...t.columns, ...kept.map((x) => x.c)], rows };
        break;
      }
      case 'aggregate': {
        const by = s.by.map((c) => index(t, c, step));
        const measured = s.measures.map((m) => (m.fn === 'count' && m.column === undefined ? -1 : index(t, m.column ?? '', step)));
        const groups = new Map<string, { key: Cell[]; rows: Cell[][] }>();
        for (const r of t.rows) {
          const key = by.map((i) => r[i] ?? null);
          const k = keyOf(key);
          const g = groups.get(k) ?? { key, rows: [] };
          g.rows.push(r);
          groups.set(k, g);
        }
        const value = (fn: string, values: Cell[]): Cell => {
          const nums = values.filter((v): v is number => typeof v === 'number');
          switch (fn) {
            case 'count': return values.filter((v) => v !== null).length;
            case 'count_distinct': return new Set(values.filter((v) => v !== null).map((v) => keyOf([v]))).size;
            case 'sum': return nums.reduce((a, b) => a + b, 0);
            case 'avg': return nums.length === 0 ? null : nums.reduce((a, b) => a + b, 0) / nums.length;
            case 'min': return values.filter((v) => v !== null).sort(compare)[0] ?? null;
            default: return values.filter((v) => v !== null).sort(compare).at(-1) ?? null;
          }
        };
        t = {
          columns: [...s.by, ...s.measures.map((m) => m.as)],
          rows: [...groups.values()].map((g) => [...g.key, ...s.measures.map((m, j) => (measured[j] === -1 ? g.rows.length : value(m.fn, g.rows.map((r) => r[measured[j]!] ?? null))))]),
        };
        break;
      }
      case 'dedupe': {
        const by = s.by.length === 0 ? t.columns.map((_, i) => i) : s.by.map((c) => index(t, c, step));
        const seen = new Set<string>();
        t = {
          columns: t.columns, rows: t.rows.filter((r) => {
            const key = by.map((i) => r[i] ?? null);
            if (s.keepEmpty === true && key.every((v) => v === null)) return true;
            const k = keyOf(key);
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          }),
        };
        break;
      }
      case 'sort': {
        const by = s.by.map((b) => ({ i: index(t, b.column, step), sign: b.direction === 'desc' ? -1 : 1 }));
        t = { columns: t.columns, rows: [...t.rows].sort((a, b) => { for (const { i, sign } of by) { const c = compare(a[i] ?? null, b[i] ?? null); if (c !== 0) return c * sign; } return 0; }) };
        break;
      }
      case 'limit':
        t = { columns: t.columns, rows: t.rows.slice(0, s.rows) };
        break;
      case 'series': t = series(t, s, step, compile); break;
      case 'window': t = windowed(t, s, step); break;
      case 'as_of_join': t = asOfJoin(t, inputOf(inputs, s.input, step), s, step); break;
      case 'traverse': t = traverse(t, inputOf(inputs, s.input, step), s, step); break;
      case 'unnest': t = unnest(t, s, step); break;
      case 'union': t = union(t, inputOf(inputs, s.input, step), step); break;
      case 'optimise':
        if (solve === undefined) throw new StepError(step, 'no solver is available here');
        t = optimise(t, s, step, compile, solve);
        break;
      case 'code': throw new StepError(step, 'code runs only where its sandbox is available');
      case 'extract': throw new StepError(step, 'Silo\'s AI reads text only where a pipeline runs');
      case 'block': throw new StepError(step, 'a block runs only where the registry is');
    }
  });
  return t;
}

async function blockStep(t: Table, s: Extract<Step, { op: 'block' }>, step: number, inputs: ReadonlyMap<string, Table>, run: RunBlock | undefined): Promise<Table> {
  if (run === undefined) throw new StepError(step, 'a block runs only where the registry is');
  try {
    return await run(s, t, inputs);
  } catch (error) {
    // The runner says why the block could not run as a StepError; its other faults (a service unreachable) go on as they are.
    if (error instanceof StepError) throw new StepError(step, error.message);
    throw error;
  }
}

// ----------------------------------------------------------------------------- code (D323)

function codeFailure(r: Extract<SandboxResult, { ok: false }>, seconds: number, language: CodeLanguage): string {
  const at = r.line === undefined ? '' : ` at line ${r.line}`;
  const compiled = (COMPILED_LANGUAGES as readonly string[]).includes(language);
  const why = r.kind === 'syntax' ? `the code does not ${compiled ? 'compile' : 'parse'}${at}: ${r.message}`
    : r.kind === 'timeout' ? `the code ran past its ${seconds} s limit`
      : r.kind === 'memory' ? 'the code ran out of memory'
        : r.kind === 'no_main' ? `the code defines no function ${ENTRY_NAMES[language]}(rows)`
          : r.kind === 'not_json' ? `main's result cannot be a table: ${r.message}`
            : r.kind === 'input' ? `the table is too large to give to code: ${r.message}`
              : r.kind === 'output' ? r.message
                : `the code failed${at}: ${r.message}`;
  const printed = r.log.trim();
  return printed === '' ? why : `${why} (it printed last: ${printed.length > 500 ? `…${printed.slice(-500)}` : printed})`;
}

async function codeStep(t: Table, s: Extract<Step, { op: 'code' }>, step: number, code: RunCode | undefined, onRun?: StepTools['onCodeRun']): Promise<Table> {
  if (code === undefined) throw new StepError(step, 'code runs only where its sandbox is available');
  const result = await code(s.language, s.source, t.rows.map((r) => record(t.columns, r)), { limits: { timeMs: s.seconds * 1000 } });
  if (result.trace !== undefined) onRun?.(step, result.trace);
  if (!result.ok) throw new StepError(step, codeFailure(result, s.seconds, s.language));
  return tableFrom(result.value, step);
}

// ----------------------------------------------------------------------------- extract (D383)

/** Characters of one row's text the AI reads, at most. */
export const MAX_EXTRACT_TEXT = 18_000;

/** A row's text as the AI reads it: each column that has text, labelled by its name, as people read it (decoded, markup reduced). Null where none has. */
export function rowText(t: Table, row: readonly Cell[], from: readonly number[]): string | null {
  const parts: string[] = [];
  for (const i of from) {
    const v = row[i];
    if (v === null || v === undefined) continue;
    const text = typeof v === 'string' ? readableText(v) : String(v);
    if (text.trim() !== '') parts.push(`${t.columns[i]}: ${text}`);
  }
  return parts.length === 0 ? null : parts.join('\n').slice(0, MAX_EXTRACT_TEXT);
}

/** A value the AI gave, as its type; null where it is none or not of the type. */
export function extractedCell(value: unknown, type: ExtractType): Cell {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'string': return typeof value === 'string' ? (value.trim() === '' ? null : value) : typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;
    case 'integer': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : NaN;
      return Number.isSafeInteger(n) ? n : null;
    }
    case 'decimal': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim().replaceAll(',', '')) ? Number(value.trim().replaceAll(',', '')) : NaN;
      return Number.isFinite(n) ? n : null;
    }
    case 'date': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value) ? value : null;
    case 'boolean': return typeof value === 'boolean' ? value : null;
  }
}

async function extractStep(t: Table, s: Extract<Step, { op: 'extract' }>, step: number, read: ReadText | undefined): Promise<Table> {
  if (read === undefined) throw new StepError(step, 'Silo\'s AI reads text only where a pipeline runs');
  const from = s.from.map((c) => index(t, c, step));
  for (const f of s.fields) if (t.columns.includes(f.as)) throw new StepError(step, `there is already a column ${f.as}`);
  if (new Set(s.fields.map((f) => f.as)).size !== s.fields.length) throw new StepError(step, 'two values would have the same column');
  const texts = t.rows.map((r) => rowText(t, r, from));
  let values: Record<string, unknown>[];
  try { values = await read(s, texts, step); } catch (e) { throw new StepError(step, (e as Error).message); }
  if (values.length !== t.rows.length) throw new StepError(step, 'Silo\'s AI did not answer every row');
  return {
    columns: [...t.columns, ...s.fields.map((f) => f.as)],
    rows: t.rows.map((r, n) => [...r, ...s.fields.map((f) => extractedCell(values[n]![f.as], f.type))]),
  };
}

const isRowObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** ENG-844: the names code commonly keeps its rows under, in an object holding nothing else. */
const ROWS_UNDER = ['rows', 'data', 'records', 'result', 'results', 'items'] as const;
const plain = (v: unknown): boolean => v === null || typeof v !== 'object';

/** ENG-844: what main returned, as whoever writes it again is told it: its kind, never a value. */
function kindOf(value: unknown): string {
  if (value === null || value === undefined) return 'nothing (main returned None, or did not return)';
  if (typeof value === 'string') return 'text';
  if (typeof value === 'number' || typeof value === 'bigint') return 'a number';
  if (typeof value === 'boolean') return 'true or false';
  return 'an object that is neither rows, columns of values nor one row';
}

/**
 * What main returned, as a table: a list of row objects, or { columns, rows } with each row an object or a list in column
 * order. ENG-844: also, as code commonly returns them, an object holding its rows under one name (rows, data, records,
 * result, results, items), columns of values (each a list, all as long), or one row of plain values. ENG-845: and
 * columns keyed by row (a pandas DataFrame's to_dict()).
 */
export function tableFrom(value: unknown, step: number): Table {
  let named: string[] | undefined;
  let items: unknown[];
  const keys = isRowObject(value) ? Object.keys(value) : [];
  // Rows under one name: a name code commonly uses, or any one name holding a list of row objects.
  const under = isRowObject(value) && keys.length === 1 && Array.isArray(value[keys[0]!])
    && (ROWS_UNDER.some((k) => k === keys[0]) || (value[keys[0]!] as unknown[]).every(isRowObject)) ? keys[0] : undefined;
  const lists = isRowObject(value) && keys.length > 0 && keys.every((k) => Array.isArray(value[k]))
    ? keys.map((k) => value[k] as unknown[]) : undefined;
  // ENG-845: columns keyed by row, as a pandas DataFrame's to_dict() gives them: each column an object over the same rows.
  const byRow = isRowObject(value) && keys.length > 0 && keys.every((k) => isRowObject(value[k]))
    ? keys.map((k) => value[k] as Record<string, unknown>) : undefined;
  const rowKeys = byRow === undefined ? [] : Object.keys(byRow[0]!);
  const sameRows = byRow !== undefined && byRow.every((c) => Object.keys(c).length === rowKeys.length && rowKeys.every((r) => r in c && plain(c[r])));
  if (Array.isArray(value)) items = value;
  else if (under !== undefined) items = (value as Record<string, unknown[]>)[under]!;
  else if (isRowObject(value) && Array.isArray(value.columns) && Array.isArray(value.rows)) {
    named = value.columns.map((c, i) => {
      if (typeof c !== 'string' || c.trim() === '' || c.length > 100) throw new StepError(step, `column ${i + 1} that main named is not a name of 1 to 100 characters`);
      return c;
    });
    if (new Set(named).size !== named.length) throw new StepError(step, 'main named a column twice');
    items = value.rows;
  } else if (lists !== undefined && lists.every((l) => l.length === lists[0]!.length) && lists.every((l) => l.every(plain))) {
    // Columns of values (a DataFrame's to_dict('list')): a row for each position, its columns kept though there are none.
    named = keys;
    items = lists[0]!.map((_, n) => Object.fromEntries(keys.map((k, c) => [k, lists[c]![n]])));
  } else if (sameRows) {
    named = keys;
    items = rowKeys.map((r) => Object.fromEntries(keys.map((k, c) => [k, byRow![c]![r]])));
  } else if (isRowObject(value) && keys.length > 0 && Object.values(value).every(plain)) {
    items = [value];
  } else {
    // Its names, for whoever writes it again to see which held what (only those the code itself names are said, in compute).
    throw new StepError(step, `main must return a list of rows (each an object of column values), or { columns, rows }; it returned ${kindOf(value)}`,
      keys.length === 0 ? undefined : keys);
  }
  if (items.length > MAX_ROWS) throw new StepError(step, `the code makes more than ${MAX_ROWS} rows`);
  const columns = named ?? [];
  const at = new Map(columns.map((c, i) => [c, i]));
  for (const [n, item] of items.entries()) {
    if (Array.isArray(item) && named !== undefined) {
      if (item.length !== named.length) throw new StepError(step, `row ${n + 1} has ${item.length} values for ${named.length} columns`);
      continue;
    }
    if (!isRowObject(item)) throw new StepError(step, `row ${n + 1} that main returned is not an object of column values`);
    for (const k of Object.keys(item)) {
      if (at.has(k)) continue;
      if (named !== undefined) throw new StepError(step, `row ${n + 1} has a column ${k} that main did not name`);
      if (k.trim() === '' || k.length > 100) throw new StepError(step, `row ${n + 1} has a column whose name is not 1 to 100 characters`);
      if (columns.length >= MAX_CODE_COLUMNS) throw new StepError(step, `the code makes more than ${MAX_CODE_COLUMNS} columns`);
      at.set(k, columns.length);
      columns.push(k);
    }
  }
  const rows = items.map((item) => {
    if (Array.isArray(item)) return item.map(cell);
    const out: Cell[] = new Array<Cell>(columns.length).fill(null);
    for (const [k, v] of Object.entries(item as Record<string, unknown>)) out[at.get(k)!] = cell(v);
    return out;
  });
  return { columns, rows };
}

function inputOf(inputs: ReadonlyMap<string, Table>, name: string, step: number): Table {
  const other = inputs.get(name);
  if (other === undefined) throw new StepError(step, `there is no input ${name}`);
  return other;
}

const bounded = (rows: Cell[][], step: number, what: string): Cell[][] => {
  if (rows.length > MAX_ROWS) throw new StepError(step, `${what} makes more than ${MAX_ROWS} rows`);
  return rows;
};

/** A range's bound: a column of that name, or else a CEL expression over the row (a date literal, or today's). */
function bound(t: Table, expression: string, step: number, compile: Compile): (row: Cell[]) => Cell {
  const i = t.columns.indexOf(expression);
  if (i >= 0) return (r) => r[i] ?? null;
  let f: ReturnType<Compile>;
  try { f = compile(expression, t.columns); } catch (e) { throw new StepError(step, `${expression} is not a column, and does not compile: ${(e as Error).message}`); }
  return (r) => { try { return cell(f(record(t.columns, r))); } catch { return null; } };
}

function series(t: Table, s: Extract<Step, { op: 'series' }>, step: number, compile: Compile): Table {
  if (t.columns.includes(s.as)) throw new StepError(step, `there is already a column ${s.as}`);
  const from = bound(t, s.from, step, compile);
  const to = bound(t, s.to, step, compile);
  const rows: Cell[][] = [];
  for (const r of t.rows) {
    const a = dayOf(from(r));
    const b = dayOf(to(r)) ?? a;
    // A row without a start, or one ending before it starts, has no periods: it is dropped, as a filter drops it.
    if (a === undefined || b === undefined || b < a) continue;
    const periods = periodsBetween(a, b, s.period);
    if (periods === 'too_many') throw new StepError(step, `a range spans more than ${MAX_PERIODS} ${s.period}s`);
    for (const p of periods) rows.push([...r, p]);
    bounded(rows, step, 'the series');
  }
  return { columns: [...t.columns, s.as], rows };
}

function windowed(t: Table, s: Extract<Step, { op: 'window' }>, step: number): Table {
  for (const f of s.functions) if (t.columns.includes(f.as)) throw new StepError(step, `there is already a column ${f.as}`);
  if (new Set(s.functions.map((f) => f.as)).size !== s.functions.length) throw new StepError(step, 'two results would have the same name');
  const part = s.partition.map((c) => index(t, c, step));
  const order = s.order.map((o) => ({ i: index(t, o.column, step), sign: o.direction === 'desc' ? -1 : 1 }));
  const columnOf = (f: WindowFunction) => ('column' in f ? index(t, f.column, step) : -1);
  const at = s.functions.map(columnOf);
  const groups = new Map<string, number[]>();
  t.rows.forEach((r, n) => {
    const k = keyOf(part.map((i) => r[i] ?? null));
    groups.set(k, [...(groups.get(k) ?? []), n]);
  });
  const results: Cell[][] = t.rows.map(() => s.functions.map(() => null));
  const sameOrder = (a: Cell[], b: Cell[]) => order.every(({ i }) => compare(a[i] ?? null, b[i] ?? null) === 0);
  for (const members of groups.values()) {
    // A stable sort: rows equal in the order keep the order they came in.
    const sorted = [...members].sort((x, y) => {
      for (const { i, sign } of order) { const c = compare(t.rows[x]![i] ?? null, t.rows[y]![i] ?? null); if (c !== 0) return c * sign; }
      return x - y;
    });
    s.functions.forEach((f, j) => {
      const col = at[j]!;
      const value = (k: number): Cell => t.rows[sorted[k]!]![col] ?? null;
      let rank = 0;
      let dense = 0;
      let running = 0;
      let counted = 0;
      sorted.forEach((row, k) => {
        const tied = k > 0 && sameOrder(t.rows[sorted[k - 1]!]!, t.rows[row]!);
        if (!tied) { rank = k + 1; dense += 1; }
        let out: Cell = null;
        switch (f.fn) {
          case 'row_number': out = k + 1; break;
          case 'rank': out = rank; break;
          case 'dense_rank': out = dense; break;
          case 'running_count': counted += 1; out = counted; break;
          case 'lag': out = k - f.offset >= 0 ? value(k - f.offset) : null; break;
          case 'lead': out = k + f.offset < sorted.length ? value(k + f.offset) : null; break;
          case 'running_sum': running += asNumber(value(k)) ?? 0; out = running; break;
          case 'first': out = value(0); break;
          case 'last': out = value(sorted.length - 1); break;
          case 'moving_sum': case 'moving_avg': {
            const frame = Array.from({ length: Math.min(f.rows, k + 1) }, (_, d) => asNumber(value(k - d))).filter((v): v is number => v !== undefined);
            const sum = frame.reduce((a, b) => a + b, 0);
            out = f.fn === 'moving_sum' ? sum : frame.length === 0 ? null : sum / frame.length;
            break;
          }
        }
        results[row]![j] = out;
      });
    });
  }
  return { columns: [...t.columns, ...s.functions.map((f) => f.as)], rows: t.rows.map((r, n) => [...r, ...results[n]!]) };
}

/** A time cell as a comparable number: an instant's milliseconds, or a number as it is. */
const timeOf = (v: Cell): number | undefined => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return undefined;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(t) ? undefined : t;
};

function asOfJoin(t: Table, other: Table, s: Extract<Step, { op: 'as_of_join' }>, step: number): Table {
  const left = s.on.map(([l]) => index(t, l, step));
  const right = s.on.map(([, r]) => { const i = other.columns.indexOf(r); if (i < 0) throw new StepError(step, `${s.input} has no column ${r}`); return i; });
  const lt = index(t, s.time[0], step);
  const rt = other.columns.indexOf(s.time[1]);
  if (rt < 0) throw new StepError(step, `${s.input} has no column ${s.time[1]}`);
  const kept = other.columns.map((c, i) => ({ c: `${s.input}_${c}`, i })).filter((x) => !right.includes(x.i));
  // Each key's rows by time, ascending, so the nearest is found by binary search.
  const byKey = new Map<string, { at: number; row: Cell[] }[]>();
  for (const r of other.rows) {
    const at = timeOf(r[rt] ?? null);
    if (at === undefined) continue;
    const k = keyOf(right.map((i) => r[i] ?? null));
    byKey.set(k, [...(byKey.get(k) ?? []), { at, row: r }]);
  }
  for (const list of byKey.values()) list.sort((a, b) => a.at - b.at);
  const rows = t.rows.map((r) => {
    const at = timeOf(r[lt] ?? null);
    const list = byKey.get(keyOf(left.map((i) => r[i] ?? null))) ?? [];
    let found: Cell[] | undefined;
    if (at !== undefined && list.length > 0) {
      let lo = 0;
      let hi = list.length;
      // The first entry after at (backward) or at or after at (forward).
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (s.direction === 'backward' ? list[mid]!.at <= at : list[mid]!.at < at) lo = mid + 1; else hi = mid;
      }
      found = s.direction === 'backward' ? list[lo - 1]?.row : list[lo]?.row;
    }
    return [...r, ...kept.map((x) => (found === undefined ? null : found[x.i] ?? null))];
  });
  return { columns: [...t.columns, ...kept.map((x) => x.c)], rows };
}

function traverse(t: Table, edges: Table, s: Extract<Step, { op: 'traverse' }>, step: number): Table {
  for (const c of ['root', 'node', 'depth', 'quantity']) if (t.columns.includes(`${s.input}_${c}`)) throw new StepError(step, `there is already a column ${s.input}_${c}`);
  if (s.maxDepth < 1 || s.maxDepth > MAX_DEPTH) throw new StepError(step, `a traversal is 1 to ${MAX_DEPTH} levels deep`);
  const start = index(t, s.node, step);
  const col = (name: string) => { const i = edges.columns.indexOf(name); if (i < 0) throw new StepError(step, `${s.input} has no column ${name}`); return i; };
  const parent = col(s.parent);
  const child = col(s.child);
  const quantity = s.quantity === undefined ? -1 : col(s.quantity);
  const [fromCol, toCol] = s.direction === 'down' ? [parent, child] : [child, parent];
  const next = new Map<string, { to: Cell; q: number }[]>();
  for (const e of edges.rows) {
    const k = keyOf([e[fromCol] ?? null]);
    next.set(k, [...(next.get(k) ?? []), { to: e[toCol] ?? null, q: quantity < 0 ? 1 : asNumber(e[quantity] ?? null) ?? 0 }]);
  }
  const rows: Cell[][] = [];
  for (const r of t.rows) {
    const root = r[start] ?? null;
    // Depth first, keeping the path so a cycle is seen and ended.
    const walk = (node: Cell, depth: number, q: number, path: Set<string>) => {
      if (depth >= s.maxDepth) return;
      for (const e of next.get(keyOf([node])) ?? []) {
        const k = keyOf([e.to]);
        if (path.has(k)) continue;
        const total = q * e.q;
        rows.push([...r, root, e.to, depth + 1, total]);
        bounded(rows, step, 'the traversal');
        path.add(k);
        walk(e.to, depth + 1, total, path);
        path.delete(k);
      }
    };
    walk(root, 0, 1, new Set([keyOf([root])]));
  }
  return { columns: [...t.columns, `${s.input}_root`, `${s.input}_node`, `${s.input}_depth`, `${s.input}_quantity`], rows };
}

function unnest(t: Table, s: Extract<Step, { op: 'unnest' }>, step: number): Table {
  const i = index(t, s.column, step);
  const name = s.as ?? s.column;
  if (s.as !== undefined && s.as !== s.column && t.columns.includes(s.as)) throw new StepError(step, `there is already a column ${s.as}`);
  const rows: Cell[][] = [];
  for (const r of t.rows) {
    const v = r[i] ?? null;
    let items: unknown[] | undefined;
    if (typeof v === 'string' && v.startsWith('[')) {
      try { const parsed = JSON.parse(v) as unknown; if (Array.isArray(parsed)) items = parsed; } catch { items = undefined; }
    }
    // A cell that is not a list is one item; an empty list is no rows.
    for (const item of items ?? [v]) {
      const out = [...r];
      if (s.as === undefined || s.as === s.column) out[i] = cell(item); else out.push(cell(item));
      rows.push(out);
    }
    bounded(rows, step, 'the unnest');
  }
  return { columns: s.as === undefined || s.as === s.column ? t.columns : [...t.columns, name], rows };
}

function union(t: Table, other: Table, step: number): Table {
  const columns = [...t.columns, ...other.columns.filter((c) => !t.columns.includes(c))];
  const from = (table: Table) => columns.map((c) => table.columns.indexOf(c));
  const mine = from(t);
  const theirs = from(other);
  return {
    columns,
    rows: bounded([...t.rows.map((r) => mine.map((i) => (i < 0 ? null : r[i] ?? null))), ...other.rows.map((r) => theirs.map((i) => (i < 0 ? null : r[i] ?? null)))], step, 'the union'),
  };
}

/** A table as CSV (RFC 4180), a cell that would start a formula in a spreadsheet given a leading quote mark. */
export function toCsv(t: Table): string {
  const quote = (v: Cell): string => {
    if (v === null) return '';
    let s = typeof v === 'string' ? v : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [t.columns.map(quote).join(','), ...t.rows.map((r) => r.map(quote).join(','))].join('\r\n') + '\r\n';
}

/** A number from a CEL result, or the step fails naming what gave something else. */
function numberFrom(v: unknown, what: string, step: number): number {
  const n = typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new StepError(step, `${what} is not a number`);
  return n;
}

/** A coefficient as LP text: finite, without exponent notation. */
const lpNumber = (n: number): string => {
  const text = Math.abs(n) < 1e-12 ? '0' : Number(n.toPrecision(15)).toString();
  return text.includes('e') ? n.toFixed(12).replace(/0+$/, '').replace(/\.$/, '') : text;
};

function optimise(t: Table, s: Extract<Step, { op: 'optimise' }>, step: number, compile: Compile, solve: Solve): Table {
  for (const c of [s.as, `${s.as}_plan`]) if (t.columns.includes(c)) throw new StepError(step, `there is already a column ${c}`);
  const keyAt = s.key.map((c) => index(t, c, step));
  const evaluator = (expression: string, what: string) => {
    let f: ReturnType<Compile>;
    try { f = compile(expression, t.columns); } catch (e) { throw new StepError(step, `the ${what} does not compile: ${(e as Error).message}`); }
    return (row: Cell[], label: string) => {
      let v: unknown;
      try { v = f(record(t.columns, row)); } catch (e) { throw new StepError(step, `the ${what} fails on a row: ${(e as Error).message}`); }
      return numberFrom(v, `the ${what} (${label})`, step);
    };
  };
  // One variable per distinct key (each row its own where no key is named), named by its first row.
  const variableOf: number[] = [];
  const firstRow: number[] = [];
  const byKey = new Map<string, number>();
  t.rows.forEach((r, n) => {
    const k = keyAt.length === 0 ? String(n) : keyOf(keyAt.map((i) => r[i] ?? null));
    let v = byKey.get(k);
    if (v === undefined) { v = firstRow.length; byKey.set(k, v); firstRow.push(n); }
    variableOf.push(v);
  });
  if (firstRow.length === 0) return { columns: [...t.columns, s.as, `${s.as}_plan`], rows: [] };
  if (firstRow.length > MAX_VARIABLES) throw new StepError(step, `the programme has more than ${MAX_VARIABLES} variables`);
  const lower = s.lower === undefined ? undefined : evaluator(s.lower, 'lower bound');
  const upper = s.upper === undefined ? undefined : evaluator(s.upper, 'upper bound');
  const objective = evaluator(s.objective.coefficient, 'objective coefficient');
  const name = (v: number) => `x${v}`;
  const lines: string[] = [s.objective.sense === 'minimise' ? 'Minimize' : 'Maximize'];
  const sum = (terms: Map<number, number>) => {
    const parts = [...terms].filter(([, c]) => c !== 0).map(([v, c]) => `${c < 0 ? '-' : '+'} ${lpNumber(Math.abs(c))} ${name(v)}`);
    return parts.length === 0 ? `0 ${name(0)}` : parts.join(' ');
  };
  const objectiveTerms = new Map(firstRow.map((row, v) => [v, objective(t.rows[row]!, `the key of row ${row + 1}`)]));
  lines.push(` obj: ${sum(objectiveTerms)}`, 'Subject To');
  let constraints = 0;
  let terms = objectiveTerms.size;
  s.constraints.forEach((c, j) => {
    const groupAt = c.group.map((g) => index(t, g, step));
    const coefficient = c.coefficient === undefined ? undefined : evaluator(c.coefficient, `coefficient of ${c.name}`);
    const rhs = evaluator(c.rhs, `right-hand side of ${c.name}`);
    const groups = new Map<string, number[]>();
    t.rows.forEach((r, n) => { const k = keyOf(groupAt.map((i) => r[i] ?? null)); groups.set(k, [...(groups.get(k) ?? []), n]); });
    let g = 0;
    for (const rows of groups.values()) {
      // Each variable once in a group, its coefficient from its first row there.
      const sums = new Map<number, number>();
      for (const n of rows) {
        const v = variableOf[n]!;
        if (!sums.has(v)) sums.set(v, coefficient === undefined ? 1 : coefficient(t.rows[n]!, `row ${n + 1}`));
      }
      const op = c.op === '=' ? '=' : c.op;
      lines.push(` c${j}_${g}: ${sum(sums)} ${op} ${lpNumber(rhs(t.rows[rows[0]!]!, `the group of row ${rows[0]! + 1}`))}`);
      g += 1;
      constraints += 1;
      terms += sums.size;
      if (constraints > MAX_CONSTRAINTS) throw new StepError(step, `the programme has more than ${MAX_CONSTRAINTS} constraints`);
      if (terms > MAX_TERMS) throw new StepError(step, `the programme has more than ${MAX_TERMS} terms`);
    }
  });
  if (constraints === 0) lines.push(` c_none: ${name(0)} >= -1e30`);
  lines.push('Bounds');
  firstRow.forEach((row, v) => {
    const lo = s.type === 'binary' ? 0 : lower === undefined ? 0 : lower(t.rows[row]!, `the key of row ${row + 1}`);
    const hi = s.type === 'binary' ? 1 : upper === undefined ? undefined : upper(t.rows[row]!, `the key of row ${row + 1}`);
    if (hi !== undefined && hi < lo) throw new StepError(step, `a variable's upper bound is below its lower (the key of row ${row + 1})`);
    lines.push(hi === undefined ? ` ${lpNumber(lo)} <= ${name(v)} <= +inf` : ` ${lpNumber(lo)} <= ${name(v)} <= ${lpNumber(hi)}`);
  });
  if (s.type !== 'continuous') {
    lines.push(s.type === 'binary' ? 'Binary' : 'General');
    for (let v = 0; v < firstRow.length; v += 1000) lines.push(` ${firstRow.slice(v, v + 1000).map((_, i) => name(v + i)).join(' ')}`);
  }
  lines.push('End');
  const out = solve(lines.join('\n'), s.seconds);
  const plan = out.status === 'Optimal' ? 'optimal'
    : out.status === 'Time limit reached' && Object.keys(out.values).length > 0 ? 'best_found' : undefined;
  if (plan === undefined) {
    const why = out.status === 'Infeasible' ? 'no plan meets every constraint'
      : out.status === 'Unbounded' || out.status === 'Primal infeasible or unbounded' ? 'the objective has no bound: a constraint or bound is missing'
        : out.status === 'Time limit reached' ? `no plan was found within ${s.seconds} seconds` : `the solver stopped: ${out.status}`;
    throw new StepError(step, why);
  }
  // Integers as integers: the solver's 0.9999999 is 1.
  const valueOf = (v: number): number => {
    const x = out.values[name(v)] ?? 0;
    return s.type === 'continuous' ? Number(x.toPrecision(12)) : Math.round(x);
  };
  return { columns: [...t.columns, s.as, `${s.as}_plan`], rows: t.rows.map((r, n) => [...r, valueOf(variableOf[n]!), plan]) };
}
