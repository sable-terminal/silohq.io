// Data pipelines (D235): object sets read as the person, transformed by the closed steps of
// pipelineEngine.service.ts (CEL compiled by the expression evaluator, here, never in the browser),
// and written as CSV into an Import Silo source. Only the owner edits and runs a pipeline; anyone
// may preview their own. A run needs silo.import on the output Silo (siloes-import decides it, as
// the person) and writes only into a Silo marked at least as its inputs are: the markings of what
// the inputs read must all be on the Silo, or the run is refused and says which are missing. Each
// run is recorded with its row count and the Silo file it made, or why it failed.
//
// Schedules (D241): the owner sets one (pipeline.save, silo.import on the output Silo now, read on
// the connections its inputs read now, no oftener than every fifteen minutes in the organisation's
// time zone). It runs as its own service principal (kind automation, owned by the owner), granted
// those connections and silo.import, each bounded by the owner at every run (policy). The due
// sweep (workers/workspace/pipelineDue.worker.ts) runs it: missed times are counted, never
// backfilled; each failed run tells the owner; after the failures it allows in a row it pauses, and
// an archived pipeline's schedule pauses too. Removing a schedule revokes its principal.

import { importTableOf } from '../../contracts/import-loader/load.contract.ts';
import { createHash } from 'node:crypto';
import { processLoad } from '../../infra/load.infra.ts';
import { tenantMigrationRepo } from '../../repos/platform/tenantMigration.repo.ts';
import { previewExportMarkings } from '../../contracts/files/file.contract.ts';
import type { NodeRef, Relation } from '../../contracts/lineage/lineage.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { getObjectSet } from '../../contracts/ontology/objectSet.contract.ts';
import { checkFilesSilo, createImportSilo, createSource, publishDefinition, uploadFile } from '../../contracts/siloes/import.contract.ts';
import { deriveAndApply } from '../../contracts/ontology/proposal.contract.ts';
import { applyMarking } from '../../contracts/policy/governance.contract.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { pipelineDocument, stepInputs, type CodeRunView, type PipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { EXTRACT_TYPES } from '../../contracts/planner/plan.contract.ts';
import { readBranchOverlay, stageAction } from '../../contracts/simulation/branch.contract.ts';
import { runObjectSet } from '../../contracts/executor/result.contract.ts';
import { extractRecords } from '../../contracts/model-gateway/extraction.contract.ts';
import { openRecordValues, sealRecordValues } from '../../contracts/credential/recordValue.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Pipeline } from '../../models/workspace/pipeline.model.ts';
import type { PipelineRun } from '../../models/workspace/pipelineRun.model.ts';
import type { PipelineSchedule } from '../../models/workspace/pipelineSchedule.model.ts';
import { organisationRepo, servicePrincipalRepo } from '../../repos/iam/index.repo.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { pipelineRepo, pipelineRunRepo, pipelineScheduleRepo, pipelineTextReadRepo, pipelineUpdateRepo, pipelineVersionRepo } from '../../repos/workspace/index.repo.ts';
import { cautionsOf, recordJoinLinks, refuseBrokenRestore, releasedOnBroken, releasedRefusal, type JoinCaution } from './pipelineJoinLinks.service.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { compileCel } from '../expression-evaluator/cel.service.ts';
import { checkSchedule, missedBetween, nextOccurrence, parseSchedule, validTimeZone } from '../scheduler/schedule.service.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';
import { runSandboxed, type RunTrace } from '../../utils/sandbox.util.ts';
import { solverFor } from '../../utils/solver.util.ts';
import { runStepsWith, StepError, type ReadText, type StepTools, toCsv, type Cell, type Compile, type Table } from './pipelineEngine.service.ts';
import { readRange, typesOf } from './workbooks.service.ts';
import { blockStepRunner } from './registry.service.ts';

/** D383: rows of each AI step a preview has Silo's AI read, at most (a run reads every row); rows sent in one call; calls at once. */
const PREVIEW_EXTRACT_ROWS = 20;
// D399: as a question's: small batches side by side, so a preview's twenty rows are read in the time of five.
const EXTRACT_BATCH = 5;
const EXTRACT_CONCURRENCY = 4;
/** D384: texts an AI step has Silo's AI read in one run, at most (WorkspaceDeps.extractRowsPerRun); the rest in the next. */
const EXTRACT_ROWS_PER_RUN = 2_000;
/** A run still running this long after it started was stopped (Silo restarted while it ran). */
const STALE_RUN_MS = 60 * 60_000;

/** D383: an AI step read only some rows for a preview: which step, how many rows it read, of how many with text. */
interface Sampled { step: number; read: number; of: number }

/** D384: an AI step's key: what it reads and the values it reads, so a changed step reads again. */
const stepKeyOf = (step: { from: readonly string[]; fields: readonly { as: string; type: string; find: string }[] }) =>
  sha256Hex(JSON.stringify({ from: step.from, fields: step.fields.map((f) => [f.as, f.type, f.find]) }));
const sha256Hex = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const textReadBinding = (pipelineId: string, stepKey: string, textHash: string) =>
  ({ table: 'workspace.pipeline_text_reads', pipeline_id: pipelineId, step_key: stepKey, text_hash: textHash });

/** How an AI step reads: for a saved pipeline, what was read before is kept and used again (D384); a preview reads its first rows only. */
interface Reading {
  pipelineId?: string | undefined;
  /** A preview: what it left unread is said here. */
  sampled?: Sampled[] | undefined;
  /** A run: each AI step's key and the hashes of the texts it was given, kept after it completes, the rest let go. */
  seen?: Map<string, Set<string>> | undefined;
  /** D400: a preview reading more rows than a person's (a sample of what a system's text holds). */
  previewRows?: number | undefined;
}

/**
 * D383: Silo's AI reading each row's text, through the model gateway, as the caller: the gateway checks every system
 * the inputs read lets the AI read its text (any one switched off refuses the whole step: a joined column's text may be
 * from any of them) and records each call. A call that fails fails the step, so a run never writes values half-read.
 *
 * D384: a saved pipeline keeps what its AI steps read, sealed, by the step and the text's hash (never the text), as each
 * call answers; a text read before is not sent again, and the same text in two rows is read once. A run reads at most
 * extractRowsPerRun texts it has not read before: more, and it keeps those it read and fails, saying to run it again for
 * the rest (each run reads further). Switching a system off stops Silo's AI reading its text from then on; values read
 * before stay with the pipeline, as they stay in the output it wrote.
 */
