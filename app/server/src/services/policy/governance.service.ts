// Markings, clearances and field policies (spec 57.4, 57.7, 58.2 to 58.4, 58.9, 58.10).
//
// - Markings are the organisation's own (Silo ships none) and created organisation-wide
//   (marking.manage). Retired, never deleted.
// - A direct marking narrows access at once. A super admin applies any marking; an admin
//   applies one only to a connection owned within their subtree and only a marking they
//   satisfy themselves (spec 58.10). Removing one is a declassification Action (58.9),
//   decided by declassificationDecision (declassification.service.ts).
// - Clearances are granted and revoked organisation-wide only (clearance.grant: super
//   admin, never delegable), for classification and compartment markings; a purpose is
//   satisfied by a purpose session instead (purposes.service.ts).
// - Field policies deny, mask or redact a source field or a property for an audience,
//   resolved before any plan exists (57.4). Managed with marking.manage (the spec names no
//   permission of their own), at their audience's scope or organisation-wide.
// - A person's own marking (their own model, stage 5): one per source of theirs, held by them alone from the moment
//   it is made. No administrator grants, revokes or retires it, and it is not listed with the organisation's; its
//   owner applies it to their own Silo only. Ended by its owner (the source removed), it is held by nobody.

import { declassifierMembershipRepo } from '../../repos/gov/index.repo.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { MARKABLE } from '../../contracts/policy/governance.contract.ts';
import { clearanceRepo, markingRepo, resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { connectionGrantRepo, fieldPolicyRepo, membershipRepo, objectTypeMarkingRepo, organisationRepo, scopeRepo, servicePrincipalRepo } from '../../repos/iam/index.repo.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { contributingObjectRepo } from '../../repos/ontology/index.repo.ts';
import type { Clearance } from '../../models/gov/clearance.model.ts';
import type { Marking } from '../../models/gov/marking.model.ts';
import type { FieldPolicy } from '../../models/iam/fieldPolicy.model.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import {
  actorOf, auditActorOf, contextOf, demand, isUniqueViolation, may, membershipOf, recordPolicyEvent, requireActor, type AdminDeps,
} from './deps.service.ts';
import { markingsByResource, type Subject } from './policy.service.ts';

const tx = <T>(deps: AdminDeps, subject: Subject, work: (db: Queryable) => Promise<T>): Promise<T> =>
  inTransaction(deps.databases.pool('control'), contextOf(subject.actor), work);

const event = (ctx: HandlerContext, subject: Subject) => ({
  organisationId: subject.actor.organisationId, correlationId: ctx.correlationId, actor: auditActorOf(subject.actor),
});

// ----------------------------------------------------------------------------- markings

