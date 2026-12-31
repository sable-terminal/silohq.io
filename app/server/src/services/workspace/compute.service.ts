// A computation worked out on the spot (ENG-625; contracts/workspace/compute.contract.ts): a pipeline's document run as
// the asker and kept nowhere, its result checked before anything is shown, a failure classed by its cause.
//
// The same engines as a pipeline's: the document checked as a pipeline's is (pipelines.service checkDocument), its inputs
// read as the asker (readInputs), its steps run by the pipeline engine with the solver, the sandbox and the registry's
// blocks. Silo's AI reading text is a plan's (its extract) or a pipeline's, never a computation's: bounded where it is.
//
// Then the result: every number a number; each figure plausible for its unit; an optimised plan said to be optimal or
// the best found in its time; and the checks the computation states. A check that must hold and does not fails it, as
// a design fault: its steps or its checks do not hold together.

import { isAppError } from '../../utils/errors.util.ts';
import { runSandboxed, type RunTrace } from '../../utils/sandbox.util.ts';
import { solverFor } from '../../utils/solver.util.ts';
import {
  MAX_COMPUTED_ROWS, type CheckResult, type Computation, type ComputeCheck, type ComputeOutcome, type FailureClass, type Unit,
} from '../../contracts/workspace/compute.contract.ts';
import type { PipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { compileCel } from '../expression-evaluator/cel.service.ts';
import type { Context, WorkspaceDeps } from './deps.service.ts';
import { runStepsWith, StepError, type Cell, type Table } from './pipelineEngine.service.ts';
import { checkDocument, compile, readInputs } from './pipelines.service.ts';
import { blockStepRunner } from './registry.service.ts';

type Failure = { class: FailureClass; message: string; hint: string; step: number | null };
/** A check as made here: what the person reads, and what whoever writes the computation again is told (never a value). */
type Checked = CheckResult & { hint: string };
type Inputs = ComputeOutcome['inputs'];
type CodeRuns = ComputeOutcome['codeRuns'];

const CEL_BOUNDS = { steps: 10_000, timeMs: 5 };

/** A document's check refused, by its code: what the asker may not see, or what the computation named wrongly. */
const DOCUMENT_CLASSES: Readonly<Record<string, FailureClass>> = {
  'workspace.pipeline_type_unknown': 'permission', 'workspace.pipeline_set_unknown': 'permission',
  'workspace.pipeline_property_unknown': 'understanding', 'workspace.pipeline_function_unknown': 'understanding',
  'workspace.pipeline_input_unknown': 'design', 'workspace.pipeline_ai_property': 'design',
};

/** Where a part of Silo the step needs is not here: the container tier, the sandbox runner. */
const INFRASTRUCTURE = /container tier|sandbox runner|could not be reached|is not available/i;

/** What these classes are said as, to whoever would write it again: nothing of theirs to put right. */
const NOT_THEIRS: Readonly<Record<'data' | 'permission' | 'infrastructure', string>> = {
  data: 'an input read no records the asker may see', permission: 'an input could not be read by the asker',
  infrastructure: 'a part of Silo the computation needs is not available',
};

/**
 * Code's fault, as whoever wrote it is told: the line and the kind of error, and its detail only where every word quoted in
 * it is in the code itself (a key the code named), never what the code printed or a value it held.
 */
export function codeHint(message: string, source: string): string {
  const said = message.replace(/ \(it printed last: [\s\S]*\)$/, '');
  const failed = /^(.*?the code failed(?: at line \d+)?): ([A-Za-z_][\w.]*)(?:: ([\s\S]*))?$/.exec(said);
  if (failed === null) return said;
  const [, where, kind, detail] = failed;
  const quoted = detail === undefined ? [] : [...detail.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2] ?? '');
  const own = detail !== undefined && detail.length <= 200 && quoted.length > 0 && quoted.every((q) => q !== '' && source.includes(q))
    && detail.replace(/'[^']*'|"[^"]*"/g, '').match(/\d/) === null;
  return own ? `${where} with ${kind}: ${detail}` : `${where} with ${kind}`;
}

