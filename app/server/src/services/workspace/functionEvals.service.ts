// D391, evaluations of AI functions (Foundry's AIP Evals). A person's evaluation of one AI function (D390): cases taken
// from objects, run against a version of the function, each run scored and kept.
//
// A case is an object's text as the function reads it (its input properties labelled, as the executor labels them for
// the function: the same text, so a case measures what a property computed by it would read), read through the executor
// as the person adding it, only where they see it plainly; and the value it should give, or null where the text does not
// state one. Both are record values, sealed; the systems the text came from are kept, so Silo's AI reads it only while
// each lets it read their text (the gateway checks, as for a pipeline's AI step).
//
// A run sends every case's text with the function's instructions and type, as it is on main or on a branch the person
// may compile against (its version recorded), and compares what was read with what was expected: text without regard to
// case or spacing, numbers as numbers, dates and yes/no exactly, and "not stated" only when nothing was read. It is kept
// with each case's outcome (ids only) and, sealed, what was expected and read. A case it got right in the run before with
// the same version and gets wrong now is drift: the model's reading changed under the version.
//
// Only the owner reads, changes or runs an evaluation. Making one, adding a case and running it need ontology.branch,
// as making an AI function does.

import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import { createHash } from 'node:crypto';
import { openRecordValues, sealRecordValues } from '../../contracts/credential/recordValue.contract.ts';
import { readObjectView } from '../../contracts/executor/objectView.contract.ts';
import { extractRecords } from '../../contracts/model-gateway/extraction.contract.ts';
import { getManifest, type OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { EXTRACT_TYPES } from '../../contracts/planner/plan.contract.ts';
import { MAX_EVAL_CASES } from '../../contracts/workspace/functionEval.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { FunctionEval } from '../../models/workspace/functionEval.model.ts';
import type { FunctionEvalCase } from '../../models/workspace/functionEvalCase.model.ts';
import type { FunctionEvalRun } from '../../models/workspace/functionEvalRun.model.ts';
import { functionEvalCaseRepo, functionEvalRepo, functionEvalRunRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { readableText } from '../../utils/readableText.util.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';
import { extractedCell } from './pipelineEngine.service.ts';

type ExtractType = (typeof EXTRACT_TYPES)[number];
type Fn = OntologyManifest['functions'][number];
type Value = string | number | boolean | null;
/** A case's sealed expected column: the value it should give, and the object's title as its adder saw it. */
interface Expected { expected: Value; title: string | null }

/** As the executor reads an object's text for Silo's AI (execute.service EXTRACT_TEXT): at most this many characters. */
const EXTRACT_TEXT = 18_000;
const BATCH = 10;
const CONCURRENCY = 3;
const RUNS_SHOWN = 50;

const refuse = (message: string, code: string) => new AppError('validation', message, { code });
const notFound = () => new AppError('not_found', 'no such evaluation', { code: 'workspace.eval_not_found' });
const sha256Hex = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const binding = (table: 'function_eval_cases' | 'function_eval_runs', id: string, column: string) => ({ table: `workspace.${table}`, id, column });
const options = (ctx: Context) => ({ request: ctx.request, correlationId: ctx.correlationId });

async function owned(deps: WorkspaceDeps, me: Member, id: string): Promise<FunctionEval> {
  const ev = await inTransaction(deps.databases.pool('control'), me.request, (db) => functionEvalRepo.findById(db, id), { readOnly: true });
  if (ev === undefined || ev.ownerMembershipId !== me.membershipId || ev.archivedAt !== null) throw notFound();
  return ev;
}

/** The AI function, as the caller's manifest (main's, or a branch's) has it now. */
function aiFunction(manifest: OntologyManifest, find: (f: Fn) => boolean): Fn | undefined {
  return manifest.functions.find((f) => find(f) && f.kind === 'ai' && f.status !== 'retired');
}

const typeOf = (fn: Fn): ExtractType => {
  const t = fn.version.outputType.dataType;
  if (!(EXTRACT_TYPES as readonly string[]).includes(t)) throw refuse(`the AI function ${fn.apiName} gives ${t}, which Silo's AI does not read`, 'workspace.eval_function_unknown');
  return t as ExtractType;
};

/** What was read agrees with what was expected: text regardless of case and spacing, numbers as numbers, the rest exactly. */
export function agrees(expected: Value, got: Value, type: ExtractType): boolean {
  if (expected === null || got === null) return expected === got;
  switch (type) {
    case 'string': {
      const norm = (v: Value) => String(v).toLowerCase().replace(/\s+/g, ' ').trim();
      return norm(expected) === norm(got);
    }
    case 'integer':
    case 'decimal': {
      const a = Number(expected);
      const b = Number(got);
      return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
    }
    default: return expected === got;
  }
}

interface Outcome { caseId: string; objectId: string; outcome: 'pass' | 'fail' }

/** Cases a run got right that the run before it with the same version got wrong: none, or the model's reading changed. */
function drifted(run: FunctionEvalRun, earlier: readonly FunctionEvalRun[]): boolean {
  if (run.status !== 'completed') return false;
  const before = earlier.find((r) => r.status === 'completed' && r.functionVersionId === run.functionVersionId && r.startedAt < run.startedAt);
  if (before === undefined) return false;
  const was = new Map((before.results as unknown as Outcome[]).map((o) => [o.caseId, o.outcome]));
  return (run.results as unknown as Outcome[]).some((o) => o.outcome === 'fail' && was.get(o.caseId) === 'pass');
}

const summaryOf = (run: FunctionEvalRun, all: readonly FunctionEvalRun[]) => ({
  id: run.id, functionVersionId: run.functionVersionId, functionVersion: run.functionVersion, branchId: run.branchId, status: run.status,
  failure: run.failure, model: run.model, total: run.total, passed: run.passed, drift: drifted(run, all), startedAt: run.startedAt,
});

async function viewOf(deps: WorkspaceDeps, ctx: Context, ev: FunctionEval, manifest: OntologyManifest) {
  const [cases, runs] = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => Promise.all([functionEvalCaseRepo.countFor(db, ev.id), functionEvalRunRepo.listFor(db, ev.id, RUNS_SHOWN)]), { readOnly: true });
  return {
    id: ev.id, name: ev.name, ownerMembershipId: ev.ownerMembershipId, functionId: ev.functionId,
    functionApiName: manifest.functions.find((f) => f.id === ev.functionId)?.apiName ?? null, objectTypeId: ev.objectTypeId,
    cases, latest: runs[0] === undefined ? null : summaryOf(runs[0], runs), createdAt: ev.createdAt, updatedAt: ev.updatedAt,
  };
}

async function open(deps: WorkspaceDeps, ctx: Context, items: { binding: ReturnType<typeof binding>; sealed: Buffer }[]): Promise<string[]> {
  const out: string[] = [];
  for (let at = 0; at < items.length; at += 5_000) {
    const part = items.slice(at, at + 5_000);
    const opened = await deps.services.call(openRecordValues, { body: { items: part.map((x) => ({ binding: x.binding, sealed: x.sealed.toString('base64') })) } }, options(ctx));
    out.push(...opened.items.map((v) => Buffer.from(v, 'base64').toString('utf8')));
  }
  return out;
}

async function seal(deps: WorkspaceDeps, ctx: Context, items: { binding: ReturnType<typeof binding>; value: string }[]): Promise<Buffer[]> {
  const out = await deps.services.call(sealRecordValues, {
    body: { items: items.map((x) => ({ binding: x.binding, value: Buffer.from(x.value, 'utf8').toString('base64') })) },
  }, options(ctx));
  return out.items.map((v) => Buffer.from(v, 'base64'));
}

/** Main's manifest, or a branch's the caller may compile against. */
const manifestOf = (deps: WorkspaceDeps, ctx: Context, branchId: string | undefined) =>
  deps.services.call(getManifest, { query: branchId === undefined ? {} : { branchId } }, options(ctx));

export async function create(deps: WorkspaceDeps, ctx: Context, input: { name: string; functionApiName: string; branchId?: string | undefined }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'ontology.branch' });
  const manifest = await manifestOf(deps, ctx, input.branchId);
  const fn = aiFunction(manifest, (f) => f.apiName === input.functionApiName);
  if (fn === undefined) throw refuse(`no AI function ${input.functionApiName} ${input.branchId === undefined ? 'on main' : 'on that branch'} that you may see`, 'workspace.eval_function_unknown');
  typeOf(fn);
  const ev = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const row = await functionEvalRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, functionId: fn.id, objectTypeId: fn.version.inputs.objectTypeIds[0]!, name: input.name,
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'function_eval_created', resource: { type: 'function_eval', id: row.id }, detail: { function_id: fn.id } });
    return row;
  });
  return viewOf(deps, ctx, ev, manifest);
}