export async function createMarking(deps: AdminDeps, ctx: HandlerContext, input: { name: string; kind: Marking['kind'];
  rank?: number | undefined; description: string }): Promise<Marking> {
  const subject = await requireActor(deps, ctx);
  const actor = membershipOf(subject);
  await demand(deps, ctx, subject, 'marking.manage', { organisationWide: true });
  try {
    return await tx(deps, subject, async (db) => {
      const row = await markingRepo.insert(db, {
        id: uuidv7(), organisationId: subject.actor.organisationId, name: input.name, kind: input.kind, rank: input.rank ?? null,
        description: input.description, createdBy: actor,
      });
      await recordPolicyEvent(db, { ...event(ctx, subject), event: 'marking_created', resource: { type: 'marking', id: row.id }, detail: { kind: row.kind } });
      return row;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError('conflict', 'a marking with that name exists', { code: 'marking.name_taken' });
    throw error;
  }
}

/** Every marking for those who manage them; for anyone else, only the markings they satisfy (spec 58.3: shown to holders). */
export async function listMarkings(deps: AdminDeps, ctx: HandlerContext, includeRetired: boolean): Promise<Marking[]> {
  const subject = await requireActor(deps, ctx);
  const markings = await tx(deps, subject, (db) => markingRepo.list(db, includeRetired));
  // A person's own markings are theirs: listed to their owner alone, never with the organisation's.
  const own = (m: Marking) => m.ownerMembershipId === null || m.ownerMembershipId === subject.actor.membershipId;
  if (await may(deps, subject, 'marking.manage')) return markings.filter((m) => m.ownerMembershipId === null);
  return markings.filter((m) => subject.satisfied.has(m.id) && own(m));
}

export async function retireMarking(deps: AdminDeps, ctx: HandlerContext, markingId: string): Promise<Marking> {
  const subject = await requireActor(deps, ctx);
  await demand(deps, ctx, subject, 'marking.manage', { organisationWide: true });
  return tx(deps, subject, async (db) => {
    const marking = await markingRepo.findById(db, markingId);
    if (!marking) throw new AppError('not_found', 'no such marking', { code: 'marking.not_found' });
    if (marking.ownerMembershipId !== null) throw ownMarking();
    if (marking.retiredAt !== null) return marking;
    const row = (await markingRepo.update(db, markingId, { retiredAt: new Date().toISOString(), version: marking.version + 1 }))!;
    await recordPolicyEvent(db, { ...event(ctx, subject), event: 'marking_retired', resource: { type: 'marking', id: markingId } });
    return row;
  });
}

type Markable = (typeof MARKABLE)[number];

export async function applyMarking(deps: AdminDeps, ctx: HandlerContext, input: { markingId: string; resource: { type: Markable; id: string } })
  : Promise<{ markingId: string; resource: { type: Markable; id: string }; applied: boolean }> {
  const subject = await requireActor(deps, ctx);
  const actor = membershipOf(subject);
  const { type, id } = input.resource;
  const marking = await tx(deps, subject, (db) => markingRepo.findById(db, input.markingId));
  if (!marking || marking.retiredAt !== null) throw new AppError('not_found', 'no such marking', { code: 'marking.not_found' });
  if (marking.ownerMembershipId !== null) {
    // A person's own marking: by its owner, on a Silo of their own or a connection of theirs that has fed none of the
    // organisation's kinds of thing, and nowhere else (it would hide the organisation's).
    const theirs = marking.ownerMembershipId === actor && await tx(deps, subject, async (db) => {
      if (type === 'silo') return (await siloRepo.findById(db, id))?.ownerMembershipId === actor;
      if (type !== 'connection') return false;
      const facts = await connectionGrantRepo.connectionFacts(db, id);
      return facts?.owningMembershipId === actor && facts.status !== 'revoked' && (await contributingObjectRepo.sourceObjectsOf(db, id)).length === 0;
    });
    if (!theirs) {
      throw new AppError('forbidden', 'a person\'s own marking is applied by them, to a Silo of their own or a connection of theirs that feeds nothing of the organisation\'s',
        { code: 'marking.own_marking' });
    }
  } else if (!await may(deps, subject, 'marking.manage', { organisationWide: true })) {
    // An admin: a connection owned within their subtree, and a marking they hold (spec 58.10).
    const facts = type === 'connection' ? await tx(deps, subject, (db) => connectionGrantRepo.connectionFacts(db, id)) : undefined;
    if (facts === undefined) await demand(deps, ctx, subject, 'marking.manage', { organisationWide: true });
    else await demand(deps, ctx, subject, 'marking.manage', { scopeId: facts.owningScopeId });
    if (marking.kind === 'purpose' || !subject.satisfied.has(marking.id)) {
      throw new AppError('forbidden', 'an admin applies only a marking they hold', { code: 'marking.not_held' });
    }
  }
  return tx(deps, subject, async (db) => {
    const existing = (await markingsByResource(db, type, [id])).get(id) ?? [];
    if (existing.includes(input.markingId)) return { markingId: input.markingId, resource: input.resource, applied: false };
    if (type === 'object_type') {
      await objectTypeMarkingRepo.insert(db, { organisationId: subject.actor.organisationId, objectTypeId: id, markingId: input.markingId, appliedBy: actor });
    } else {
      await resourceMarkingRepo.insert(db, {
        id: uuidv7(), organisationId: subject.actor.organisationId, markingId: input.markingId, appliedBy: actor, [`${camel(type)}Id`]: id,
      });
    }
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: type === 'object_type' ? 'object_type_marking_changed' : 'resource_marking_changed',
      resource: { type, id }, detail: { marking_id: input.markingId, change: 'applied' },
    });
    return { markingId: input.markingId, resource: input.resource, applied: true };
  });
}