/** A step's fault, by the kind of step and what it said. */
function stepFailure(doc: PipelineDocument, error: StepError): Failure {
  const step = doc.steps[error.step - 1];
  const message = error.message;
  if (INFRASTRUCTURE.test(message)) return { class: 'infrastructure', message, hint: NOT_THEIRS.infrastructure, step: error.step };
  if (step?.op === 'code') {
    // ENG-844: what main returned, by the names its own source holds (a name made from a value read is never said).
    const own = (error.columns ?? []).filter((k) => /^[A-Za-z_][\w]{0,99}$/.test(k) && step.source.includes(k)).slice(0, 20);
    return { class: 'implementation', message, hint: `${codeHint(message, step.source)}${own.length === 0 ? '' : `; its names were ${own.join(', ')}`}`, step: error.step };
  }
  if (step?.op === 'block' && !/^there is no block/.test(message)) return { class: 'implementation', message, hint: codeHint(message, ''), step: error.step };
  // Silo's own steps say what is wrong in names: a column, an expression, a plan no assignment meets. The person reads it
  // in plain words (ENG-776: "the CEL expression does not type check" reached a procurement manager); whoever writes it
  // again is told exactly.
  return { class: 'design', message: plainDesign(message), hint: `${message}${columnsHint(doc, error)}`, step: error.step };
}

/**
 * ENG-839, ENG-842: the columns a table holds, as whoever writes the computation again may be told them: names that cannot
 * carry a value read. Where every step up to it is Silo's own, each name is a property's, an input's or one the
 * computation gave; after code, a block or an AI reading (which could name a column after a value), only the names the
 * computation's own text holds.
 */
export function sayableColumns(doc: PipelineDocument, columns: readonly string[], upTo = doc.steps.length): string[] {
  const named = columns.filter((c) => /^[A-Za-z_][\w.]{0,99}$/.test(c));
  if (!doc.steps.slice(0, upTo).some((s) => s.op === 'code' || s.op === 'block' || s.op === 'extract')) return named.slice(0, 60);
  const own = JSON.stringify(doc);
  return named.filter((c) => own.includes(c)).slice(0, 60);
}

/** ENG-839: a column named that is not at its step: whoever writes it again is told the columns that are. */
function columnsHint(doc: PipelineDocument, error: StepError): string {
  if (error.columns === undefined || error.columns.length === 0) return '';
  const names = sayableColumns(doc, error.columns, error.step);
  return names.length === 0 ? '' : `; the columns at this step are ${names.join(', ')}`;
}

/** ENG-776: a design fault as a person reads it: no expression language, no internal names. */
export function plainDesign(message: string): string {
  if (/\bCEL\b|does not compile|type check|expression/i.test(message)) return 'a condition or calculation Silo wrote for it did not hold together';
  return message;
}

/** An error from another service or the runtime: a permission refused, or a part of Silo not answering. */
function serviceFailure(error: unknown): Failure | undefined {
  if (!isAppError(error)) return undefined;
  if (error.category === 'forbidden') return { class: 'permission', message: error.message, hint: NOT_THEIRS.permission, step: null };
  if (['unavailable', 'timeout', 'upstream'].includes(error.category)) return { class: 'infrastructure', message: error.message, hint: NOT_THEIRS.infrastructure, step: null };
  return undefined;
}

const sum = (t: Table, column: number) => t.rows.reduce((n, r) => n + (typeof r[column] === 'number' ? r[column] as number : 0), 0);
const record = (t: Table, row: readonly Cell[]) => Object.fromEntries(t.columns.map((c, i) => [c, row[i] ?? null]));
const isDate = (v: Cell) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10)));