function textReader(deps: WorkspaceDeps, ctx: Context, connectionIds: readonly string[], reading: Reading): ReadText {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const perRun = deps.extractRowsPerRun ?? EXTRACT_ROWS_PER_RUN;
  return async (step, texts, at) => {
    const stepKey = stepKeyOf(step);
    const hashOf = texts.map((t) => (t === null ? null : sha256Hex(t)));
    const unique = new Map<string, string>();
    hashOf.forEach((h, n) => { if (h !== null && !unique.has(h)) unique.set(h, texts[n]!); });
    reading.seen?.set(stepKey, new Set(unique.keys()));
    // What was read before.
    const known = new Map<string, Record<string, unknown>>();
    if (reading.pipelineId !== undefined && unique.size > 0) {
      const kept = await inTransaction(deps.databases.pool('control'), ctx.request,
        (db) => pipelineTextReadRepo.readFor(db, reading.pipelineId!, stepKey, [...unique.keys()]), { readOnly: true });
      for (let i = 0; i < kept.length; i += 5_000) {
        const part = kept.slice(i, i + 5_000);
        const opened = await deps.services.call(openRecordValues, {
          body: { items: part.map((k) => ({ binding: textReadBinding(k.pipelineId, k.stepKey, k.textHash), sealed: k.values.toString('base64') })) },
        }, options);
        part.forEach((k, n) => known.set(k.textHash, JSON.parse(Buffer.from(opened.items[n]!, 'base64').toString('utf8')) as Record<string, unknown>));
      }
    }
    const unread = [...unique.keys()].filter((h) => !known.has(h));
    const limit = reading.sampled !== undefined ? Math.max(0, (reading.previewRows ?? PREVIEW_EXTRACT_ROWS) - known.size) : perRun;
    const toRead = unread.slice(0, limit);
    if (toRead.length > 0 && connectionIds.length === 0) throw new Error('its inputs read no connected system, so no system lets Silo\'s AI read their text');
    if (toRead.length > 0 && connectionIds.length > 10) throw new Error(`its inputs read ${connectionIds.length} systems, and Silo's AI reads text from at most 10 at once`);
    const batches: { ref: string; hash: string }[][] = [];
    for (let i = 0; i < toRead.length; i += EXTRACT_BATCH) batches.push(toRead.slice(i, i + EXTRACT_BATCH).map((hash) => ({ ref: uuidv7(), hash })));
    let failure: Error | undefined;
    const one = async (batch: { ref: string; hash: string }[]) => {
      if (failure !== undefined) return;
      try {
        // ENG-825: a busy model (every slot taken past the gateway's wait, or the provider at capacity) is asked again,
        // after a pause, before the read is said to have failed.
        const ask = () => deps.services.call(extractRecords, {
          body: {
            connectionIds: [...connectionIds], fields: step.fields.map((f) => ({ name: f.as, type: f.type, find: f.find })),
            records: batch.map((b) => ({ ref: b.ref, text: unique.get(b.hash)! })),
          },
        }, options);
        let out: Awaited<ReturnType<typeof ask>> | undefined;
        for (let attempt = 0; out === undefined; attempt += 1) {
          try {
            out = await ask();
          } catch (error) {
            if (!busy(error) || attempt >= 2) throw error;
            await new Promise((resolve) => setTimeout(resolve, 3_000 * (attempt + 1)));
          }
        }
        const answered = batch.map((b) => ({ hash: b.hash, values: out.records.find((r) => r.ref === b.ref)?.values ?? {} }));
        for (const a of answered) known.set(a.hash, a.values);
        if (reading.pipelineId !== undefined) await keepReads(deps, ctx, reading.pipelineId, stepKey, out.model, answered);
      } catch (error) {
        failure ??= new Error(isAppError(error) && error.code === 'model.ai_text_off'
          ? 'Silo\'s AI is not to read the text of a system this pipeline reads: its super admin switched it off, so nothing more was sent'
          : busy(error) ? 'Silo\'s AI was busy with other work and could not read the rows just now: they are read again when it runs next'
            : `Silo's AI could not read the rows: ${isAppError(error) ? error.message : 'it could not be reached'}`);
      }
    };
    for (let i = 0; i < batches.length && failure === undefined; i += EXTRACT_CONCURRENCY) {
      await Promise.all(batches.slice(i, i + EXTRACT_CONCURRENCY).map(one));
    }
    if (failure !== undefined) throw failure;
    const withText = hashOf.filter((h) => h !== null).length;
    if (unread.length > toRead.length) {
      if (reading.sampled !== undefined) reading.sampled.push({ step: at, read: hashOf.filter((h) => h !== null && known.has(h)).length, of: withText });
      else {
        throw new Error(`Silo's AI read ${toRead.length.toLocaleString('en-GB')} of the ${unread.length.toLocaleString('en-GB')} texts it had not read before, the most it reads in one run. `
          + 'It keeps what it read: run it again to read the next, until every row is read');
      }
    }
    return hashOf.map((h) => (h === null ? {} : known.get(h) ?? {}));
  };
}

/** D384: what one call read, sealed and kept with the pipeline. */
async function keepReads(deps: WorkspaceDeps, ctx: Context, pipelineId: string, stepKey: string, model: string, answered: { hash: string; values: Record<string, unknown> }[]) {
  const sealed = await deps.services.call(sealRecordValues, {
    body: { items: answered.map((a) => ({ binding: textReadBinding(pipelineId, stepKey, a.hash), value: Buffer.from(JSON.stringify(a.values), 'utf8').toString('base64') })) },
  }, { request: ctx.request, correlationId: ctx.correlationId });
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => pipelineTextReadRepo.keep(db, answered.map((a, n) => ({
    organisationId: ctx.request.organisationId!, pipelineId, stepKey, textHash: a.hash, values: Buffer.from(sealed.items[n]!, 'base64'), model: model.slice(0, 200),
  }))));
}

/** The solver when a step optimises, the sandbox for code steps (D323), and Silo's AI for AI steps (D383). */

/** ENG-825: the model was busy (every slot taken, or the provider at capacity): worth asking again after a pause. */
const busy = (error: unknown): boolean => isAppError(error) && (error.category === 'capacity' || error.code === 'model.provider_capacity'
  || (error.code ?? '').startsWith('bound.model_') && (error.code ?? '').endsWith('_concurrency'));

export async function stepTools(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument, reading: Reading = {}): Promise<StepTools> {
  const reads = doc.steps.some((s) => s.op === 'extract');
  return {
    solve: await solverFor(doc.steps), code: runSandboxed,
    extract: reads ? textReader(deps, ctx, await inputConnections(deps, ctx, doc), reading) : undefined,
    block: blockStepRunner(deps, ctx),
  };
}

type Keyed = Context & Pick<HandlerContext, 'idempotencyKey'>;

/** ENG-624: how a preview's code steps ran, each step's last run (a what-if preview runs the steps twice). */
function codeRuns(): { note: (step: number, trace: RunTrace) => void; list: () => CodeRunView[] } {
  const byStep = new Map<number, CodeRunView>();
  return {
    note: (step, trace) => byStep.set(step, {
      step, backend: trace.backend, language: trace.language, runtime: trace.runtime, ms: trace.ms, compileMs: trace.compileMs ?? null, attempts: trace.attempts,
    }),
    list: () => [...byStep.values()].sort((a, b) => a.step - b.step),
  };
}
const notFound = () => new AppError('not_found', 'no such pipeline', { code: 'workspace.pipeline_not_found' });
const stale = () => new AppError('conflict', 'the pipeline changed since you read it', { code: 'workspace.pipeline_stale' });
const refuse = (message: string, code: string) => new AppError('validation', message, { code });
const BOUNDS = { steps: 10_000, timeMs: 5 };

const documentOf = (p: Pipeline): PipelineDocument => pipelineDocument.parse(p.document);
const scheduleViewOf = (s: PipelineSchedule) => ({
  schedule: s.schedule, timeZone: s.timezone, status: s.status, pausedReason: s.pausedReason, nextRunAt: s.nextRunAt, lastRunAt: s.lastRunAt,
  failuresInARow: s.failuresInARow, pauseAfterFailures: s.pauseAfterFailures, servicePrincipalId: s.servicePrincipalId,
});
const viewOf = (p: Pipeline, s?: PipelineSchedule | undefined) => ({
  id: p.id, name: p.name, ownerMembershipId: p.ownerMembershipId, document: documentOf(p),
  createdAt: p.createdAt, updatedAt: p.updatedAt, archivedAt: p.archivedAt, lockVersion: p.lockVersion, version: p.version,
  schedule: s === undefined ? null : scheduleViewOf(s),
  // C.H.A.O.S stage 10 (D442): the owner's limits for updates Silo may make on its own.
  updateLimits: p.updateRowsPercent === null || p.updateTotalsPercent === null || p.updateLimitsSetAt === null ? null
    : { rowsPercent: Number(p.updateRowsPercent), totalsPercent: Number(p.updateTotalsPercent), setAt: p.updateLimitsSetAt },
});
const STOPPED = 'the run stopped: Silo restarted while it ran; run it again';
/** A run as it stands: one still running long after it started was stopped by a restart, and is shown so (and recorded so at the next run). */
const runViewOf = (r: PipelineRun) => ({
  id: r.id, pipelineId: r.pipelineId, ...(r.status === 'running' && Date.parse(r.startedAt) < Date.now() - STALE_RUN_MS
    ? { status: 'failed' as const, failure: STOPPED } : { status: r.status, failure: r.failure }), rows: r.rows, siloFileId: r.siloFileId,
  trigger: (r.startedBy === null ? 'schedule' : 'person') as 'schedule' | 'person', startedBy: r.startedBy, startedAt: r.startedAt, finishedAt: r.finishedAt,
  pipelineVersion: r.pipelineVersion, cautions: (r.cautions ?? []) as JoinCaution[],
});
const MIN_INTERVAL_MINUTES = 15;