const camel = (snake: string): string => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** The object view's banner (34.2): the markings on a type and on the properties shown, their own and their fields'. */
export async function markingBanner(deps: AdminDeps, ctx: HandlerContext, body: { objectTypeId: string; propertyIds: string[] })
  : Promise<{ markings: { id: string; name: string; kind: Marking['kind'] }[] }> {
  const subject = await requireActor(deps, ctx);
  return tx(deps, subject, async (db) => {
    const ids = new Set<string>();
    for (const list of (await markingsByResource(db, 'object_type', [body.objectTypeId])).values()) for (const id of list) ids.add(id);
    for (const list of (await markingsByResource(db, 'property', body.propertyIds)).values()) for (const id of list) ids.add(id);
    for (const m of await resourceMarkingRepo.mappedFieldMarkings(db, body.propertyIds)) ids.add(m.markingId);
    const order = { classification: 0, compartment: 1, purpose: 2 } as const;
    const markings = (await markingRepo.list(db, false)).filter((m) => ids.has(m.id))
      .sort((a, b) => order[a.kind] - order[b.kind] || (b.rank ?? 0) - (a.rank ?? 0) || a.name.localeCompare(b.name));
    return { markings: markings.map((m) => ({ id: m.id, name: m.name, kind: m.kind })) };
  });
}

export async function listResourceMarkings(deps: AdminDeps, ctx: HandlerContext, resource: { type: Markable; id: string }): Promise<string[]> {
  const subject = await requireActor(deps, ctx);
  return (await tx(deps, subject, (db) => markingsByResource(db, resource.type, [resource.id]))).get(resource.id) ?? [];
}

// ----------------------------------------------------------------------------- clearances

export async function grantClearance(deps: AdminDeps, ctx: HandlerContext, input: { markingId: string;
  holder: { kind: 'membership' | 'service_principal'; id: string }; expiresAt?: string | undefined }): Promise<Clearance> {
  const subject = await requireActor(deps, ctx);
  const granter = membershipOf(subject);
  await demand(deps, ctx, subject, 'clearance.grant', { organisationWide: true });
  return tx(deps, subject, async (db) => {
    const marking = await markingRepo.findById(db, input.markingId);
    if (!marking || marking.retiredAt !== null) throw new AppError('not_found', 'no such marking', { code: 'marking.not_found' });
    if (marking.ownerMembershipId !== null) throw ownMarking();
    if (marking.kind === 'purpose') {
      throw new AppError('validation', 'a purpose is not cleared: grant eligibility to declare it (spec 58.5)', { code: 'clearance.purpose_marking' });
    }
    const membership = input.holder.kind === 'membership';
    if (membership ? (await membershipRepo.findById(db, input.holder.id))?.status !== 'active' : !await servicePrincipalRepo.findById(db, input.holder.id)) {
      throw new AppError('not_found', 'no such holder', { code: 'clearance.holder_not_found' });
    }
    const live = (await clearanceRepo.list(db, membership ? { membershipId: input.holder.id, markingId: input.markingId } : { markingId: input.markingId }))
      .find((c) => (membership ? c.membershipId : c.servicePrincipalId) === input.holder.id);
    if (live) return live;
    // Where the organisation requires it, a second person approves it before it clears anything.
    const pending = (await organisationRepo.findById(db, subject.actor.organisationId))?.clearanceSecondPerson === true;
    const row = await clearanceRepo.insert(db, {
      id: uuidv7(), organisationId: subject.actor.organisationId, membershipId: membership ? input.holder.id : null,
      servicePrincipalId: membership ? null : input.holder.id, markingId: marking.id, markingKind: marking.kind, grantedBy: granter,
      expiresAt: input.expiresAt ?? null, pending,
    });
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: pending ? 'clearance_requested' : 'clearance_granted', subjectMembershipId: row.membershipId, resource: { type: 'clearance', id: row.id },
      detail: { marking_id: marking.id, holder_kind: input.holder.kind, holder_id: input.holder.id },
    });
    return row;
  });
}

