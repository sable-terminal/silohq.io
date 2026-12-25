// Data pipelines (D235; beyond the spec: the pipelines of the Foundry-comparison features). A
// pipeline reads object sets as the person who runs it, transforms them step by step (filter,
// compute, select, join, aggregate, dedupe, sort, limit: services/workspace/pipelineEngine), and
// writes the result as a CSV file into an Import Silo source, from where it is read through the
// Silo's own connection like any other data: mapped into the ontology, captured, governed. Silo
// still holds no copy of its own: the output is the customer's, in a Silo they chose, with its
// retention. A run writes only into a Silo marked at least as its inputs are, so a pipeline never
// declassifies. Previews run the same steps and keep nothing.
//
// A schedule (D241) runs a pipeline unattended: as its own service principal (kind automation,
// owned by the pipeline's owner), granted read on the connections its inputs read and silo.import,
// both bounded by the owner at every run, so it never reads or writes more than they could now.
// Missed times are not backfilled (the run says how many it skipped); after the failures it
// allows in a row it pauses, and its owner is told of each failed run.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { EXTRACT_TYPES } from '../planner/plan.contract.ts';
import { defineContract } from '../endpoint.contract.ts';
import { CODE_LANGUAGES } from '../../utils/codeLanguages.util.ts';
import { blockRef } from './registry.contract.ts';

const CALLERS = ['gateway'] as const;
const slug = z.string().regex(/^[a-z][a-z0-9_]{0,30}$/);
const column = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const cel = z.string().trim().min(1).max(2_000);

export const pipelineInput = z.strictObject({
  /** The input's name: a join names it, and its columns are prefixed with it when joined. */
  id: slug,
  /** A saved object set it reads, or (D325) every object of a type it may see: exactly one. */
  objectSetId: z.uuid().optional(),
  objectTypeId: z.uuid().optional(),
  propertyIds: z.array(z.uuid()).min(1).max(50),
  limit: z.int().min(1).max(50_000).default(10_000),
  /** D322: a column holding each row's object (its Silo id), so a plan's chosen rows can be staged as Actions on their objects. */
  idColumn: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).optional(),
  /**
   * D385: of a type, only the objects whose property mentions these words, found by the system's own search (Gmail's q):
   * a mailbox read for its receipts, never whole.
   */
  search: z.strictObject({ propertyId: z.uuid(), words: z.string().trim().min(1).max(200) }).optional(),
}).refine((i) => (i.objectSetId === undefined) !== (i.objectTypeId === undefined), 'an input reads a saved object set or every object of a type, exactly one')
  .refine((i) => i.search === undefined || i.objectTypeId !== undefined, 'a search is of every object of a type; a saved set has its own definition');

const ref = z.string().min(1).max(100);
export const PERIODS = ['day', 'week', 'month', 'quarter', 'year'] as const;
const windowFunction = z.discriminatedUnion('fn', [
  z.strictObject({ as: column, fn: z.enum(['row_number', 'rank', 'dense_rank', 'running_count']) }),
  z.strictObject({ as: column, fn: z.enum(['lag', 'lead']), column: ref, offset: z.int().min(1).max(1_000).default(1) }),
  z.strictObject({ as: column, fn: z.enum(['running_sum', 'first', 'last']), column: ref }),
  z.strictObject({ as: column, fn: z.enum(['moving_sum', 'moving_avg']), column: ref, rows: z.int().min(1).max(1_000) }),
]);

