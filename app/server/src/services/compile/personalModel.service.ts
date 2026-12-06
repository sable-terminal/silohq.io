// Each person's own model (docs/siloPersonalModel.doc.md; contracts/compile/personalModel.contract.ts): their own names for
// the organisation's types, properties, links and metrics (stage 1, links and metrics stage 2); their own calculated
// properties and metrics (stage 2); and administrators' reads of it. Kept in ontology.personal_*; served by compile, which
// lays it over the reader's access (ownModel.service.ts).
//
// - Anything is named, calculated or measured only over what the person may see now: the reader's access (under their
//   markings, field policies and connections) is worked out first, so nothing of theirs reveals or reaches an element
//   outside it. A calculation reads only properties they see in full.
// - An administrator's read is decided by policy over the person (member.model_read, organisation-wide or on a scope
//   they belong to), recorded in the audit log naming the person, and kept for the person to see.
// - The events name the element's kind, never the words or a recipe's numbers.

import type { z } from 'zod';
import type {
  PersonalCalculationView, PersonalMetricDefinition, PersonalMetricView, PersonalNameView, PersonalSetView, readMemberModel, readMyModel, readMyObjectView, saveMyCalculation,
  saveMyMetric, setMyName,
} from '../../contracts/compile/personalModel.contract.ts';
import type { PlanCalculation } from '../../contracts/planner/plan.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { PersonalMetric, PersonalName, PersonalProperty } from '../../models/ontology/index.model.ts';
import type { Queryable } from '../../repos/base.repo.ts';
import { objectSetRepo, personalMetricRepo, personalModelReadRepo, personalNameRepo, personalPropertyRepo, personalSetRepo } from '../../repos/ontology/index.repo.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { isRefusal, readerAccess, type ReaderAccess, type TypeAccess } from '../planner/access.service.ts';
import { calculationAccess, describeRecipe } from '../planner/calculation.service.ts';
import { activeVersion, manifestOf } from '../planner/manifests.service.ts';
import { recordCompileEvent } from '../executor/events.service.ts';
import type { CompileDeps } from './compile.service.ts';
import { apiNameFrom, calculationOf, layOwn, metricDefinitionOf, NO_OWN_LAYER, readOwnLayer, setTypeOf, type OwnLayer } from './ownModel.service.ts';
import { readObjectView as readObjectViewContract } from '../../contracts/executor/objectView.contract.ts';
import type { CarriedMetric } from '../../contracts/compile/compile.contract.ts';
import { RUN_TIMEOUT_MS } from '../../contracts/executor/result.contract.ts';
import { carryLenses } from '../recognition/carry.service.ts';
import { learningOf } from './learning.service.ts';
import { adoptMergedMetrics } from './sharing.service.ts';
import { adoptMergedOwn } from './proposing.service.ts';
import { personalSourceRepo } from '../../repos/workspace/index.repo.ts';
import { metricsOf, ownKey } from './vocabulary.service.ts';

/** How many of the administrators' reads a person is shown. */
const READS_SHOWN = 50;
const NUMERIC = new Set(['integer', 'decimal', 'money', 'duration']);
const DATED = new Set(['date', 'timestamp']);

const nameView = (n: PersonalName): PersonalNameView => ({
  id: n.id, elementKind: n.elementKind, elementId: n.elementId, objectTypeId: n.objectTypeId, name: n.name, pluralName: n.pluralName,
  reverseName: n.reverseName, updatedAt: n.updatedAt, proposalId: n.proposalId,
});

function person(ctx: HandlerContext, what: string): { organisationId: string; membershipId: string } {
  const { organisationId, membershipId } = ctx.request;
  if (organisationId === undefined || membershipId === undefined) {
    throw new AppError('forbidden', `${what} is done by a person, never a service principal`, { code: 'compile.person_required' });
  }
  return { organisationId, membershipId };
}

const plannerDeps = (deps: CompileDeps) => ({ databases: deps.databases, services: deps.services, bounds: deps.bounds, logger: deps.logger });
const callOf = (ctx: HandlerContext) => ({ request: ctx.request, correlationId: ctx.correlationId, signal: ctx.signal });