/** See approveClearance: someone holding clearance.grant who neither granted it nor holds it. */
export async function approveClearance(deps: AdminDeps, ctx: HandlerContext, clearanceId: string): Promise<Clearance> {
  const subject = await requireActor(deps, ctx);
  const approver = membershipOf(subject);
  await demand(deps, ctx, subject, 'clearance.grant', { organisationWide: true });
  return tx(deps, subject, async (db) => {
    const row = await clearanceRepo.findById(db, clearanceId);
    if (!row || row.revokedAt !== null) throw new AppError('not_found', 'no such clearance', { code: 'clearance.not_found' });
    if (!row.pending) return row;
    if (row.grantedBy === approver || row.membershipId === approver) {
      throw new AppError('forbidden', 'a second person approves a clearance: never the one who granted it, nor the one who holds it', { code: 'clearance.second_person' });
    }
    const approved = (await clearanceRepo.update(db, row.id, { pending: false, approvedBy: approver, approvedAt: new Date().toISOString() }))!;
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: 'clearance_approved', subjectMembershipId: row.membershipId, resource: { type: 'clearance', id: row.id },
      detail: { marking_id: row.markingId, granted_by: row.grantedBy },
    });
    return approved;
  });
}

export async function getClearanceRule(deps: AdminDeps, ctx: HandlerContext): Promise<{ secondPerson: boolean }> {
  const subject = await requireActor(deps, ctx);
  return tx(deps, subject, async (db) => ({ secondPerson: (await organisationRepo.findById(db, subject.actor.organisationId))?.clearanceSecondPerson === true }));
}

/** A super admin's switch (clearance.grant): from now, each clearance needs a second person; those held stand. */
export async function setClearanceRule(deps: AdminDeps, ctx: HandlerContext, secondPerson: boolean): Promise<{ secondPerson: boolean }> {
  const subject = await requireActor(deps, ctx);
  await demand(deps, ctx, subject, 'clearance.grant', { organisationWide: true });
  return tx(deps, subject, async (db) => {
    const organisation = (await organisationRepo.findById(db, subject.actor.organisationId))!;
    if (organisation.clearanceSecondPerson === secondPerson) return { secondPerson };
    await organisationRepo.update(db, organisation.id, { clearanceSecondPerson: secondPerson });
    await recordPolicyEvent(db, { ...event(ctx, subject), event: 'clearance_rule_changed', resource: { type: 'organisation', id: organisation.id }, detail: { second_person: secondPerson } });
    return { secondPerson };
  });
}

export async function revokeClearance(deps: AdminDeps, ctx: HandlerContext, clearanceId: string): Promise<Clearance> {
  const subject = await requireActor(deps, ctx);
  const revoker = membershipOf(subject);
  await demand(deps, ctx, subject, 'clearance.grant', { organisationWide: true });
  return tx(deps, subject, async (db) => {
    const before = await clearanceRepo.findById(db, clearanceId);
    if (!before) throw new AppError('not_found', 'no such clearance', { code: 'clearance.not_found' });
    if ((await markingRepo.findById(db, before.markingId))?.ownerMembershipId != null) throw ownMarking();
    if (before.revokedAt !== null) return before;
    const row = (await clearanceRepo.update(db, clearanceId, { revokedAt: new Date().toISOString(), revokedBy: revoker }))!;
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: 'clearance_revoked', subjectMembershipId: before.membershipId, resource: { type: 'clearance', id: clearanceId },
      detail: { marking_id: before.markingId },
    });
    return row;
  });
}