export const pipelineStep = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('filter'), cel }),
  z.strictObject({ op: z.literal('compute'), as: column, cel }),
  z.strictObject({ op: z.literal('select'), columns: z.array(z.strictObject({ from: z.string().min(1).max(100), as: column.optional() })).min(1).max(100) }),
  z.strictObject({ op: z.literal('join'), input: slug, on: z.array(z.tuple([z.string().min(1).max(100), z.string().min(1).max(100)])).min(1).max(5), kind: z.enum(['inner', 'left']) }),
  z.strictObject({
    op: z.literal('aggregate'), by: z.array(z.string().min(1).max(100)).max(10),
    measures: z.array(z.strictObject({ as: column, fn: z.enum(['count', 'count_distinct', 'sum', 'avg', 'min', 'max']), column: z.string().min(1).max(100).optional() })).min(1).max(20),
  }),
  z.strictObject({
    op: z.literal('dedupe'), by: z.array(z.string().min(1).max(100)).max(20),
    /** D385: rows whose columns are all empty are kept, each, not taken for one another (emails with no order number). */
    keepEmpty: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal('sort'), by: z.array(z.strictObject({ column: z.string().min(1).max(100), direction: z.enum(['asc', 'desc']) })).min(1).max(5) }),
  z.strictObject({ op: z.literal('limit'), rows: z.int().min(1).max(200_000) }),
  // The general steps (D319; services/workspace/pipelineEngine.service.ts says what each does).
  /** Each row once per period its range touches; from and to name columns, or are CEL (a horizon: a date literal, or today's). */
  z.strictObject({ op: z.literal('series'), from: z.string().min(1).max(500), to: z.string().min(1).max(500), period: z.enum(PERIODS), as: column }),
  z.strictObject({
    op: z.literal('window'), partition: z.array(ref).max(10), order: z.array(z.strictObject({ column: ref, direction: z.enum(['asc', 'desc']) })).max(5),
    functions: z.array(windowFunction).min(1).max(20),
  }),
  z.strictObject({
    op: z.literal('as_of_join'), input: slug, on: z.array(z.tuple([ref, ref])).max(5), time: z.tuple([ref, ref]), direction: z.enum(['backward', 'forward']),
  }),
  z.strictObject({
    op: z.literal('traverse'), input: slug, node: ref, parent: ref, child: ref, quantity: ref.optional(), direction: z.enum(['down', 'up']),
    maxDepth: z.int().min(1).max(50).default(20),
  }),
  z.strictObject({ op: z.literal('unnest'), column: ref, as: column.optional() }),
  z.strictObject({ op: z.literal('union'), input: slug }),
  /**
   * A plan chosen by an integer programme over the table (D322): rows with equal key columns share
   * a variable; each constraint is one per group; the variable's value and the plan's standing
   * come back as columns. CEL for bounds, coefficients and right-hand sides.
   */
  z.strictObject({
    op: z.literal('optimise'), as: column, key: z.array(ref).max(10).default([]), type: z.enum(['binary', 'integer', 'continuous']),
    lower: z.string().min(1).max(500).optional(), upper: z.string().min(1).max(500).optional(),
    objective: z.strictObject({ sense: z.enum(['minimise', 'maximise']), coefficient: z.string().min(1).max(500) }),
    constraints: z.array(z.strictObject({
      name: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), group: z.array(ref).max(10).default([]), coefficient: z.string().min(1).max(500).optional(),
      op: z.enum(['<=', '>=', '=']), rhs: z.string().min(1).max(500),
    })).max(50),
    seconds: z.int().min(1).max(60).default(10),
  }).refine((s) => s.type !== 'binary' || (s.lower === undefined && s.upper === undefined), 'a yes-or-no variable has its own bounds')
    .refine((s) => new Set(s.constraints.map((c) => c.name)).size === s.constraints.length, 'each constraint has its own name'),
  /**
   * Sandboxed code (D323): main(rows) in any of the code languages (ENG-624: TypeScript, Python, Rust, C, C++, Go;
   * utils/codeLanguages.util.ts), given the table as row objects and returning rows, run with no file, network or
   * clock of the host's, within its time limit.
   */
  z.strictObject({
    op: z.literal('code'), language: z.enum(CODE_LANGUAGES), source: z.string().min(1).max(100_000),
    seconds: z.int().min(1).max(60).default(10),
  }).refine((s) => s.source.trim() !== '', 'the code is empty'),
  /**
   * Values read from each row's text by Silo's AI (D383; Foundry's "Use LLM"): the columns it reads, labelled by name,
   * and for each value its column, type and what to find. A value the text does not state is empty; the step fails whole
   * where the AI cannot read a row (its system's super admin switched it off, the AI could not be reached), never half-done.
   */
  z.strictObject({
    op: z.literal('extract'), from: z.array(ref).min(1).max(5),
    fields: z.array(z.strictObject({
      as: column, type: z.enum(EXTRACT_TYPES), find: z.string().trim().min(1).max(500),
      /**
       * D390: an AI function of the ontology whose instructions and type these are: filled from its current version each
       * time the pipeline is saved, previewed with a draft or run with one, and the version recorded; a saved pipeline keeps
       * the version it was saved with until saved again.
       */
      function: z.strictObject({ apiName: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), versionId: z.uuid().optional() }).optional(),
    })).min(1).max(5),
  }).refine((s) => new Set(s.fields.map((f) => f.as)).size === s.fields.length, 'each value has its own column'),
  /**
   * A block of the capability registry (ENG-622): one of Silo's, a function of the organisation's model, or one of the
   * organisation's own, at its current version or the one named. The table so far goes into its first table input and its
   * other table inputs come from the pipeline's inputs named here; its first table output is the table from then on. It
   * runs under its contract, as the person the pipeline runs as.
   */
  z.strictObject({
    op: z.literal('block'), block: blockRef, version: z.int().min(1).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    inputs: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), slug).optional(),
  }),
]);

