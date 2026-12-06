// Each person's own model (docs/siloPersonalModel.doc.md): a calculation, a name or a set of theirs proposed to the
// organisation, as a metric is (sharing.service.ts), by the usual proposal (ontology proposeOwnElement: a working branch
// and a proposal decided and merged as any is, under ontology.propose and the organisation's rules).
//
// - A calculation becomes a computed property of its type: Silo writes its expression from the recipe, by the
//   organisation's API names, as the planner works it out for them now. Once main has it, theirs gives way: their metrics
//   read the organisation's property, and their name for it stays theirs where it differs.
// - A name becomes the organisation's name for the kind of thing, property, link (each end's) or metric. Once main calls
//   it so, theirs goes.
// - A set of conditions on one type becomes a yes-or-no computed property of the type, its condition the set's. A list of
//   objects is not a rule the organisation keeps: it is shared instead. Once main has it, the set leaves their model (the
//   saved set stays).
//
// Until a proposal is merged everything stays theirs, marked Proposed; a rejected or withdrawn one leaves it theirs.

import { proposeOwnElement } from '../../contracts/ontology/proposal.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { personalMetricRepo, personalNameRepo, personalPropertyRepo, personalSetRepo } from '../../repos/ontology/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordCompileEvent } from '../executor/events.service.ts';
import type { PropertyAccess, ReaderAccess, TypeAccess } from '../planner/access.service.ts';
import { calculationAccess, describeRecipe, walkedSet } from '../planner/calculation.service.ts';
import type { CompileDeps } from './compile.service.ts';
import { calculationOf, readOwnLayer, setTypeOf } from './ownModel.service.ts';
import { accessNow } from './personalModel.service.ts';

function person(ctx: HandlerContext, what: string): { organisationId: string; membershipId: string } {
  const { organisationId, membershipId } = ctx.request;
  if (organisationId === undefined || membershipId === undefined) {
    throw new AppError('forbidden', `${what} is done by a person, never a service principal`, { code: 'compile.person_required' });
  }
  return { organisationId, membershipId };
}

const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

/** A computed property as the organisation would keep it: its expression, its inputs by API name, and its type. */
function computedOf(type: TypeAccess, p: PropertyAccess): { expression: string; inputs: string[]; dataType: 'integer' | 'decimal' | 'boolean'; costLimit: number } {
  const computed = p.computed!;
  return {
    expression: computed.expression, costLimit: computed.costLimit, dataType: p.property.dataType as 'integer' | 'decimal' | 'boolean',
    inputs: computed.inputs.map((id) => type.properties.get(id)!.property.apiName),
  };
}

async function propose(deps: CompileDeps, ctx: HandlerContext, body: Parameters<typeof deps.services.call<typeof proposeOwnElement>>[1]['body']) {
  return deps.services.call(proposeOwnElement, { body }, { request: ctx.request, correlationId: ctx.correlationId });
}

export async function proposeMyCalculationNow(deps: CompileDeps, ctx: HandlerContext, calculationId: string): Promise<{ proposalId: string; apiName: string }> {
  const me = person(ctx, 'proposing to the organisation');
  const access = await accessNow(deps, ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => personalPropertyRepo.findById(db, calculationId), { readOnly: true });
  if (row === undefined || row.membershipId !== me.membershipId) throw new AppError('not_found', 'you have no calculation by that id', { code: 'compile.calculation_unknown' });
  if (row.proposalId !== null) throw new AppError('conflict', 'it is proposed already: its proposal is being decided', { code: 'compile.element_proposed' });
  const c = calculationOf(row);
  const type = access.types.get(row.objectTypeId);
  if (c === undefined || type === undefined) throw new AppError('conflict', 'it works out something you can no longer see', { code: 'compile.calculation_unreadable' });
  const p = calculationAccess(type, c);
  if ('code' in p) throw new AppError('conflict', `${p.reason}: the organisation could not work it out either`, { code: 'compile.calculation_unreadable' });
  const said = describeRecipe(c.recipe, (id) => type.properties.get(id)?.property.displayName ?? 'a property');
  const proposed = await propose(deps, ctx, {
    kind: 'property', objectTypeId: row.objectTypeId, displayName: row.name, description: sentence(said), ...computedOf(type, p), title: `Calculation: ${row.name}`,
  });
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await personalPropertyRepo.update(db, row.id, { proposalId: proposed.proposalId, proposedApiName: proposed.apiName });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_calculation_proposed', { proposal_id: proposed.proposalId },
      { resource: { type: 'personal_calculation', id: row.id } });
  });
  return proposed;
}

