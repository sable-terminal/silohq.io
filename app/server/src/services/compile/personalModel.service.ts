// Each person's own model, stage 1 (docs/siloPersonalModel.doc.md; contracts/compile/personalModel.contract.ts):
// their own names for the organisation's types and properties, and administrators' reads of it. Kept in
// ontology.personal_*; served by compile, which lays the names over the reader's vocabulary (vocabulary.service.ts).
//
// - A name is given only to what the person may see now: the reader's access (under their markings, field policies and
//   connections) is worked out first, so a name never reveals or reaches an element outside it.
// - An administrator's read is decided by policy over the person (member.model_read, organisation-wide or on a scope
//   they belong to), recorded in the audit log naming the person, and kept for the person to see.
// - personal_name_set and personal_name_removed name the element's kind, never the words.

import type { z } from 'zod';
import type { PersonalNameView, readMemberModel, readMyModel, setMyName } from '../../contracts/compile/personalModel.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { PersonalName } from '../../models/ontology/index.model.ts';
import { personalModelReadRepo, personalNameRepo } from '../../repos/ontology/index.repo.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { isRefusal, readerAccess } from '../planner/access.service.ts';
import { activeVersion, manifestOf } from '../planner/manifests.service.ts';
import { recordCompileEvent } from '../executor/events.service.ts';
import type { CompileDeps } from './compile.service.ts';

/** How many of the administrators' reads a person is shown. */
const READS_SHOWN = 50;

const view = (n: PersonalName): PersonalNameView => ({
  id: n.id, elementKind: n.elementKind, elementId: n.elementId, objectTypeId: n.objectTypeId, name: n.name, pluralName: n.pluralName, updatedAt: n.updatedAt,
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

export async function readMyModelNow(deps: CompileDeps, ctx: HandlerContext): Promise<z.output<typeof readMyModel.response>> {
  const me = person(ctx, 'reading your own model');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    names: (await personalNameRepo.mine(db, me.membershipId)).map(view),
    reads: (await personalModelReadRepo.latestFor(db, me.membershipId, READS_SHOWN)).map((r) => ({ readByName: r.readByName, readAt: r.readAt })),
  }), { readOnly: true });
}

/** The organisation's name for what is being named, from the reader's access now; refused if they may not see it. */
async function organisationNameOf(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof setMyName.body>): Promise<string> {
  const call = callOf(ctx);
  const manifest = await manifestOf(plannerDeps(deps), call, (await activeVersion(plannerDeps(deps), call)).id);
  const access = await readerAccess(plannerDeps(deps), call, manifest);
  if (isRefusal(access)) throw new AppError('forbidden', access.reason, { code: access.code });
  const type = access.types.get(input.elementKind === 'object_type' ? input.elementId : input.objectTypeId!);
  if (type === undefined) throw new AppError('not_found', 'that type is not one you can see', { code: 'compile.element_unknown' });
  if (input.elementKind === 'object_type') return type.type.displayName;
  const property = type.properties.get(input.elementId);
  if (property === undefined) throw new AppError('not_found', 'that type has no property you can see by that id', { code: 'compile.element_unknown' });
  return property.property.displayName;
}

export async function setMyNameNow(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof setMyName.body>): Promise<PersonalNameView> {
  const me = person(ctx, 'naming something in your own model');
  const theirs = await organisationNameOf(deps, ctx, input);
  if (input.name.toLowerCase() === theirs.toLowerCase() && input.pluralName === undefined) {
    throw new AppError('validation', 'that is already its name: give it a different one, or remove yours', { code: 'compile.name_unchanged' });
  }
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const before = await personalNameRepo.findByMembershipIdAndElementKindAndElementId(db, {
        organisationId: me.organisationId, membershipId: me.membershipId, elementKind: input.elementKind, elementId: input.elementId,
      });
      const row = before !== undefined
        ? (await personalNameRepo.update(db, before.id, { name: input.name, pluralName: input.pluralName ?? null }))!
        : await personalNameRepo.insert(db, {
          id: uuidv7(), organisationId: me.organisationId, membershipId: me.membershipId, elementKind: input.elementKind, elementId: input.elementId,
          objectTypeId: input.objectTypeId ?? null, name: input.name, pluralName: input.pluralName ?? null,
        });
      await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_name_set', { element_kind: input.elementKind, replaced: before !== undefined },
        { resource: { type: 'personal_name', id: row.id } });
      return view(row);
    });
  } catch (error) {
    const mapped = isAppError(error) ? error : fromDatabaseError(error);
    if (mapped.category === 'conflict') {
      throw new AppError('conflict', input.elementKind === 'property' ? 'you already call another property of this type that' : 'you already call another type that', { code: 'compile.name_taken' });
    }
    throw mapped;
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
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      if (someoneElse) {
        await personalModelReadRepo.insert(db, { id: uuidv7(), organisationId: me.organisationId, membershipId, readBy: me.membershipId });
        await recordCompileEvent(db, ctx.request, ctx.correlationId, 'personal_model_read', {},
          { resource: { type: 'membership', id: membershipId }, subjectMembershipId: membershipId });
      }
      return { names: (await personalNameRepo.mine(db, membershipId)).map(view) };
    });
  } catch (error) {
    const mapped = isAppError(error) ? error : fromDatabaseError(error);
    // The only constraint the read can break is its person's: one not of this organisation.
    if (mapped.category === 'conflict') throw new AppError('not_found', 'no such member', { code: 'compile.member_unknown' });
    throw mapped;
  }
}
