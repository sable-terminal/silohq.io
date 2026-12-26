// Who sees the relationship map, and what of it (C.H.A.O.S stage 9, ENG-645; CH-90 to 95).
//
// A link on the map names two systems and fields in each. A person may know it is there only where they may read both
// systems and none of the fields it names is denied to them (by the system's access, a marking on the field, or a field
// policy), and its link type is one they see; otherwise it is left out, counted as withheld, and is no such link when
// asked for by id. What its evidence found (its confidence, the counts, what each test said, the scorer's estimate, the
// values that pick out the groups keyed elsewhere) is shown only where every field it names is shown to them plainly,
// and they hold every marking on its evidence: the markings on the systems and fields each test read, kept with the
// evidence as they were when it was made, and gathered onto the pattern.
//
// Evidence also keeps what Silo was allowed to read in each system when it was made (how it signs in, which scopes it
// was connected without): where that has changed since, the proof is no longer in scope and the link is tested again.

import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import type { NewRelationshipEvidence, RelationshipEvidence } from '../../models/ontology/relationshipEvidence.model.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import { connectionRepo } from '../../repos/connect/index.repo.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { relationshipEvidenceRepo, relationshipPatternRepo } from '../../repos/ontology/index.repo.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { asOfOf, conditionsOf, extraKeyFieldsOf, hierarchyRuleOf } from './relationshipRule.service.ts';

export interface FieldRef { connectionId: string; path: string }

type Ends = Pick<RelationshipPattern, 'holderConnectionId' | 'holderField' | 'targetConnectionId' | 'targetField' | 'rule'>;

/**
 * Every source field a pattern names (pure): its key on both sides and a key's other fields, the field that picks out a
 * group keyed elsewhere and the field that group is keyed by, the dates it is followed at, a hierarchy's partner.
 */
export function fieldsNamed(p: Ends): FieldRef[] {
  const holder = (path: string): FieldRef => ({ connectionId: p.holderConnectionId, path });
  const target = (path: string): FieldRef => ({ connectionId: p.targetConnectionId, path });
  const out = [holder(p.holderField), target(p.targetField)];
  for (const k of extraKeyFieldsOf(p.rule) ?? []) out.push(holder(k.foreignKeyField), target(k.referencedField));
  for (const c of conditionsOf(p.rule) ?? []) out.push(holder(c.whenField), holder(c.field));
  const asOf = asOfOf(p.rule);
  if (asOf !== undefined) out.push(holder(asOf.holderTime), target(asOf.from), ...(asOf.to === undefined ? [] : [target(asOf.to)]));
  const partner = hierarchyRuleOf(p.rule)?.partnerField;
  if (typeof partner === 'string' && partner !== '') out.push(holder(partner));
  const seen = new Set<string>();
  return out.filter((f) => !seen.has(`${f.connectionId}/${f.path}`) && seen.add(`${f.connectionId}/${f.path}`) !== undefined);
}

/** The markings on what a test of this pattern reads, as they are now: on both systems, and on each field it names (58.3). */
export async function markingsRead(db: Queryable, p: Ends): Promise<string[]> {
  const ids = new Set<string>();
  for (const m of await resourceMarkingRepo.markingsFor(db, 'connection', [...new Set([p.holderConnectionId, p.targetConnectionId])])) ids.add(m.markingId);
  for (const m of await resourceMarkingRepo.fieldMarkings(db, fieldsNamed(p))) ids.add(m.markingId);
  return [...ids].sort();
}

/** What Silo is allowed to read in a system, in one comparable line: how it signs in, and the scopes it was connected without. */
export function readAsOf(c: { signIn: string; authOption: string | null; scopesLeftOut: readonly string[] }): string {
  return [c.signIn, c.authOption ?? 'default', [...c.scopesLeftOut].sort().join(' ')].join('|');
}

/** The evidence's scope entries for what Silo was allowed to read in each system (stage 9). */
export async function readScope(db: Queryable, p: Pick<RelationshipPattern, 'holderConnectionId' | 'targetConnectionId'>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const holder = await connectionRepo.findById(db, p.holderConnectionId);
  const target = p.targetConnectionId === p.holderConnectionId ? holder : await connectionRepo.findById(db, p.targetConnectionId);
  if (holder !== undefined) out['holder_read_as'] = readAsOf(holder);
  if (target !== undefined) out['target_read_as'] = readAsOf(target);
  return out;
}