export async function list(deps: WorkspaceDeps, ctx: Context, input: { functionId?: string | undefined; limit: number }) {
  const me = member(ctx);
  const evals = await inTransaction(deps.databases.pool('control'), me.request, (db) => functionEvalRepo.listMine(db, me.membershipId, input.functionId, input.limit), { readOnly: true });
  if (evals.length === 0) return { evals: [] };
  const manifest = await deps.services.call(getManifest, { query: {} }, options(ctx));
  return { evals: await Promise.all(evals.map((ev) => viewOf(deps, ctx, ev, manifest))) };
}

export async function get(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  const ev = await owned(deps, me, id);
  const manifest = await deps.services.call(getManifest, { query: {} }, options(ctx));
  const [cases, runs] = await inTransaction(deps.databases.pool('control'), me.request,
    (db) => Promise.all([functionEvalCaseRepo.listFor(db, ev.id), functionEvalRunRepo.listFor(db, ev.id, RUNS_SHOWN)]), { readOnly: true });
  const expected = await open(deps, ctx, cases.map((c) => ({ binding: binding('function_eval_cases', c.id, 'expected'), sealed: c.expected })));
  return {
    ...await viewOf(deps, ctx, ev, manifest),
    caseList: cases.map((c, n) => {
      const e = JSON.parse(expected[n]!) as Expected;
      return { id: c.id, objectId: c.objectId, title: e.title, expected: e.expected, createdAt: c.createdAt };
    }),
    runs: runs.map((r) => summaryOf(r, runs)),
  };
}