/** CEL over a row's columns, evaluated within bounds, every column typed dyn (the registry's step blocks share it, ENG-622). */
export const compile: Compile = (expression, columns) => {
  const compiled = compileCel(expression, Object.fromEntries(columns.map((c) => [c, 'dyn' as const])));
  return (row) => compiled.evaluate(row, BOUNDS);
};

/**
 * ENG-623: the pipeline's current document kept as its version, where it was made before versions were kept (the
 * carry-over copies rows and never derives them): written as its owner saved it, when it was last saved.
 */
export async function ensureVersion(db: Queryable, p: Pipeline): Promise<void> {
  await pipelineVersionRepo.insertIfAbsent(db, {
    organisationId: p.organisationId, pipelineId: p.id, version: p.version, name: p.name, document: p.document, savedBy: p.ownerMembershipId, savedAt: p.updatedAt,
  });
}

async function owned(deps: WorkspaceDeps, me: Member, id: string): Promise<Pipeline> {
  const p = await inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineRepo.findById(db, id), { readOnly: true });
  if (!p || p.ownerMembershipId !== me.membershipId) throw notFound();
  return p;
}

/**
 * Inputs over sets and properties the owner may see, joins naming inputs that exist. An AI step's value naming an AI
 * function is filled here with that function's instructions and type (D390): the document is changed in place.
 */
export async function checkDocument(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument): Promise<void> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  for (const input of doc.inputs) {
    let set: { baseTypeId: string | null };
    if (input.objectTypeId !== undefined) {
      // Every object of a type (D325): a type the caller's manifest shows.
      if (!manifest.objectTypes.some((t) => t.id === input.objectTypeId)) throw refuse(`the input ${input.id} reads an object type you may not see`, 'workspace.pipeline_type_unknown');
      set = { baseTypeId: input.objectTypeId };
    } else {
      try {
        set = await deps.services.call(getObjectSet, { params: { objectSetId: input.objectSetId! } }, options);
      } catch (error) {
        if (isAppError(error) && (error.category === 'not_found' || error.category === 'forbidden')) throw refuse(`the input ${input.id} reads an object set you may not see`, 'workspace.pipeline_set_unknown');
        throw error;
      }
    }
    const properties = manifest.objectTypes.find((t) => t.id === set.baseTypeId)?.properties ?? [];
    const known = new Set(properties.map((p) => p.identityId));
    if (input.propertyIds.some((p) => !known.has(p))) throw refuse(`the input ${input.id} names a property its set's type does not have`, 'workspace.pipeline_property_unknown');
    // D390: a property Silo's AI reads is read for at most 100 objects of a question; a pipeline reads every row, by an AI step.
    for (const id of input.propertyIds) {
      const p = properties.find((x) => x.identityId === id)!;
      const fn = p.computedFunctionVersionId === null ? undefined : manifest.functions.find((f) => f.version.id === p.computedFunctionVersionId && f.kind === 'ai');
      if (fn !== undefined) {
        throw refuse(`${p.displayName} is read from text by Silo's AI: read its text in the input and add an AI step using the function ${fn.apiName}, so every row is read`,
          'workspace.pipeline_ai_property');
      }
    }
  }
  // D390: an AI step's value named by an AI function takes the function's instructions and type as they are now.
  for (const s of doc.steps) {
    if (s.op !== 'extract') continue;
    for (const f of s.fields) {
      if (f.function === undefined) continue;
      const fn = manifest.functions.find((x) => x.apiName === f.function!.apiName && x.kind === 'ai' && x.status !== 'retired');
      if (fn === undefined) throw refuse(`no AI function ${f.function.apiName} you may use`, 'workspace.pipeline_function_unknown');
      const type = fn.version.outputType.dataType;
      if (!(EXTRACT_TYPES as readonly string[]).includes(type)) throw refuse(`the AI function ${fn.apiName} gives ${type}, which a pipeline's AI step does not`, 'workspace.pipeline_function_unknown');
      f.type = type as (typeof EXTRACT_TYPES)[number];
      f.find = fn.version.expression;
      f.function = { apiName: fn.apiName, versionId: fn.version.id };
    }
  }
  const names = new Set(doc.inputs.map((i) => i.id));
  for (const s of doc.steps) {
    for (const input of stepInputs(s)) if (!names.has(input)) throw refuse(`a step names ${input}, which is not an input`, 'workspace.pipeline_input_unknown');
  }
}

interface Read {
  tables: Map<string, Table>; inputs: { id: string; rows: number; truncated: boolean; withheld: number; refused: string | null }[]; lineage: { node: NodeRef; relation: Relation }[];
  /** Each input's rows' objects, in order: a branch's staged values are laid over them (D321). */
  ids: Map<string, string[]>;
}

/** Every object of a type, as a set's definition given whole (D325); only those its search finds (D385). */
const everyOf = (objectTypeId: string, search?: { propertyId: string; words: string }) => ({
  kind: 'filter' as const, base: { objectTypeId }, predicate: { cel: 'true', properties: [] },
  ...(search === undefined ? {} : { search: { property: search.propertyId, words: search.words } }),
});

/** Every input read as the caller: its columns named by the properties' API names. */
export async function readInputs(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument, fresh = false): Promise<Read> {
  const manifest = await deps.services.call(getManifest, { query: {} }, { request: ctx.request, correlationId: ctx.correlationId });
  const apiName = new Map(manifest.objectTypes.flatMap((t) => t.properties.map((p) => [p.identityId, p.apiName] as const)));
  const types = await typesOf(deps, ctx, doc.inputs.flatMap((i) => (i.objectSetId === undefined ? [] : [i.objectSetId])));
  const reads = await Promise.all(doc.inputs.map((i) => readRange(deps, ctx, {
    id: i.id, objectSetId: i.objectSetId, definition: i.objectTypeId === undefined ? undefined : everyOf(i.objectTypeId, i.search), propertyIds: i.propertyIds, limit: i.limit,
  }, i.objectTypeId ?? types.get(i.objectSetId!), fresh)));
  const tables = new Map<string, Table>();
  doc.inputs.forEach((input, n) => {
    const r = reads[n]!;
    const columns = input.propertyIds.map((p) => apiName.get(p) ?? p);
    const rows = r.rows.map((row) => row.map((v): Cell => (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v))));
    // Each row's object, where the input asks for it (D322).
    tables.set(input.id, input.idColumn === undefined || columns.includes(input.idColumn) ? { columns, rows }
      : { columns: [...columns, input.idColumn], rows: rows.map((row, i) => [...row, r.ids[i] ?? null]) });
  });
  return {
    tables,
    ids: new Map(doc.inputs.map((input, n) => [input.id, reads[n]!.ids])),
    inputs: doc.inputs.map((input, n) => ({ id: input.id, rows: reads[n]!.rows.length, truncated: reads[n]!.truncated, withheld: reads[n]!.withheld, refused: reads[n]!.refused })),
    lineage: [...new Map(reads.flatMap((r) => r.lineage).map((l) => [`${l.node.kind}${l.node.refId}${l.node.version}`, l])).values()],
  };
}

/**
 * ENG-622: one input read as the caller, checked as a pipeline's input is: the registry's silo.integration.read_objects.
 * A set or type the caller may not see is refused, saying so.
 */
export async function readObjects(deps: WorkspaceDeps, ctx: Context, input: PipelineDocument['inputs'][number]): Promise<{ table: Table; refused: string | null }> {
  const doc = pipelineDocument.parse({ schemaVersion: '1', inputs: [input], steps: [] });
  try {
    await checkDocument(deps, ctx, doc);
  } catch (error) {
    if (isAppError(error) && error.category === 'validation') return { table: { columns: [], rows: [] }, refused: error.message };
    throw error;
  }
  const read = await readInputs(deps, ctx, doc);
  return { table: read.tables.get(input.id)!, refused: read.inputs[0]!.refused };
}