/** The other inputs a step reads, besides the table it is given: a join's, an as-of join's, a traversal's links, a union's rows. */
export const stepInputs = (step: z.infer<typeof pipelineStep>): string[] =>
  step.op === 'join' || step.op === 'as_of_join' || step.op === 'traverse' || step.op === 'union' ? [step.input]
    : step.op === 'block' ? Object.values(step.inputs ?? {}) : [];

export const pipelineOutput = z.strictObject({
  siloId: z.uuid(), sourceId: z.uuid(), filename: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,115}\.csv$/),
});

export const pipelineDocument = z.strictObject({
  schemaVersion: z.literal('1'),
  inputs: z.array(pipelineInput).min(1).max(5),
  steps: z.array(pipelineStep).max(50),
  output: pipelineOutput.optional(),
}).refine((d) => new Set(d.inputs.map((i) => i.id)).size === d.inputs.length, 'each input has its own name');
export type PipelineDocument = z.infer<typeof pipelineDocument>;

/** What a scheduled pipeline's principal is granted besides read on its inputs' connections (policy): writing its output. Its owner bounds it. */
export const PIPELINE_PRINCIPAL_PERMISSIONS = ['silo.import'] as const;

export const pipelineScheduleView = z.object({
  schedule: z.string(), timeZone: z.string(), status: z.enum(['active', 'paused']), pausedReason: z.enum(['failures', 'archived']).nullable(),
  nextRunAt: z.string().nullable(), lastRunAt: z.string().nullable(), failuresInARow: z.int(), pauseAfterFailures: z.int(), servicePrincipalId: z.uuid(),
});
export type PipelineScheduleView = z.infer<typeof pipelineScheduleView>;

/**
 * C.H.A.O.S stage 10 (D442; CH-80 to 87): the owner's limits for an update Silo may make on its own when a link is
 * proven: how far, in percent, the result's rows and each numeric column's total may move. Unset, every update waits
 * for the owner (the safe default). Their standing decision, which they may change or remove at any time.
 */
export const pipelineUpdateLimits = z.strictObject({
  rowsPercent: z.number().min(0).max(100),
  totalsPercent: z.number().min(0).max(100),
});
export type PipelineUpdateLimits = z.infer<typeof pipelineUpdateLimits>;

export const pipelineView = z.object({
  id: z.uuid(), name: z.string(), ownerMembershipId: z.uuid(), document: pipelineDocument,
  createdAt: z.string(), updatedAt: z.string(), archivedAt: z.string().nullable(), lockVersion: z.int(),
  /** ENG-623: the version of its document now; each save is an immutable version. */
  version: z.int().min(1),
  schedule: pipelineScheduleView.nullable(),
  /** Stage 10: the owner's limits for updates Silo may make on its own; null where every update waits for them. */
  updateLimits: pipelineUpdateLimits.extend({ setAt: z.string() }).nullable(),
});

