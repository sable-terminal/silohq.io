// What Silo learns from how each person works (their own model, stage 4; docs/siloPersonalModel.doc.md). Served by
// compile beside the rest of their model: compile holds the reader's access, so what was used is named in the reader's
// own words and only where they may see it.
//
// - Counted (workspace.usage_counts): a type, an object of it (counted to its type), a set, a metric or a page opened; a
//   property shown, sorted or filtered by; and a question's shape, from its plan: each type it reads and each set of
//   theirs it names (asked). A count per thing, how and day: never a value, a question's words or a filter's value.
// - Read as a score where a use counts half as much every 30 days (chosen), so what comes first follows a change of job.
//   Something is learned (put first) once its score reaches 3 (chosen: three uses lately, not one stray click).
// - On unless the person switches it off; while off nothing is counted and nothing is put first, and what was learned is
//   kept until they reset it, which deletes their counts. Counts older than 180 days are removed by maintenance.
// - It changes what comes first for them, never what anyone may see: every list stays whole.

import type { z } from 'zod';
import type { CLIENT_HOWS, LearnedUse, LearningView, recordedUse, USE_KINDS } from '../../contracts/compile/personalModel.contract.ts';
import type { QueryPlan } from '../../contracts/planner/plan.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { UsageCount } from '../../models/workspace/usageCount.model.ts';
import type { Queryable } from '../../repos/base.repo.ts';
import { objectSetRepo } from '../../repos/ontology/index.repo.ts';
import { usageCountRepo, workspacePreferenceRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { recordCompileEvent } from '../executor/events.service.ts';
import { isRefusal, readerAccess, type ReaderAccess } from '../planner/access.service.ts';
import { activeVersion, manifestOf } from '../planner/manifests.service.ts';
import type { CompileDeps } from './compile.service.ts';
import { layOwn, readOwnLayer } from './ownModel.service.ts';
import { metricsOf, vocabularyView } from './vocabulary.service.ts';

/** The figures learning works by (chosen; docs/siloPersonalModel.doc.md, stage 4). */
export const LEARNING = { keptDays: 180, recentDays: 30, halfLifeDays: 30, learnedAt: 3, shown: 200 } as const;
const DAY_MS = 86_400_000;
const dayOf = (at: Date): string => at.toISOString().slice(0, 10);
const daysBefore = (at: Date, days: number): string => dayOf(new Date(at.getTime() - days * DAY_MS));

type Use = { elementKind: (typeof USE_KINDS)[number]; elementId: string; objectTypeId: string | null; how: UsageCount['how'] };
type Who = { organisationId: string; membershipId: string };

function person(ctx: HandlerContext, what: string): Who {
  const { organisationId, membershipId } = ctx.request;
  if (organisationId === undefined || membershipId === undefined) {
    throw new AppError('forbidden', `${what} is done by a person, never a service principal`, { code: 'compile.person_required' });
  }
  return { organisationId, membershipId };
}

async function preferenceOf(db: Queryable, who: Who): Promise<{ on: boolean; resetAt: string | null }> {
  const row = await workspacePreferenceRepo.findByKey(db, who);
  return { on: row?.learningOn ?? true, resetAt: row?.learningResetAt ?? null };
}

async function setPreference(db: Queryable, who: Who, changes: { learningOn?: boolean; learningResetAt?: string }): Promise<void> {
  const existing = await workspacePreferenceRepo.findByKey(db, who);
  if (existing === undefined) await workspacePreferenceRepo.insert(db, { ...who, ...changes });
  else await workspacePreferenceRepo.update(db, who, changes);
}

/** Counts uses, each key once with how many times it came: none while the person's learning is off. */
export async function countUses(db: Queryable, who: Who, uses: readonly Use[], at = new Date()): Promise<{ counted: number; learning: boolean }> {
  const { on } = await preferenceOf(db, who);
  if (!on || uses.length === 0) return { counted: 0, learning: on };
  const day = dayOf(at);
  const byKey = new Map<string, UsageCount>();
  for (const u of uses) {
    const key = `${u.elementKind}|${u.elementId}|${u.how}`;
    const seen = byKey.get(key);
    if (seen !== undefined) seen.uses += 1;
    else byKey.set(key, { ...who, elementKind: u.elementKind, elementId: u.elementId, objectTypeId: u.objectTypeId, how: u.how, day, uses: 1 });
  }
  await usageCountRepo.count(db, [...byKey.values()]);
  return { counted: uses.length, learning: true };
}

/** What a reader may call a used thing: their own words where they may see it; null for a page or what they may not see. */
function namer(access: ReaderAccess | undefined, setNames: ReadonlyMap<string, string>): (u: Pick<LearnedUse, 'elementKind' | 'elementId' | 'objectTypeId'>) => string | null {
  if (access === undefined) return (u) => (u.elementKind === 'object_set' ? setNames.get(u.elementId) ?? null : null);
  const vocabulary = vocabularyView(access);
  const types = new Map(vocabulary.objectTypes.map((t) => [t.id, t]));
  const metrics = new Map(metricsOf(access).map((m) => [m.id, access.own?.names.metrics.get(m.id) ?? m.displayName]));
  return (u) => {
    switch (u.elementKind) {
      case 'object_type': return types.get(u.elementId)?.pluralName ?? null;
      case 'property': {
        const type = types.get(u.objectTypeId ?? '');
        const property = type?.properties.find((p) => p.identityId === u.elementId);
        return type === undefined || property === undefined ? null : `${property.displayName} (${type.pluralName})`;
      }
      case 'metric': return metrics.get(u.elementId) ?? null;
      case 'object_set': return setNames.get(u.elementId) ?? null;
      case 'page': return null;
    }
  };
}

/** What has been learned of a person, named for the reader (the person, or an administrator reading it). */
export async function learningOf(db: Queryable, who: Who, access: ReaderAccess | undefined, at = new Date()): Promise<LearningView> {
  const preference = await preferenceOf(db, who);
  const rows = await usageCountRepo.learned(db, who.membershipId, {
    today: dayOf(at), since: daysBefore(at, LEARNING.keptDays), recentFrom: daysBefore(at, LEARNING.recentDays - 1), halfLifeDays: LEARNING.halfLifeDays,
  });
  const byElement = new Map<string, Omit<LearnedUse, 'name' | 'learned'>>();
  for (const r of rows) {
    const key = `${r.elementKind}|${r.elementId}`;
    const entry = byElement.get(key) ?? {
      elementKind: r.elementKind, elementId: r.elementId, objectTypeId: r.objectTypeId,
      recent: { opened: 0, asked: 0, shown: 0, sorted: 0, filtered: 0 }, uses: 0, lastUsedOn: r.lastDay, score: 0,
    };
    entry.recent[r.how] += r.recent;
    entry.uses += r.uses;
    entry.score += r.score;
    if (r.lastDay > entry.lastUsedOn) entry.lastUsedOn = r.lastDay;
    byElement.set(key, entry);
  }
  const ranked = [...byElement.values()].sort((a, b) => b.score - a.score || b.lastUsedOn.localeCompare(a.lastUsedOn)).slice(0, LEARNING.shown);
  const setIds = ranked.filter((u) => u.elementKind === 'object_set').map((u) => u.elementId);
  const setNames = new Map<string, string>();
  for (const id of setIds) {
    const set = await objectSetRepo.findById(db, id);
    if (set !== undefined && set.archivedAt === null) setNames.set(id, set.name);
  }
  const nameOf = namer(access, setNames);
  return {
    on: preference.on, resetAt: preference.resetAt,
    keptDays: LEARNING.keptDays, recentDays: LEARNING.recentDays, halfLifeDays: LEARNING.halfLifeDays, learnedAt: LEARNING.learnedAt,
    uses: ranked.map((u) => ({ ...u, score: Math.round(u.score * 100) / 100, name: nameOf(u), learned: preference.on && u.score >= LEARNING.learnedAt })),
  };
}

const plannerDeps = (deps: CompileDeps) => ({ databases: deps.databases, services: deps.services, bounds: deps.bounds, logger: deps.logger });

/** The reader's access now, with their own model laid over it; undefined where it cannot be read (names then go unsaid). */
export async function readerNow(deps: CompileDeps, ctx: HandlerContext, own = true): Promise<ReaderAccess | undefined> {
  const call = { request: ctx.request, correlationId: ctx.correlationId, signal: ctx.signal };
  try {
    const manifest = await manifestOf(plannerDeps(deps), call, (await activeVersion(plannerDeps(deps), call)).id);
    const access = await readerAccess(plannerDeps(deps), call, manifest);
    if (isRefusal(access)) return undefined;
    if (!own) return access;
    const layer = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => readOwnLayer(db, ctx.request.membershipId), { readOnly: true });
    return layOwn(access, layer);
  } catch {
    return undefined;
  }
}