/** What the caller may see now, on main's head. */
export async function accessNow(deps: CompileDeps, ctx: HandlerContext): Promise<ReaderAccess> {
  const call = callOf(ctx);
  const manifest = await manifestOf(plannerDeps(deps), call, (await activeVersion(plannerDeps(deps), call)).id);
  const access = await readerAccess(plannerDeps(deps), call, manifest);
  if (isRefusal(access)) throw new AppError('forbidden', access.reason, { code: access.code });
  return access;
}

/** A type the caller may see, or refused as unknown (never saying whether it exists). */
function visibleType(access: ReaderAccess, objectTypeId: string): TypeAccess {
  const type = access.types.get(objectTypeId);
  if (type === undefined) throw new AppError('not_found', 'that type is not one you can see', { code: 'compile.element_unknown' });
  return type;
}

/** A calculation as its person (or an administrator) reads it, its inputs named as the reader may see them. */
export function calculationView(row: PersonalProperty, access: ReaderAccess | undefined): PersonalCalculationView | undefined {
  const c = calculationOf(row);
  if (c === undefined) return undefined;
  const type = access?.types.get(row.objectTypeId);
  const usable = type !== undefined && !('code' in calculationAccess(type, c));
  const says = type === undefined ? null : describeRecipe(c.recipe, (id) => type.properties.get(id)?.property.displayName ?? 'something you cannot see');
  return { id: row.id, objectTypeId: row.objectTypeId, name: row.name, apiName: row.apiName, recipe: c.recipe, says, usable, updatedAt: row.updatedAt, proposalId: row.proposalId };
}

export function metricView(row: PersonalMetric, usable: boolean): PersonalMetricView | undefined {
  const definition = metricDefinitionOf(row);
  return definition === undefined ? undefined
    : { id: row.id, objectTypeId: row.objectTypeId, name: row.name, apiName: row.apiName, definition, usable, updatedAt: row.updatedAt, proposalId: row.proposalId };
}

/** Everything of a person's own model, as the reader (the person, or an administrator) may read it. */
/** A set in the person's model, and whether Ask can answer about it for this reader now (and why not). */
function setView(entry: OwnLayer['sets'][number], layer: OwnLayer, access: ReaderAccess | undefined): PersonalSetView {
  const { row, set } = entry;
  const base = { id: row.id, objectSetId: row.objectSetId, addedAt: row.createdAt, proposalId: row.proposalId };
  if (set === undefined) return { ...base, name: null, objectTypeId: null, askable: false, why: 'The set is no longer there for you: it was removed, or is no longer shared with you.' };
  const definition = layer.setDefinitions.get(set.id);
  // A set of one kind of thing, however it is made (its calculation is laid on that type); one over an interface is not.
  const calculation = layer.calculations.find((c) => c.id === set.id);
  const typeId = calculation?.objectTypeId;
  if (definition === undefined || calculation === undefined || typeId === undefined) {
    return { ...base, name: set.name, objectTypeId: set.baseTypeId, askable: false, why: 'Ask understands a set of one kind of thing; this one holds several (it is over an interface). Open it in Explore.' };
  }
  const type = access?.types.get(typeId);
  const checked = type === undefined ? undefined : calculationAccess(type, calculation, layer.setDefinitions);
  return {
    ...base, name: set.name, objectTypeId: typeId, askable: checked !== undefined && !('code' in checked),
    why: type === undefined ? 'It is a set of a kind of thing you cannot see now.' : checked !== undefined && 'code' in checked ? `${checked.reason}.` : null,
  };
}

async function ownModelOf(db: Queryable, membershipId: string, access: ReaderAccess | undefined) {
  const [names, calculations, metrics] = [await personalNameRepo.mine(db, membershipId), await personalPropertyRepo.mine(db, membershipId), await personalMetricRepo.mine(db, membershipId)];
  const layer = await readOwnLayer(db, membershipId);
  const usableMetrics = access === undefined ? new Set<string>() : new Set(metricsOf(layOwn(access, layer)).map((m) => m.id));
  return {
    names: names.map(nameView),
    calculations: calculations.flatMap((r) => calculationView(r, access) ?? []),
    metrics: metrics.flatMap((r) => metricView(r, usableMetrics.has(r.id)) ?? []),
    sets: layer.sets.map((entry) => setView(entry, layer, access)),
  };
}

