// Which system decides where systems disagree (ENG-831, spec 23.4): recognition works out each proposal from the type's
// objects (recognition/authorities.service.ts); resolution words it in plain terms, leaves alone a property already
// decided or already asked about (open or rejected), and keeps the rest as field_authority proposals for someone other
// than the asker to approve. A proposal keeps counts and connection ids, never a value.

import type { ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import type { FieldAuthoritySuggestion, ResolutionProposalView } from '../../contracts/resolution/proposal.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { fieldAuthorityRepo, resolutionProposalRepo } from '../../repos/ontology/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { activeManifest, acting, recordEvent, typeIn, type Context, type ResolutionDeps } from './deps.service.ts';
import { proposalView } from './proposals.service.ts';
import { connectionNames } from './sources.service.ts';

/** The proposal in plain words: what to use, why, and how strong the reason is. */
export function statementOf(type: ObjectTypeView, s: FieldAuthoritySuggestion, nameOf: (connectionId: string) => string): string {
  const property = type.properties.find((p) => p.identityId === s.propertyIdentityId)!;
  const what = property.displayName.toLowerCase();
  const many = type.pluralName.toLowerCase();
  const winner = s.evidence.systems.find((x) => x.connectionId === s.winningConnectionId)!;
  const others = s.evidence.systems.filter((x) => x.connectionId !== s.winningConnectionId);
  const where = `Where the systems disagree on ${what} (${s.evidence.disputed} of ${s.evidence.shared} ${many} held in more than one), use ${nameOf(winner.connectionId)}'s.`;
  const pct = (n: number, of: number) => `${of === 0 ? 0 : Math.round((n / of) * 100)}%`;
  switch (s.evidence.basis) {
    case 'agreement':
      return `${where} Where a third system holds it, ${nameOf(winner.connectionId)} agrees with the others in ${winner.agreesWithOthers} of the disputes; ${others.map((o) => `${nameOf(o.connectionId)} in ${o.agreesWithOthers}`).join(', ')}.`;
    case 'writing':
      return `${where} Its ${what} is written the way ${s.evidence.compared} of your other ${many}' is in ${pct(winner.writtenAsTheRest, winner.holds)} of the disputes; ${others.map((o) => `${nameOf(o.connectionId)}'s in ${pct(o.writtenAsTheRest, o.holds)}`).join(', ')}.`;
    default:
      return `${where} ${type.pluralName} were first made from ${nameOf(winner.connectionId)}, which ${others.map((o) => nameOf(o.connectionId)).join(' and ')} joined; nothing in the values themselves favours either, so check a few before approving.`;
  }
}

export async function proposeFieldAuthorities(deps: ResolutionDeps, ctx: Context, objectTypeId: string, suggestions: readonly FieldAuthoritySuggestion[]): Promise<{
  proposals: ResolutionProposalView[]; skipped: { propertyIdentityId: string; why: 'declared' | 'proposed' | 'rejected' }[];
}> {
  const actor = acting(ctx);
  const type = typeIn(await activeManifest(deps, ctx), objectTypeId);
  const known = suggestions.filter((s) => type.properties.some((p) => p.identityId === s.propertyIdentityId));
  const names = await connectionNames(deps, ctx, [...new Set(known.flatMap((s) => s.evidence.systems.map((x) => x.connectionId)))]);
  const name = (id: string) => names.get(id) ?? 'one of the systems';
  return inTransaction(deps.databases.pool('control'), { organisationId: actor.organisationId }, async (db) => {
    const declared = new Set((await fieldAuthorityRepo.listForType(db, objectTypeId, false)).map((a) => a.propertyIdentityId));
    const asked = new Map<string, 'proposed' | 'rejected'>();
    for (const p of await resolutionProposalRepo.list(db, { objectTypeId, limit: 500 })) {
      const body = p.proposal as { kind: string; propertyIdentityId?: string };
      if (body.kind !== 'field_authority' || body.propertyIdentityId === undefined || p.status === 'confirmed') continue;
      if (!asked.has(body.propertyIdentityId) || p.status === 'open') asked.set(body.propertyIdentityId, p.status === 'open' ? 'proposed' : 'rejected');
    }
    const skipped: { propertyIdentityId: string; why: 'declared' | 'proposed' | 'rejected' }[] = [];
    const made: ResolutionProposalView[] = [];
    for (const s of known) {
      if (declared.has(s.propertyIdentityId)) { skipped.push({ propertyIdentityId: s.propertyIdentityId, why: 'declared' }); continue; }
      const before = asked.get(s.propertyIdentityId);
      if (before !== undefined) { skipped.push({ propertyIdentityId: s.propertyIdentityId, why: before }); continue; }
      const id = uuidv7();
      const row = await resolutionProposalRepo.insert(db, {
        id, organisationId: actor.organisationId, objectTypeId, kind: 'field_authority',
        proposal: { kind: 'field_authority', ...s, statement: statementOf(type, s, name).slice(0, 1000) },
        affectedCount: s.evidence.disputed, proposedByMembershipId: actor.membershipId ?? null, proposedByServicePrincipalId: actor.servicePrincipalId ?? null,
      });
      await recordEvent(db, actor, ctx.correlationId, {
        event: 'resolution_proposed', resource: { type: 'resolution_proposal', id },
        detail: { object_type_id: objectTypeId, kind: 'field_authority', affected: s.evidence.disputed },
      });
      made.push(proposalView(row));
    }
    return { proposals: made, skipped };
  });
}
