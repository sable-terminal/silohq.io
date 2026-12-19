// C.H.A.O.S stage 10 (D442; CH-80 to 87): a pipeline evolves with what Silo proves, safely.
//
// A link that now holds (validated against its source records, or confirmed by a person) may improve a pipeline that
// joins its two kinds of record on fields nothing proved, or correct one that joins them on fields the map rejected or
// found out of date. Silo writes the change from the link itself (no model writes it): that join compares the link's
// key instead, and the result keeps its columns (pipelineJoins.service.ts). Then two checks, kept with the update:
//   1. the link is true: it holds now, for the systems as the pipeline reads them (the map's standing, stage 1 and 9);
//   2. the pipeline is still correct with it: both versions run over one reading of the inputs, their results compared
//      in rows and numeric totals; the rows into and out of the changed join (more out than in counts records twice:
//      blocked); the columns; what it would read that it did not; whether every input was read whole.
// Released by Silo only when the owner has set limits (their standing decision, which they may change or remove), the
// pipeline is read-only (nothing it gives is staged as Actions, no block that may propose or write), it delivers no use
// case requirement (whose tests are not re-run here), the change is exact, no other link that holds joins the same two
// types, it reads nothing more, and its result is within the limits. Anything else waits for the owner; a check that
// fails blocks it. Each update is a new immutable version naming the link and the evidence it stood on, and the owner
// is told (updated, with the version to go back to; waiting; or blocked).
//
// Who checks: never Silo as itself, which would see links and fields the owner may not (stage 9). A scheduled pipeline is
// checked in the background as its schedule's principal, bounded by the owner at every use; any other when its owner opens
// its updates, as them. A link that stops holding tells the owner of a pipeline whose version in use joined on it, and
// supersedes the updates that would follow it (CH-75). Restoring a version whose join stood on a link that no longer
// holds is refused (rollback only where what it depends on is still valid).