export async function readMyModelNow(deps: CompileDeps, ctx: HandlerContext): Promise<z.output<typeof readMyModel.response>> {
  const me = person(ctx, 'reading your own model');
  const access = await accessNow(deps, ctx).catch(() => undefined);
  // Stage 6: their proposed metrics the organisation now has give way to the organisation's.
  await adoptMergedMetrics(deps, ctx, access);
  await adoptMergedOwn(deps, ctx, access);
  // Their Lenses, carried into their model once (stage 3): their saved sets and decisions on findings become theirs here.
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => carryLenses(db, me.organisationId, me.membershipId));
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    ...await ownModelOf(db, me.membershipId, access),
    reads: (await personalModelReadRepo.latestFor(db, me.membershipId, READS_SHOWN)).map((r) => ({ readByName: r.readByName, readAt: r.readAt })),
  }), { readOnly: true });
}

/** The organisation's name for what is being named, from the reader's access now; refused if they may not see it. */
function organisationNameOf(access: ReaderAccess, input: z.output<typeof setMyName.body>): string {
  const unknown = () => new AppError('not_found', `that ${input.elementKind.replace('_', ' ')} is not one you can see`, { code: 'compile.element_unknown' });
  if (input.elementKind === 'link_type') {
    const link = access.links.get(input.elementId);
    if (link === undefined) throw unknown();
    return link.link.forwardName;
  }
  if (input.elementKind === 'metric') {
    // The organisation's metrics only: a person's own metric already carries their name.
    const metric = metricsOf(access).find((m) => m.id === input.elementId);
    if (metric === undefined) throw unknown();
    return metric.displayName;
  }
  const type = visibleType(access, input.elementKind === 'object_type' ? input.elementId : input.objectTypeId!);
  if (input.elementKind === 'object_type') return type.type.displayName;
  const property = type.properties.get(input.elementId);
  if (property === undefined) throw new AppError('not_found', 'that type has no property you can see by that id', { code: 'compile.element_unknown' });
  return property.property.displayName;
}

/** A conflict on one of the person's own rows is a name of theirs already used for another thing of the kind. */
function taken(error: unknown, what: string): never {
  const mapped = isAppError(error) ? error : fromDatabaseError(error);
  if (mapped.category === 'conflict') throw new AppError('conflict', what, { code: 'compile.name_taken' });
  throw mapped;
}

export async function setMyNameNow(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof setMyName.body>): Promise<PersonalNameView> {
  const me = person(ctx, 'naming something in your own model');
  const theirs = organisationNameOf(await accessNow(deps, ctx), input);
  if (input.name.toLowerCase() === theirs.toLowerCase() && input.pluralName === undefined && input.reverseName === undefined) {
    throw new AppError('validation', 'that is already its name: give it a different one, or remove yours', { code: 'compile.name_unchanged' });
  }
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const before = await personalNameRepo.findByMembershipIdAndElementKindAndElementId(db, {
        organisationId: me.organisationId, membershipId: me.membershipId, elementKind: input.elementKind, elementId: input.elementId,
      });
      const row = before !== undefined
        ? (await personalNameRepo.update(db, before.id, { name: input.name, pluralName: input.pluralName ?? null, reverseName: input.reverseName ?? null }))!
        : await personalNameRepo.insert(db, {
          id: uuidv7(), organisationId: me.organisationId, membershipId: me.membershipId, elementKind: input.elementKind, elementId: input.elementId,
          objectTypeId: input.objectTypeId ?? null, name: input.name, pluralName: input.pluralName ?? null, reverseName: input.reverseName ?? null,
        });
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_name_set', { element_kind: input.elementKind, replaced: before !== undefined },
        { resource: { type: 'personal_name', id: row.id } });
      return nameView(row);
    });
  } catch (error) {
    taken(error, input.elementKind === 'property' ? 'you already call another property of this type that'
      : input.elementKind === 'metric' ? 'you already call another metric that' : 'you already call another type that');
  }
}