/**
 * Stage 10 (D442): the two checks of an update, kept with it: counts and totals, never a row.
 * - link: check 1, the link is true. It holds now for the systems as the pipeline reads them, and the one checking may see it.
 * - pipeline: check 2, the pipeline is still correct with it. Both versions run over one reading of the inputs: the result's
 *   rows and numeric totals, before and after; the rows into and out of the changed join (more out than in counts records
 *   twice); whether the columns are the same; what the new version reads that the old did not; whether every input was read
 *   whole.
 * - What decides release: the owner's limits, whether the result is within them, whether the pipeline is read-only
 *   (nothing it gives is staged as Actions, no block that may propose or write), the use case requirements it delivers
 *   (their tests are not re-run here, so a person decides), whether the change is exact (a left join's unmatched rows),
 *   and whether another link that holds joins the same two types (a person chooses).
 */
export const pipelineUpdateChecks = z.object({
  link: z.object({ holds: z.boolean(), state: z.string(), validationId: z.uuid().nullable(), statement: z.string().nullable() }),
  pipeline: z.object({
    ran: z.boolean(),
    failure: z.string().nullable(),
    rows: z.object({ before: z.int(), after: z.int() }),
    join: z.object({ into: z.int(), out: z.int() }),
    multiplied: z.boolean(),
    sameColumns: z.boolean(),
    readsMore: z.array(z.string()),
    complete: z.boolean(),
    totals: z.array(z.object({ column: z.string(), before: z.number(), after: z.number() })),
  }),
  limits: pipelineUpdateLimits.nullable(),
  withinLimits: z.boolean(),
  readOnly: z.boolean(),
  /** The use case requirements it delivers; -1 where Silo could not tell (it then waits for the owner). */
  requirements: z.int().min(-1),
  exact: z.boolean(),
  ambiguous: z.boolean(),
  /** Every condition for Silo to release it on its own held. */
  automatic: z.boolean(),
  /** Who the checks ran as: the pipeline's schedule (its principal, bounded by the owner), or the owner. */
  checkedAs: z.enum(['schedule', 'owner']),
  checkedAt: z.string(),
});
export type PipelineUpdateChecks = z.infer<typeof pipelineUpdateChecks>;