import type { PatternView } from '../../contracts/ontology/relationshipMap.contract.ts';
import { listAffectedRequirements } from '../../contracts/fde-orchestrator/useCase.contract.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import {
  pipelineDocument, type PipelineDocument, type PipelineUpdateChecks, type PipelineUpdateLimits, type PipelineUpdateView,
} from '../../contracts/workspace/pipeline.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Pipeline } from '../../models/workspace/pipeline.model.ts';
import type { PipelineUpdate } from '../../models/workspace/pipelineUpdate.model.ts';
import { pipelineJoinLinkRepo, pipelineRepo, pipelineScheduleRepo, pipelineUpdateRepo, pipelineVersionRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';
import { runStepsWith, StepError, type Table } from './pipelineEngine.service.ts';
import { linkSeen, linksFor, modelOf, opts, recordJoinLinks, standingOf, usable } from './pipelineJoinLinks.service.ts';
import {
  followLink, inexpressible, inputColumns, joinsOf, orientations, standsOn, type JoinSides, type Model, type Orientation,
} from './pipelineJoins.service.ts';
import { checkDocument, compile, ensureVersion, get as pipelineView, readInputs, stepTools } from './pipelines.service.ts';

export const PIPELINE_UPDATES = 'pipeline_updates';
/** The most pipelines one link's background check looks at, the most recently changed first. */
export const MAX_PIPELINES = 500;

/** Who the checks run as: a pipeline's schedule's principal (bounded by its owner), or its owner. */
type Checker =
  | { as: 'schedule'; ctx: Context; who: { organisationId: string; servicePrincipalId: string } }
  | { as: 'owner'; ctx: Context; who: Member };

const notFound = () => new AppError('not_found', 'no such update', { code: 'workspace.pipeline_update_not_found' });
const noPipeline = () => new AppError('not_found', 'no such pipeline', { code: 'workspace.pipeline_not_found' });

// ------------------------------------------------------------------------------------------------- finding updates

interface Candidate { join: JoinSides; link: PatternView; reason: 'improve' | 'correct'; ambiguous: boolean }

/**
 * The joins a link could improve or correct (pure over what the checker sees): a join between the link's two kinds of
 * record that stands on no link that holds. Correct where it stands on one the map rejected or found out of date. A link
 * a pipeline join cannot follow as written is left (said in the log). Two links that hold between the same two types:
 * each proposed, marked for a person to choose.
 */
export function candidatesOf(doc: PipelineDocument, model: Model, links: readonly PatternView[], only?: string): Candidate[] {
  const out: Candidate[] = [];
  for (const j of joinsOf(doc, model)) {
    const stands = links.filter((l) => standsOn(j, l, model));
    if (stands.some(usable)) continue;
    const holding = links.filter((l) => usable(l) && orientations(j, l, model).length > 0 && inexpressible(l) === undefined);
    for (const link of holding.filter((l) => only === undefined || l.id === only)) {
      out.push({ join: j, link, reason: stands.some((l) => l.state === 'rejected' || l.stale) ? 'correct' : 'improve', ambiguous: holding.length > 1 });
    }
  }
  return out;
}

/** Updates proposed for a pipeline, as the checker sees it: one per join and link, never twice for the same version. */
async function propose(deps: WorkspaceDeps, checker: Checker, p: Pipeline, only?: string): Promise<PipelineUpdate[]> {
  const doc = pipelineDocument.parse(p.document);
  if (!doc.steps.some((s) => s.op === 'join')) return [];
  const { model } = await modelOf(deps, checker.ctx, doc);
  const links = await linksFor(deps, checker.ctx, doc, model);
  const made: PipelineUpdate[] = [];
  for (const c of candidatesOf(doc, model, links, only)) {
    const o = orientations(c.join, c.link, model)[0]!;
    const followed = followLink(doc, c.join.step, c.link, o, model);
    if ('cannot' in followed) {
      deps.logger.info('a proven link could not be followed by a pipeline\'s join', {
        event: 'workspace.pipeline_update_inexpressible', resourceType: 'pipeline', resourceId: p.id,
      });
      continue;
    }
    const u = await inTransaction(deps.databases.pool('control'), checker.ctx.request, async (db) => {
      if (await pipelineUpdateRepo.existsFor(db, p.id, p.version, c.join.step, c.link.id)) return undefined;
      await ensureVersion(db, p);
      const row = await pipelineUpdateRepo.insert(db, {
        id: uuidv7(), organisationId: p.organisationId, pipelineId: p.id, fromVersion: p.version, step: c.join.step, patternId: c.link.id,
        reason: c.reason, document: followed.document as never, status: 'checking',
      });
      await recordEvent(db, checker.who, checker.ctx.correlationId, {
        event: 'pipeline_update_proposed', resource: { type: 'pipeline', id: p.id },
        detail: { update_id: row.id, pattern_id: c.link.id, step: c.join.step, reason: c.reason, version: p.version, ambiguous: c.ambiguous },
      });
      return row;
    });
    if (u !== undefined) made.push(u);
  }
  return made;
}

// ------------------------------------------------------------------------------------------------------- the checks

/** Change in percent from a to b; any change from nothing is beyond every limit. */
const percent = (a: number, b: number) => (a === b ? 0 : a === 0 ? Number.POSITIVE_INFINITY : (Math.abs(b - a) / Math.abs(a)) * 100);

/** An input's table as the old document reads it: its own properties' columns, in its order, from the one reading. */
function asRead(doc: PipelineDocument, inputId: string, t: Table, model: Model): Table {
  const cols = inputColumns(doc, inputId, model)?.names ?? t.columns;
  const at = cols.map((c) => t.columns.indexOf(c));
  return { columns: cols, rows: t.rows.map((r) => at.map((i) => (i < 0 ? null : r[i] ?? null))) };
}

const numericColumns = (t: Table) => t.columns.filter((_, i) => t.rows.some((r) => r[i] !== null)
  && t.rows.every((r) => r[i] === null || (typeof r[i] === 'number' && Number.isFinite(r[i]))));
const totalOf = (t: Table, column: string) => {
  const i = t.columns.indexOf(column);
  return t.rows.reduce((n, r) => n + (typeof r[i] === 'number' ? (r[i] as number) : 0), 0);
};

/** Check 2: both versions run over one reading of the inputs, as the checker. Counts and totals only. */
async function runChecks(deps: WorkspaceDeps, ctx: Context, old: PipelineDocument, next: PipelineDocument, step: number, o: Orientation)
  : Promise<PipelineUpdateChecks['pipeline']> {
  const none = { rows: { before: 0, after: 0 }, join: { into: 0, out: 0 }, multiplied: false, sameColumns: false, readsMore: [], complete: false, totals: [] };
  try {
    await checkDocument(deps, ctx, next);
  } catch (error) {
    if (isAppError(error) && error.category === 'validation') return { ...none, ran: false, failure: error.message };
    throw error;
  }
  const { model } = await modelOf(deps, ctx, next);
  // One reading, from the systems now: both versions are compared on the same records, never on an earlier cached result.
  const read = await readInputs(deps, ctx, next, true);
  const oldTables = new Map(old.inputs.map((i) => [i.id, asRead(old, i.id, read.tables.get(i.id)!, model)]));
  const first = next.inputs[0]!.id;
  const readsMore = next.inputs.flatMap((i) => {
    const before = new Set(old.inputs.find((x) => x.id === i.id)?.propertyIds ?? []);
    const type = model.type(model.typeOf(i.id) ?? '');
    return i.propertyIds.filter((p) => !before.has(p)).map((p) => type?.properties.find((x) => x.identityId === p)?.apiName ?? p);
  });
  const complete = read.inputs.every((i) => !i.truncated && i.withheld === 0 && i.refused === null);
  try {
    const tools = await stepTools(deps, ctx, next);
    const oldTools = await stepTools(deps, ctx, old);
    const before = await runStepsWith(oldTables, first, old.steps, compile, oldTools);
    const after = await runStepsWith(read.tables, first, next.steps, compile, tools);
    const into = (await runStepsWith(read.tables, first, next.steps.slice(0, step), compile, tools)).rows.length;
    const out = (await runStepsWith(read.tables, first, next.steps.slice(0, step + 1), compile, tools)).rows.length;
    const oldOut = (await runStepsWith(oldTables, first, old.steps.slice(0, step + 1), compile, oldTools)).rows.length;
    const numeric = numericColumns(before).filter((c) => numericColumns(after).includes(c));
    return {
      ran: true, failure: null,
      rows: { before: before.rows.length, after: after.rows.length },
      // Joined from the records holding the key to the key, each record has at most one match: more rows out than in
      // counts records twice (the key is not held once in what is read). Joined the other way, one record to its many
      // is what the join is for, and counts twice only where the old join did not fan out.
      join: { into, out }, multiplied: out > into && (o === 'holder_left' || oldOut <= into),
      sameColumns: before.columns.length === after.columns.length && before.columns.every((c, i) => after.columns[i] === c),
      readsMore, complete,
      totals: numeric.map((column) => ({ column, before: totalOf(before, column), after: totalOf(after, column) })),
    };
  } catch (error) {
    if (error instanceof StepError) return { ...none, readsMore, complete, ran: false, failure: `step ${error.step + 1}: ${error.message}` };
    throw error;
  }
}

/** Why an update that passed its checks still waits for the owner, in their words; empty where Silo may release it. */
function waitsBecause(c: Omit<PipelineUpdateChecks, 'automatic' | 'checkedAs' | 'checkedAt'>): string[] {
  const why: string[] = [];
  if (c.limits === null) why.push('you have set no limits for updates Silo may make on its own');
  if (!c.readOnly) why.push('what it gives can be staged as Actions, or it runs a block that may propose or write');
  if (c.requirements < 0) why.push('Silo could not tell whether it delivers a use case requirement');
  if (c.requirements > 0) why.push(`it delivers ${c.requirements === 1 ? 'a use case requirement' : `${c.requirements} use case requirements`}, whose tests Silo does not run again here`);
  if (c.pipeline.readsMore.length > 0) why.push(`it would read ${c.pipeline.readsMore.join(', ')}, which it does not read now`);
  if (!c.pipeline.sameColumns) why.push('its result\'s columns would change');
  if (!c.pipeline.complete) why.push('an input was not read whole, so the results could not be compared in full');
  if (!c.exact) why.push('a left join keeps records with no match, whose old key Silo cannot give back');
  if (c.ambiguous) why.push('more than one link that holds joins these two kinds of record: you choose');
  if (c.limits !== null && !c.withinLimits) {
    const rows = percent(c.pipeline.rows.before, c.pipeline.rows.after);
    if (rows > c.limits.rowsPercent) why.push(`its rows would move ${Number.isFinite(rows) ? `${rows.toFixed(1)}%` : 'from none'}, beyond your ${c.limits.rowsPercent}%`);
    for (const t of c.pipeline.totals) {
      const moved = percent(t.before, t.after);
      if (moved > c.limits.totalsPercent) why.push(`the total of ${t.column} would move ${Number.isFinite(moved) ? `${moved.toFixed(1)}%` : 'from nothing'}, beyond your ${c.limits.totalsPercent}%`);
    }
  }
  return why;
}

/** The owner's limits: only those its current owner set count (ENG-648: their standing decision, no one else's). */
const limitsOf = (p: Pipeline): PipelineUpdateLimits | null =>
  p.updateRowsPercent === null || p.updateTotalsPercent === null || p.updateLimitsSetBy !== p.ownerMembershipId ? null
    : { rowsPercent: Number(p.updateRowsPercent), totalsPercent: Number(p.updateTotalsPercent) };

/** The two checks of an update, as the checker; and what they decide: blocked, released, or waiting (with why). */
async function checksOf(deps: WorkspaceDeps, checker: Checker, p: Pipeline, u: PipelineUpdate)
  : Promise<{ checks: PipelineUpdateChecks; outcome: 'blocked' | 'release' | 'wait' | 'unseen'; why: string | null }> {
  const old = pipelineDocument.parse(p.document);
  const next = pipelineDocument.parse(u.document);
  const now = new Date().toISOString();
  const link = await linkSeen(deps, checker.ctx, u.patternId);
  const { manifest } = await modelOf(deps, checker.ctx, next);
  const standing = link === undefined ? { holds: false, validationId: null, statement: null } : await standingOf(deps, checker.ctx, link, manifest);
  const limits = limitsOf(p);
  const base = {
    link: { holds: standing.holds, state: link?.state ?? 'unknown', validationId: standing.validationId, statement: standing.statement },
    limits, readOnly: !next.inputs.some((i) => i.idColumn !== undefined) && !next.steps.some((s) => s.op === 'block'),
    exact: true, ambiguous: false, checkedAs: checker.as, checkedAt: now,
  } as const;
  if (link === undefined) {
    const pipeline = { ran: false, failure: null, rows: { before: 0, after: 0 }, join: { into: 0, out: 0 }, multiplied: false, sameColumns: false, readsMore: [], complete: false, totals: [] };
    return { checks: { ...base, pipeline, withinLimits: false, requirements: 0, automatic: false }, outcome: 'unseen', why: 'Silo could not check it as this pipeline reads its systems' };
  }
  const { model } = await modelOf(deps, checker.ctx, old);
  const join = joinsOf(old, model).find((j) => j.step === u.step);
  const links = join === undefined ? [] : await linksFor(deps, checker.ctx, old, model);
  const ambiguous = join !== undefined && links.filter((l) => usable(l) && orientations(join, l, model).length > 0 && inexpressible(l) === undefined).length > 1;
  const o = join === undefined ? 'holder_left' : orientations(join, link, model)[0] ?? 'holder_left';
  const followed = join === undefined ? undefined : followLink(old, u.step, link, o, model);
  const exact = followed !== undefined && !('cannot' in followed) ? followed.exact : false;
  const pipeline = standing.holds ? await runChecks(deps, checker.ctx, old, next, u.step, o)
    : { ran: false, failure: null, rows: { before: 0, after: 0 }, join: { into: 0, out: 0 }, multiplied: false, sameColumns: false, readsMore: [], complete: false, totals: [] };
  // A pipeline that delivers a use case's requirements waits for its owner; where Silo cannot tell, so does it.
  const affected = await deps.services.call(listAffectedRequirements, { query: { artefactKind: 'pipeline', artefactId: p.id } }, opts(checker.ctx))
    .catch(() => undefined);
  const requirements = affected === undefined ? -1 : affected.requirements.length;
  const withinLimits = limits !== null && pipeline.ran && percent(pipeline.rows.before, pipeline.rows.after) <= limits.rowsPercent
    && pipeline.totals.every((t) => percent(t.before, t.after) <= limits.totalsPercent);
  const partial = { ...base, exact, ambiguous, pipeline, withinLimits, requirements };
  if (!standing.holds) {
    return { checks: { ...partial, automatic: false }, outcome: 'blocked', why: `the link no longer holds${standing.statement === null ? '' : `: ${standing.statement}`}` };
  }
  if (!pipeline.ran) return { checks: { ...partial, automatic: false }, outcome: 'blocked', why: `the changed pipeline does not run: ${pipeline.failure ?? 'it failed'}` };
  if (pipeline.multiplied) {
    return { checks: { ...partial, automatic: false }, outcome: 'blocked',
      why: `the join would count records more than once: ${pipeline.join.into} rows into it became ${pipeline.join.out}` };
  }
  const why = waitsBecause(partial);
  return { checks: { ...partial, automatic: why.length === 0 }, outcome: why.length === 0 ? 'release' : 'wait', why: why.length === 0 ? null : why.join('; ') };
}

// ------------------------------------------------------------------------------------------------ deciding, releasing

/** The owner told of an update: made, waiting or blocked. Best effort: a notice that cannot be raised never undoes it. */
async function tell(deps: WorkspaceDeps, ctx: Context, recipientMembershipId: string, kind: 'pipeline_updated' | 'pipeline_update_waiting' | 'pipeline_update_blocked', updateId: string) {
  try {
    await deps.services.call(raiseNotification, { body: { recipientMembershipId, kind, source: { pipelineUpdateId: updateId } } }, opts(ctx));
  } catch (error) {
    deps.logger.failure('the owner of a pipeline could not be told of its update', error, { event: 'workspace.pipeline_update_untold', resourceType: 'pipeline_update', resourceId: updateId });
  }
}

/**
 * The update released as a new immutable version: by Silo within the owner's limits (saved in their name, on the limits
 * they set), or approved by them. Other open updates from earlier versions are superseded; the version's joins' links
 * recorded.
 */
async function release(deps: WorkspaceDeps, checker: Checker, updateId: string, checks: PipelineUpdateChecks, approvedBy?: string): Promise<PipelineUpdate | undefined> {
  const out = await inTransaction(deps.databases.pool('control'), checker.ctx.request, async (db) => {
    const u = await pipelineUpdateRepo.lock(db, updateId);
    if (u === undefined || (u.status !== 'checking' && u.status !== 'waiting')) return undefined;
    const p = await pipelineRepo.findForUpdate(db, u.pipelineId);
    if (p === undefined || p.archivedAt !== null || p.version !== u.fromVersion) {
      return { superseded: await pipelineUpdateRepo.update(db, u.id, { status: 'superseded', why: 'the pipeline was changed since' }) };
    }
    await ensureVersion(db, p);
    const saved = (await pipelineRepo.update(db, p.id, { document: u.document as never, lockVersion: p.lockVersion + 1, version: p.version + 1 }))!;
    await pipelineVersionRepo.insert(db, {
      organisationId: p.organisationId, pipelineId: p.id, version: saved.version, name: saved.name, document: saved.document,
      savedBy: approvedBy ?? p.ownerMembershipId, savedAt: saved.updatedAt, updateId: u.id,
    });
    const now = new Date().toISOString();
    const done = (await pipelineUpdateRepo.update(db, u.id, approvedBy === undefined
      ? { status: 'released', toVersion: saved.version, checks: checks as never, why: null, decidedAt: now }
      : { status: 'approved', toVersion: saved.version, checks: checks as never, why: null, decidedAt: now, decidedBy: approvedBy }))!;
    await pipelineUpdateRepo.supersede(db, { pipelineId: p.id, beforeVersion: saved.version }, 'the pipeline was changed since');
    await recordEvent(db, checker.who, checker.ctx.correlationId, {
      event: approvedBy === undefined ? 'pipeline_update_released' : 'pipeline_update_approved', resource: { type: 'pipeline', id: p.id },
      detail: { update_id: u.id, version: saved.version, from_version: u.fromVersion, pattern_id: u.patternId, validation_id: checks.link.validationId, reason: u.reason },
    });
    return { done, owner: p.ownerMembershipId, version: saved.version, document: pipelineDocument.parse(saved.document) };
  });
  if (out === undefined || 'superseded' in out) return out?.superseded;
  await recordJoinLinks(deps, checker.ctx, out.done.pipelineId, out.version, out.document);
  if (approvedBy === undefined) await tell(deps, checker.ctx, out.owner, 'pipeline_updated', out.done.id);
  return out.done;
}

/** An update checked as the checker and settled: released within limits, waiting for the owner, or blocked. */
async function settle(deps: WorkspaceDeps, checker: Checker, updateId: string): Promise<PipelineUpdate | undefined> {
  const loaded = await inTransaction(deps.databases.pool('control'), checker.ctx.request, async (db) => {
    const u = await pipelineUpdateRepo.findById(db, updateId);
    const p = u === undefined ? undefined : await pipelineRepo.findById(db, u.pipelineId);
    return u === undefined || p === undefined ? undefined : { u, p };
  }, { readOnly: true });
  if (loaded === undefined || (loaded.u.status !== 'checking' && loaded.u.status !== 'waiting')) return loaded?.u;
  if (loaded.p.version !== loaded.u.fromVersion || loaded.p.archivedAt !== null) {
    return inTransaction(deps.databases.pool('control'), checker.ctx.request, (db) => pipelineUpdateRepo.update(db, updateId, { status: 'superseded', why: 'the pipeline was changed since' }));
  }
  const { checks, outcome, why } = await checksOf(deps, checker, loaded.p, loaded.u);
  if (outcome === 'release') return release(deps, checker, updateId, checks);
  const status = outcome === 'blocked' ? 'blocked' as const : outcome === 'unseen' ? 'superseded' as const : 'waiting' as const;
  const changed = await inTransaction(deps.databases.pool('control'), checker.ctx.request, async (db) => {
    const u = await pipelineUpdateRepo.lock(db, updateId);
    if (u === undefined || (u.status !== 'checking' && u.status !== 'waiting')) return undefined;
    const row = (await pipelineUpdateRepo.update(db, updateId, { status, checks: checks as never, why }))!;
    await recordEvent(db, checker.who, checker.ctx.correlationId, {
      event: status === 'blocked' ? 'pipeline_update_blocked' : 'pipeline_update_checked', resource: { type: 'pipeline', id: u.pipelineId },
      detail: { update_id: u.id, status, pattern_id: u.patternId, automatic: checks.automatic },
    });
    return { row, was: u.status };
  });
  if (changed === undefined) return undefined;
  // Told once it is checked: waiting (the first time) or blocked; never of a link the pipeline may not read.
  if (status === 'blocked') await tell(deps, checker.ctx, loaded.p.ownerMembershipId, 'pipeline_update_blocked', updateId);
  else if (status === 'waiting' && changed.was === 'checking' && checker.as === 'schedule') await tell(deps, checker.ctx, loaded.p.ownerMembershipId, 'pipeline_update_waiting', updateId);
  return changed.row;
}

// ------------------------------------------------------------------------------------------ the background (as schedules)

/** Links that now hold: a background check of the pipelines they could improve or correct, one job a link. */
type Held = { patternId: string; holder: { connectionId: string; object: string }; target: { connectionId: string; object: string } };

export async function relationshipsChanged(deps: WorkspaceDeps, ctx: Context, body: { holds: readonly Held[]; broke: readonly string[] }) {
  const organisationId = ctx.request.organisationId!;
  const service = { request: { organisationId }, correlationId: ctx.correlationId, caller: 'workspace' as const };
  let queued = false;
  if (body.holds.length > 0) {
    await inTransaction(deps.databases.pool('control'), service.request, async (db) => {
      for (const h of new Map(body.holds.map((x) => [x.patternId, x])).values()) {
        await enqueueJob(db, service.request, { kind: PIPELINE_UPDATES, service: 'workspace', subject: {
          patternId: h.patternId, holderConnectionId: h.holder.connectionId, holderObject: h.holder.object,
          targetConnectionId: h.target.connectionId, targetObject: h.target.object,
        } });
      }
    });
    queued = true;
    deps.wake?.();
  }
  let told = 0;
  let superseded = 0;
  if (body.broke.length > 0) {
    const { inUse, dropped } = await inTransaction(deps.databases.pool('control'), service.request, async (db) => ({
      inUse: await pipelineJoinLinkRepo.inUseOn(db, body.broke),
      dropped: await pipelineUpdateRepo.supersede(db, { patternIds: body.broke }, 'the link it would follow stopped holding'),
    }));
    superseded = dropped.length;
    for (const l of inUse) {
      try {
        const { created } = await deps.services.call(raiseNotification, {
          body: { recipientMembershipId: l.ownerMembershipId, kind: 'pipeline_join_devalidated', source: { pipelineJoinLinkId: l.id } },
        }, opts(service));
        if (created) told += 1;
      } catch (error) {
        deps.logger.failure('the owner of a pipeline whose join no longer holds could not be told', error, {
          event: 'workspace.pipeline_join_devalidated_untold', resourceType: 'pipeline', resourceId: l.pipelineId,
        });
      }
    }
  }
  return { queued, told, superseded };
}

/**
 * The background check of a link that now holds: Silo, as itself, finds the scheduled pipelines reading both kinds of
 * record it joins (from the link's ends as the map gave them, and the pipelines' documents: nothing is shown from this,
 * and the map is not read); each is then looked at, and checked, as its schedule's principal, who sees only what it may.
 * Pipelines without a schedule are looked at when their owner opens their updates.
 */
export function pipelineUpdatesJob(deps: WorkspaceDeps): JobHandler {
  return {
    kind: PIPELINE_UPDATES,
    notify: false,
    async run(run) {
      const subject = run.job.subject as Record<string, string>;
      const patternId = String(subject['patternId']);
      // The link's ends as the map gave them (objects, no values): Silo does not read the map as itself.
      const link = {
        holder: { connectionId: String(subject['holderConnectionId']), object: String(subject['holderObject']) },
        target: { connectionId: String(subject['targetConnectionId']), object: String(subject['targetObject']) },
      };
      const organisationId = run.job.organisationId;
      const { pipelines, schedules } = await inTransaction(deps.databases.pool('control'), { organisationId }, async (db) => {
        const ps = await pipelineRepo.listJoining(db, MAX_PIPELINES);
        return { pipelines: ps, schedules: new Map((await pipelineScheduleRepo.listForPipelines(db, ps.map((p) => p.id))).map((s) => [s.pipelineId, s])) };
      }, { readOnly: true });
      let considered = 0;
      let proposed = 0;
      let released = 0;
      for (const p of pipelines) {
        const s = schedules.get(p.id);
        if (s === undefined) continue;
        const doc = pipelineDocument.parse(p.document);
        const checker: Checker = {
          as: 'schedule', who: { organisationId, servicePrincipalId: s.servicePrincipalId },
          ctx: { request: { organisationId, servicePrincipalId: s.servicePrincipalId }, correlationId: run.ctx.correlationId, caller: 'workspace' },
        };
        try {
          // Looked at only where a join reads both kinds of record the link joins, as the principal sees the ontology.
          const { model } = await modelOf(deps, checker.ctx, doc);
          const holds = (input: string, end: { connectionId: string; object: string }) => model.type(model.typeOf(input) ?? '')?.contributingObjects
            .some((c) => c.connectionId === end.connectionId && c.sourceObject === end.object) === true;
          if (!joinsOf(doc, model).some((j) => (holds(j.left.input, link.holder) && holds(j.right.input, link.target))
            || (holds(j.left.input, link.target) && holds(j.right.input, link.holder)))) continue;
          considered += 1;
          for (const u of await propose(deps, checker, p, patternId)) {
            proposed += 1;
            if ((await settle(deps, checker, u.id))?.status === 'released') released += 1;
          }
        } catch (error) {
          deps.logger.failure('a pipeline could not be checked against a link that now holds', error, {
            event: 'workspace.pipeline_update_unchecked', resourceType: 'pipeline', resourceId: p.id,
          });
        }
      }
      return { considered, proposed, released };
    },
  };
}

// -------------------------------------------------------------------------------------------------------- the owner

async function ownedPipeline(deps: WorkspaceDeps, me: Member, id: string): Promise<Pipeline> {
  const p = await inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineRepo.findById(db, id), { readOnly: true });
  if (p === undefined || p.ownerMembershipId !== me.membershipId) throw noPipeline();
  return p;
}