export async function removeMyNameNow(deps: CompileDeps, ctx: HandlerContext, nameId: string): Promise<{ removed: boolean }> {
  const me = person(ctx, 'removing a name from your own model');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await personalNameRepo.findById(db, nameId);
    if (row === undefined || row.membershipId !== me.membershipId) return { removed: false };
    await personalNameRepo.remove(db, row.id);
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_name_removed', { element_kind: row.elementKind },
      { resource: { type: 'personal_name', id: row.id } });
    return { removed: true };
  });
}

/** A name already used on the type, in the organisation's words or the person's own: refused, so a question never means two things. */
function nameClash(type: TypeAccess, words: string, ownNames: ReadonlyMap<string, string>, except?: string): boolean {
  const lowered = words.toLowerCase();
  return [...type.properties.values()].some((p) => p.property.identityId !== except
    && (p.property.displayName.toLowerCase() === lowered || ownNames.get(ownKey(type.type.id, p.property.identityId))?.toLowerCase() === lowered));
}

export async function saveMyCalculationNow(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof saveMyCalculation.body>): Promise<PersonalCalculationView> {
  const me = person(ctx, 'making a calculation of your own');
  if (input.recipe.kind === 'in_set') {
    throw new AppError('validation', 'a set is put in your model as a set, from Your sets', { code: 'compile.calculation_invalid' });
  }
  const access = await accessNow(deps, ctx);
  const type = visibleType(access, input.objectTypeId);
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const own = await readOwnLayer(db, me.membershipId);
      const mine = await personalPropertyRepo.mine(db, me.membershipId);
      const before = input.calculationId === undefined ? undefined : mine.find((r) => r.id === input.calculationId);
      if (input.calculationId !== undefined && before === undefined) {
        throw new AppError('not_found', 'you have no calculation by that id', { code: 'compile.calculation_unknown' });
      }
      if (before !== undefined && before.objectTypeId !== input.objectTypeId) {
        throw new AppError('validation', 'a calculation stays on its type: make a new one for another', { code: 'compile.calculation_type_fixed' });
      }
      if (nameClash(type, input.name, own.names.properties)) {
        throw new AppError('conflict', `${type.type.displayName} already has something called ${input.name}: call yours something else`, { code: 'compile.name_taken' });
      }
      const apiName = before?.apiName ?? apiNameFrom(input.name, new Set([
        ...mine.filter((r) => r.objectTypeId === input.objectTypeId).map((r) => r.apiName), ...[...type.properties.values()].map((p) => p.property.apiName),
      ]));
      const id = before?.id ?? uuidv7();
      const calculation: PlanCalculation = { id, objectTypeId: input.objectTypeId, apiName, displayName: input.name, recipe: input.recipe };
      // Checked as a plan carrying it is checked: every input one the person sees in full, of a kind the recipe fits.
      const checked = calculationAccess(type, calculation);
      if ('code' in checked) throw new AppError('validation', checked.reason, { code: 'compile.calculation_invalid', details: { kind: input.recipe.kind } });
      const row = before !== undefined
        ? (await personalPropertyRepo.update(db, before.id, { name: input.name, recipe: input.recipe as never }))!
        : await personalPropertyRepo.insert(db, {
          id, organisationId: me.organisationId, membershipId: me.membershipId, objectTypeId: input.objectTypeId, apiName, name: input.name, recipe: input.recipe as never,
        });
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_calculation_set', { kind: input.recipe.kind, replaced: before !== undefined },
        { resource: { type: 'personal_property', id: row.id } });
      return calculationView(row, access)!;
    });
  } catch (error) {
    taken(error, 'you already have a calculation of this type by that name');
  }
}