/** The object's text as the function reads it, as this person sees it now, and the systems it came from. */
async function caseText(deps: WorkspaceDeps, ctx: Context, fn: Fn, objectTypeId: string, objectId: string): Promise<{ text: string; connectionIds: string[]; title: string | null }> {
  const out = await deps.services.call(readObjectView, { body: { objectTypeId, object: { objectId }, aiValues: false } }, options(ctx));
  if (out.outcome !== 'object') throw refuse('that object is not there for you to read', 'workspace.eval_object_unknown');
  const parts: string[] = [];
  const connections = new Set<string>();
  for (const id of fn.version.inputs.propertyIdentityIds) {
    const p = out.view.properties.find((x) => x.identityId === id);
    if (p === undefined || p.effect !== 'allow' || p.state === 'disputed' || p.state === 'empty' || p.state === 'unchecked') continue;
    if (typeof p.value !== 'string' || p.value.trim() === '') continue;
    parts.push(`${p.displayName}: ${readableText(p.value)}`);
    for (const r of p.readings) if (r.value !== null) connections.add(r.connectionId);
  }
  const text = parts.join('\n').slice(0, EXTRACT_TEXT);
  if (text === '') throw refuse('this object has no text you can see in the properties the function reads', 'workspace.eval_no_text');
  if (connections.size === 0 || connections.size > 10) throw refuse('this object\'s text is not from one to ten connected systems', 'workspace.eval_no_text');
  const title = typeof out.view.title === 'string' && out.view.title.trim() !== '' ? out.view.title.slice(0, 200) : null;
  return { text, connectionIds: [...connections].sort(), title };
}