/**
 * Whether what Silo may read in either system changed since a piece of evidence was made (stage 9): undefined where it
 * did not, or where the evidence predates the record of it; otherwise which system, in words.
 */
export async function readChanged(db: Queryable, p: Pick<RelationshipPattern, 'holderConnectionId' | 'targetConnectionId'>, scope: Record<string, unknown>)
  : Promise<string | undefined> {
  if (typeof scope['holder_read_as'] !== 'string' && typeof scope['target_read_as'] !== 'string') return undefined;
  const now = await readScope(db, p);
  if (typeof scope['holder_read_as'] === 'string' && now['holder_read_as'] !== scope['holder_read_as']) return 'the holding system';
  if (typeof scope['target_read_as'] === 'string' && now['target_read_as'] !== scope['target_read_as']) return 'the referenced system';
  return undefined;
}

/**
 * A piece of evidence written with the markings on what it read, as they are now, and those markings gathered onto its
 * pattern (stage 9). Every test, discovery note and person's decision is written through here.
 */
export async function insertEvidence(db: Queryable, p: Ends & { id: string }, row: Omit<NewRelationshipEvidence, 'markingIds'>): Promise<RelationshipEvidence> {
  const markingIds = await markingsRead(db, p);
  const scope = { ...(row.scope as Record<string, unknown> | undefined ?? {}), ...(row.kind === 'person' ? {} : await readScope(db, p)) };
  const e = await relationshipEvidenceRepo.insert(db, { ...row, scope: scope as never, markingIds });
  await relationshipPatternRepo.addMarkings(db, p.id, markingIds);
  return e;
}

export interface MapReader {
  /** Whether the reader may know this link is on the map. */
  sees(p: Ends & Pick<RelationshipPattern, 'linkTypeId'>): boolean;
  /** Whether the reader may see what its evidence found: its confidence, counts, statements and the groups' values. */
  seesEvidence(p: Ends & Pick<RelationshipPattern, 'linkTypeId' | 'markingIds'>): boolean;
  /** Whether the reader sees these object types and link types (a chain's hops). */
  seesTypes(typeIds: readonly string[], linkTypeIds: readonly string[]): boolean;
}

/** A request made by Silo's own services, not for a person or a service principal: it sees the whole map. */
const internal = (ctx: Context): boolean => ctx.request.membershipId === undefined && ctx.request.servicePrincipalId === undefined;

const ALL: MapReader = { sees: () => true, seesEvidence: () => true, seesTypes: () => true };

/** The most of each a single access decision is asked about (the policy contract's bounds). */
const MAX_IDS = 500;
const MAX_FIELDS = 2_000;

/** One reader's access to the systems, fields, markings and types asked about, decided in batches. */
export interface Decided {
  allowed: boolean;
  readable(connectionId: string): boolean;
  /** A field's effect for the reader; deny where it was not asked about. */
  effect(f: FieldRef): 'allow' | 'mask' | 'redact' | 'deny';
  satisfied(markingId: string): boolean;
  typeVisible(id: string): boolean;
  linkVisible(id: string): boolean;
}