export async function proposeMyNameNow(deps: CompileDeps, ctx: HandlerContext, nameId: string): Promise<{ proposalId: string; apiName: string }> {
  const me = person(ctx, 'proposing to the organisation');
  const access = await accessNow(deps, ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => personalNameRepo.findById(db, nameId), { readOnly: true });
  if (row === undefined || row.membershipId !== me.membershipId) throw new AppError('not_found', 'you have no name by that id', { code: 'compile.name_unknown' });
  if (row.proposalId !== null) throw new AppError('conflict', 'it is proposed already: its proposal is being decided', { code: 'compile.element_proposed' });
  const visible = row.elementKind === 'object_type' ? access.types.has(row.elementId)
    : row.elementKind === 'property' ? access.types.get(row.objectTypeId!)?.properties.has(row.elementId) === true
      : row.elementKind === 'link_type' ? access.links.has(row.elementId)
        : (access.manifest.metrics ?? []).some((m) => m.id === row.elementId);
  if (!visible) throw new AppError('conflict', 'it names something you can no longer see', { code: 'compile.name_unreadable' });
  const proposed = await propose(deps, ctx, {
    kind: 'name', element: row.elementKind, elementId: row.elementId, ...(row.objectTypeId === null ? {} : { objectTypeId: row.objectTypeId }),
    displayName: row.name, ...(row.pluralName === null ? {} : { pluralName: row.pluralName }), ...(row.reverseName === null ? {} : { reverseName: row.reverseName }),
    title: `Call it ${row.name}`,
  });
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await personalNameRepo.update(db, row.id, { proposalId: proposed.proposalId });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_name_proposed', { proposal_id: proposed.proposalId }, { resource: { type: 'personal_name', id: row.id } });
  });
  return proposed;
}

export async function proposeMySetNow(deps: CompileDeps, ctx: HandlerContext, setId: string): Promise<{ proposalId: string; apiName: string }> {
  const me = person(ctx, 'proposing to the organisation');
  const access = await accessNow(deps, ctx);
  const { own, row } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    own: await readOwnLayer(db, me.membershipId), row: await personalSetRepo.findById(db, setId),
  }), { readOnly: true });
  const entry = own.sets.find((s) => s.row.id === setId);
  if (row === undefined || row.membershipId !== me.membershipId || entry === undefined) throw new AppError('not_found', 'you have no set by that id in your model', { code: 'compile.set_unknown' });
  if (row.proposalId !== null) throw new AppError('conflict', 'it is proposed already: its proposal is being decided', { code: 'compile.element_proposed' });
  const definition = entry.set === undefined ? undefined : own.setDefinitions.get(entry.set.id);
  if (entry.set === undefined || definition === undefined) throw new AppError('conflict', 'the set is no longer there for you', { code: 'compile.set_unreadable' });
  if (definition.kind === 'explicit') {
    throw new AppError('conflict', 'a list of things is not a rule the organisation can keep: share the set with everyone instead', { code: 'compile.propose_list_set' });
  }
  if (walkedSet(definition)) {
    throw new AppError('conflict', 'a set worked out by following links, combining sets or a search is not a rule a property can keep: share the set with everyone instead',
      { code: 'compile.propose_set_unsupported' });
  }
  const typeId = setTypeOf(definition);
  const type = typeId === undefined ? undefined : access.types.get(typeId);
  const calculation = own.calculations.find((c) => c.id === entry.set!.id);
  if (type === undefined || calculation === undefined) {
    throw new AppError('conflict', 'only a set of conditions on one kind of thing becomes a yes-or-no property of it', { code: 'compile.propose_set_unsupported' });
  }
  const p = calculationAccess(type, calculation, own.setDefinitions);
  if ('code' in p) throw new AppError('conflict', `${p.reason}: the organisation could not work it out either`, { code: 'compile.set_unreadable' });
  const proposed = await propose(deps, ctx, {
    kind: 'property', objectTypeId: type.type.id, displayName: entry.set.name,
    description: `Whether each ${type.type.displayName.toLowerCase()} meets the conditions of the set "${entry.set.name}".`, ...computedOf(type, p), dataType: 'boolean',
    title: `Yes or no: ${entry.set.name}`,
  });
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await personalSetRepo.update(db, row.id, { proposalId: proposed.proposalId, proposedApiName: proposed.apiName });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_set_proposed', { proposal_id: proposed.proposalId }, { resource: { type: 'personal_set', id: row.id } });
  });
  return proposed;
}