export async function create(deps: WorkspaceDeps, ctx: Context, input: { name: string; document: PipelineDocument }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  await checkDocument(deps, ctx, input.document);
  const view = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const p = await pipelineRepo.insert(db, { id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, name: input.name, document: input.document as never });
    // ENG-623: its first version, as made.
    await pipelineVersionRepo.insert(db, { organisationId: me.organisationId, pipelineId: p.id, version: 1, name: p.name, document: p.document, savedBy: me.membershipId, savedAt: p.createdAt });
    await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_created', resource: { type: 'pipeline', id: p.id }, detail: { inputs: input.document.inputs.length, steps: input.document.steps.length } });
    return viewOf(p);
  });
  // Stage 10 (D442): what its first version's joins stand on, as its owner may see it.
  await recordJoinLinks(deps, ctx, view.id, 1, view.document);
  return view;
}

export async function list(deps: WorkspaceDeps, ctx: Context, archived: boolean, limit: number) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) =>
  {
    const rows = await pipelineRepo.listMine(db, me.membershipId, archived, limit);
    const schedules = new Map((await pipelineScheduleRepo.listForPipelines(db, rows.map((p) => p.id))).map((s) => [s.pipelineId, s]));
    return { pipelines: rows.map((p) => { const { document: _d, ...rest } = viewOf(p, schedules.get(p.id)); return rest; }) };
  }, { readOnly: true });
}

const scheduleOf = (deps: WorkspaceDeps, me: Member, id: string) =>
  inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineScheduleRepo.findByKey(db, { organisationId: me.organisationId, pipelineId: id }), { readOnly: true });

export async function get(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  return viewOf(await owned(deps, me, id), await scheduleOf(deps, me, id));
}

/** ENG-623: a pipeline's versions, newest first: what each was called, who saved it and when, and which it restored. */
export async function versions(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  const p = await owned(deps, me, id);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await ensureVersion(db, p);
    const rows = await pipelineVersionRepo.listFor(db, id);
    return { versions: rows.map((v) => ({
      version: v.version, name: v.name, savedBy: v.savedBy, savedAt: v.savedAt, restoredFrom: v.restoredFrom,
      steps: pipelineDocument.parse(v.document).steps.length, current: v.version === p.version, updateId: v.updateId,
    })) };
  });
}

/** ENG-623: one version of a pipeline, its document whole. */
export async function readVersion(deps: WorkspaceDeps, ctx: Context, id: string, version: number) {
  const me = member(ctx);
  const p = await owned(deps, me, id);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await ensureVersion(db, p);
    const v = await pipelineVersionRepo.findByKey(db, { organisationId: me.organisationId, pipelineId: id, version });
    if (v === undefined) throw new AppError('not_found', 'the pipeline has no such version', { code: 'workspace.pipeline_version_not_found' });
    return { version: v.version, name: v.name, document: pipelineDocument.parse(v.document), savedBy: v.savedBy, savedAt: v.savedAt, restoredFrom: v.restoredFrom, current: v.version === p.version };
  });
}

/**
 * ENG-623: an earlier version restored, as a new version with its document and name: nothing kept is changed, and the
 * document is checked as any save's is (what it reads may have changed since).
 */
export async function restoreVersion(deps: WorkspaceDeps, ctx: Context, id: string, version: number, lockVersion: number) {
  const earlier = await readVersion(deps, ctx, id, version);
  if (earlier.current) throw new AppError('conflict', 'that version is the pipeline as it is now', { code: 'workspace.pipeline_version_current' });
  // C.H.A.O.S stage 10 (D442): only where what it depends on is still valid: not a version whose join stood on a link
  // that no longer holds.
  await refuseBrokenRestore(deps, ctx, id, version);
  return save(deps, ctx, id, { name: earlier.name, document: earlier.document, lockVersion }, version);
}

export async function save(deps: WorkspaceDeps, ctx: Context, id: string, input: { name?: string | undefined; document: PipelineDocument; lockVersion: number },
  restoredFrom?: number) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  await owned(deps, me, id);
  await checkDocument(deps, ctx, input.document);
  // A scheduled pipeline's principal is granted what its inputs now read.
  const connections = await inputConnections(deps, ctx, input.document);
  const view = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const p = await pipelineRepo.findForUpdate(db, id);
    if (!p || p.ownerMembershipId !== me.membershipId) throw notFound();
    if (p.archivedAt !== null) throw new AppError('conflict', 'an archived pipeline is not edited', { code: 'workspace.pipeline_archived' });
    if (p.lockVersion !== input.lockVersion) throw stale();
    // ENG-623: each save an immutable version, the one before it kept first where it was made before versions were.
    await ensureVersion(db, p);
    const saved = (await pipelineRepo.update(db, id, {
      ...(input.name === undefined ? {} : { name: input.name }), document: input.document as never, lockVersion: p.lockVersion + 1, version: p.version + 1,
    }))!;
    await pipelineVersionRepo.insert(db, {
      organisationId: me.organisationId, pipelineId: id, version: saved.version, name: saved.name, document: saved.document, savedBy: me.membershipId, savedAt: saved.updatedAt,
      ...(restoredFrom === undefined ? {} : { restoredFrom }),
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_saved', resource: { type: 'pipeline', id }, detail: {
      inputs: input.document.inputs.length, steps: input.document.steps.length, version: saved.version, ...(restoredFrom === undefined ? {} : { restored_from: restoredFrom }),
    } });
    const s = await pipelineScheduleRepo.findForUpdate(db, id);
    const schedule = s === undefined ? undefined : await pipelineScheduleRepo.update(db, { organisationId: me.organisationId, pipelineId: id }, { connectionIds: connections });
    // Stage 10: an update proposed for an earlier version no longer fits the pipeline as its owner made it.
    await pipelineUpdateRepo.supersede(db, { pipelineId: id, beforeVersion: saved.version }, 'the pipeline was changed since');
    return viewOf(saved, schedule);
  });
  // Stage 10 (D442): what this version's joins stand on, as its owner may see it.
  await recordJoinLinks(deps, ctx, id, view.version, view.document);
  return view;
}

/**
 * The inputs as a branch's staged Actions would leave them (D321): a removed object's row dropped,
 * a changed property's column given its staged value. Columns are properties by API name, as the
 * staged values are; an object the branch does not touch is as read now.
 */
export function overlaid(tables: ReadonlyMap<string, Table>, ids: ReadonlyMap<string, string[]>,
  overlay: readonly { objectId: string; removed: boolean; values: Record<string, unknown> }[]): { tables: Map<string, Table>; changed: number; removed: number } {
  const byId = new Map(overlay.map((o) => [o.objectId, o]));
  const out = new Map<string, Table>();
  let changed = 0;
  let removed = 0;
  for (const [name, t] of tables) {
    const rowIds = ids.get(name) ?? [];
    const rows: Cell[][] = [];
    t.rows.forEach((r, i) => {
      const o = byId.get(rowIds[i] ?? '');
      if (o === undefined) { rows.push(r); return; }
      if (o.removed) { removed += 1; return; }
      let touched = false;
      const next = t.columns.map((c, j) => {
        if (!(c in o.values)) return r[j] ?? null;
        const v = o.values[c];
        touched = true;
        return v === null || v === undefined ? null : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v);
      });
      if (touched) changed += 1;
      rows.push(next);
    });
    out.set(name, { columns: t.columns, rows });
  }
  return { tables: out, changed, removed };
}

