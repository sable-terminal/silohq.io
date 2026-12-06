// Each person's own model, stage 6 (docs/siloPersonalModel.doc.md): sharing and proposing.
//
// - A calculation or metric of theirs is shared with a colleague, a team (everyone in it and in the teams within it) or
//   everyone in the organisation (ontology.personal_shares), each of whom may copy it into their own model, theirs to
//   change: checked as anything they make is (its inputs visible to them in full), a metric bringing the calculations it
//   reads. Stopping a share leaves copies as they are. What may be shared with whom is the organisation's sharing policy,
//   as for views: checked when shared and whenever it is read, so a share a stricter policy forbids gives nothing.
// - A source of their own data is shared by workspace (its marking shared, its connection granted); it is listed here.
// - A metric is proposed to the organisation: a working branch, the metric put on it by the organisation's API names, and
//   the usual proposal, decided and merged as any is. Once main has it, the person's gives way (layOwn leaves it out at
//   once; reading their model removes it), and their name for it stays as their name for the organisation's metric.

import type { z } from 'zod';
import type { listMyShares, sharedWithMeView } from '../../contracts/compile/personalModel.contract.ts';
import { putMetric } from '../../contracts/ontology/element.contract.ts';
import { openBranch, submitProposal } from '../../contracts/ontology/proposal.contract.ts';
import type { PersonalMetricDefinition } from '../../contracts/compile/personalModel.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { PersonalShare } from '../../models/ontology/index.model.ts';
import type { Queryable } from '../../repos/base.repo.ts';
import { personalMetricRepo, personalNameRepo, personalPropertyRepo, personalShareRepo } from '../../repos/ontology/index.repo.ts';
import { recipientOf, type ShareRecipient } from '../../repos/ontology/personalShare.repo.ts';
import { scopeRepo } from '../../repos/iam/index.repo.ts';
import { effectivePolicy, permitted, type EffectivePolicy } from '../workspace/sharing.service.ts';
import { personalSourceRepo } from '../../repos/workspace/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordCompileEvent } from '../executor/events.service.ts';
import type { ReaderAccess } from '../planner/access.service.ts';
import type { CompileDeps } from './compile.service.ts';
import { apiNameFrom, calculationOf, metricDefinitionOf } from './ownModel.service.ts';
import { accessNow, calculationView, metricView, saveMyCalculationNow, saveMyMetricNow } from './personalModel.service.ts';

function person(ctx: HandlerContext, what: string): { organisationId: string; membershipId: string } {
  const { organisationId, membershipId } = ctx.request;
  if (organisationId === undefined || membershipId === undefined) {
    throw new AppError('forbidden', `${what} is done by a person, never a service principal`, { code: 'compile.person_required' });
  }
  return { organisationId, membershipId };
}

/** Whether the sharer's sharing policy, as it stands now, still lets this share give anything (a cache per sharer). */
function policyOf(db: Queryable, organisationId: string) {
  const policies = new Map<string, Promise<EffectivePolicy>>();
  return async (r: PersonalShare): Promise<boolean> => {
    if (!policies.has(r.membershipId)) policies.set(r.membershipId, effectivePolicy(db, organisationId, r.membershipId));
    return permitted(db, r.membershipId, recipientOf(r), await policies.get(r.membershipId)!);
  };
}

/** The live shares that reach a person and that their sharers' policies still allow: one per element, theirs alone first. */
export async function sharesReaching(db: Queryable, organisationId: string, membershipId: string): Promise<PersonalShare[]> {
  const allowed = policyOf(db, organisationId);
  const out = new Map<string, PersonalShare>();
  const all = await personalShareRepo.reaching(db, membershipId);
  // Shared with them by name before a team's or everyone's.
  for (const r of [...all.filter((x) => x.sharedWith !== null), ...all.filter((x) => x.sharedWith === null)]) {
    const key = `${r.elementKind}:${r.elementId}`;
    if (!out.has(key) && await allowed(r)) out.set(key, r);
  }
  return [...out.values()];
}