export async function addCase(deps: WorkspaceDeps, ctx: Context, evalId: string, input: { objectId: string; expected: Value; branchId?: string | undefined }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'ontology.branch' });
  const ev = await owned(deps, me, evalId);
  const manifest = await manifestOf(deps, ctx, input.branchId);
  const fn = aiFunction(manifest, (f) => f.id === ev.functionId);
  if (fn === undefined) throw refuse(input.branchId === undefined ? 'the function is not on main' : 'the function is not on that branch', 'workspace.eval_function_unknown');
  const type = typeOf(fn);
  const expected = input.expected === null ? null : extractedCell(input.expected, type);
  if (input.expected !== null && expected === null) {
    throw refuse(type === 'date' ? 'the value it should give is a date, written YYYY-MM-DD' : `the value it should give is ${type === 'boolean' ? 'yes or no' : `a ${type === 'string' ? 'text' : type}`}`,
      'workspace.eval_expected_type');
  }
  const { text, connectionIds, title } = await caseText(deps, ctx, fn, ev.objectTypeId, input.objectId);
  const id = uuidv7();
  const [sealedText, sealedExpected] = await seal(deps, ctx, [
    { binding: binding('function_eval_cases', id, 'text'), value: text },
    { binding: binding('function_eval_cases', id, 'expected'), value: JSON.stringify({ expected, title } satisfies Expected) },
  ]);
  const row = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const locked = await functionEvalRepo.findForUpdate(db, ev.id);
    if (locked === undefined || locked.archivedAt !== null) throw notFound();
    const count = await functionEvalCaseRepo.countFor(db, ev.id);
    if (count >= MAX_EVAL_CASES) throw refuse(`an evaluation has at most ${MAX_EVAL_CASES} cases`, 'workspace.eval_too_many_cases');
    const textHash = sha256Hex(text);
    if (await functionEvalCaseRepo.findByEvalIdAndTextHash(db, { organisationId: me.organisationId, evalId: ev.id, textHash })) {
      throw new AppError('conflict', 'that text is already a case of this evaluation', { code: 'workspace.eval_case_exists' });
    }
    const c = await functionEvalCaseRepo.insert(db, {
      id, organisationId: me.organisationId, evalId: ev.id, objectId: input.objectId, connectionIds, text: sealedText!, textHash, expected: sealedExpected!, createdBy: me.membershipId,
    });
    await functionEvalRepo.update(db, ev.id, { name: locked.name });
    await recordEvent(db, me, ctx.correlationId, { event: 'function_eval_case_added', resource: { type: 'function_eval', id: ev.id }, detail: { cases: count + 1 } });
    return c;
  });
  return { id: row.id, objectId: row.objectId, title, expected, createdAt: row.createdAt };
}

export async function removeCase(deps: WorkspaceDeps, ctx: Context, evalId: string, caseId: string) {
  const me = member(ctx);
  const ev = await owned(deps, me, evalId);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const c = await functionEvalCaseRepo.findById(db, caseId);
    if (c === undefined || c.evalId !== ev.id) return { removed: false };
    await functionEvalCaseRepo.remove(db, c.id);
    await recordEvent(db, me, ctx.correlationId, { event: 'function_eval_case_removed', resource: { type: 'function_eval', id: ev.id }, detail: {} });
    return { removed: true };
  });
}