const ownerChecker = (ctx: Context, me: Member): Checker => ({ as: 'owner', ctx, who: me });

/** An update as its owner reads it: the join's columns before and after, the link's ends. */
async function viewOf(deps: WorkspaceDeps, ctx: Context, u: PipelineUpdate, link: PatternView | undefined): Promise<PipelineUpdateView> {
  const from = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => pipelineVersionRepo.findByKey(db, { organisationId: u.organisationId, pipelineId: u.pipelineId, version: u.fromVersion }), { readOnly: true });
  const onOf = (doc: unknown) => {
    const parsed = pipelineDocument.safeParse(doc);
    const s = parsed.success ? parsed.data.steps[u.step] : undefined;
    return s?.op === 'join' ? s.on : [];
  };
  return {
    id: u.id, pipelineId: u.pipelineId, fromVersion: u.fromVersion, toVersion: u.toVersion, step: u.step,
    change: { from: onOf(from?.document), to: onOf(u.document) }, reason: u.reason,
    link: {
      patternId: u.patternId,
      holder: link === undefined ? null : { object: link.holder.object, field: link.holder.field },
      target: link === undefined ? null : { object: link.target.object, field: link.target.field },
    },
    status: u.status, why: u.why, checks: u.checks as PipelineUpdateChecks | null, decidedBy: u.decidedBy, decidedAt: u.decidedAt, createdAt: u.createdAt,
  };
}

