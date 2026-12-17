// C.H.A.O.S in compile (D441; docs/siloChaos.doc.md): the AI follows the map and the engine validates as it goes.
//
// - provenRoutes: which of the reader's inferred routes already stand as fact (validated within scope, or confirmed),
//   so the vocabulary tells the model which links are proven and which Silo still has to test.
// - testPlanLinks: before a plan is answered, each inferred route it crosses is tested against its source records; a
//   link that does not hold goes back to the model once, saying what was found, so it tries another route (CH-40 to 43).

import { MAX_STANDING_ROUTES, standRoutes, type RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';
import type { QueryPlan, Refusal } from '../../contracts/planner/plan.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { ReaderAccess } from '../planner/access.service.ts';
import { needsStanding, routeEndsOf } from '../planner/routeEnds.service.ts';
import type { CompileDeps } from './compile.service.ts';

const callOptions = (ctx: HandlerContext, timeoutMs?: number) => ({ request: ctx.request, correlationId: ctx.correlationId, ...(timeoutMs === undefined ? {} : { timeoutMs }) });

/** The reader's inferred routes that stand as fact now. Best effort: a map that cannot be read proves nothing. */
export async function provenRoutes(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess): Promise<ReadonlySet<string>> {
  const ends: RouteEnds[] = [];
  for (const l of access.links.values()) {
    for (const r of l.routes) {
      if (!needsStanding(r)) continue;
      const e = routeEndsOf(access.manifest, l.link, r);
      if (e !== undefined) ends.push(e);
    }
  }
  if (ends.length === 0) return new Set();
  try {
    const out = await deps.services.call(standRoutes, { body: { routes: ends.slice(0, MAX_STANDING_ROUTES), validate: false } }, callOptions(ctx));
    return new Set(out.routes.filter((r) => r.usable).map((r) => r.routeId));
  } catch {
    return new Set();
  }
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
    const ends = routeEndsOf(access.manifest, l.link, r);
    // A route whose ends the manifest lacks is left to the executor, which refuses it.
    if (ends !== undefined) asked.set(r.id, { name: l.link.apiName, forward: l.link.forwardName, linkTypeId: l.link.id, ends });
  }
  if (asked.size === 0) return undefined;
  const out = await deps.services.call(standRoutes, {
    body: { routes: [...asked.values()].map((a) => a.ends).slice(0, MAX_STANDING_ROUTES), validate: true },
  }, callOptions(ctx, deps.bounds.wallTimeMs + 5_000));
  for (const standing of out.routes) {
    if (standing.usable) continue;
    const a = asked.get(standing.routeId)!;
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
