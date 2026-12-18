// C.H.A.O.S in compile (D441; docs/siloChaos.doc.md): the AI follows the map and the engine validates as it goes.
//
// - provenRoutes: which of the reader's inferred routes already stand as fact (validated within scope, or confirmed),
//   so the vocabulary tells the model which links are proven and which Silo still has to test.
// - testPlanLinks: before a plan is answered, each inferred route it crosses is tested against its source records; a
//   link that does not hold goes back to the model once, saying what was found, so it tries another route (CH-40 to 43).

import { listRelationshipChains, listRelationships, MAX_STANDING_ROUTES, standRoutes, type LinkMeaningView, type RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';
import type { PlanFoundLink, QueryPlan, Refusal } from '../../contracts/planner/plan.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { LinkAccess, ReaderAccess } from '../planner/access.service.ts';
import { foundLinkAccess, isFoundLink, needsStanding, routeEndsOf } from '../planner/routeEnds.service.ts';
import type { CompileDeps } from './compile.service.ts';
import { routeName } from './vocabulary.service.ts';

const callOptions = (ctx: HandlerContext, timeoutMs?: number) => ({ request: ctx.request, correlationId: ctx.correlationId, ...(timeoutMs === undefined ? {} : { timeoutMs }) });

/** The reader's inferred routes that stand as fact now. Best effort: a map that cannot be read proves nothing. */
export async function provenRoutes(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess): Promise<ProvenRoutes> {
  const ends: RouteEnds[] = [];
  for (const l of access.links.values()) {
    for (const r of l.routes) {
      if (!needsStanding(r)) continue;
      const e = routeEndsOf(access.manifest, l.link, r);
      if (e !== undefined) ends.push(isFoundLink(access.manifest, l.link.id) ? { ...e, found: true } : e);
    }
  }
  const none = { proven: new Set<string>(), hierarchies: new Map(), meanings: new Map() };
  if (ends.length === 0) return none;
  try {
    const out = await deps.services.call(standRoutes, { body: { routes: ends.slice(0, MAX_STANDING_ROUTES), validate: false } }, callOptions(ctx));
    return {
      proven: new Set(out.routes.filter((r) => r.usable).map((r) => r.routeId)),
      // ENG-641: a proven link between records of the same kind, measured as a hierarchy.
      hierarchies: new Map(out.routes.filter((r) => r.usable && r.hierarchy !== undefined).map((r) => [r.routeId, r.hierarchy!])),
      // Stage 6: what each means, and whether that is established.
      meanings: new Map(out.routes.filter((r) => r.meaning !== undefined).map((r) => [r.routeId, r.meaning!])),
    };
  } catch {
    return none;
  }
}

/** The inferred routes that stand as fact now, those among them that are hierarchies (ENG-641), and what each means (stage 6). */
export interface ProvenRoutes {
  proven: ReadonlySet<string>;
  hierarchies: ReadonlyMap<string, { levels: number; deeper: boolean; cycles: number }>;
  meanings: ReadonlyMap<string, LinkMeaningView>;
}

/**
 * The routes proven end to end that the reader may follow (CH-79), in words, by the kind of record each starts from:
 * chains an answer crossed whose every link stands now and is one the reader sees, so the model reuses the route
 * rather than finding it again. Each record is still checked when it is followed (CH-63). Best effort: none where the
 * map cannot be read.
 */
export async function provenChains(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess): Promise<ReadonlyMap<string, string[]>> {
  let chains;
  try {
    chains = (await deps.services.call(listRelationshipChains, { query: { limit: 50 } }, callOptions(ctx))).chains;
  } catch {
    return new Map();
  }
  const out = new Map<string, string[]>();
  for (const c of chains.filter((x) => x.stands)) {
    const steps: string[] = [];
    let seen = true;
    for (const h of c.hops) {
      const link = access.links.get(h.linkTypeId);
      const to = access.types.get(h.toTypeId);
      if (link === undefined || to === undefined || !link.routes.some((r) => r.id === h.routeId) || !access.types.has(h.fromTypeId)) { seen = false; break; }
      steps.push(`${link.link.apiName}${link.routes.length > 1 ? ` (route ${routeName(link.routes.find((r) => r.id === h.routeId)!.position)})` : ''} to ${to.type.apiName}`);
    }
    if (!seen) continue;
    const text = `${steps.join(', then ')}${c.multiplies ? ' (may give several for each)' : ' (one for each)'}`;
    out.set(c.hops[0]!.fromTypeId, [...(out.get(c.hops[0]!.fromTypeId) ?? []), text].slice(0, 5));
  }
  return out;
}

/**
 * Tests each inferred route the plan crosses, now, against its source records. Undefined where every one may be used;
 * otherwise a refusal naming the first that may not: compile.link_failed (it did not hold: the model may try another
 * route) or compile.link_unchecked (it could not be tested).
 */
export async function testPlanLinks(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess, plan: QueryPlan): Promise<Refusal | undefined> {
  const asked = new Map<string, { name: string; forward: string; linkTypeId: string; ends: RouteEnds }>();
  for (const hop of plan.hops) {
    const l = access.links.get(hop.linkTypeId);
    const r = l?.routes.find((x) => x.id === hop.routeId);
    if (l === undefined || r === undefined || !needsStanding(r) || asked.has(r.id)) continue;
    const e = routeEndsOf(access.manifest, l.link, r);
    // A route whose ends the manifest lacks is left to the executor, which refuses it.
    const ends = e === undefined ? undefined : isFoundLink(access.manifest, l.link.id) ? { ...e, found: true as const } : e;
    if (ends !== undefined) asked.set(r.id, { name: l.link.apiName, forward: l.link.forwardName, linkTypeId: l.link.id, ends });
  }
  if (asked.size === 0) return undefined;
  const out = await deps.services.call(standRoutes, {
    body: { routes: [...asked.values()].map((a) => a.ends).slice(0, MAX_STANDING_ROUTES), validate: true },
  }, callOptions(ctx, deps.bounds.wallTimeMs + 5_000));
  for (const standing of out.routes) {
    if (standing.usable) continue;
    const a = asked.get(standing.routeId)!;
    // Stage 6 (ENG-642): its values hold, but what it means is not established; the model may try a link that means it.
    if (standing.refusal?.outcome === 'meaning') {
      return {
        code: 'compile.link_unchecked', element: { kind: 'link_type', id: a.linkTypeId, name: a.name },
        reason: `the link ${a.name} ("${a.forward}") was inferred from the values and they hold, but what it means is not established: ${standing.refusal.statement}`.slice(0, 1_000),
        remedy: 'have someone who may confirm the model confirm the link, or ask without it',
      };
    }
    const failed = standing.refusal?.outcome === 'fail' || standing.refusal?.outcome === 'rejected';
    const statement = standing.refusal?.statement ?? 'not tested';
    return {
      code: failed ? 'compile.link_failed' : 'compile.link_unchecked', element: { kind: 'link_type', id: a.linkTypeId, name: a.name },
      reason: (failed
        ? `the link ${a.name} ("${a.forward}") was inferred from the values and did not hold when tested against its source records (${statement}), so it may not be used`
        : `the link ${a.name} ("${a.forward}") was inferred from the values and could not be proven against its source records (${statement})`).slice(0, 1_000),
      remedy: failed ? 'ask without this link, or have someone state the right one' : 'ask again later, or have someone confirm the link',
    };
  }
  return undefined;
}

const snake = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * The reader's access with the links found on the map and not yet in the ontology laid over it (CH-40): each one whose
 * ends are both types the reader sees, named for what it joins, so the model may follow it and the plan carries it.
 * Best effort: a map that cannot be read adds nothing.
 */
export async function withFoundLinks(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess): Promise<ReaderAccess> {
  let patterns;
  try {
    patterns = (await deps.services.call(listRelationships, { query: { limit: 500 } }, callOptions(ctx))).patterns;
  } catch {
    return access;
  }
  const typeHolding = (connectionId: string, object: string) => [...access.types.values()].find((t) => t.type.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === object));
  // A pattern the ontology already follows by a route of its own is that link, not another.
  const followed = new Set([...access.links.values()].flatMap((l) => l.routes.flatMap((r) => {
    const e = routeEndsOf(access.manifest, l.link, r);
    return e === undefined ? [] : [`${e.holder.connectionId}/${e.holder.object}/${e.holder.field}>${e.target.connectionId}/${e.target.object}/${e.target.field}`];
  })));
  const taken = new Set([...access.links.values()].map((l) => l.link.apiName));
  const links = new Map<string, LinkAccess>(access.links);
  const found = new Map<string, PlanFoundLink>();
  for (const p of patterns) {
    if (p.routeId !== null || p.state === 'rejected' || p.origin === 'declared_key' || p.origin === 'person_declared') continue;
    if (followed.has(`${p.holder.connectionId}/${p.holder.object}/${p.holder.field}>${p.target.connectionId}/${p.target.object}/${p.target.field}`)) continue;
    const holder = typeHolding(p.holder.connectionId, p.holder.object);
    const target = typeHolding(p.target.connectionId, p.target.object);
    if (holder === undefined || target === undefined) continue;
    const definition: PlanFoundLink = {
      id: p.id, fromTypeId: target.type.id, toTypeId: holder.type.id, cardinality: p.expectedCardinality,
      route: {
        connectionId: p.holder.connectionId, sourceObject: p.holder.object, foreignKeyField: p.holder.field,
        referencedConnectionId: p.target.connectionId, referencedObject: p.target.object, referencedField: p.target.field,
        ...(p.keyTransform === null ? {} : { keyTransform: p.keyTransform }),
        ...(p.extraKeyFields === null ? {} : { extraKeyFields: p.extraKeyFields }),
        ...(p.asOf === null ? {} : { asOf: p.asOf }),
      },
    };
    let apiName = `found_${snake(holder.type.apiName)}_${snake(p.holder.field)}`.slice(0, 60);
    while (taken.has(apiName)) apiName = `${apiName.slice(0, 57)}_${taken.size % 100}`;
    taken.add(apiName);
    links.set(p.id, foundLinkAccess(definition, {
      apiName, forward: `has ${holder.type.pluralName.toLowerCase()} (found from the values: ${p.holder.object}.${p.holder.field} holds ${target.type.displayName.toLowerCase()} keys)`,
      reverse: `belongs to ${target.type.displayName.toLowerCase()}`,
    }));
    found.set(p.id, definition);
  }
  return found.size === 0 ? access : { ...access, links, found };
}

/** The found links a plan follows, as it carries them; undefined where it follows none. */
export function carriedFound(plan: QueryPlan, access: ReaderAccess): PlanFoundLink[] | undefined {
  const carried = [...new Set(plan.hops.map((h) => h.linkTypeId))].flatMap((id) => access.found?.get(id) ?? []);
  return carried.length === 0 ? undefined : carried;
}