export async function readMyLearningNow(deps: CompileDeps, ctx: HandlerContext): Promise<LearningView> {
  const who = person(ctx, 'reading what Silo has learned from you');
  const access = await readerNow(deps, ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, (db) => learningOf(db, who, access), { readOnly: true });
}

export async function recordMyUsesNow(deps: CompileDeps, ctx: HandlerContext, uses: z.output<typeof recordedUse>[])
  : Promise<{ counted: number; learning: boolean }> {
  const who = person(ctx, 'counting what you use');
  return inTransaction(deps.databases.pool('control'), ctx.request, (db) =>
    countUses(db, who, uses.map((u) => ({ elementKind: u.elementKind, elementId: u.elementId, objectTypeId: u.objectTypeId ?? null, how: u.how satisfies (typeof CLIENT_HOWS)[number] }))));
}

export async function setMyLearningNow(deps: CompileDeps, ctx: HandlerContext, on: boolean): Promise<LearningView> {
  const who = person(ctx, 'switching learning');
  const access = await readerNow(deps, ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const before = await preferenceOf(db, who);
    if (before.on !== on) {
      await setPreference(db, who, { learningOn: on });
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_learning_switched', { on });
    }
    return learningOf(db, who, access);
  });
}

export async function resetMyLearningNow(deps: CompileDeps, ctx: HandlerContext): Promise<LearningView> {
  const who = person(ctx, 'resetting what Silo has learned');
  const access = await readerNow(deps, ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const forgotten = await usageCountRepo.forget(db, who.membershipId);
    await setPreference(db, who, { learningResetAt: new Date().toISOString() });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_learning_reset', { forgotten });
    return learningOf(db, who, access);
  });
}