/** What a figure of each unit may be. Empty values are allowed: a figure not known is not a wrong one. */
const PLAUSIBLE: Record<Unit, { ok: (v: Cell) => boolean; says: string }> = {
  money: { ok: (v) => typeof v === 'number' && Number.isFinite(v), says: 'an amount of money is a number' },
  count: { ok: (v) => Number.isSafeInteger(v) && (v as number) >= 0, says: 'a count is a whole number, never negative' },
  number: { ok: (v) => typeof v === 'number' && Number.isFinite(v), says: 'a number' },
  percent: { ok: (v) => typeof v === 'number' && v >= -1e-9 && v <= 100 + 1e-9, says: 'a percentage is from 0 to 100' },
  ratio: { ok: (v) => typeof v === 'number' && v >= -1e-12 && v <= 1 + 1e-12, says: 'a ratio is from 0 to 1' },
  days: { ok: (v) => typeof v === 'number' && Number.isFinite(v), says: 'days are a number' },
  hours: { ok: (v) => typeof v === 'number' && Number.isFinite(v), says: 'hours are a number' },
  date: { ok: isDate, says: 'a date is written YYYY-MM-DD' },
  text: { ok: (v) => typeof v === 'string', says: 'text' },
};

/** The checks Silo makes of every result, and those the computation states. */
export function checkResult(c: Computation, out: Table, inputs: ReadonlyMap<string, Table>): Checked[] {
  const checks: Checked[] = [];
  // Every number a number: code can return NaN or an infinity, which no figure is.
  const notNumbers = out.columns.filter((_, i) => out.rows.some((r) => typeof r[i] === 'number' && !Number.isFinite(r[i] as number)));
  const numbersDetail = notNumbers.length === 0 ? 'no figure is NaN or infinite' : `${notNumbers.join(', ')} ${notNumbers.length === 1 ? 'holds a value that is' : 'hold values that are'} not a number`;
  checks.push({ name: 'Every figure is a number', must: true, passed: notNumbers.length === 0, detail: numbersDetail, hint: numbersDetail });
  // An optimised plan: optimal, or the best found in the time allowed (said, not failed).
  for (const s of c.document.steps) {
    if (s.op !== 'optimise') continue;
    const at = out.columns.indexOf(`${s.as}_plan`);
    if (at < 0) continue;
    const best = out.rows.some((r) => r[at] === 'best_found');
    const detail = best ? `the best plan found in ${s.seconds} seconds, not proven the best there is` : 'proven optimal by the solver';
    checks.push({ name: `The plan for ${s.as} is optimal`, must: false, passed: !best, detail, hint: detail });
  }
  for (const u of c.units) {
    const at = out.columns.indexOf(u.column);
    // ENG-846: no rows, no figures to check (an empty result often has no columns at all).
    if (at < 0 && out.rows.length === 0) {
      checks.push({ name: `${u.column} is ${u.unit}`, must: true, passed: true, detail: 'no rows, so nothing to check', hint: 'no rows, so nothing to check' });
      continue;
    }
    if (at < 0) {
      checks.push({ name: `${u.column} is ${u.unit}`, must: true, passed: false, detail: `the result has no column ${u.column}`, hint: `the result has no column ${u.column}` });
      continue;
    }
    const wrong = out.rows.filter((r) => r[at] !== null && !PLAUSIBLE[u.unit].ok(r[at] ?? null)).length;
    checks.push({ name: `${u.column} is ${u.unit}`, must: true, passed: wrong === 0,
      detail: wrong === 0 ? PLAUSIBLE[u.unit].says : `${wrong} of ${out.rows.length} rows are not: ${PLAUSIBLE[u.unit].says}`,
      hint: `some of its values are not: ${PLAUSIBLE[u.unit].says}` });
  }
  for (const check of c.checks) checks.push(stated(check, out, inputs));
  return checks;
}