/** Something shared with the reader, in their view: a calculation or metric they may copy, a source they read now. */
async function withMeView(db: Queryable, r: PersonalShare, access: ReaderAccess | undefined): Promise<z.output<typeof sharedWithMeView> | undefined> {
  const base = { id: r.id, elementKind: r.elementKind, elementId: r.elementId, from: r.membershipId, via: recipientOf(r), createdAt: r.createdAt };
  if (r.elementKind === 'calculation') {
    const row = await personalPropertyRepo.findById(db, r.elementId);
    const view = row === undefined ? undefined : calculationView(row, access);
    if (row === undefined || view === undefined) return undefined;
    return { ...base, name: row.name, objectTypeId: row.objectTypeId, says: view.says, usable: view.usable,
      why: view.usable ? null : 'It reads something you cannot see in full, so it cannot be yours.' };
  }
  if (r.elementKind === 'metric') {
    const row = await personalMetricRepo.findById(db, r.elementId);
    const definition = row === undefined ? undefined : metricDefinitionOf(row);
    if (row === undefined || definition === undefined) return undefined;
    const usable = access?.types.has(row.objectTypeId) === true;
    return { ...base, name: row.name, objectTypeId: row.objectTypeId, says: definition.description, usable,
      why: usable ? null : 'It measures a kind of thing you cannot see.' };
  }
  const source = await personalSourceRepo.findById(db, r.elementId);
  // Removed, or given to the organisation (no longer someone's own data to share).
  if (source === undefined || source.status === 'removed' || source.status === 'given') return undefined;
  const typeId = source.objectTypeIds.find((id) => access?.types.has(id) === true) ?? source.objectTypeIds[0] ?? null;
  const readable = source.objectTypeIds.some((id) => access?.types.has(id) === true);
  return { ...base, name: source.name, objectTypeId: typeId, says: null, usable: readable, why: readable ? null : 'Not readable for you just now.' };
}

export async function listMySharesNow(deps: CompileDeps, ctx: HandlerContext): Promise<z.output<typeof listMyShares.response>> {
  const me = person(ctx, 'reading your shares');
  const access = await accessNow(deps, ctx).catch(() => undefined);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const allowed = policyOf(db, me.organisationId);
    const made = [];
    for (const r of await personalShareRepo.madeBy(db, me.membershipId)) {
      made.push({ id: r.id, elementKind: r.elementKind, elementId: r.elementId, to: recipientOf(r), state: await allowed(r) ? 'live' as const : 'forbidden_by_policy' as const,
        createdAt: r.createdAt });
    }
    const withMe = [];
    for (const r of await sharesReaching(db, me.organisationId, me.membershipId)) {
      const view = await withMeView(db, r, access);
      if (view !== undefined) withMe.push(view);
    }
    return { made, withMe };
  }, { readOnly: true });
}

/** Whom a share names, in words for a refusal. */
const whom = (to: ShareRecipient) => (to.kind === 'membership' ? 'that person' : to.kind === 'scope' ? 'that team' : 'everyone in the organisation');

/** The sharer's policy refuses this recipient (as a view share is refused), saying so. */
export async function demandSharingPolicy(db: Queryable, organisationId: string, sharer: string, to: ShareRecipient): Promise<void> {
  if (!await permitted(db, sharer, to, await effectivePolicy(db, organisationId, sharer))) {
    throw new AppError('forbidden', `your organisation's sharing policy does not let you share with ${whom(to)}`, { code: 'compile.share_forbidden_by_policy' });
  }
}

export async function shareMyElementNow(deps: CompileDeps, ctx: HandlerContext, input: { elementKind: 'calculation' | 'metric'; elementId: string; to: ShareRecipient })
  : Promise<{ shareId: string; shared: boolean }> {
  const me = person(ctx, 'sharing from your own model');
  const { to } = input;
  if (to.kind === 'membership' && to.membershipId === me.membershipId) throw new AppError('validation', 'it is yours already', { code: 'compile.share_self' });
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = input.elementKind === 'calculation' ? await personalPropertyRepo.findById(db, input.elementId) : await personalMetricRepo.findById(db, input.elementId);
    if (row === undefined || row.membershipId !== me.membershipId) throw new AppError('not_found', `you have no ${input.elementKind} by that id`, { code: 'compile.element_unknown' });
    const live = await personalShareRepo.live(db, input.elementKind, input.elementId, to);
    if (live !== undefined) return { shareId: live.id, shared: false };
    if (to.kind === 'scope' && (await scopeRepo.findById(db, to.scopeId)) === undefined) throw new AppError('not_found', 'no such team', { code: 'compile.member_unknown' });
    await demandSharingPolicy(db, me.organisationId, me.membershipId, to);
    const share = await personalShareRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, membershipId: me.membershipId, elementKind: input.elementKind, elementId: input.elementId,
      sharedWith: to.kind === 'membership' ? to.membershipId : null, sharedWithScopeId: to.kind === 'scope' ? to.scopeId : null, organisationWide: to.kind === 'organisation',
    }).catch((error: unknown) => {
      // The one key that can fail is the colleague's: no such member of this organisation.
      if (error instanceof Error && /foreign key|violates/i.test(error.message)) throw new AppError('not_found', 'no such person', { code: 'compile.member_unknown' });
      throw error;
    });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_element_shared', { kind: input.elementKind, to: to.kind },
      { resource: { type: `personal_${input.elementKind}`, id: input.elementId }, ...(to.kind === 'membership' ? { subjectMembershipId: to.membershipId } : {}) });
    return { shareId: share.id, shared: true };
  });
}