export const pipelineUpdateView = z.object({
  id: z.uuid(),
  pipelineId: z.uuid(),
  fromVersion: z.int(),
  toVersion: z.int().nullable(),
  /** The join step it changes (counted from 0), and its columns before and after. */
  step: z.int(),
  change: z.object({ from: z.array(z.tuple([z.string(), z.string()])), to: z.array(z.tuple([z.string(), z.string()])) }),
  /** improve: the join compared fields nothing had proven; correct: fields the map had rejected or found out of date. */
  reason: z.enum(['improve', 'correct']),
  /** The link it follows: its id on the relationship map, and its ends. */
  link: z.object({
    patternId: z.uuid(),
    holder: z.object({ object: z.string(), field: z.string() }).nullable(),
    target: z.object({ object: z.string(), field: z.string() }).nullable(),
  }),
  status: z.enum(['checking', 'waiting', 'released', 'approved', 'declined', 'blocked', 'superseded']),
  why: z.string().nullable(),
  checks: pipelineUpdateChecks.nullable(),
  decidedBy: z.uuid().nullable(),
  decidedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type PipelineUpdateView = z.infer<typeof pipelineUpdateView>;

/**
 * ENG-662: a join of the version run or previewed whose link held when it was saved and no longer does: which step, the
 * link's ends by object and field, and why. A caution (invariant 10), never a failure. Names only, never values.
 */
export const joinCaution = z.object({
  step: z.int(), holder: z.object({ object: z.string(), field: z.string() }), target: z.object({ object: z.string(), field: z.string() }), why: z.string(),
});

export const pipelineRunView = z.object({
  id: z.uuid(), pipelineId: z.uuid(), status: z.enum(['running', 'completed', 'failed']), rows: z.int().nullable(), siloFileId: z.uuid().nullable(),
  failure: z.string().nullable(),
  /** A person, or the schedule (startedBy then null). */
  trigger: z.enum(['person', 'schedule']), startedBy: z.uuid().nullable(), startedAt: z.string(), finishedAt: z.string().nullable(),
  /** ENG-623: the version it ran; null for a run from before versions were kept. */
  pipelineVersion: z.int().nullable(),
  /** ENG-662: the joins of the version it ran whose link no longer held when it started. */
  cautions: z.array(joinCaution),
});

/** How one code step ran (ENG-624; utils/sandbox.util.ts RunTrace). */
export const codeRunView = z.object({
  step: z.int(), backend: z.enum(['webassembly', 'container']), language: z.enum(CODE_LANGUAGES), runtime: z.string(),
  ms: z.int(), compileMs: z.int().nullable(),
  attempts: z.array(z.object({ kind: z.enum(['file', 'network', 'process', 'native']), detail: z.string() })),
});
export type CodeRunView = z.infer<typeof codeRunView>;

/** What the steps make of the inputs now, as the caller may read them: the columns, the first rows, and where a step failed. */
export const pipelinePreview = z.object({
  columns: z.array(z.string()),
  rows: recordValue(z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))),
  total: z.int(),
  inputs: z.array(z.object({ id: z.string(), rows: z.int(), truncated: z.boolean(), withheld: z.int(), refused: z.string().nullable() })),
  failedStep: z.object({ step: z.int(), message: z.string() }).nullable(),
  /** ENG-662: the saved version's joins whose link no longer holds; none for a draft, whose joins are not yet recorded. */
  cautions: z.array(joinCaution),
  /**
   * Previewed in a scenario branch (D321): the same steps over the inputs as the branch's staged
   * Actions would leave them, beside what they give now; rows here are the branch's. A changed
   * value does not move an object into or out of an input's set: the sets are as read now.
   */
  whatIf: z.object({
    branchId: z.uuid(),
    baseline: z.object({ columns: z.array(z.string()), rows: recordValue(z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))), total: z.int() }),
    /** Input rows the branch changes or removes, and records it creates that no input can hold yet. */
    changedRows: z.int(), removedRows: z.int(), created: z.int(),
    /** Output rows not in the baseline, and baseline rows not in the output. */
    added: z.int(), dropped: z.int(),
  }).nullable().default(null),
  /** D383: AI steps that read only the first rows' text for this preview (a run reads every row): the step, rows read, rows with text. */
  sampled: z.array(z.object({ step: z.int(), read: z.int(), of: z.int() })).default([]),
  /**
   * ENG-624: how each code step ran: in the WebAssembly runner or the container tier, on what (the engine, or the toolchain
   * that compiled it), how long it took (compiling, where this run compiled it), and what it tried to reach outside itself.
   */
  codeRuns: z.array(codeRunView).default([]),
});

const params = z.strictObject({ pipelineId: z.uuid() });
const name = z.string().trim().min(1).max(200);

export const createPipeline = defineContract({
  // fde-orchestrator: a use case's pipeline saved as the person who accepted it (D325).
  service: 'workspace', name: 'createPipeline', method: 'POST', path: '/v1/pipelines', callers: [...CALLERS, 'fde-orchestrator'],
  context: 'organisation', idempotency: 'keyed', body: z.strictObject({ name, document: pipelineDocument }), response: pipelineView, status: 201,
});

export const listPipelines = defineContract({
  // ask: the asker's own pipelines, by name, a message may ask to run (D393).
  service: 'workspace', name: 'listPipelines', method: 'GET', path: '/v1/pipelines', callers: [...CALLERS, 'ask'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ archived: z.enum(['true', 'false']).default('false'), limit: z.coerce.number().int().min(1).max(200).default(50) }),
  response: z.object({ pipelines: z.array(pipelineView.omit({ document: true })) }),
});