export async function listClearances(deps: AdminDeps, ctx: HandlerContext, filter: { membershipId?: string | undefined;
  markingId?: string | undefined }): Promise<Clearance[]> {
  const subject = await requireActor(deps, ctx);
  if (filter.membershipId === undefined || filter.membershipId !== subject.actor.membershipId) {
    await demand(deps, ctx, subject, 'clearance.grant', { organisationWide: true });
  }
  return tx(deps, subject, (db) => clearanceRepo.list(db, filter));
}

// ----------------------------------------------------------------------------- a person's own markings (stage 5)

const ownMarking = () => new AppError('forbidden', 'a person\'s own marking is theirs: they share it themselves, and nobody else grants, revokes or retires it',
  { code: 'marking.own_marking' });

/** See createOwnMarking: a compartment of theirs, and their clearance for it, in one transaction. */
export async function createOwnMarking(deps: AdminDeps, ctx: HandlerContext, sourceName: string): Promise<Marking> {
  const subject = await requireActor(deps, ctx);
  const owner = membershipOf(subject);
  const id = uuidv7();
  const named = (name: string) => tx(deps, subject, async (db) => {
    const row = await markingRepo.insert(db, {
      id, organisationId: subject.actor.organisationId, name, kind: 'compartment', rank: null, ownerMembershipId: owner,
      description: 'A person\'s own data, kept to them alone until they share it.', createdBy: owner,
    });
    const clearance = await clearanceRepo.insert(db, {
      id: uuidv7(), organisationId: subject.actor.organisationId, membershipId: owner, servicePrincipalId: null, markingId: id,
      markingKind: 'compartment', grantedBy: owner, expiresAt: null,
    });
    await recordPolicyEvent(db, { ...event(ctx, subject), event: 'marking_created', resource: { type: 'marking', id }, detail: { kind: 'compartment', own: true } });
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: 'clearance_granted', subjectMembershipId: owner, resource: { type: 'clearance', id: clearance.id },
      detail: { marking_id: id, holder_kind: 'membership', holder_id: owner },
    });
    return row;
  });
  const base = `Own data: ${sourceName}`.slice(0, 180);
  try {
    return await named(base);
  } catch (error) {
    // Another person's source of the same name: told apart by the end of this one's id.
    if (isUniqueViolation(error)) return named(`${base} (${id.slice(-6)})`);
    throw error;
  }
}

/** See endOwnMarking. Ending one already ended changes nothing. */
export async function endOwnMarking(deps: AdminDeps, ctx: HandlerContext, markingId: string): Promise<{ ended: boolean }> {
  const subject = await requireActor(deps, ctx);
  const owner = membershipOf(subject);
  return tx(deps, subject, async (db) => {
    const marking = await markingRepo.findById(db, markingId);
    if (!marking || marking.ownerMembershipId !== owner) throw new AppError('not_found', 'no such marking of yours', { code: 'marking.not_found' });
    const live = (await clearanceRepo.list(db, { markingId })).filter((c) => c.revokedAt === null);
    for (const c of live) {
      await clearanceRepo.update(db, c.id, { revokedAt: new Date().toISOString(), revokedBy: owner });
      await recordPolicyEvent(db, {
        ...event(ctx, subject), event: 'clearance_revoked', subjectMembershipId: c.membershipId, resource: { type: 'clearance', id: c.id }, detail: { marking_id: markingId },
      });
    }
    return { ended: live.length > 0 };
  });
}

type OwnHolder = { kind: 'membership' | 'scope'; id: string };