export async function removeMyShareNow(deps: CompileDeps, ctx: HandlerContext, shareId: string): Promise<{ removed: boolean }> {
  const me = person(ctx, 'stopping a share');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const share = await personalShareRepo.findById(db, shareId);
    if (share === undefined || share.membershipId !== me.membershipId || share.revokedAt !== null) return { removed: false };
    if (share.elementKind === 'source') throw new AppError('conflict', 'a source of your own data is stopped from its source', { code: 'compile.share_source' });
    await personalShareRepo.update(db, share.id, { revokedAt: new Date().toISOString() });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_element_unshared', { kind: share.elementKind },
      { resource: { type: `personal_${share.elementKind}`, id: share.elementId }, ...(share.sharedWith === null ? {} : { subjectMembershipId: share.sharedWith }) });
    return { removed: true };
  });
}

/** Saves under the name, or the name with "(copy)" where they have something called that already. */
async function underItsName<T>(save: (name: string) => Promise<T>, name: string): Promise<T> {
  try {
    return await save(name);
  } catch (error) {
    if (error instanceof AppError && error.code === 'compile.name_taken') return save(`${name} (copy)`.slice(0, 200));
    throw error;
  }
}

export async function copySharedElementNow(deps: CompileDeps, ctx: HandlerContext, shareId: string)
  : Promise<{ elementKind: 'calculation' | 'metric'; id: string; name: string }> {
  const me = person(ctx, 'copying into your own model');
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    // A share that reaches them now (by name, through a team of theirs, or to everyone) and that its sharer's policy allows.
    const share = (await sharesReaching(db, me.organisationId, me.membershipId)).find((x) => x.id === shareId);
    if (share === undefined) return undefined;
    const calculation = share.elementKind === 'calculation' ? await personalPropertyRepo.findById(db, share.elementId) : undefined;
    const metric = share.elementKind === 'metric' ? await personalMetricRepo.findById(db, share.elementId) : undefined;
    // The sharer's calculations a metric reads, copied with it.
    const theirs = metric === undefined ? [] : await personalPropertyRepo.mine(db, metric.membershipId);
    return { share, calculation, metric, theirs };
  }, { readOnly: true });
  if (found === undefined || found.share.elementKind === 'source') throw new AppError('not_found', 'nothing shared with you by that id', { code: 'compile.share_unknown' });
  if (found.calculation !== undefined) {
    const c = calculationOf(found.calculation);
    if (c === undefined) throw new AppError('conflict', 'it no longer reads as a calculation', { code: 'compile.share_unreadable' });
    const made = await underItsName((name) => saveMyCalculationNow(deps, ctx, { objectTypeId: found.calculation!.objectTypeId, name, recipe: c.recipe as never }), found.calculation.name);
    await copied(deps, ctx, found.share);
    return { elementKind: 'calculation', id: made.id, name: made.name };
  }
  const metric = found.metric;
  const definition = metric === undefined ? undefined : metricDefinitionOf(metric);
  if (metric === undefined || definition === undefined) throw new AppError('conflict', 'it no longer reads as a metric', { code: 'compile.share_unreadable' });
  // Each of the sharer's calculations it reads becomes one of theirs, and the metric reads their copy.
  let text = JSON.stringify(definition);
  for (const c of found.theirs.filter((x) => text.includes(x.id))) {
    const recipe = calculationOf(c);
    if (recipe === undefined) throw new AppError('conflict', `it reads ${c.name}, which no longer reads as a calculation`, { code: 'compile.share_unreadable' });
    const mine = await underItsName((name) => saveMyCalculationNow(deps, ctx, { objectTypeId: c.objectTypeId, name, recipe: recipe.recipe as never }), c.name);
    text = text.replaceAll(c.id, mine.id);
  }
  const made = await underItsName((name) => saveMyMetricNow(deps, ctx, { objectTypeId: metric.objectTypeId, name, definition: JSON.parse(text) as PersonalMetricDefinition }), metric.name);
  await copied(deps, ctx, found.share);
  return { elementKind: 'metric', id: made.id, name: made.name };
}