export const getPipeline = defineContract({
  service: 'workspace', name: 'getPipeline', method: 'GET', path: '/v1/pipelines/:pipelineId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, response: pipelineView,
});

const versionParams = z.strictObject({ pipelineId: z.uuid(), version: z.coerce.number().int().min(1) });

/** ENG-623: a pipeline's versions, newest first. */
export const listPipelineVersions = defineContract({
  service: 'workspace', name: 'listPipelineVersions', method: 'GET', path: '/v1/pipelines/:pipelineId/versions', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  response: z.object({ versions: z.array(z.object({
    version: z.int(), name: z.string(), savedBy: z.uuid(), savedAt: z.string(), restoredFrom: z.int().nullable(), steps: z.int(), current: z.boolean(),
    /** Stage 10: the update a proven link brought that made it, released within the owner's limits or approved by them. */
    updateId: z.uuid().nullable(),
  })) }),
});

/** ENG-623: one version of a pipeline, its document whole. */
export const getPipelineVersion = defineContract({
  service: 'workspace', name: 'getPipelineVersion', method: 'GET', path: '/v1/pipelines/:pipelineId/versions/:version', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams,
  response: z.object({ version: z.int(), name: z.string(), document: pipelineDocument, savedBy: z.uuid(), savedAt: z.string(), restoredFrom: z.int().nullable(), current: z.boolean() }),
});

/** ENG-623: an earlier version restored as a new version: nothing kept is changed. */
export const restorePipelineVersion = defineContract({
  service: 'workspace', name: 'restorePipelineVersion', method: 'POST', path: '/v1/pipelines/:pipelineId/versions/:version/restoration', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams, body: z.strictObject({ lockVersion: z.int().min(1) }),
  response: pipelineView,
});

export const savePipeline = defineContract({
  service: 'workspace', name: 'savePipeline', method: 'PUT', path: '/v1/pipelines/:pipelineId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, body: z.strictObject({ name: name.optional(), document: pipelineDocument, lockVersion: z.int().min(1) }),
  response: pipelineView,
});

/** The steps run over the inputs as the caller reads them, nothing written: a draft document may be previewed before it is saved. */
export const previewPipeline = defineContract({
  service: 'workspace', name: 'previewPipeline', method: 'POST', path: '/v1/pipelines/:pipelineId/previews', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({ document: pipelineDocument.optional(), /** A scenario branch of the caller's to preview it in (D321). */ branchId: z.uuid().optional() }),
  response: pipelinePreview,
  // An AI step reads up to 20 rows' text while the person waits (D383): minutes with a large model.
  timeoutMs: 270_000,
});

/**
 * A document previewed with no pipeline saved (D325): the AI FDE verifying what it built, as its
 * principal, before anyone is asked to accept it. The steps run as a preview's do; nothing is kept.
 */
export const previewPipelineDocument = defineContract({
  service: 'workspace', name: 'previewPipelineDocument', method: 'POST', path: '/v1/pipeline-previews', callers: ['fde-orchestrator'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ document: pipelineDocument }),
  response: pipelinePreview,
  timeoutMs: 270_000,
});

/** A run by the owner: inputs read as them, the steps run, the CSV written into the output Silo source. */
/**
 * A plan staged (D322): the steps run as a preview does, the rows where `when` holds (CEL over the
 * row; every row where none is given) taken, their objects (the Silo ids in objectColumn, of
 * objectTypeId) found, and the Action type staged in one of the caller's scenario branches over
 * them, each object carrying its row so the Action's rules give each its own value (D320). Nothing
 * is written: the branch is opened, compared and promoted into approval as any branch is.
 */
export const stagePipelinePlan = defineContract({
  service: 'workspace', name: 'stagePipelinePlan', method: 'POST', path: '/v1/pipelines/:pipelineId/staged-plans', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params,
  body: z.strictObject({
    document: pipelineDocument.optional(),
    branchId: z.uuid(), actionTypeId: z.uuid(), objectTypeId: z.uuid(), objectColumn: ref,
    when: cel.optional(),
    parameters: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.json()).default({}),
  }),
  response: z.object({ stagedActionId: z.uuid(), rows: z.int(), objects: z.int(), targets: z.int() }),
  status: 201,
});