/** The access decision for everything asked about, in batches within the policy contract's bounds. */
export async function decideFor(deps: OntologyDeps, ctx: Context, wanted: {
  connections?: readonly string[]; fields?: readonly FieldRef[]; markings?: readonly string[]; objectTypes?: readonly string[]; linkTypes?: readonly string[];
}): Promise<Decided> {
  const key = (f: FieldRef) => `${f.connectionId}/${f.path}`;
  const uniqueFields = [...new Map((wanted.fields ?? []).map((f) => [key(f), f])).values()];
  const lists = {
    connections: [...new Set([...(wanted.connections ?? []), ...uniqueFields.map((f) => f.connectionId)])], fields: uniqueFields,
    markings: [...new Set(wanted.markings ?? [])], objectTypes: [...new Set(wanted.objectTypes ?? [])], linkTypes: [...new Set(wanted.linkTypes ?? [])],
  };
  const connections = new Map<string, boolean>();
  const fields = new Map<string, 'allow' | 'mask' | 'redact' | 'deny'>();
  const markings = new Map<string, boolean>();
  const objectTypes = new Map<string, boolean>();
  const linkTypes = new Map<string, boolean>();
  let allowed = true;
  // Each batch takes the next slice of every list.
  for (let i = 0; ; i += 1) {
    const slice = <T>(xs: readonly T[], size: number) => xs.slice(i * size, (i + 1) * size);
    const body = {
      connections: slice(lists.connections, MAX_IDS), fields: slice(lists.fields, MAX_FIELDS), markings: slice(lists.markings, MAX_IDS),
      objectTypes: slice(lists.objectTypes, MAX_IDS), linkTypes: slice(lists.linkTypes, MAX_IDS),
    };
    if (Object.values(body).every((xs) => xs.length === 0)) break;
    // D-53: for a member not present (a standing answer's maker), decided with no session.
    const as = ctx.absent === true && ctx.request.membershipId !== undefined ? { asMembershipId: ctx.request.membershipId } : {};
    const answer = await deps.services.call(resolveAccess, { body: { ...body, ...as } }, { request: ctx.request, correlationId: ctx.correlationId });
    if (answer.decision !== 'allow') allowed = false;
    for (const c of answer.connections) connections.set(c.id, c.access !== 'none');
    for (const f of answer.fields) fields.set(key(f), f.effect);
    for (const m of answer.markings) markings.set(m.id, m.satisfied);
    for (const t of answer.objectTypes) objectTypes.set(t.id, t.visible);
    for (const l of answer.linkTypes) linkTypes.set(l.id, l.visible);
  }
  return {
    allowed,
    readable: (id) => allowed && connections.get(id) === true,
    effect: (f) => (allowed ? fields.get(key(f)) ?? 'deny' : 'deny'),
    satisfied: (id) => allowed && markings.get(id) === true,
    typeVisible: (id) => allowed && objectTypes.get(id) === true,
    linkVisible: (id) => allowed && linkTypes.get(id) === true,
  };
}

/**
 * The reader's view of these patterns (and chains' types): one access decision, in batches. Silo's own services,
 * working for no one in particular, see the whole map; what they find reaches a person only through that person's own
 * request.
 */
export async function mapReader(deps: OntologyDeps, ctx: Context,
  patterns: readonly (Ends & Pick<RelationshipPattern, 'linkTypeId' | 'markingIds'>)[],
  types: { objectTypes?: readonly string[]; linkTypes?: readonly string[] } = {}): Promise<MapReader> {
  if (internal(ctx)) return ALL;
  const d = await decideFor(deps, ctx, {
    connections: patterns.flatMap((p) => [p.holderConnectionId, p.targetConnectionId]),
    fields: patterns.flatMap((p) => fieldsNamed(p)),
    markings: patterns.flatMap((p) => p.markingIds ?? []),
    objectTypes: types.objectTypes ?? [],
    linkTypes: [...patterns.flatMap((p) => (p.linkTypeId === null ? [] : [p.linkTypeId])), ...(types.linkTypes ?? [])],
  });
  const sees: MapReader['sees'] = (p) => d.readable(p.holderConnectionId) && d.readable(p.targetConnectionId)
    && (p.linkTypeId === null || d.linkVisible(p.linkTypeId)) && fieldsNamed(p).every((f) => d.effect(f) !== 'deny');
  return {
    sees,
    seesEvidence: (p) => sees(p) && fieldsNamed(p).every((f) => d.effect(f) === 'allow') && (p.markingIds ?? []).every((m) => d.satisfied(m)),
    seesTypes: (typeIds, linkTypeIds) => typeIds.every((id) => d.typeVisible(id)) && linkTypeIds.every((id) => d.linkVisible(id)),
  };
}

/**
 * Stage 9: what of these systems' schemas the person may see: only the systems they may read, and in each only the
 * fields not denied them. Silo's own services see them whole.
 */
export async function visibleSchemas<S extends { connectionId: string; objects: { fields: { name: string }[] }[] }>(deps: OntologyDeps, ctx: Context,
  schemas: readonly S[]): Promise<S[]> {
  if (internal(ctx)) return [...schemas];
  const d = await decideFor(deps, ctx, {
    connections: schemas.map((s) => s.connectionId),
    fields: schemas.flatMap((s) => s.objects.flatMap((o) => o.fields.map((f) => ({ connectionId: s.connectionId, path: f.name })))),
  });
  return schemas.filter((s) => d.readable(s.connectionId)).map((s) => ({
    ...s, objects: s.objects.map((o) => ({ ...o, fields: o.fields.filter((f) => d.effect({ connectionId: s.connectionId, path: f.name }) !== 'deny') })),
  }));
}