export async function preview(deps: WorkspaceDeps, ctx: Context, id: string, draft: PipelineDocument | undefined, branchId?: string) {
  const me = member(ctx);
  const p = await owned(deps, me, id);
  const doc = draft ?? documentOf(p);
  if (draft !== undefined) await checkDocument(deps, ctx, draft);
  const read = await readInputs(deps, ctx, doc);
  const overlay = branchId === undefined ? undefined
    : await deps.services.call(readBranchOverlay, { params: { branchId } }, { request: ctx.request, correlationId: ctx.correlationId });
  const first = doc.inputs[0]!.id;
  const sampled: Sampled[] = [];
  const ran = codeRuns();
  const tools = { ...await stepTools(deps, ctx, doc, { pipelineId: id, sampled }), onCodeRun: ran.note };
  // ENG-662: the saved version's joins whose link no longer holds; a draft's joins are not recorded until it is saved.
  const cautions = draft === undefined ? await cautionsOf(deps, ctx, p.id, p.version) : [];
  try {
    if (overlay === undefined) {
      const out = await runStepsWith(read.tables, first, doc.steps, compile, tools);
      return { columns: out.columns, rows: out.rows.slice(0, 100), total: out.rows.length, inputs: read.inputs, failedStep: null, cautions, whatIf: null, sampled, codeRuns: ran.list() };
    }
    // The same steps over the inputs now and as the branch would leave them, compared row by row.
    const baseline = await runStepsWith(read.tables, first, doc.steps, compile, tools);
    const laid = overlaid(read.tables, read.ids, overlay.objects as never);
    const out = await runStepsWith(laid.tables, first, doc.steps, compile, tools);
    const count = (rows: Cell[][]) => {
      const m = new Map<string, number>();
      for (const r of rows) m.set(JSON.stringify(r), (m.get(JSON.stringify(r)) ?? 0) + 1);
      return m;
    };
    const before = count(baseline.rows);
    const after = count(out.rows);
    const surplus = (a: Map<string, number>, b: Map<string, number>) => [...a].reduce((n, [k, c]) => n + Math.max(0, c - (b.get(k) ?? 0)), 0);
    return {
      columns: out.columns, rows: out.rows.slice(0, 100), total: out.rows.length, inputs: read.inputs, failedStep: null, cautions,
      whatIf: {
        branchId: branchId!, baseline: { columns: baseline.columns, rows: baseline.rows.slice(0, 100), total: baseline.rows.length },
        changedRows: laid.changed, removedRows: laid.removed, created: overlay.created, added: surplus(after, before), dropped: surplus(before, after),
      },
      // Each step's sampling as the branch's rows had it (the baseline's came first).
      sampled: [...new Map(sampled.map((x) => [x.step, x])).values()],
      codeRuns: ran.list(),
    };
  } catch (error) {
    if (error instanceof StepError) return { columns: [], rows: [], total: 0, inputs: read.inputs, failedStep: { step: error.step, message: error.message }, cautions, whatIf: null, sampled: [], codeRuns: ran.list() };
    throw error;
  }
}

/** A document previewed with nothing saved (D325): see previewPipelineDocument. As the caller, a person or the AI FDE's principal. */
export async function previewDocument(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument, previewRows?: number) {
  await checkDocument(deps, ctx, doc);
  const read = await readInputs(deps, ctx, doc);
  const sampled: Sampled[] = [];
  const ran = codeRuns();
  try {
    const out = await runStepsWith(read.tables, doc.inputs[0]!.id, doc.steps, compile, { ...await stepTools(deps, ctx, doc, { sampled, previewRows }), onCodeRun: ran.note });
    return { columns: out.columns, rows: out.rows.slice(0, 100), total: out.rows.length, inputs: read.inputs, failedStep: null, cautions: [], whatIf: null, sampled, codeRuns: ran.list() };
  } catch (error) {
    if (error instanceof StepError) return { columns: [], rows: [], total: 0, inputs: read.inputs, failedStep: { step: error.step, message: error.message }, cautions: [], whatIf: null, sampled: [], codeRuns: ran.list() };
    throw error;
  }
}

/**
 * A plan staged in a branch (D322): see stagePipelinePlan. The rows are the caller's, read as them;
 * the branch must be theirs (simulation decides); the Action type is checked as any staging is.
 */
export async function stagePlan(deps: WorkspaceDeps, ctx: Keyed, id: string, input: {
  document?: PipelineDocument | undefined; branchId: string; actionTypeId: string; objectTypeId: string; objectColumn: string;
  when?: string | undefined; parameters: Record<string, unknown>;
}) {
  const me = member(ctx);
  const p = await owned(deps, me, id);
  const doc = input.document ?? documentOf(p);
  if (input.document !== undefined) await checkDocument(deps, ctx, input.document);
  const read = await readInputs(deps, ctx, doc);
  let table: Table;
  try {
    table = await runStepsWith(read.tables, doc.inputs[0]!.id, doc.steps, compile, await stepTools(deps, ctx, doc, { pipelineId: id }));
  } catch (error) {
    if (error instanceof StepError) throw refuse(`step ${error.step}: ${error.message}`, 'workspace.pipeline_step_failed');
    throw error;
  }
  const at = table.columns.indexOf(input.objectColumn);
  if (at < 0) throw refuse(`the result has no column ${input.objectColumn}`, 'workspace.plan_object_column');
  const when = input.when === undefined ? undefined : compile(input.when, table.columns);
  const chosen = table.rows.filter((r) => {
    if (when === undefined) return true;
    try { return when(Object.fromEntries(table.columns.map((c, i) => [c, r[i] ?? null]))) === true; } catch { return false; }
  });
  // One row an object (its first), as the row its Action reads.
  const rowOf = new Map<string, Record<string, unknown>>();
  for (const r of chosen) {
    const objectId = r[at];
    if (typeof objectId !== 'string' || rowOf.has(objectId)) continue;
    rowOf.set(objectId, Object.fromEntries(table.columns.flatMap((c, i) => (/^[a-z][a-z0-9_]{0,62}$/.test(c) ? [[c, r[i] ?? null]] : []))));
  }
  if (rowOf.size === 0) throw refuse('no row of the plan was chosen: nothing to stage', 'workspace.plan_empty');
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  // Each object's records, as the caller may read them.
  const found = await deps.services.call(runObjectSet, {
    body: { definition: { kind: 'explicit', objectTypeId: input.objectTypeId, ids: [...rowOf.keys()] }, references: true, trigger: 'saved_view_run', useCache: false },
  }, options);
  if (found.outcome === 'refusal') throw refuse(found.refusal.reason, 'workspace.plan_objects_unreadable');
  const objects = found.result.page.objects.flatMap((o) => (o.records ?? []).map((r) => ({ connectionId: r.connectionId, reference: r.reference, row: rowOf.get(o.id) as never })));
  if (objects.length === 0) throw refuse('none of the plan\'s objects has a record you may act on', 'workspace.plan_objects_unreadable');
  const staged = await deps.services.call(stageAction, {
    params: { branchId: input.branchId }, body: { actionTypeId: input.actionTypeId, parameters: input.parameters as never, objects },
  }, { ...options, idempotencyKey: `plan.${ctx.idempotencyKey}` });
  return { stagedActionId: staged.id, rows: chosen.length, objects: rowOf.size, targets: objects.length };
}

// ----------------------------------------------------------------------------- tables kept by Silo (D385)

type ImportType = 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp';
/** A property's type as an Import Silo field's. */
const IMPORT_TYPE: Readonly<Record<string, ImportType>> = {
  string: 'string', integer: 'integer', long: 'integer', decimal: 'decimal', double: 'decimal', number: 'decimal', boolean: 'boolean',
  date: 'date', timestamp: 'timestamp', datetime: 'timestamp',
};

/**
 * Each output column's type: an AI step's value as it declares it; an input's property as its type, while it passes
 * through under its name; anything else a number where every value is one (written as a decimal, so a later run's
 * fraction still reads), else text. A column whose type is a guess is never narrower than its values.
 */
export function columnTypes(doc: PipelineDocument, table: Table, propertyType: (apiName: string) => string | undefined): { name: string; type: ImportType }[] {
  const declared = new Map<string, ImportType>();
  for (const step of doc.steps) if (step.op === 'extract') for (const f of step.fields) declared.set(f.as, f.type);
  return table.columns.map((name, i) => {
    const known = declared.get(name) ?? IMPORT_TYPE[propertyType(name) ?? ''];
    if (known !== undefined) return { name, type: known };
    const values = table.rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined);
    if (values.length > 0 && values.every((v) => typeof v === 'number')) return { name, type: 'decimal' as const };
    if (values.length > 0 && values.every((v) => typeof v === 'boolean')) return { name, type: 'boolean' as const };
    return { name, type: 'string' as const };
  });
}