/** Every case's text read by Silo's AI with the function's instructions, in calls of ten, the cases from the same systems together. */
async function readCases(deps: WorkspaceDeps, ctx: Context, fn: Fn, type: ExtractType, cases: readonly (FunctionEvalCase & { opened: string })[]): Promise<{ got: Map<string, Value>; model: string | null }> {
  const groups = new Map<string, (typeof cases)[number][]>();
  for (const c of cases) groups.set(c.connectionIds.join(','), [...(groups.get(c.connectionIds.join(',')) ?? []), c]);
  const batches = [...groups.values()].flatMap((g) => Array.from({ length: Math.ceil(g.length / BATCH) }, (_, i) => g.slice(i * BATCH, (i + 1) * BATCH)));
  const got = new Map<string, Value>();
  let model: string | null = null;
  for (let at = 0; at < batches.length; at += CONCURRENCY) {
    await Promise.all(batches.slice(at, at + CONCURRENCY).map(async (batch) => {
      const out = await deps.services.call(extractRecords, {
        body: {
          connectionIds: batch[0]!.connectionIds, fields: [{ name: fn.apiName, type, find: fn.version.expression }],
          records: batch.map((c) => ({ ref: c.id, text: c.opened })),
          // A check tests the model as it answers now, never a value it read before.
          fresh: true,
        },
      }, options(ctx));
      model ??= out.model;
      for (const c of batch) got.set(c.id, extractedCell(out.records.find((r) => r.ref === c.id)?.values[fn.apiName], type));
    }));
  }
  return { got, model };
}

export async function run(deps: WorkspaceDeps, ctx: Context, evalId: string, input: { branchId?: string | undefined }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'ontology.branch' });
  const ev = await owned(deps, me, evalId);
  const manifest = await deps.services.call(getManifest, { query: input.branchId === undefined ? {} : { branchId: input.branchId } }, options(ctx));
  const fn = aiFunction(manifest, (f) => f.id === ev.functionId);
  if (fn === undefined) throw refuse(input.branchId === undefined ? 'the function is no longer on main' : 'the function is not on that branch', 'workspace.eval_function_unknown');
  const type = typeOf(fn);
  const cases = await inTransaction(deps.databases.pool('control'), me.request, (db) => functionEvalCaseRepo.listFor(db, ev.id), { readOnly: true });
  if (cases.length === 0) throw refuse('add a case first: an object and the value the function should give', 'workspace.eval_no_cases');
  const opened = await open(deps, ctx, cases.flatMap((c) => [
    { binding: binding('function_eval_cases', c.id, 'text'), sealed: c.text }, { binding: binding('function_eval_cases', c.id, 'expected'), sealed: c.expected },
  ]));
  const withText = cases.map((c, n) => ({ ...c, opened: opened[2 * n]!, want: (JSON.parse(opened[2 * n + 1]!) as Expected).expected }));
  const runId = uuidv7();
  let failure: string | null = null;
  let read: { got: Map<string, Value>; model: string | null } = { got: new Map(), model: null };
  try {
    read = await readCases(deps, ctx, fn, type, withText);
  } catch (error) {
    if (!isAppError(error)) throw error;
    failure = error.code === 'model.ai_text_off'
      ? 'Silo\'s AI is not to read the text of a system these cases came from: its super admin switched it off, so the evaluation was not run'
      : `Silo's AI could not read the cases: ${error.message}`.slice(0, 1000);
  }
  const results = withText.map((c) => ({ caseId: c.id, objectId: c.objectId, outcome: (failure === null && agrees(c.want, read.got.get(c.id) ?? null, type) ? 'pass' : 'fail') as 'pass' | 'fail' }));
  const detail = Object.fromEntries(withText.map((c) => [c.id, { expected: c.want, got: read.got.get(c.id) ?? null }]));
  const [sealedGot] = failure === null ? await seal(deps, ctx, [{ binding: binding('function_eval_runs', runId, 'got'), value: JSON.stringify(detail) }]) : [undefined];
  const passed = results.filter((r) => r.outcome === 'pass').length;
  const row = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const r = await functionEvalRunRepo.insert(db, {
      id: runId, organisationId: me.organisationId, evalId: ev.id, functionVersionId: fn.version.id, functionVersion: fn.version.version, branchId: input.branchId ?? null,
      status: failure === null ? 'completed' : 'failed', failure, model: read.model?.slice(0, 200) ?? null, total: results.length, passed: failure === null ? passed : 0,
      results: results as never, got: sealedGot ?? null, startedBy: me.membershipId,
    });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'function_eval_run', resource: { type: 'function_eval', id: ev.id }, detail: { status: r.status, total: r.total, passed: r.passed, version: r.functionVersion },
    });
    return r;
  });
  const runs = await inTransaction(deps.databases.pool('control'), me.request, (db) => functionEvalRunRepo.listFor(db, ev.id, RUNS_SHOWN), { readOnly: true });
  return { ...summaryOf(row, runs), cases: results.map((r) => ({ ...r, expected: detail[r.caseId]!.expected, got: detail[r.caseId]!.got })) };
}