/** See shareOwnMarking: by the marking's owner, on a connection of theirs carrying it (or carrying it through its Silo). */
async function ownShareFacts(db: Queryable, owner: string, markingId: string, connectionId: string, holder: OwnHolder)
  : Promise<{ owningScopeId: string }> {
  const marking = await markingRepo.findById(db, markingId);
  if (!marking || marking.ownerMembershipId !== owner) throw new AppError('not_found', 'no such marking of yours', { code: 'marking.not_found' });
  const facts = await connectionGrantRepo.connectionFacts(db, connectionId);
  const carried = ((await markingsByResource(db, 'connection', [connectionId])).get(connectionId) ?? []).includes(markingId)
    || await (async () => {
      const silo = await siloRepo.findImportBySourceConnection(db, connectionId);
      return silo !== undefined && ((await markingsByResource(db, 'silo', [silo.id])).get(silo.id) ?? []).includes(markingId);
    })();
  if (facts?.owningMembershipId !== owner || facts.status === 'revoked' || !carried) {
    throw new AppError('forbidden', 'your own data is shared through a connection of yours carrying its marking', { code: 'marking.own_marking' });
  }
  const live = holder.kind === 'membership' ? (await membershipRepo.findById(db, holder.id))?.status === 'active'
    : (await scopeRepo.findById(db, holder.id)) !== undefined;
  if (!live) throw new AppError('not_found', holder.kind === 'membership' ? 'no such person' : 'no such team', { code: 'clearance.holder_not_found' });
  return { owningScopeId: facts.owningScopeId };
}

/** A clearance's or a grant's holder is this one. */
const holds = (holder: OwnHolder, row: { membershipId?: string | null; scopeId?: string | null; granteeMembershipId?: string | null; granteeScopeId?: string | null }) =>
  (holder.kind === 'membership' ? (row.membershipId ?? row.granteeMembershipId) === holder.id : (row.scopeId ?? row.granteeScopeId) === holder.id);

export async function shareOwnMarking(deps: AdminDeps, ctx: HandlerContext, markingId: string, input: { to: OwnHolder; connectionId: string })
  : Promise<{ shared: boolean }> {
  const subject = await requireActor(deps, ctx);
  const owner = membershipOf(subject);
  const { to } = input;
  if (to.kind === 'membership' && to.id === owner) return { shared: false };
  return tx(deps, subject, async (db) => {
    const { owningScopeId } = await ownShareFacts(db, owner, markingId, input.connectionId, to);
    let shared = false;
    const cleared = to.kind === 'membership'
      ? (await clearanceRepo.list(db, { membershipId: to.id, markingId })).some((c) => c.revokedAt === null)
      : (await clearanceRepo.liveForScope(db, to.id, markingId)) !== undefined;
    if (!cleared) {
      // A team holds it as one: everyone in it, and in the teams within it, now and as they join.
      const row = await clearanceRepo.insert(db, {
        id: uuidv7(), organisationId: subject.actor.organisationId, membershipId: to.kind === 'membership' ? to.id : null, servicePrincipalId: null,
        scopeId: to.kind === 'scope' ? to.id : null, markingId, markingKind: 'compartment', grantedBy: owner, expiresAt: null,
      });
      await recordPolicyEvent(db, {
        ...event(ctx, subject), event: 'clearance_granted', subjectMembershipId: to.kind === 'membership' ? to.id : null, resource: { type: 'clearance', id: row.id },
        detail: { marking_id: markingId, holder_kind: to.kind, holder_id: to.id, own: true },
      });
      shared = true;
    }
    const granted = (await connectionGrantRepo.listForConnection(db, input.connectionId, false)).some((g) => holds(to, g));
    if (!granted) {
      // Granted as any owner grants their connection: from the part of the organisation it belongs to, to someone (or a
      // team) in it.
      const grant = await connectionGrantRepo.insert(db, {
        id: uuidv7(), organisationId: subject.actor.organisationId, grantedBy: owner, connectionId: input.connectionId, access: 'read',
        granteeMembershipId: to.kind === 'membership' ? to.id : null, granteeScopeId: to.kind === 'scope' ? to.id : null, granteeRoleId: null,
        granteeServicePrincipalId: null, grantedAtScopeId: owningScopeId, includeDescendants: true, expiresAt: null,
      }).catch((error: unknown) => {
        if ((error as { code?: string }).code === '42501') {
          throw new AppError('forbidden', `${to.kind === 'membership' ? 'they are' : 'that team is'} outside the part of the organisation it belongs to, so it cannot be shared with ${to.kind === 'membership' ? 'them' : 'it'}`,
            { code: 'marking.own_share_outside', details: { refusal: String((error as Error).message).slice(0, 200) } });
        }
        throw error;
      });
      await recordPolicyEvent(db, {
        ...event(ctx, subject), event: 'connection_granted', subjectMembershipId: to.kind === 'membership' ? to.id : null, resource: { type: 'connection', id: input.connectionId },
        detail: { grant_id: grant.id, grantee_kind: to.kind, grantee_id: to.id, access: 'read', include_descendants: true, own: true },
      });
      shared = true;
    }
    return { shared };
  });
}