/**
 * A pipeline's updates, newest first, as its owner: Silo first looks, as them, for links that now hold and could improve
 * or correct its joins (a pipeline without a schedule is looked at here). An update whose link they may not see is not
 * shown.
 */
export async function listUpdates(deps: WorkspaceDeps, ctx: Context, pipelineId: string) {
  const me = member(ctx);
  const p = await ownedPipeline(deps, me, pipelineId);
  if (p.archivedAt === null) {
    try {
      await propose(deps, ownerChecker(ctx, me), p);
    } catch (error) {
      deps.logger.failure('a pipeline\'s joins could not be looked at against the links that hold', error, {
        event: 'workspace.pipeline_update_unlooked', resourceType: 'pipeline', resourceId: p.id,
      });
    }
  }
  const rows = await inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineUpdateRepo.listFor(db, pipelineId), { readOnly: true });
  const updates: PipelineUpdateView[] = [];
  for (const u of rows) {
    const link = await linkSeen(deps, ctx, u.patternId);
    if (link === undefined) continue;
    updates.push(await viewOf(deps, ctx, u, link));
  }
  return { updates, limits: limitsOf(p) };
}

async function ownedUpdate(deps: WorkspaceDeps, me: Member, pipelineId: string, updateId: string): Promise<PipelineUpdate> {
  const u = await inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineUpdateRepo.findById(db, updateId), { readOnly: true });
  if (u === undefined || u.pipelineId !== pipelineId) throw notFound();
  return u;
}