/** The organisation's property of a type by API name, where main has it now. */
const organisationProperty = (access: ReaderAccess, objectTypeId: string, apiName: string) =>
  [...(access.types.get(objectTypeId)?.properties.values() ?? [])].find((p) => p.property.apiName === apiName);

/**
 * Their proposed calculations, names and sets that main now has give way to the organisation's: a calculation's metrics
 * read the organisation's property, and their name for it stays where it differs; a name main now uses goes; a set leaves
 * their model. Run as they read their model, beside adoptMergedMetrics.
 */
export async function adoptMergedOwn(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess | undefined): Promise<void> {
  const { membershipId, organisationId } = ctx.request;
  if (membershipId === undefined || organisationId === undefined || access === undefined) return;
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const event = (name: Parameters<typeof recordCompileEvent>[3], type: string, id: string, detail: Record<string, string>) =>
      recordCompileEvent(db, ctx.request, ctx.correlationId, name, detail, { resource: { type, id } });
    const names = await personalNameRepo.mine(db, membershipId);
    for (const row of (await personalPropertyRepo.mine(db, membershipId)).filter((r) => r.proposedApiName !== null)) {
      const theirs = organisationProperty(access, row.objectTypeId, row.proposedApiName!);
      if (theirs === undefined) continue;
      const identityId = theirs.property.identityId;
      // Their metrics reading it read the organisation's property from now.
      for (const m of await personalMetricRepo.mine(db, membershipId)) {
        const text = JSON.stringify(m.definition);
        if (text.includes(row.id)) await personalMetricRepo.update(db, m.id, { definition: JSON.parse(text.replaceAll(row.id, identityId)) as never });
      }
      if (theirs.property.displayName !== row.name && !names.some((n) => n.elementKind === 'property' && n.elementId === identityId)) {
        await personalNameRepo.insert(db, { id: uuidv7(), organisationId, membershipId, elementKind: 'property', elementId: identityId, objectTypeId: row.objectTypeId, name: row.name });
      }
      await personalPropertyRepo.remove(db, row.id);
      await event('personal_calculation_adopted', 'personal_calculation', row.id, { property_id: identityId });
    }
    for (const row of names.filter((n) => n.proposalId !== null)) {
      const link = row.elementKind === 'link_type' ? access.manifest.linkTypes.find((l) => l.id === row.elementId) : undefined;
      const now = row.elementKind === 'object_type' ? access.types.get(row.elementId)?.type.displayName
        : row.elementKind === 'property' ? access.types.get(row.objectTypeId!)?.properties.get(row.elementId)?.property.displayName
          : row.elementKind === 'link_type' ? link?.forwardName
            : (access.manifest.metrics ?? []).find((m) => m.id === row.elementId)?.displayName;
      if (now !== row.name || (link !== undefined && row.reverseName !== null && link.reverseName !== row.reverseName)) continue;
      await personalNameRepo.remove(db, row.id);
      await event('personal_name_adopted', 'personal_name', row.id, { element_id: row.elementId });
    }
    for (const row of (await personalSetRepo.mine(db, membershipId)).filter((r) => r.proposedApiName !== null)) {
      const own = await readOwnLayer(db, membershipId);
      const entry = own.sets.find((s) => s.row.id === row.id);
      const definition = entry?.set === undefined ? undefined : own.setDefinitions.get(entry.set.id);
      const typeId = definition === undefined ? undefined : setTypeOf(definition);
      if (typeId === undefined || organisationProperty(access, typeId, row.proposedApiName!) === undefined) continue;
      await personalSetRepo.remove(db, row.id);
      await event('personal_set_adopted', 'personal_set', row.id, { object_set_id: row.objectSetId });
    }
  });
}
