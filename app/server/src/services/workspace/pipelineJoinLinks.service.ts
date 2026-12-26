// C.H.A.O.S stage 10 (D442; CH-80 to 87): a pipeline's joins and the relationship map, as whoever reads them may see it.
// What each version's joins stood on is kept as it is saved (workspace.pipeline_join_links): a rollback refuses a version
// whose join stood on a link that no longer holds, and a link that stops holding finds the pipelines whose version in use
// joined on it (pipelineUpdates.service.ts). Every read of the map is as the caller: a person, or a pipeline's schedule's
// principal (bounded by its owner); stage 9 shows each only the links they may know of.

import { getManifest, type OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { getRelationship, listRelationships, standRoutes, type PatternView, type RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';
import type { PipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { NewPipelineJoinLink } from '../../models/workspace/pipelineJoinLink.model.ts';
import { pipelineJoinLinkRepo, pipelineUpdateRepo, pipelineVersionRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { Context, WorkspaceDeps } from './deps.service.ts';
import { joinsOf, standsOn, type Model } from './pipelineJoins.service.ts';
import { typesOf } from './workbooks.service.ts';

/** The most links read for a pipeline's joins, per system. */
const MAX_LINKS = 500;

export const opts = (ctx: Context) => ({ request: ctx.request, correlationId: ctx.correlationId });
/**
 * A link a pipeline may join on: it stands as fact, confirmed by a person, or validated with its meaning established
 * (stage 6). A link whose values hold but whose meaning only a person can give is not one (ENG-648).
 */
export const usable = (p: Pick<PatternView, 'state' | 'stale' | 'meaning'>) =>
  (p.state === 'confirmed' || (p.state === 'validated' && p.meaning.established)) && !p.stale;

/** The ontology as the checker sees it, for a document: each input's type (a set's base type), and types by id. */
export async function modelOf(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument): Promise<{ model: Model; manifest: OntologyManifest }> {
  const manifest = await deps.services.call(getManifest, { query: {} }, opts(ctx));
  const types = new Map(manifest.objectTypes.map((t) => [t.id, t]));
  const sets = await typesOf(deps, ctx, doc.inputs.flatMap((i) => (i.objectSetId === undefined ? [] : [i.objectSetId])));
  const typeOf = (inputId: string) => {
    const i = doc.inputs.find((x) => x.id === inputId);
    return i?.objectTypeId ?? (i?.objectSetId === undefined ? undefined : sets.get(i.objectSetId) ?? undefined);
  };
  return { model: { typeOf, type: (id) => types.get(id) }, manifest };
}

/** The links on the systems a document's joins read, as the checker may see them (stage 9). */
export async function linksFor(deps: WorkspaceDeps, ctx: Context, doc: PipelineDocument, model: Model): Promise<PatternView[]> {
  const connections = new Set<string>();
  for (const j of joinsOf(doc, model)) {
    for (const input of [j.left.input, j.right.input]) {
      for (const c of model.type(model.typeOf(input) ?? '')?.contributingObjects ?? []) connections.add(c.connectionId);
    }
  }
  const out = new Map<string, PatternView>();
  for (const connectionId of [...connections].sort()) {
    const { patterns } = await deps.services.call(listRelationships, { query: { connectionId, limit: MAX_LINKS } }, opts(ctx));
    for (const p of patterns) out.set(p.id, p);
  }
  return [...out.values()];
}

/** A link's ends as the map is asked where it stands, through the connector versions the checker's manifest reads. */
function endsOf(p: PatternView, manifest: OntologyManifest): RouteEnds | undefined {
  const version = (connectionId: string, object: string) => manifest.objectTypes.flatMap((t) => t.contributingObjects)
    .find((c) => c.connectionId === connectionId && c.sourceObject === object)?.connectorVersion;
  const hv = version(p.holder.connectionId, p.holder.object);
  const tv = version(p.target.connectionId, p.target.object);
  if (hv === undefined || tv === undefined) return undefined;
  const found = p.linkTypeId === null || p.routeId === null;
  return {
    linkTypeId: found ? p.id : p.linkTypeId!, routeId: found ? p.id : p.routeId!,
    origin: p.origin === 'declared_key' ? 'declared_fk' : p.origin === 'person_declared' ? 'person_declared' : 'inferred',
    cardinality: p.expectedCardinality,
    holder: { ...p.holder, connectorVersion: hv }, target: { ...p.target, connectorVersion: tv },
    ...(found ? { found: true as const } : {}),
    ...(p.extraKeyFields === null ? {} : { extraKeyFields: p.extraKeyFields }),
  };
}

/** Where a link stands now for the systems as the checker reads them: usable, and the evidence it stands on. */
export async function standingOf(deps: WorkspaceDeps, ctx: Context, p: PatternView, manifest: OntologyManifest)
  : Promise<{ holds: boolean; validationId: string | null; statement: string | null }> {
  const ends = endsOf(p, manifest);
  if (ends === undefined) return { holds: false, validationId: null, statement: 'the systems it joins are not read as this pipeline reads them' };
  const { routes } = await deps.services.call(standRoutes, { body: { routes: [ends], validate: false } }, opts(ctx));
  const s = routes[0];
  if (s === undefined) return { holds: false, validationId: null, statement: 'the link is not on the map' };
  return { holds: s.usable, validationId: s.validation?.id ?? null, statement: s.usable ? s.validation?.statement ?? null : s.refusal?.statement ?? null };
}

/** A link the checker may see, or undefined (not on the map, or not theirs to know of: stage 9). */
export async function linkSeen(deps: WorkspaceDeps, ctx: Context, patternId: string): Promise<PatternView | undefined> {
  try {
    return (await deps.services.call(getRelationship, { params: { patternId } }, opts(ctx))).pattern;
  } catch (error) {
    if (isAppError(error) && (error.category === 'not_found' || error.category === 'forbidden')) return undefined;
    throw error;
  }
}

// ----------------------------------------------------------------------------------- what a version's joins stood on

/**
 * The links a version's joins stood on as it was saved (as its saver may see them): kept so a rollback knows what it
 * depends on and a link that stops holding finds the pipelines whose version in use joined on it. Best effort: a link
 * not recorded never undoes a save.
 */
export async function recordJoinLinks(deps: WorkspaceDeps, ctx: Context, pipelineId: string, version: number, doc: PipelineDocument): Promise<void> {
  try {
    if (!doc.steps.some((s) => s.op === 'join')) return;
    const { model, manifest } = await modelOf(deps, ctx, doc);
    const links = await linksFor(deps, ctx, doc, model);
    const rows: NewPipelineJoinLink[] = [];
    for (const j of joinsOf(doc, model)) {
      for (const p of links.filter((l) => standsOn(j, l, model))) {
        const standing = usable(p) ? await standingOf(deps, ctx, p, manifest) : { validationId: null };
        rows.push({
          id: uuidv7(), organisationId: ctx.request.organisationId!, pipelineId, version, step: j.step, patternId: p.id, state: p.state, stale: p.stale,
          validationId: standing.validationId,
        });
      }
    }
    if (rows.length > 0) await inTransaction(deps.databases.pool('control'), ctx.request, (db) => pipelineJoinLinkRepo.record(db, rows));
  } catch (error) {
    deps.logger.failure('the links a pipeline version joins on could not be recorded', error, {
      event: 'workspace.pipeline_join_links_unrecorded', resourceType: 'pipeline', resourceId: pipelineId,
    });
  }
}

/** ENG-662: a join of a version whose link no longer holds, by step and ends (names only), and why. */
export type JoinCaution = { step: number; holder: { object: string; field: string }; target: { object: string; field: string }; why: string };

const whyBroken = (p: PatternView): string => (p.state === 'rejected' ? 'a person rejected the link'
  : p.stale ? `the link is out of date${p.staleCause === null ? '' : `: ${p.staleCause}`}` : 'what the link means is no longer established');

/**
 * ENG-662: the joins of a version whose link held when it was saved and no longer does (rejected, out of date, or its
 * meaning withdrawn), as the caller may see them, for its runs and preview to say (invariant 10: a result that may be
 * wrong says so). Never a reason either fails: whether the join is right is its owner's to say. Best effort: none where
 * the map cannot be read, said in the log.
 */
export async function cautionsOf(deps: WorkspaceDeps, ctx: Context, pipelineId: string, version: number): Promise<JoinCaution[]> {
  try {
    const stood = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => pipelineJoinLinkRepo.forVersion(db, pipelineId, version), { readOnly: true });
    const out: JoinCaution[] = [];
    for (const l of stood.filter((x) => (x.state === 'validated' || x.state === 'confirmed') && !x.stale)) {
      const now = await linkSeen(deps, ctx, l.patternId);
      if (now === undefined || usable(now)) continue;
      out.push({ step: l.step, holder: { object: now.holder.object, field: now.holder.field }, target: { object: now.target.object, field: now.target.field }, why: whyBroken(now) });
    }
    return out.slice(0, 50);
  } catch (error) {
    deps.logger.failure('whether a pipeline\'s joins still stand could not be read', error, { event: 'workspace.pipeline_join_cautions_unread', resourceType: 'pipeline', resourceId: pipelineId });
    return [];
  }
}

/** D-55: a version Silo released on a link that no longer holds, the version it came from, and why in words. */
export type ReleasedOnBroken = { version: number; previousVersion: number; step: number; holder: string; target: string; why: string };

/**
 * D-55 (Tommy, 25 December 2026): a version Silo itself released (a stage 10 update within its owner's limits, status
 * released) whose link no longer holds is not run. The evidence Silo acted on is gone, so under invariant 9 the next
 * step is a person's: its owner, told when the link stopped holding, goes back to the version it came from or saves a
 * change. A version a person saved, or an update its owner approved, keeps the caution (cautionsOf). Read as the
 * caller: a link they may not see is not theirs to be refused on (stage 9).
 */
export async function releasedOnBroken(deps: WorkspaceDeps, ctx: Context, organisationId: string, pipelineId: string, version: number): Promise<ReleasedOnBroken | undefined> {
  const update = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const v = await pipelineVersionRepo.findByKey(db, { organisationId, pipelineId, version });
    if (v === undefined || v.updateId === null) return undefined;
    const u = await pipelineUpdateRepo.findById(db, v.updateId);
    return u?.status === 'released' ? u : undefined;
  }, { readOnly: true });
  if (update === undefined) return undefined;
  const now = await linkSeen(deps, ctx, update.patternId);
  if (now === undefined || usable(now)) return undefined;
  return {
    version, previousVersion: update.fromVersion, step: update.step,
    holder: `${now.holder.object}.${now.holder.field}`, target: `${now.target.object}.${now.target.field}`, why: whyBroken(now),
  };
}

/** D-55: the refusal of a run of such a version, in words, naming the version to go back to. */
export const releasedRefusal = (r: ReleasedOnBroken) =>
  `Silo released version ${r.version} to join ${r.holder} to ${r.target} at step ${r.step}, and ${r.why}, so it is not run: go back to version ${r.previousVersion} under Versions, or save a change`;

/**
 * Rollback only where what it depends on is still valid: a version whose join stood on a link that no longer holds (the
 * map rejected it, or it is out of date) is not restored. A link the restorer may not see is not theirs to be told of.
 */
export async function refuseBrokenRestore(deps: WorkspaceDeps, ctx: Context, pipelineId: string, version: number): Promise<void> {
  const stood = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => pipelineJoinLinkRepo.forVersion(db, pipelineId, version), { readOnly: true });
  for (const l of stood.filter((x) => (x.state === 'validated' || x.state === 'confirmed') && !x.stale)) {
    const now = await linkSeen(deps, ctx, l.patternId);
    if (now !== undefined && !usable(now)) {
      throw new AppError('conflict', `version ${version} joins on ${now.holder.object}.${now.holder.field} to ${now.target.object}.${now.target.field}, which no longer holds${now.staleCause === null ? '' : `: ${now.staleCause}`}`, {
        code: 'workspace.pipeline_version_link_broken', details: { version, step: l.step },
      });
    }
  }
}