/** The types a person has learned uses of, most used first (none while learning is off, or for a service). */
export async function learnedTypes(deps: CompileDeps, ctx: HandlerContext): Promise<Map<string, LearnedUse>> {
  const { organisationId, membershipId } = ctx.request;
  if (organisationId === undefined || membershipId === undefined) return new Map();
  const learning = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => learningOf(db, { organisationId, membershipId }, undefined), { readOnly: true });
  return new Map(learning.uses.filter((u) => u.learned && u.elementKind === 'object_type').map((u) => [u.elementId, u]));
}

/** Why a type comes first for its reader, in their words. */
export const firstBecause = (use: LearnedUse, plural: string): string =>
  (use.recent.asked >= use.recent.opened ? `First because you often ask about ${plural}` : `First because you often open ${plural}`);

/**
 * A question's shape, counted as asked: each type its plan reads and each set of theirs it names; never its words. Only a
 * person's questions count, and a count that cannot be kept never fails the question.
 */
export async function countAsked(deps: CompileDeps, ctx: HandlerContext, plan: QueryPlan): Promise<void> {
  const { organisationId, membershipId } = ctx.request;
  if (organisationId === undefined || membershipId === undefined) return;
  const types = [...new Set(plan.nodes.flatMap((n) => (n.objectTypeId === undefined ? [] : [n.objectTypeId])))];
  const sets = [...new Set((plan.calculate ?? []).flatMap((c) => (c.recipe.kind === 'in_set' ? [c.recipe.objectSetId] : [])))];
  const uses: Use[] = [
    ...types.map((id): Use => ({ elementKind: 'object_type', elementId: id, objectTypeId: null, how: 'asked' })),
    ...sets.map((id): Use => ({ elementKind: 'object_set', elementId: id, objectTypeId: null, how: 'asked' })),
  ];
  if (uses.length === 0) return;
  try {
    await inTransaction(deps.databases.pool('control'), ctx.request, (db) => countUses(db, { organisationId, membershipId }, uses));
  } catch (error) {
    deps.logger.warn('a question\'s shape was not counted for learning; the question is answered as it is', {
      event: 'compile.uses_not_counted', ...(isAppError(error) ? { errorCode: error.code } : {}),
    });
  }
}