/** The checks run now, as the owner; released where every condition holds, otherwise waiting or blocked. */
export async function checkUpdate(deps: WorkspaceDeps, ctx: Context, pipelineId: string, updateId: string) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  await ownedPipeline(deps, me, pipelineId);
  const u = await ownedUpdate(deps, me, pipelineId, updateId);
  const link = await linkSeen(deps, ctx, u.patternId);
  if (link === undefined) throw notFound();
  if (u.status !== 'checking' && u.status !== 'waiting') {
    throw new AppError('conflict', `this update is ${u.status}`, { code: 'workspace.pipeline_update_closed' });
  }
  const settled = (await settle(deps, ownerChecker(ctx, me), updateId)) ?? u;
  return { update: await viewOf(deps, ctx, settled, link) };
}

/** The owner approves (the checks run again as them first; refused unless they pass) or declines. */
export async function decideUpdate(deps: WorkspaceDeps, ctx: Context, pipelineId: string, updateId: string, decision: 'approve' | 'decline', reason?: string) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  const p = await ownedPipeline(deps, me, pipelineId);
  const u = await ownedUpdate(deps, me, pipelineId, updateId);
  const link = await linkSeen(deps, ctx, u.patternId);
  if (link === undefined) throw notFound();
  if (u.status !== 'checking' && u.status !== 'waiting') {
    throw new AppError('conflict', `this update is ${u.status}`, { code: 'workspace.pipeline_update_closed' });
  }
  if (decision === 'decline') {
    const done = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
      const row = (await pipelineUpdateRepo.update(db, u.id, { status: 'declined', decidedBy: me.membershipId, decidedAt: new Date().toISOString(), why: reason ?? 'declined by its owner' }))!;
      await recordEvent(db, me, ctx.correlationId, { event: 'pipeline_update_declined', resource: { type: 'pipeline', id: pipelineId }, detail: { update_id: u.id, pattern_id: u.patternId } });
      return row;
    });
    return { update: await viewOf(deps, ctx, done, link), pipeline: await pipelineView(deps, ctx, pipelineId) };
  }
  const checker = ownerChecker(ctx, me);
  if (p.version !== u.fromVersion) {
    await inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineUpdateRepo.update(db, u.id, { status: 'superseded', why: 'the pipeline was changed since' }));
    throw new AppError('conflict', 'the pipeline was changed since this update was made', { code: 'workspace.pipeline_update_superseded' });
  }
  const { checks, outcome, why } = await checksOf(deps, checker, p, u);
  if (outcome === 'blocked' || outcome === 'unseen') {
    await inTransaction(deps.databases.pool('control'), me.request, (db) => pipelineUpdateRepo.update(db, u.id, {
      status: outcome === 'blocked' ? 'blocked' : 'superseded', checks: checks as never, why,
    }));
    throw new AppError('conflict', `this update no longer passes its checks: ${why}`, { code: 'workspace.pipeline_update_blocked' });
  }
  const done = await release(deps, checker, u.id, checks, me.membershipId);
  if (done === undefined) throw new AppError('conflict', 'this update was decided meanwhile', { code: 'workspace.pipeline_update_closed' });
  return { update: await viewOf(deps, ctx, done, link), pipeline: await pipelineView(deps, ctx, pipelineId) };
}