export async function removeMyCalculationNow(deps: CompileDeps, ctx: HandlerContext, calculationId: string): Promise<{ removed: boolean }> {
  const me = person(ctx, 'removing a calculation of your own');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await personalPropertyRepo.findById(db, calculationId);
    if (row === undefined || row.membershipId !== me.membershipId) return { removed: false };
    await personalPropertyRepo.remove(db, row.id);
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_calculation_removed', {}, { resource: { type: 'personal_property', id: row.id } });
    return { removed: true };
  });
}

/**
 * A person's metric checked as the organisation's are (D423), over the type as they may see it with their own
 * calculations: what it measures (a number, for a total, average, lowest or highest; none for a count or a share), its
 * conditions (a share needs the part it counts; at most three in all), and the date it is followed by.
 */
function checkMetric(type: TypeAccess, def: PersonalMetricDefinition): void {
  const invalid = (reason: string) => new AppError('validation', reason, { code: 'compile.metric_invalid' });
  const propertyOf = (id: string) => {
    const p = type.properties.get(id);
    if (p === undefined) throw new AppError('not_found', `${type.type.displayName} has no property you can see by that id`, { code: 'compile.element_unknown' });
    if (p.effect !== 'allow') throw invalid(`${p.property.displayName} is shown to you only in part, so a metric cannot measure or filter by it`);
    return p.property;
  };
  if (def.measure === 'count' || def.measure === 'share') {
    if (def.propertyIdentityId !== null) throw invalid(`a ${def.measure === 'count' ? 'count' : 'share'} counts ${type.type.pluralName.toLowerCase()}, not a property of them`);
  } else {
    if (def.propertyIdentityId === null) throw invalid('choose what it measures');
    const p = propertyOf(def.propertyIdentityId);
    if (!NUMERIC.has(p.dataType)) throw invalid(`${p.displayName} is not a number, so it has no ${def.measure === 'avg' ? 'average' : def.measure === 'sum' ? 'total' : def.measure === 'min' ? 'lowest' : 'highest'}`);
  }
  if (def.measure === 'share' && def.share.length === 0) throw invalid('a share says which part it counts (deliveries received late, inspections failed)');
  if (def.measure !== 'share' && def.share.length > 0) throw invalid('only a share counts a part');
  if (def.where.length + def.share.length > 3) throw invalid('a metric has at most three conditions in all');
  for (const c of [...def.where, ...def.share]) {
    const p = propertyOf(c.propertyIdentityId);
    const nullCheck = c.op === 'is_null' || c.op === 'is_not_null';
    if (nullCheck !== (c.value === undefined)) throw invalid(nullCheck ? 'whether something is empty takes no value' : `${p.displayName} needs a value to compare with`);
    if ((c.op === 'in') !== Array.isArray(c.value)) throw invalid(c.op === 'in' ? '"one of" takes a list of values' : `${p.displayName} is compared with one value`);
  }
  if (def.timePropertyIdentityId !== null) {
    const p = propertyOf(def.timePropertyIdentityId);
    if (!DATED.has(p.dataType)) throw invalid(`${p.displayName} is not a date, so the metric is not followed over time by it`);
  }
  if (def.unit === 'percent' && def.measure !== 'share' && def.measure !== 'avg') throw invalid('a percentage is a share (or an average of one)');
}

