// A computation worked out on the spot (ENG-625): what Ask composes when a question needs more than a query plan (an
// optimisation, a forecast, a costed comparison, statistics), run as the asker and kept nowhere. It is a pipeline's
// document (its inputs read as the asker, its steps: Silo's, code in any language, the optimiser, the organisation's
// registered blocks), the checks its result must pass, and the unit of each figure.
//
// Checked before anything is shown, deterministically: the document as a pipeline's is (names the asker may see), the
// steps' own contracts as they run, then the result: every number a number, each figure plausible for its unit, the
// plan an optimisation found, and the checks the computation states (a condition every row meets, a total that must
// reconcile with what was read, how many rows there should be). A failure is classed by its cause, so the one who asked
// for it knows what to do: understanding (it named what the model does not have), design (its steps or checks do not hold
// together), implementation (its code failed), data (nothing to work it out from), permission (the asker may not read
// it), infrastructure (a part of Silo it needs is not here).

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { CODE_LANGUAGES } from '../../utils/codeLanguages.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { pipelineDocument } from './pipeline.contract.ts';

export const FAILURE_CLASSES = ['understanding', 'design', 'implementation', 'data', 'permission', 'infrastructure'] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];
/** Those the one who wrote the computation can put right by writing it again; the rest are said as they are. */
export const REPAIRABLE: readonly FailureClass[] = ['understanding', 'design', 'implementation'];

export const UNITS = ['money', 'count', 'number', 'percent', 'ratio', 'days', 'hours', 'date', 'text'] as const;
export type Unit = (typeof UNITS)[number];

const column = z.string().min(1).max(100);
const checkName = z.string().trim().min(1).max(200);

/** What the result must be, as the computation states it. */
export const computeCheck = z.discriminatedUnion('kind', [
  /** A condition every row of the result meets: CEL over its columns. */
  z.strictObject({ kind: z.literal('every_row'), name: checkName, cel: z.string().trim().min(1).max(1_000) }),
  /** The result's total of a column equals the total of a column of one of its inputs, as read: nothing lost or made up. */
  z.strictObject({
    kind: z.literal('reconciles'), name: checkName, column, input: z.strictObject({ id: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), column }),
    /** How far apart the totals may be, in their own terms; 0.000001 of the larger by default. */
    tolerance: z.number().min(0).optional(),
  }),
  /** How many rows the result has. */
  z.strictObject({ kind: z.literal('rows'), name: checkName, min: z.int().min(0).optional(), max: z.int().min(0).optional() }),
]);
export type ComputeCheck = z.infer<typeof computeCheck>;

export const computation = z.strictObject({
  document: pipelineDocument,
  checks: z.array(computeCheck).max(10).default([]),
  /** Each figure's unit, by its column: checked for plausibility (a count whole and never negative, a percentage 0 to 100). */
  units: z.array(z.strictObject({ column, unit: z.enum(UNITS) })).max(50).default([]),
  /**
   * A picture of the result, where one says it better (a chart of an allocation, a forecast's line): code whose main(input)
   * is given { columns, rows } (each row an object of its columns) once the result has passed its checks, and returns its
   * HTML (SVG within it), or { html, css }. Run in the sandbox; drawn static, where no script runs and nothing loads.
   */
  visual: z.strictObject({ language: z.enum(CODE_LANGUAGES), source: z.string().min(1).max(100_000) }).optional(),
});
export type Computation = z.infer<typeof computation>;

export const checkResult = z.object({
  name: z.string(), passed: z.boolean(),
  /** A must that fails, fails the computation; a note is said beside the answer. */
  must: z.boolean(),
  detail: z.string(),
});
export type CheckResult = z.infer<typeof checkResult>;

const inputRead = z.object({
  id: z.string(), objectTypeId: z.uuid().nullable(), rows: z.int(), truncated: z.boolean(), withheld: z.int(), refused: z.string().nullable(),
});
const codeRun = z.object({
  step: z.int(), backend: z.enum(['webassembly', 'container']), language: z.enum(CODE_LANGUAGES), runtime: z.string(), ms: z.int(),
});

export const computeOutcome = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    columns: z.array(z.string()),
    rows: recordValue(z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))),
    /** Rows in all; at most MAX_COMPUTED_ROWS are given. */
    total: z.int(),
    inputs: z.array(inputRead),
    checks: z.array(checkResult),
    codeRuns: z.array(codeRun),
    /** Where its figures came from: the connections its inputs were read through. */
    connectionIds: z.array(z.uuid()),
    /** Its picture, drawn from the result; null where it has none or it could not be drawn (a note says why). */
    visual: recordValue(z.object({ html: z.string(), css: z.string() })).nullable(),
    ms: z.int(),
  }),
  z.object({
    ok: z.literal(false),
    /**
     * Why: message for the person (it may hold figures read); hint for whoever writes the computation again, in names and
     * structure only (the code's line and the kind of error, a check's name and what kind of check failed), never a value.
     */
    failure: z.object({ class: z.enum(FAILURE_CLASSES), message: z.string(), hint: z.string(), step: z.int().nullable() }),
    inputs: z.array(inputRead),
    checks: z.array(checkResult),
    codeRuns: z.array(codeRun),
    ms: z.int(),
  }),
]);
export type ComputeOutcome = z.infer<typeof computeOutcome>;

/** Rows of a computed result given back, at most: a person reads a table, and a figure; a larger one is kept as a table. */
export const MAX_COMPUTED_ROWS = 500;

export const computeDocument = defineContract({
  service: 'workspace', name: 'computeDocument', method: 'POST', path: '/v1/computations', callers: ['ask'],
  context: 'organisation', idempotency: 'none',
  // Reading its inputs, and code in the container tier, take their time.
  timeoutMs: 240_000,
  body: computation,
  response: computeOutcome,
});