/** See makePipelineTable. A step that fails says what was made before it. */
export async function makeTable(deps: WorkspaceDeps, ctx: Keyed, id: string, input: {
  name: string; identifier?: string | undefined; schedule: string; retentionDays: number;
  /** D401: a column holding the Silo id of the record each row was read from, of this type: opened from the row. */
  readFrom?: { column: string; objectTypeId: string } | undefined;
}) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  const found = await owned(deps, me, id);
  if (found.archivedAt !== null) throw new AppError('conflict', 'an archived pipeline is not made a table', { code: 'workspace.pipeline_archived' });
  const doc = documentOf(found);
  if (doc.output !== undefined) throw new AppError('conflict', 'the pipeline writes into a Silo already: its rows are kept there', { code: 'workspace.table_has_output' });
  await checkDocument(deps, ctx, doc);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const key = ctx.idempotencyKey ?? uuidv7();
  // The columns, from the inputs as the caller reads them; the AI step's values are not read for this.
  const read = await readInputs(deps, ctx, doc);
  const refused = read.inputs.find((i) => i.refused !== null);
  if (refused !== undefined) throw refuse(`the input ${refused.id} was not read for you: ${refused.refused}`, 'workspace.pipeline_input_refused');
  let table: Table;
  try {
    table = await runStepsWith(read.tables, doc.inputs[0]!.id, doc.steps, compile, {
      solve: await solverFor(doc.steps), code: runSandboxed, extract: async (_step, texts) => texts.map(() => ({})), block: blockStepRunner(deps, ctx),
    });
  } catch (error) {
    if (error instanceof StepError) throw refuse(`step ${error.step}: ${error.message}`, 'workspace.pipeline_step_failed');
    throw error;
  }
  if (table.columns.length === 0) throw refuse('the steps make no columns to keep', 'workspace.table_no_columns');
  if (input.identifier !== undefined && !table.columns.includes(input.identifier)) {
    throw refuse(`the steps make no column ${input.identifier} to identify each row by`, 'workspace.table_identifier_unknown');
  }
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  const typeOf = new Map(manifest.objectTypes.flatMap((t) => t.properties.map((p) => [p.apiName, p.dataType] as const)));
  const columns = columnTypes(doc, table, (name) => typeOf.get(name));
  const bad = columns.find((c) => !/^[a-z][a-z0-9_]{0,62}$/.test(c.name));
  if (bad !== undefined) throw refuse(`the column ${bad.name} is not a name a table's field can have: name it in lower case, with _ for spaces`, 'workspace.table_column_name');
  // Its Silo carries every marking of what the inputs read, so the table never declassifies.
  const { markings } = read.lineage.length === 0 ? { markings: [] } : await deps.services.call(previewExportMarkings, { body: { inputs: read.lineage } }, options);
  const silo = await deps.services.call(createImportSilo, {
    body: { name: input.name, purpose: `A table kept by Silo: the pipeline ${input.name} writes it each run`, retentionDays: input.retentionDays },
  }, { ...options, idempotencyKey: `table.${key}.silo` });
  const made = (step: string) => `the Silo ${input.name} was made, but ${step}`;
  try {
    for (const m of markings) await deps.services.call(applyMarking, { body: { markingId: m.id, resource: { type: 'silo', id: silo.id } } }, options);
  } catch (error) {
    throw new AppError('forbidden', `${made('it could not be marked as what it reads is')}: ${isAppError(error) ? error.message : 'the marking failed'}`, { code: 'workspace.table_not_marked' });
  }
  const definition = await deps.services.call(publishDefinition, {
    params: { siloId: silo.id },
    body: {
      route: 'builder', document: {
        objects: [{
          name: input.name, ...(input.identifier === undefined ? {} : { identifier: input.identifier }),
          fields: columns.map((c) => ({ name: c.name, type: c.type, extraction: { kind: 'column' as const, column: c.name } })),
        }],
      },
    },
  }, options);
  const source = await deps.services.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', definitionId: definition.id, keeps: 'latest_file' } }, options);
  const filename = `${input.name.replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'table'}.csv`;
  const pipeline = await save(deps, ctx, id, { document: { ...doc, output: { siloId: silo.id, sourceId: source.id, filename } }, lockVersion: found.lockVersion })
    .catch((error: unknown) => { throw isAppError(error) ? new AppError(error.category, made(`the pipeline could not write into it: ${error.message}`), { code: error.code }) : error; });
  await setSchedule(deps, ctx, pipeline.id, { schedule: input.schedule, pauseAfterFailures: 3 });
  const p = await owned(deps, me, pipeline.id);
  const run = await execute(deps, ctx, p, me, `table.${key}.run`, false, true);
  // The object type, from the Silo's connection, as the caller.
  let objectType: { outcome: 'applied' | 'nothing_new' | 'awaiting_review'; proposalId: string | null; reason: 'second_reviewer' | 'not_permitted' | 'needs_manage' | null } =
    { outcome: 'nothing_new', proposalId: null, reason: null };
  if (definition.connectionId !== null) {
    const derived = await deps.services.call(deriveAndApply, {
      body: {
        connectionId: definition.connectionId,
        // The table's object as its Silo's source names it (its name in lower case, words joined by _).
        ...(input.readFrom === undefined ? {} : {
          choices: [{ object: importTableOf(input.name).replace(/^obj__/, ''), accept: true, readFrom: { field: input.readFrom.column, objectTypeId: input.readFrom.objectTypeId } }],
        }),
      },
    }, options);
    objectType = derived.outcome === 'nothing_new' ? objectType
      : { outcome: derived.outcome, proposalId: derived.proposal.id, reason: derived.outcome === 'awaiting_review' ? derived.reason : null };
  }
  await inTransaction(deps.databases.pool('control'), me.request, (db) => recordEvent(db, me, ctx.correlationId, {
    event: 'pipeline_table_made', resource: { type: 'pipeline', id: pipeline.id },
    detail: { silo_id: silo.id, columns: columns.length, markings: markings.length, object_type: objectType.outcome },
  }));
  return { pipeline: await get(deps, ctx, pipeline.id), siloId: silo.id, sourceId: source.id, run, columns, objectType };
}

/**
 * A person's run. One with an AI step (D383) takes as long as the AI takes to read its rows, so it is answered once
 * recorded as running and goes on; the run's row says how it ended (the page follows it), a failure included.
 */
export async function run(deps: WorkspaceDeps, ctx: Keyed, id: string) {
  const me = member(ctx);
  const p = await owned(deps, me, id);
  return execute(deps, ctx, p, me, ctx.idempotencyKey, true, documentOf(p).steps.some((s) => s.op === 'extract'));
}

type Starter = Member | { organisationId: string; servicePrincipalId: string };