async function copied(deps: CompileDeps, ctx: HandlerContext, share: PersonalShare): Promise<void> {
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_element_copied',
    { kind: share.elementKind }, { resource: { type: `personal_${share.elementKind}`, id: share.elementId } }));
}

// ----------------------------------------------------------------------------- proposing a metric

export async function proposeMyMetricNow(deps: CompileDeps, ctx: HandlerContext, metricId: string): Promise<{ proposalId: string; apiName: string }> {
  const me = person(ctx, 'proposing to the organisation');
  const access = await accessNow(deps, ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => personalMetricRepo.findById(db, metricId), { readOnly: true });
  if (row === undefined || row.membershipId !== me.membershipId) throw new AppError('not_found', 'you have no metric by that id', { code: 'compile.metric_unknown' });
  if (row.proposalId !== null) throw new AppError('conflict', 'it is proposed already: its proposal is being decided', { code: 'compile.metric_proposed' });
  const definition = metricDefinitionOf(row);
  const type = access.types.get(row.objectTypeId);
  if (definition === undefined || type === undefined) throw new AppError('conflict', 'it measures something you can no longer see', { code: 'compile.metric_unreadable' });
  // By the organisation's API names: a metric reading a calculation of their own waits for that calculation.
  const apiNameOf = (identityId: string) => {
    const p = type.properties.get(identityId);
    if (p === undefined) throw new AppError('conflict', 'it reads a calculation of your own: the organisation would need that calculation first', { code: 'compile.propose_calculation_first' });
    return p.property.apiName;
  };
  const conditions = (list: PersonalMetricDefinition['where']) => list.map((c) => ({ property: apiNameOf(c.propertyIdentityId), op: c.op, ...(c.value === undefined ? {} : { value: c.value }) }));
  const apiName = apiNameFrom(row.name, new Set((access.manifest.metrics ?? []).map((m) => m.apiName)));
  const body = {
    displayName: row.name, ...(definition.description === null ? {} : { description: definition.description }), objectType: type.type.apiName, measure: definition.measure,
    ...(definition.propertyIdentityId === null ? {} : { property: apiNameOf(definition.propertyIdentityId) }),
    where: conditions(definition.where), share: conditions(definition.share), unit: definition.unit, better: definition.better, target: definition.target,
    ...(definition.timePropertyIdentityId === null ? {} : { timeProperty: apiNameOf(definition.timePropertyIdentityId) }),
  };
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const branch = await deps.services.call(openBranch, { body: { name: `metric ${apiName} ${uuidv7().slice(-8)}`.slice(0, 100) } }, { ...options, idempotencyKey: uuidv7() });
  await deps.services.call(putMetric, { params: { branchId: branch.id, apiName }, body }, { ...options, idempotencyKey: uuidv7() });
  const proposal = await deps.services.call(submitProposal, {
    params: { branchId: branch.id }, body: { title: `Metric: ${row.name}`, description: 'Proposed from its maker\'s own model, where they use it now.' },
  }, { ...options, idempotencyKey: uuidv7() });
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await personalMetricRepo.update(db, row.id, { proposalId: proposal.id, proposedApiName: apiName });
    await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_metric_proposed', { proposal_id: proposal.id }, { resource: { type: 'personal_metric', id: row.id } });
  });
  return { proposalId: proposal.id, apiName };
}

/**
 * Their proposed metrics that main now has give way to the organisation's: removed from their model, their name kept as
 * their name for the organisation's metric where it differs. Run as they read their model.
 */
export async function adoptMergedMetrics(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess | undefined): Promise<void> {
  const { membershipId, organisationId } = ctx.request;
  if (membershipId === undefined || organisationId === undefined || access === undefined) return;
  const organisation = new Map((access.manifest.metrics ?? []).map((m) => [m.apiName, m]));
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    for (const row of (await personalMetricRepo.mine(db, membershipId)).filter((r) => r.proposedApiName !== null && organisation.has(r.proposedApiName))) {
      const theirs = organisation.get(row.proposedApiName!)!;
      if (theirs.displayName !== row.name && (await personalNameRepo.mine(db, membershipId)).every((n) => n.elementKind !== 'metric' || n.elementId !== theirs.id)) {
        await personalNameRepo.insert(db, { id: uuidv7(), organisationId, membershipId, elementKind: 'metric', elementId: theirs.id, name: row.name });
      }
      await personalMetricRepo.remove(db, row.id);
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_metric_adopted', { metric_id: theirs.id }, { resource: { type: 'personal_metric', id: row.id } });
    }
  });
}