function stated(check: ComputeCheck, out: Table, inputs: ReadonlyMap<string, Table>): Checked {
  const fail = (detail: string, hint = detail): Checked => ({ name: check.name, must: true, passed: false, detail, hint });
  const pass = (detail: string): Checked => ({ name: check.name, must: true, passed: true, detail, hint: detail });
  switch (check.kind) {
    case 'every_row': {
      // ENG-846: met by every one of no rows.
      if (out.rows.length === 0) return pass('no rows, so nothing to check');
      let compiled: ReturnType<typeof compileCel>;
      try { compiled = compileCel(check.cel, Object.fromEntries(out.columns.map((c) => [c, 'dyn' as const]))); } catch (error) {
        return fail(`its condition does not compile over the result's columns: ${(error as Error).message}`);
      }
      let failing = 0;
      for (const r of out.rows) {
        try { if (compiled.evaluate(record(out, r), CEL_BOUNDS) !== true) failing += 1; } catch { failing += 1; }
      }
      return failing === 0 ? pass(`every one of ${out.rows.length} rows`) : fail(`${failing} of ${out.rows.length} rows do not`, 'some rows do not meet it');
    }
    case 'reconciles': {
      const at = out.columns.indexOf(check.column);
      const input = inputs.get(check.input.id);
      const from = input?.columns.indexOf(check.input.column) ?? -1;
      if (at < 0) return fail(`the result has no column ${check.column}`);
      if (input === undefined || from < 0) return fail(`there is no input column ${check.input.id}.${check.input.column}`);
      const got = sum(out, at);
      const read = sum(input, from);
      const tolerance = check.tolerance ?? Math.max(Math.abs(got), Math.abs(read)) * 1e-6;
      return Math.abs(got - read) <= tolerance
        ? pass(`${check.column} totals ${round(got)}, as ${check.input.id}.${check.input.column} read`)
        : fail(`${check.column} totals ${round(got)}, but ${check.input.id}.${check.input.column} read totals ${round(read)}`,
          `the result's total of ${check.column} does not equal the total of ${check.input.id}.${check.input.column} as read`);
    }
    case 'rows': {
      const n = out.rows.length;
      const ok = (check.min === undefined || n >= check.min) && (check.max === undefined || n <= check.max);
      const wanted = check.min !== undefined && check.max !== undefined ? `${check.min} to ${check.max}` : check.min !== undefined ? `at least ${check.min}` : `at most ${check.max ?? n}`;
      return ok ? pass(`${n} rows`) : fail(`${n} rows, where ${wanted} were expected`, `the result does not have ${wanted} rows`);
    }
  }
}

/** A picture's HTML and styles, at most: a drawing, not a document. */
const MAX_VISUAL_HTML = 512 * 1024;
const MAX_VISUAL_CSS = 64 * 1024;

/** A computation's picture drawn in the sandbox from its result's rows (those shown); what it returns kept only if it is a drawing. */
async function draw(visual: NonNullable<Computation['visual']>, out: Table, checks: Checked[]): Promise<{ html: string; css: string } | null> {
  const rows = out.rows.slice(0, MAX_COMPUTED_ROWS).map((r) => record(out, r));
  const drawn = await runSandboxed(visual.language, visual.source, { columns: out.columns, rows }, { limits: { timeMs: 10_000 } });
  const value = drawn.ok ? drawn.value : undefined;
  const html = typeof value === 'string' ? value : value !== null && typeof value === 'object' && typeof (value as { html?: unknown }).html === 'string' ? (value as { html: string }).html : undefined;
  const css = value !== null && typeof value === 'object' && typeof (value as { css?: unknown }).css === 'string' ? (value as { css: string }).css : '';
  const why = !drawn.ok ? `its code failed: ${codeHint(drawn.message, visual.source)}` : html === undefined ? 'its code did not return HTML, or { html, css }'
    : html.length > MAX_VISUAL_HTML || css.length > MAX_VISUAL_CSS ? 'it is larger than a picture may be' : undefined;
  checks.push({ name: 'A picture of it', must: false, passed: why === undefined, detail: why === undefined ? 'drawn from the result' : `not drawn: ${why}`, hint: why ?? 'drawn' });
  return why === undefined ? { html: html!, css } : null;
}

const round = (n: number) => Number(n.toPrecision(12)).toLocaleString('en-GB', { maximumFractionDigits: 6 });