export async function unshareOwnMarking(deps: AdminDeps, ctx: HandlerContext, markingId: string, input: { to: OwnHolder; connectionId: string }): Promise<{ ended: boolean }> {
  const subject = await requireActor(deps, ctx);
  const owner = membershipOf(subject);
  const { to } = input;
  if (to.kind === 'membership' && to.id === owner) return { ended: false };
  return tx(deps, subject, async (db) => {
    await ownShareFacts(db, owner, markingId, input.connectionId, to).catch((error: unknown) => {
      // A colleague since gone, or a team since removed, is ended all the same.
      if (error instanceof AppError && error.code === 'clearance.holder_not_found') return undefined;
      throw error;
    });
    const at = new Date().toISOString();
    let ended = false;
    const clearances = to.kind === 'membership' ? await clearanceRepo.list(db, { membershipId: to.id, markingId })
      : [await clearanceRepo.liveForScope(db, to.id, markingId)].filter((c): c is Clearance => c !== undefined);
    for (const c of clearances.filter((x) => x.revokedAt === null)) {
      await clearanceRepo.update(db, c.id, { revokedAt: at, revokedBy: owner });
      await recordPolicyEvent(db, {
        ...event(ctx, subject), event: 'clearance_revoked', subjectMembershipId: c.membershipId, resource: { type: 'clearance', id: c.id }, detail: { marking_id: markingId },
      });
      ended = true;
    }
    for (const g of (await connectionGrantRepo.listForConnection(db, input.connectionId, false)).filter((x) => holds(to, x) && x.grantedBy === owner)) {
      await connectionGrantRepo.update(db, g.id, { revokedAt: at, revokedBy: owner });
      await recordPolicyEvent(db, {
        ...event(ctx, subject), event: 'connection_grant_revoked', subjectMembershipId: g.granteeMembershipId, resource: { type: 'connection', id: input.connectionId },
        detail: { grant_id: g.id },
      });
      ended = true;
    }
    return { ended };
  });
}

// ----------------------------------------------------------------------------- field policies

export async function createFieldPolicy(deps: AdminDeps, ctx: HandlerContext, input: {
  target: { connectionId: string; fieldPath: string } | { propertyId: string };
  effect: FieldPolicy['effect'];
  appliesTo: { roleId?: string | undefined; markingId?: string | undefined; scopeId?: string | undefined; includeDescendants: boolean };
}): Promise<FieldPolicy> {
  const subject = await requireActor(deps, ctx);
  const actor = membershipOf(subject);
  await demand(deps, ctx, subject, 'marking.manage', input.appliesTo.scopeId === undefined ? { organisationWide: true } : { scopeId: input.appliesTo.scopeId });
  return tx(deps, subject, async (db) => {
    const row = await fieldPolicyRepo.insert(db, {
      id: uuidv7(), organisationId: subject.actor.organisationId,
      connectionId: 'connectionId' in input.target ? input.target.connectionId : null,
      fieldPath: 'connectionId' in input.target ? input.target.fieldPath : null,
      propertyId: 'propertyId' in input.target ? input.target.propertyId : null,
      effect: input.effect, appliesToRoleId: input.appliesTo.roleId ?? null, appliesToMarkingId: input.appliesTo.markingId ?? null,
      appliesToScopeId: input.appliesTo.scopeId ?? null, includeDescendants: input.appliesTo.includeDescendants, createdBy: actor,
    });
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: 'field_policy_changed', scopeId: row.appliesToScopeId, resource: { type: 'field_policy', id: row.id },
      detail: { change: 'created', effect: row.effect },
    });
    return row;
  });
}