export async function saveMyMetricNow(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof saveMyMetric.body>): Promise<PersonalMetricView> {
  const me = person(ctx, 'making a metric of your own');
  const base = await accessNow(deps, ctx);
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const own = await readOwnLayer(db, me.membershipId);
      // Over the type as the person sees it, with their own calculations: a metric may measure or count by one.
      const access = layOwn(base, own);
      const type = visibleType(access, input.objectTypeId);
      checkMetric(type, input.definition);
      if ((base.manifest.metrics ?? []).some((m) => m.displayName.toLowerCase() === input.name.toLowerCase())) {
        throw new AppError('conflict', `the organisation has a metric called ${input.name}: call yours something else`, { code: 'compile.name_taken' });
      }
      const mine = await personalMetricRepo.mine(db, me.membershipId);
      const before = input.metricId === undefined ? undefined : mine.find((r) => r.id === input.metricId);
      if (input.metricId !== undefined && before === undefined) throw new AppError('not_found', 'you have no metric by that id', { code: 'compile.metric_unknown' });
      if (before !== undefined && before.objectTypeId !== input.objectTypeId) {
        throw new AppError('validation', 'a metric stays on its type: make a new one for another', { code: 'compile.metric_type_fixed' });
      }
      const apiName = before?.apiName ?? apiNameFrom(input.name, new Set([...mine.map((r) => r.apiName), ...(base.manifest.metrics ?? []).map((m) => m.apiName)]));
      const row = before !== undefined
        ? (await personalMetricRepo.update(db, before.id, { name: input.name, definition: input.definition as never }))!
        : await personalMetricRepo.insert(db, {
          id: uuidv7(), organisationId: me.organisationId, membershipId: me.membershipId, objectTypeId: input.objectTypeId, apiName, name: input.name,
          definition: input.definition as never,
        });
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_metric_set', { measure: input.definition.measure, replaced: before !== undefined },
        { resource: { type: 'personal_metric', id: row.id } });
      return metricView(row, true)!;
    });
  } catch (error) {
    taken(error, 'you already have a metric by that name');
  }
}

export async function removeMyMetricNow(deps: CompileDeps, ctx: HandlerContext, metricId: string): Promise<{ removed: boolean }> {
  const me = person(ctx, 'removing a metric of your own');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await personalMetricRepo.findById(db, metricId);
    if (row === undefined || row.membershipId !== me.membershipId) return { removed: false };
    await personalMetricRepo.remove(db, row.id);
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_metric_removed', {}, { resource: { type: 'personal_metric', id: row.id } });
    return { removed: true };
  });
}

export async function readMemberModelNow(deps: CompileDeps, ctx: HandlerContext, membershipId: string): Promise<z.output<typeof readMemberModel.response>> {
  const me = person(ctx, 'reading someone\'s own model');
  const someoneElse = membershipId !== me.membershipId;
  if (someoneElse) {
    const decision = await deps.services.call(authorise, { body: { permission: 'member.model_read', overMembershipId: membershipId } },
      { request: ctx.request, correlationId: ctx.correlationId });
    if (decision.decision !== 'allow') {
      throw new AppError('forbidden', 'you may read the own model only of people in the part of the organisation you administer', {
        code: 'compile.not_permitted', details: { permission: 'member.model_read' },
      });
    }
  }
  // Their calculations are described in the administrator's own view: an input the administrator may not see is not named.
  const access = await accessNow(deps, ctx).catch(() => undefined);
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      if (someoneElse) {
        await personalModelReadRepo.insert(db, { id: uuidv7(), organisationId: me.organisationId, membershipId, readBy: me.membershipId });
        await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_model_read', {},
          { resource: { type: 'membership', id: membershipId }, subjectMembershipId: membershipId });
      }
      // Stage 4: what Silo has learned from how they work, named in the administrator's own view.
      // Stage 5: their own data, that it exists, its size and when it was last read; its rows are kept to them by their marking.
      const sources = (await personalSourceRepo.mine(db, membershipId)).map((r) => ({
        id: r.id, kind: r.kind, name: r.name, filename: r.filename, status: r.status === 'removed' || r.status === 'given' ? 'failed' as const : r.status,
        sizeBytes: Number(r.sizeBytes), createdAt: r.createdAt, lastReadAt: r.lastReadAt,
      }));
      return { ...await ownModelOf(db, membershipId, access), learning: await learningOf(db, { organisationId: me.organisationId, membershipId }, access), sources };
    });
  } catch (error) {
    const mapped = isAppError(error) ? error : fromDatabaseError(error);
    // The only constraint the read can break is its person's: one not of this organisation.
    if (mapped.category === 'conflict') throw new AppError('not_found', 'no such member', { code: 'compile.member_unknown' });
    throw mapped;
  }
}