/** A run, by a person (who sees a failure as an error) or by the schedule's principal (who records it and goes on). */
async function execute(deps: WorkspaceDeps, ctx: Context, p: Pipeline, starter: Starter, idempotencyKey: string | undefined, rethrow: boolean, background = false) {
  const doc = documentOf(p);
  if (p.archivedAt !== null) throw new AppError('conflict', 'an archived pipeline does not run', { code: 'workspace.pipeline_archived' });
  // D-55: a version Silo released on a link that no longer holds is not run. A person is refused, saying which version to
  // go back to; the schedule's run is recorded as refused, for its owner to see beside the notice they were sent.
  const released = await releasedOnBroken(deps, ctx, p.organisationId, p.id, p.version);
  if (released !== undefined) {
    const failure = releasedRefusal(released);
    if (rethrow) {
      throw new AppError('conflict', failure, {
        code: 'workspace.pipeline_released_link_broken', details: { version: released.version, previousVersion: released.previousVersion, step: released.step },
      });
    }
    return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      await ensureVersion(db, p);
      const r = await pipelineRunRepo.insert(db, {
        id: uuidv7(), organisationId: p.organisationId, pipelineId: p.id, status: 'failed', pipelineVersion: p.version, cautions: [] as never,
        failure, finishedAt: new Date().toISOString(),
        ...('membershipId' in starter ? { startedBy: starter.membershipId } : { startedByPrincipal: starter.servicePrincipalId }),
      });
      await recordEvent(db, starter, ctx.correlationId, {
        event: 'pipeline_run_failed', resource: { type: 'pipeline', id: p.id },
        detail: { run_id: r.id, rows: null, silo_file_id: null, failure: failure.slice(0, 200), released_link_broken: true, previous_version: released.previousVersion },
      });
      return runViewOf(r);
    });
  }
  if (doc.output === undefined) throw refuse('the pipeline has no output: choose an Import Silo source to write to', 'workspace.pipeline_no_output');
  const output = doc.output;
  // ENG-662: the joins of the version it runs whose link no longer holds, said on the run (a caution, never a failure).
  const cautions = await cautionsOf(deps, ctx, p.id, p.version);
  const started = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await pipelineRunRepo.failStale(db, p.id, new Date(Date.now() - STALE_RUN_MS).toISOString(), STOPPED);
    // ENG-623: a run names the version it ran.
    await ensureVersion(db, p);
    const r = await pipelineRunRepo.insert(db, {
      id: uuidv7(), organisationId: p.organisationId, pipelineId: p.id, status: 'running', pipelineVersion: p.version, cautions: cautions as never,
      ...('membershipId' in starter ? { startedBy: starter.membershipId } : { startedByPrincipal: starter.servicePrincipalId }),
    });
    await recordEvent(db, starter, ctx.correlationId, { event: 'pipeline_run_started', resource: { type: 'pipeline', id: p.id }, detail: { run_id: r.id, trigger: 'membershipId' in starter ? 'person' : 'schedule', cautions: cautions.length } });
    return r;
  });
  const finish = (changes: { status: 'completed' | 'failed'; rows?: number; siloFileId?: string; failure?: string }) =>
    inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const done = (await pipelineRunRepo.update(db, started.id, {
        status: changes.status, rows: changes.rows ?? null, siloFileId: changes.siloFileId ?? null, failure: changes.failure ?? null, finishedAt: new Date().toISOString(),
      }))!;
      await recordEvent(db, starter, ctx.correlationId, {
        event: changes.status === 'completed' ? 'pipeline_run_completed' : 'pipeline_run_failed', resource: { type: 'pipeline', id: p.id },
        detail: { run_id: started.id, rows: changes.rows ?? null, silo_file_id: changes.siloFileId ?? null, failure: changes.failure?.slice(0, 200) ?? null },
      });
      return runViewOf(done);
    });
  /** D384: each AI step's key and the texts it was given, so a completed run keeps only what they still need. */
  const seen = new Map<string, Set<string>>();
  const work = async () => {
    try {
      const read = await readInputs(deps, ctx, doc);
      const refused = read.inputs.find((i) => i.refused !== null);
      if (refused !== undefined) return finish({ status: 'failed', failure: `the input ${refused.id} was not read for you: ${refused.refused}` });
      let table: Table;
      try {
        table = await runStepsWith(read.tables, doc.inputs[0]!.id, doc.steps, compile, await stepTools(deps, ctx, doc, { pipelineId: p.id, seen }));
      } catch (error) {
        if (error instanceof StepError) return finish({ status: 'failed', failure: `step ${error.step}: ${error.message}` });
        throw error;
      }
      // Never a declassification: the Silo must carry every marking of what the inputs read.
      const options = { request: ctx.request, correlationId: ctx.correlationId };
      const { markings } = read.lineage.length === 0 ? { markings: [] } : await deps.services.call(previewExportMarkings, { body: { inputs: read.lineage } }, options);
      const siloMarkings = await inTransaction(deps.databases.pool('control'), ctx.request,
        async (db) => new Set((await resourceMarkingRepo.markingsFor(db, 'silo', [output.siloId])).map((m) => m.markingId)), { readOnly: true });
      const missing = markings.filter((m) => !siloMarkings.has(m.id));
      if (missing.length > 0) return finish({ status: 'failed', failure: `the output Silo does not carry ${missing.map((m) => m.name).join(', ')}, which its inputs do` });
      const csv = toCsv(table);
      const file = await deps.services.call(uploadFile, {
        params: { siloId: output.siloId, sourceId: output.sourceId }, body: { filename: output.filename, contentBase64: Buffer.from(csv, 'utf8').toString('base64') },
      }, { ...options, idempotencyKey: `pipeline.${idempotencyKey ?? started.id}` });
      await inTransaction(deps.databases.pool('control'), ctx.request,
        (db) => pipelineTextReadRepo.prune(db, p.id, [...seen].map(([stepKey, hashes]) => ({ stepKey, textHashes: [...hashes] }))));
      return finish({ status: 'completed', rows: table.rows.length, siloFileId: file.id });
    } catch (error) {
      const reason = isAppError(error) ? error.message : 'the run stopped';
      const failed = await finish({ status: 'failed', failure: reason });
      if (rethrow || !isAppError(error)) throw error;
      return failed;
    }
  };
  if (!background) return work();
  // Answered now; the run's row says how it ends.
  void work().catch((error: unknown) => {
    deps.logger.failure('a pipeline run stopped; its run records why', error, { event: 'workspace.pipeline_run_failed', organisationId: p.organisationId, resourceId: p.id });
  });
  return runViewOf(started);
}

// ----------------------------------------------------------------------------- schedules (D241)

/** The connections a document's inputs read: each set's type's contributing connections. */
async function inputConnections(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument): Promise<string[]> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  const ids = new Set<string>();
  for (const input of doc.inputs) {
    const typeId = input.objectTypeId ?? (await deps.services.call(getObjectSet, { params: { objectSetId: input.objectSetId! } }, options).catch(() => undefined))?.baseTypeId;
    for (const c of manifest.objectTypes.find((t) => t.id === typeId)?.contributingObjects ?? []) ids.add(c.connectionId);
  }
  return [...ids].sort();
}

export async function setSchedule(deps: WorkspaceDeps, ctx: Context, id: string, input: { schedule: string; pauseAfterFailures: number }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  const p = await owned(deps, me, id);
  const doc = documentOf(p);
  if (p.archivedAt !== null) throw new AppError('conflict', 'an archived pipeline is not scheduled', { code: 'workspace.pipeline_archived' });
  if (doc.output === undefined) throw refuse('the pipeline has no output: choose an Import Silo source to write to', 'workspace.pipeline_no_output');
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  // The owner may write into the output Silo now (silo.import, its markings, open): the principal never exceeds them.
  await deps.services.call(checkFilesSilo, { params: { siloId: doc.output.siloId } }, options);
  const connections = await inputConnections(deps, ctx, doc);
  if (connections.length > 0) {
    const access = await deps.services.call(resolveAccess, { body: { connections } }, options);
    const unread = connections.filter((c) => access.connections.find((x) => x.id === c)?.access === undefined || access.connections.find((x) => x.id === c)?.access === 'none');
    if (access.decision !== 'allow' || unread.length > 0) {
      throw new AppError('forbidden', 'you cannot read every system the inputs read, so a schedule could not', { code: 'workspace.pipeline_schedule_unreadable' });
    }
  }
  const now = Date.now();
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const timezone = (await organisationRepo.findById(db, me.organisationId))?.calendarTimeZone ?? 'UTC';
    if (!validTimeZone(timezone)) throw new AppError('integrity', 'the organisation\'s time zone is not known', { code: 'workspace.time_zone_unknown' });
    const schedule = checkSchedule(input.schedule, timezone, MIN_INTERVAL_MINUTES, now);
    const next = new Date(nextOccurrence(schedule, now, timezone)!).toISOString();
    const key = { organisationId: me.organisationId, pipelineId: id };
    const existing = await pipelineScheduleRepo.findForUpdate(db, id);
    let s: PipelineSchedule;
    if (existing !== undefined) {
      s = (await pipelineScheduleRepo.update(db, key, {
        schedule: input.schedule, timezone, connectionIds: connections, pauseAfterFailures: input.pauseAfterFailures,
        ...(existing.status === 'active' ? { nextRunAt: next } : {}),
      }))!;
    } else {
      const principalId = uuidv7();
      await servicePrincipalRepo.insert(db, {
        id: principalId, organisationId: me.organisationId, kind: 'automation', name: `Pipeline ${id}`, scopeId: null,
        ownerMembershipId: me.membershipId, secretHash: null, expiresAt: null, createdBy: me.membershipId,
      });
      s = await pipelineScheduleRepo.insert(db, {
        ...key, servicePrincipalId: principalId, schedule: input.schedule, timezone, status: 'active', connectionIds: connections,
        pauseAfterFailures: input.pauseAfterFailures, nextRunAt: next, createdBy: me.membershipId,
      });
    }
    await recordEvent(db, me, ctx.correlationId, {
      event: 'pipeline_schedule_set', resource: { type: 'pipeline', id },
      detail: { schedule: input.schedule, time_zone: timezone, connections: connections.length, pause_after_failures: input.pauseAfterFailures, service_principal_id: s.servicePrincipalId },
    });
    return viewOf(p, s);
  });
}