export async function getRun(deps: WorkspaceDeps, ctx: Context, evalId: string, runId: string) {
  const me = member(ctx);
  const ev = await owned(deps, me, evalId);
  const [row, runs] = await inTransaction(deps.databases.pool('control'), me.request,
    (db) => Promise.all([functionEvalRunRepo.findById(db, runId), functionEvalRunRepo.listFor(db, ev.id, RUNS_SHOWN)]), { readOnly: true });
  if (row === undefined || row.evalId !== ev.id) throw new AppError('not_found', 'no such run', { code: 'workspace.eval_run_not_found' });
  const detail = row.got === null ? {} : JSON.parse((await open(deps, ctx, [{ binding: binding('function_eval_runs', row.id, 'got'), sealed: row.got }]))[0]!) as Record<string, { expected: Value; got: Value }>;
  const results = row.results as unknown as Outcome[];
  return { ...summaryOf(row, runs), cases: results.map((r) => ({ ...r, expected: detail[r.caseId]?.expected ?? null, got: detail[r.caseId]?.got ?? null })) };
}

export async function archive(deps: WorkspaceDeps, ctx: Context, evalId: string) {
  const me = member(ctx);
  const ev = await owned(deps, me, evalId);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await functionEvalRepo.update(db, ev.id, { archivedAt: new Date().toISOString() });
    await recordEvent(db, me, ctx.correlationId, { event: 'function_eval_archived', resource: { type: 'function_eval', id: ev.id }, detail: {} });
    return { archived: true };
  });
}

// ----------------------------------------------------------------------------- background work (4 Dec 2026)

export const EVAL_RUN = 'function_eval_run';

/** Checked now (the permission, the evaluation, a case to run), run after the request returns: the run appears once done. */
export async function startRun(deps: WorkspaceDeps, ctx: Context, evalId: string, input: { branchId?: string | undefined }): Promise<{ job: JobView }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'ontology.branch' });
  const ev = await owned(deps, me, evalId);
  const job = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    if ((await functionEvalCaseRepo.listFor(db, ev.id)).length === 0) throw refuse('add a case first: an object and the value the function should give', 'workspace.eval_no_cases');
    if (await backgroundJobRepo.activeFor(db, [EVAL_RUN], 'evalId', ev.id)) throw new AppError('conflict', 'it is being run already', { code: 'workspace.eval_running' });
    return enqueueJob(db, me.request, { kind: EVAL_RUN, service: 'workspace', subject: { evalId: ev.id, ...(input.branchId === undefined ? {} : { branchId: input.branchId }) } });
  });
  deps.wake?.();
  return { job: jobView(job) };
}

/** The evaluation's job: every case run as the person who asked, the run written as it always is. */
export function evalRunJob(deps: WorkspaceDeps): JobHandler {
  return {
    kind: EVAL_RUN,
    async run(job) {
      const { evalId, branchId } = job.job.subject as { evalId: string; branchId?: string };
      const out = await run(deps, { request: job.ctx.request, correlationId: job.ctx.correlationId, caller: 'workspace' }, evalId, branchId === undefined ? {} : { branchId });
      return { evalId, runId: out.id };
    },
  };
}