/**
 * D385, a table kept by Silo (as Foundry's pipeline output backing an object type): one of the caller's pipelines with no
 * output of its own made to write its rows each run into a new Import Silo of the table's name, whose upload point keeps
 * only its newest file, read by a definition made from the rows' columns (each typed as its property, or as the AI step
 * reads it); an object type made from the Silo and applied as the caller (D379, or left for review, saying why); the
 * pipeline run now and on its schedule. The Silo carries every marking of what the inputs read. Making it reads the
 * inputs, never sends their text to the AI.
 */
export const makePipelineTable = defineContract({
  service: 'workspace', name: 'makePipelineTable', method: 'POST', path: '/v1/pipelines/:pipelineId/table', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params,
  body: z.strictObject({
    /** The table's name: its Silo's, its rows' object's and so its object type's. */
    name: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9 _-]{0,62}$/, 'a name of letters, digits, spaces, _ and -, starting with a letter'),
    /** A column whose value identifies a row (each order once); its position in the run when none. */
    identifier: column.optional(),
    /** When it runs, in the organisation's time zone; every day at six by default. */
    schedule: z.string().trim().min(1).max(100).default('0 6 * * *'),
    retentionDays: z.int().min(1).max(3_650).default(365),
  }),
  response: z.object({
    pipeline: pipelineView, siloId: z.uuid(), sourceId: z.uuid(), run: pipelineRunView,
    columns: z.array(z.object({ name: z.string(), type: z.enum(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']) })),
    objectType: z.object({
      outcome: z.enum(['applied', 'nothing_new', 'awaiting_review']), proposalId: z.uuid().nullable(),
      reason: z.enum(['second_reviewer', 'not_permitted', 'needs_manage']).nullable(),
    }),
  }),
  status: 201,
});

export const runPipeline = defineContract({
  service: 'workspace', name: 'runPipeline', method: 'POST', path: '/v1/pipelines/:pipelineId/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params, response: pipelineRunView, status: 201,
});

export const listPipelineRuns = defineContract({
  service: 'workspace', name: 'listPipelineRuns', method: 'GET', path: '/v1/pipelines/:pipelineId/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, response: z.object({ runs: z.array(pipelineRunView) }),
});

/** One run of a pipeline the caller owns, by its id: what a failed run's notification opens (D268). */
export const getPipelineRun = defineContract({
  service: 'workspace', name: 'getPipelineRun', method: 'GET', path: '/v1/pipeline-runs/:runId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ runId: z.uuid() }), response: pipelineRunView,
});

/**
 * The pipeline run on a schedule (the owner, pipeline.save, holding silo.import on its output): five
 * fields in the organisation's time zone, no more often than every fifteen minutes. Its principal is
 * made with it; the connections its inputs read are granted it now and on every change.
 */
export const setPipelineSchedule = defineContract({
  service: 'workspace', name: 'setPipelineSchedule', method: 'PUT', path: '/v1/pipelines/:pipelineId/schedule', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({
    schedule: z.string().trim().regex(/^\S+(\s+\S+){4}$/, 'a schedule is five fields: minute hour day-of-month month day-of-week').max(200),
    pauseAfterFailures: z.int().min(1).max(20).default(3),
  }),
  response: pipelineView,
});

/** No longer scheduled: its principal revoked, its runs kept. */
export const removePipelineSchedule = defineContract({
  service: 'workspace', name: 'removePipelineSchedule', method: 'POST', path: '/v1/pipelines/:pipelineId/schedule/removal', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, response: pipelineView,
});

/** A paused schedule running again from its next time, its failures counted afresh. */
export const resumePipelineSchedule = defineContract({
  service: 'workspace', name: 'resumePipelineSchedule', method: 'POST', path: '/v1/pipelines/:pipelineId/schedule/resumption', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, response: pipelineView,
});

export const archivePipeline = defineContract({
  service: 'workspace', name: 'archivePipeline', method: 'POST', path: '/v1/pipelines/:pipelineId/archive', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, response: pipelineView,
});

// ------------------------------------------------------------------- C.H.A.O.S stage 10: updates (D442; CH-80 to 87)

/** A pipeline's updates a proven link brought, newest first, with its owner's limits. */
export const listPipelineUpdates = defineContract({
  service: 'workspace', name: 'listPipelineUpdates', method: 'GET', path: '/v1/pipelines/:pipelineId/updates', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  response: z.object({ updates: z.array(pipelineUpdateView), limits: pipelineUpdateLimits.nullable() }),
});

const updateParams = z.strictObject({ pipelineId: z.uuid(), updateId: z.uuid() });

/**
 * The two checks run now, as the owner: an update waiting to be checked (the pipeline has no schedule to check it), or
 * checked again. Within the owner's limits and every condition held, it is released; otherwise it waits for them.
 */
export const checkPipelineUpdate = defineContract({
  service: 'workspace', name: 'checkPipelineUpdate', method: 'POST', path: '/v1/pipelines/:pipelineId/updates/:updateId/check', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: updateParams, timeoutMs: 120_000,
  response: z.object({ update: pipelineUpdateView }),
});

/** The owner approves (checked again first: refused if it no longer passes) or declines an update. */
export const decidePipelineUpdate = defineContract({
  service: 'workspace', name: 'decidePipelineUpdate', method: 'POST', path: '/v1/pipelines/:pipelineId/updates/:updateId/decision', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: updateParams, timeoutMs: 120_000,
  body: z.strictObject({ decision: z.enum(['approve', 'decline']), reason: z.string().trim().min(1).max(500).optional() }),
  response: z.object({ update: pipelineUpdateView, pipeline: pipelineView }),
});

/** The owner's limits set, or removed (null): from then on every update waits for them. */
export const setPipelineUpdateLimits = defineContract({
  service: 'workspace', name: 'setPipelineUpdateLimits', method: 'PUT', path: '/v1/pipelines/:pipelineId/update-limits', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params, body: z.strictObject({ limits: pipelineUpdateLimits.nullable() }),
  response: pipelineView,
});

/**
 * Where a notice about a pipeline is dealt with (its owner's): the pipeline an update was made for, or whose version
 * joined on a link that stopped holding.
 */
export const locatePipelineNotice = defineContract({
  service: 'workspace', name: 'locatePipelineNotice', method: 'GET', path: '/v1/pipeline-notices', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ updateId: z.uuid().optional(), joinLinkId: z.uuid().optional() })
    .refine((q) => (q.updateId === undefined) !== (q.joinLinkId === undefined), 'an update or a join, exactly one'),
  response: z.object({ pipelineId: z.uuid() }),
});

/** The most links one call names. */
export const MAX_CHANGED_LINKS = 100;

/**
 * The relationship map's changes (ontology, after its transaction): links that now hold, whose pipelines are checked in
 * the background for a join they could improve or correct; links that stopped holding, whose pipelines' owners are told
 * where the version in use joined on one, and whose open updates are superseded. Best effort on both sides.
 */
export const relationshipsChanged = defineContract({
  service: 'workspace', name: 'relationshipsChanged', method: 'POST', path: '/v1/pipelines/relationships-changed', callers: ['ontology'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    /** Each with its two ends (a system's object, no values): Silo finds the pipelines reading both without reading the map. */
    holds: z.array(z.strictObject({
      patternId: z.uuid(),
      holder: z.strictObject({ connectionId: z.uuid(), object: z.string().min(1).max(500) }),
      target: z.strictObject({ connectionId: z.uuid(), object: z.string().min(1).max(500) }),
    })).max(MAX_CHANGED_LINKS).default([]),
    broke: z.array(z.uuid()).max(MAX_CHANGED_LINKS).default([]),
  }),
  response: z.object({ queued: z.boolean(), told: z.int(), superseded: z.int() }),
});