export async function removeSchedule(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  const p = await owned(deps, me, id);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const s = await pipelineScheduleRepo.findForUpdate(db, id);
    if (s === undefined) return viewOf(p);
    await pipelineScheduleRepo.remove(db, { organisationId: me.organisationId, pipelineId: id });
    await servicePrincipalRepo.update(db, s.servicePrincipalId, { revokedAt: new Date().toISOString() });
    await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_schedule_removed', resource: { type: 'pipeline', id }, detail: { service_principal_id: s.servicePrincipalId } });
    return viewOf(p);
  });
}

export async function resumeSchedule(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  const p = await owned(deps, me, id);
  if (p.archivedAt !== null) throw new AppError('conflict', 'an archived pipeline does not run', { code: 'workspace.pipeline_archived' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const s = await pipelineScheduleRepo.findForUpdate(db, id);
    if (s === undefined) throw new AppError('not_found', 'the pipeline is not scheduled', { code: 'workspace.pipeline_not_scheduled' });
    if (s.status === 'active') return viewOf(p, s);
    const next = nextOccurrence(parseSchedule(s.schedule), Date.now(), s.timezone);
    const resumed = (await pipelineScheduleRepo.update(db, { organisationId: me.organisationId, pipelineId: id }, {
      status: 'active', pausedReason: null, failuresInARow: 0, nextRunAt: next === undefined ? null : new Date(next).toISOString(),
    }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_schedule_resumed', resource: { type: 'pipeline', id }, detail: {} });
    return viewOf(p, resumed);
  });
}

/**
 * A due schedule's turn (the sweep): moved to its next time; the times it missed counted, never
 * backfilled; run as its principal; its owner told of a failure, and paused after the failures it
 * allows in a row. A schedule whose pipeline was archived pauses instead of running.
 */
export async function runDue(deps: WorkspaceDeps, organisationId: string, pipelineId: string, dueAt: string, now: number): Promise<void> {
  const control = deps.databases.pool('control');
  const correlationId = uuidv7();
  // Shed under load as a Cron is (12.4): this time is missed, and counted when it next runs.
  if (processLoad().sheds('cron')) return;
  // While the organisation moves cell (spec 6.4) a scheduled run writes nothing: its lease lapses,
  // and the destination counts the times it missed when it next runs there.
  if (await inTransaction(control, { organisationId }, (db) => tenantMigrationRepo.writesPaused(db, organisationId), { readOnly: true })) {
    deps.logger.info('a scheduled pipeline waits while its organisation moves cell', { event: 'workspace.pipeline_schedule_paused_by_migration', organisationId, resourceId: pipelineId });
    return;
  }
  const taken = await inTransaction(control, { organisationId }, async (db) => {
    const s = await pipelineScheduleRepo.findForUpdate(db, pipelineId);
    if (s === undefined || s.status !== 'active') return undefined;
    const key = { organisationId, pipelineId };
    const who = { organisationId, servicePrincipalId: s.servicePrincipalId };
    const p = await pipelineRepo.findById(db, pipelineId);
    if (p === undefined || p.archivedAt !== null) {
      await pipelineScheduleRepo.update(db, key, { status: 'paused', pausedReason: 'archived', nextRunAt: null, leaseExpiresAt: null });
      await recordEvent(db, who, correlationId, { event: 'pipeline_schedule_paused', resource: { type: 'pipeline', id: pipelineId }, detail: { reason: 'archived' } });
      return undefined;
    }
    const schedule = parseSchedule(s.schedule);
    const next = nextOccurrence(schedule, now, s.timezone);
    await pipelineScheduleRepo.update(db, key, { nextRunAt: next === undefined ? null : new Date(next).toISOString(), leaseExpiresAt: null });
    const missed = missedBetween(schedule, Date.parse(dueAt), now, s.timezone);
    if (missed > 0) await recordEvent(db, who, correlationId, { event: 'pipeline_run_skipped', resource: { type: 'pipeline', id: pipelineId }, detail: { reason: 'missed', missed } });
    return { s, p, who };
  });
  if (taken === undefined) return;
  const ctx = { request: { organisationId, servicePrincipalId: taken.s.servicePrincipalId }, correlationId, caller: 'workspace' as const };
  let outcome: Awaited<ReturnType<typeof execute>> | undefined;
  try {
    outcome = await execute(deps, ctx, taken.p, taken.who, `sched.${pipelineId}.${Date.parse(dueAt)}`, false);
  } catch (error) {
    // Not even started (no output, refused before a run was recorded): counted as a failure all the same.
    deps.logger.warn('a scheduled pipeline run could not start', { event: 'workspace.pipeline_schedule_start_failed', organisationId, resourceId: pipelineId,
      ...(isAppError(error) ? { errorCode: error.code } : {}) });
  }
  const failed = outcome === undefined || outcome.status === 'failed';
  await inTransaction(control, { organisationId }, async (db) => {
    const s = await pipelineScheduleRepo.findForUpdate(db, pipelineId);
    if (s === undefined) return;
    const failures = failed ? s.failuresInARow + 1 : 0;
    const pause = failed && failures >= s.pauseAfterFailures && s.status === 'active';
    await pipelineScheduleRepo.update(db, { organisationId, pipelineId }, {
      failuresInARow: failures, lastRunAt: new Date(now).toISOString(), ...(pause ? { status: 'paused', pausedReason: 'failures', nextRunAt: null } : {}),
    });
    if (pause) {
      await recordEvent(db, taken.who, correlationId, { event: 'pipeline_schedule_paused', resource: { type: 'pipeline', id: pipelineId }, detail: { reason: 'failures', failures } });
    }
  });
  if (failed && outcome !== undefined) {
    await deps.services.call(raiseNotification, {
      body: { recipientMembershipId: taken.p.ownerMembershipId, kind: 'pipeline_run_failed', source: { pipelineRunId: outcome.id } },
    }, { request: ctx.request, correlationId }).catch((error: unknown) => deps.logger.failure('the owner of a failed scheduled pipeline run could not be told', error, {
      event: 'workspace.pipeline_notify_failed', organisationId, resourceId: pipelineId,
    }));
  }
}

export async function runs(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  await owned(deps, me, id);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => ({ runs: (await pipelineRunRepo.listForPipeline(db, id)).map(runViewOf) }), { readOnly: true });
}

/** One run by its id, for the pipeline's owner; any other caller is told there is no such run. */
export async function readRun(deps: WorkspaceDeps, ctx: Context, runId: string) {
  const me = member(ctx);
  const found = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const r = await pipelineRunRepo.findById(db, runId);
    const p = r === undefined ? undefined : await pipelineRepo.findById(db, r.pipelineId);
    return r !== undefined && p !== undefined && p.ownerMembershipId === me.membershipId ? r : undefined;
  }, { readOnly: true });
  if (found === undefined) throw new AppError('not_found', 'no such pipeline run', { code: 'workspace.pipeline_run_not_found' });
  return runViewOf(found);
}

export async function archive(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const p = await pipelineRepo.findForUpdate(db, id);
    if (!p || p.ownerMembershipId !== me.membershipId) throw notFound();
    const done = p.archivedAt !== null ? p : (await pipelineRepo.update(db, id, { archivedAt: new Date().toISOString(), lockVersion: p.lockVersion + 1 }))!;
    if (p.archivedAt === null) await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_archived', resource: { type: 'pipeline', id }, detail: {} });
    // Its schedule stops with it (D241).
    let s = await pipelineScheduleRepo.findForUpdate(db, id);
    if (s !== undefined && s.status === 'active') {
      s = await pipelineScheduleRepo.update(db, { organisationId: me.organisationId, pipelineId: id }, { status: 'paused', pausedReason: 'archived', nextRunAt: null });
      await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_schedule_paused', resource: { type: 'pipeline', id }, detail: { reason: 'archived' } });
    }
    // What its AI steps read goes with it (D384).
    await pipelineTextReadRepo.removeForPipeline(db, id);
    return viewOf(done, s);
  });
}