/** The owner's limits set or removed: their standing decision for updates Silo may make on its own. */
export async function setLimits(deps: WorkspaceDeps, ctx: Context, pipelineId: string, limits: PipelineUpdateLimits | null) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  await ownedPipeline(deps, me, pipelineId);
  await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const p = await pipelineRepo.findForUpdate(db, pipelineId);
    if (p === undefined || p.ownerMembershipId !== me.membershipId) throw noPipeline();
    await pipelineRepo.update(db, pipelineId, limits === null
      ? { updateRowsPercent: null, updateTotalsPercent: null, updateLimitsSetBy: null, updateLimitsSetAt: null }
      : { updateRowsPercent: String(limits.rowsPercent), updateTotalsPercent: String(limits.totalsPercent), updateLimitsSetBy: me.membershipId, updateLimitsSetAt: new Date().toISOString() });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'pipeline_update_limits_set', resource: { type: 'pipeline', id: pipelineId },
      detail: limits === null ? { removed: true } : { rows_percent: limits.rowsPercent, totals_percent: limits.totalsPercent },
    });
  });
  return pipelineView(deps, ctx, pipelineId);
}

/** The pipeline a notice is about, where the caller owns it; otherwise no such notice. */
export async function locateNotice(deps: WorkspaceDeps, ctx: Context, query: { updateId?: string | undefined; joinLinkId?: string | undefined }) {
  const me = member(ctx);
  const pipelineId = await inTransaction(deps.databases.pool('control'), me.request, async (db) => (query.updateId !== undefined
    ? (await pipelineUpdateRepo.findById(db, query.updateId))?.pipelineId
    : (await pipelineJoinLinkRepo.findById(db, query.joinLinkId!))?.pipelineId), { readOnly: true });
  if (pipelineId === undefined) throw notFound();
  await ownedPipeline(deps, me, pipelineId).catch(() => { throw notFound(); });
  return { pipelineId };
}