/** Puts a saved set in the person's model: theirs, or shared with them, and not removed. */
export async function addMySetNow(deps: CompileDeps, ctx: HandlerContext, objectSetId: string): Promise<PersonalSetView> {
  const me = person(ctx, 'putting a set in your own model');
  const access = await accessNow(deps, ctx).catch(() => undefined);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const set = await objectSetRepo.findById(db, objectSetId);
    if (set === undefined || set.archivedAt !== null || (set.ownerMembershipId !== me.membershipId && set.visibility !== 'shared')) {
      throw new AppError('not_found', 'that set is not one you can use', { code: 'compile.set_unknown' });
    }
    const added = await personalSetRepo.addOnce(db, { id: uuidv7(), organisationId: me.organisationId, membershipId: me.membershipId, objectSetId });
    if (added) {
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_set_added', {}, { resource: { type: 'object_set', id: objectSetId } });
    }
    const layer = await readOwnLayer(db, me.membershipId);
    return setView(layer.sets.find((e) => e.row.objectSetId === objectSetId)!, layer, access);
  });
}

export async function removeMySetNow(deps: CompileDeps, ctx: HandlerContext, setId: string): Promise<{ removed: boolean }> {
  const me = person(ctx, 'taking a set out of your own model');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await personalSetRepo.findById(db, setId);
    if (row === undefined || row.membershipId !== me.membershipId) return { removed: false };
    await personalSetRepo.remove(db, row.id);
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_set_removed', {}, { resource: { type: 'object_set', id: row.objectSetId } });
    return { removed: true };
  });
}

/**
 * The object page with the reader's own calculations and sets of its type (see readMyObjectView): theirs as a plan would
 * carry them, each worked out by the executor where they may see what it reads; one proposed to the organisation and
 * merged gives way to the organisation's.
 */
export async function readMyObjectViewNow(deps: CompileDeps, ctx: HandlerContext, body: z.output<typeof readMyObjectView.body>) {
  const membershipId = ctx.request.membershipId;
  const own = membershipId === undefined ? NO_OWN_LAYER
    : await inTransaction(deps.databases.pool('control'), ctx.request, (db) => readOwnLayer(db, membershipId), { readOnly: true });
  let calculate = own.calculations.filter((c) => c.objectTypeId === body.objectTypeId);
  if (calculate.some((c) => own.proposed.has(c.id))) {
    const call = callOf(ctx);
    const manifest = await manifestOf(plannerDeps(deps), call, (await activeVersion(plannerDeps(deps), call)).id);
    const names = new Set(manifest.objectTypes.find((t) => t.id === body.objectTypeId)?.properties.map((p) => p.apiName) ?? []);
    calculate = calculate.filter((c) => !names.has(own.proposed.get(c.id) ?? ''));
  }
  return deps.services.call(readObjectViewContract, { body: { ...body, ...(calculate.length === 0 ? {} : { calculate }) } },
    { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: RUN_TIMEOUT_MS });
}

/**
 * One of the caller's own metrics as something of theirs will carry it (a Cron watching it): as the organisation's metrics
 * are read, with the calculations of theirs it reads, so it means what it meant whatever they change or remove later.
 */
export async function carryMyMetricNow(deps: CompileDeps, ctx: HandlerContext, metricId: string): Promise<CarriedMetric> {
  const me = person(ctx, 'watching your own metric');
  const base = await accessNow(deps, ctx);
  const own = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => readOwnLayer(db, me.membershipId), { readOnly: true });
  const entry = own.metrics.find((m) => m.row.id === metricId);
  if (entry === undefined) throw new AppError('not_found', 'you have no metric by that id', { code: 'compile.metric_unknown' });
  const access = layOwn(base, own);
  const metric = access.own?.metrics.find((m) => m.id === metricId);
  if (metric === undefined || !metricsOf(access).some((u) => u.id === metricId)) {
    throw new AppError('conflict', 'it measures something you can no longer see in full', { code: 'compile.metric_unreadable' });
  }
  const text = JSON.stringify(entry.definition);
  return { metric, calculations: own.calculations.filter((c) => text.includes(c.id)) };
}