/** The computation run as the caller: its result and checks, or why not, classed. */
export async function computeDocument(deps: WorkspaceDeps, ctx: Context, c: Computation): Promise<ComputeOutcome> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const doc = c.document;
  const codeRuns: CodeRuns = [];
  let inputs: Inputs = [];
  const shown = (checks: readonly Checked[]): CheckResult[] => checks.map(({ hint: _hint, ...c }) => c);
  const failed = (failure: Failure, checks: readonly Checked[] = []): ComputeOutcome => ({ ok: false, failure, inputs, checks: shown(checks), codeRuns, ms: ms() });

  if (doc.steps.some((s) => s.op === 'extract')) {
    const message = 'Silo\'s AI reads text in a question\'s plan (its extract) or a pipeline, not in a computation: use no extract step';
    return failed({ class: 'design', message, hint: message, step: doc.steps.findIndex((s) => s.op === 'extract') + 1 });
  }
  // The document, as a pipeline's is checked: what the caller may see, names its types have.
  try {
    await checkDocument(deps, ctx, doc);
  } catch (error) {
    // Its check names types, properties and inputs, never a value.
    if (isAppError(error) && error.category === 'validation') return failed({ class: DOCUMENT_CLASSES[error.code] ?? 'understanding', message: error.message, hint: error.message, step: null });
    const f = serviceFailure(error);
    if (f !== undefined) return failed(f);
    throw error;
  }
  // Its inputs, read as the caller.
  let read: Awaited<ReturnType<typeof readInputs>>;
  try {
    read = await readInputs(deps, ctx, doc);
  } catch (error) {
    const f = serviceFailure(error);
    if (f !== undefined) return failed(f);
    throw error;
  }
  inputs = read.inputs.map((i) => {
    const declared = doc.inputs.find((d) => d.id === i.id);
    return { ...i, objectTypeId: declared?.objectTypeId ?? null };
  });
  const refused = read.inputs.find((i) => i.refused !== null);
  if (refused !== undefined) return failed({ class: 'permission', message: `the input ${refused.id} could not be read: ${refused.refused}`, hint: NOT_THEIRS.permission, step: null });
  const empty = read.inputs.find((i) => i.rows === 0);
  if (empty !== undefined) return failed({ class: 'data', message: `there is nothing in ${empty.id} to work it out from: it read no records you may see`, hint: NOT_THEIRS.data, step: null });

  // Its steps, by the pipeline engine, with the solver, the sandbox and the registry's blocks.
  let out: Table;
  try {
    out = await runStepsWith(read.tables, doc.inputs[0]!.id, doc.steps, compile, {
      solve: await solverFor(doc.steps), code: runSandboxed, block: blockStepRunner(deps, ctx),
      onCodeRun: (step: number, trace: RunTrace) => { codeRuns.push({ step, backend: trace.backend, language: trace.language, runtime: trace.runtime, ms: trace.ms }); },
    });
  } catch (error) {
    if (error instanceof StepError) return failed(stepFailure(doc, error));
    const f = serviceFailure(error);
    if (f !== undefined) return failed(f);
    if (error instanceof Error && INFRASTRUCTURE.test(error.message)) return failed({ class: 'infrastructure', message: error.message, hint: NOT_THEIRS.infrastructure, step: null });
    throw error;
  }

  // The result, checked before it is shown.
  const checks = checkResult(c, out, read.tables);
  const broken = checks.filter((x) => x.must && !x.passed);
  if (broken.length > 0) {
    // ENG-842: a check over a column the result lacks, or a name it does not know: whoever writes it again is told what the
    // result holds, where those names can be said.
    const unknown = broken.some((x) => /has no column|does not compile over the result's columns/.test(x.detail));
    const columns = unknown ? sayableColumns(doc, out.columns) : [];
    return failed({
      class: 'design', message: `the result does not pass its checks: ${broken.map((x) => `${x.name} (${x.detail})`).join('; ')}`,
      hint: `the result does not pass its checks: ${broken.map((x) => `${x.name} (${x.hint})`).join('; ')}`
        + (columns.length === 0 ? '' : `. The result's columns are ${columns.join(', ')}`),
      step: null,
    }, checks);
  }
  const connectionIds = [...new Set(read.lineage.filter((l) => l.node.kind === 'connection').map((l) => l.node.refId))];
  // Its picture, once the result has passed: drawn from what will be shown; one that cannot be drawn is a note, never a failure.
  const visual = c.visual === undefined ? null : await draw(c.visual, out, checks);
  return {
    ok: true, columns: out.columns, rows: out.rows.slice(0, MAX_COMPUTED_ROWS), total: out.rows.length, inputs, checks: shown(checks), codeRuns, connectionIds, visual, ms: ms(),
  };
}