export async function retireFieldPolicy(deps: AdminDeps, ctx: HandlerContext, fieldPolicyId: string): Promise<FieldPolicy> {
  const subject = await requireActor(deps, ctx);
  const policy = await tx(deps, subject, (db) => fieldPolicyRepo.findById(db, fieldPolicyId));
  if (!policy) throw new AppError('not_found', 'no such field policy', { code: 'field_policy.not_found' });
  await demand(deps, ctx, subject, 'marking.manage', policy.appliesToScopeId === null ? { organisationWide: true } : { scopeId: policy.appliesToScopeId });
  if (policy.retiredAt !== null) return policy;
  return tx(deps, subject, async (db) => {
    const row = (await fieldPolicyRepo.update(db, fieldPolicyId, { retiredAt: new Date().toISOString(), version: policy.version + 1 }))!;
    await recordPolicyEvent(db, {
      ...event(ctx, subject), event: 'field_policy_changed', scopeId: row.appliesToScopeId, resource: { type: 'field_policy', id: row.id },
      detail: { change: 'retired', effect: row.effect },
    });
    return row;
  });
}

export async function listFieldPolicies(deps: AdminDeps, ctx: HandlerContext, filter: { connectionId?: string | undefined;
  propertyId?: string | undefined }): Promise<FieldPolicy[]> {
  const subject = await requireActor(deps, ctx);
  await demand(deps, ctx, subject, 'marking.manage');
  return tx(deps, subject, (db) => fieldPolicyRepo.list(db, filter));
}

// ----------------------------------------------------------------------------- declassification

export type DeclassificationReason = 'allowed' | 'not_granted' | 'marking_unsatisfied' | 'self_approval' | 'principal_never_authorises'
  | 'membership_inactive' | 'session_unknown' | 'mfa_required';

/**
 * Spec 58.9: requesting needs marking.declassify (super admin only: the spec's "a
 * membership named for that marking" has no data model yet) and satisfying the marking;
 * approving needs satisfying it and not being the requester. No service principal does
 * either.
 */
/** "A membership named for that marking" (58.10; D81): an approved, live declassifier grant. */
async function namedDeclassifier(deps: AdminDeps, organisationId: string, markingId: string, membershipId: string): Promise<boolean> {
  return inTransaction(deps.databases.pool('control'), { organisationId, membershipId }, (db) => declassifierMembershipRepo.liveFor(db, markingId, membershipId),
    { readOnly: true });
}

export async function declassificationDecision(deps: AdminDeps, ctx: HandlerContext, input: { markingId: string; step: 'request' | 'approve';
  requestedBy?: string | undefined }): Promise<DeclassificationReason> {
  const actor = actorOf(ctx);
  if (actor.servicePrincipalId !== undefined) return 'principal_never_authorises';
  const resolved = await deps.policy.resolve(actor);
  if (resolved.reason !== 'allowed') {
    return resolved.reason === 'mfa_required' || resolved.reason === 'session_unknown' || resolved.reason === 'membership_inactive'
      ? resolved.reason : 'not_granted';
  }
  const subject = resolved.subject;
  if (input.step === 'request' && !await may(deps, subject, 'marking.declassify', { organisationWide: true })
    && !await namedDeclassifier(deps, actor.organisationId, input.markingId, actor.membershipId!)) return 'not_granted';
  if (input.step === 'approve' && input.requestedBy === actor.membershipId) return 'self_approval';
  return subject.satisfied.has(input.markingId) ? 'allowed' : 'marking_unsatisfied';
}
