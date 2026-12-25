// Running a saved object set (spec 24.4): a definition, never members, re-evaluated now
// against main's head under the caller's own access. A Studio app's object set variable (35.2)
// is run the same way from its definition as given, with its parameter variables' values bound
// as names its predicate reads, never written into the predicate.
//
// - filter (on a type): the base type is read and merged as any plan's root, then kept where
//   the set's CEL predicate holds over the object's decided values (an undecided value is
//   null to the predicate). The predicate's properties are read plainly or the run is
//   refused, as a filter on a masked value is. Its search (D385) is the root's search
//   filter, answered by the source alone.
// - explicit: the listed Silo object ids of the type, kept from the type's population.
// - over an interface, traversal and composite: walked by setMembers.service.ts, one answer.

import { createHash } from 'node:crypto';
import type { RunOutcome } from '../../contracts/executor/result.contract.ts';
import { getObjectSet, type SetDefinition } from '../../contracts/ontology/objectSet.contract.ts';
import { PLAN_SCHEMA_VERSION, queryPlan, type Refusal } from '../../contracts/planner/plan.contract.ts';
import { callOptions, type PlanCall } from '../planner/deps.service.ts';
import { activeVersion } from '../planner/manifests.service.ts';
import { runPlan, type ExecutorDeps } from './execute.service.ts';
import { predicateTest, runWalkedSet, type SetBindings } from './setMembers.service.ts';
import { WALKED_MEMBERS as WALKED_LIMIT } from '../planner/calculation.service.ts';

export interface SetRunInput {
  /** A saved set, or a definition given whole (an app's variable), exactly one. */
  objectSetId?: string | undefined;
  definition?: SetDefinition | undefined;
  bindings?: SetBindings | undefined;
  select: readonly string[];
  /** ENG-567: other fields of what selected columns point at (a table's linked columns). */
  through?: readonly { via: string; property: string }[] | undefined;
  trigger: string;
  useCache: boolean;
  /** Each object's source records (a Cron's mutate action); a set walked over links answers without them. */
  references?: boolean | undefined;
  /** ENG-611: the set as it stood at an instant, from the Warehouse's history (a filter or explicit set only). */
  asOf?: string | undefined;
}

export async function runObjectSet(deps: ExecutorDeps, call: PlanCall & { signal: AbortSignal }, input: SetRunInput): Promise<RunOutcome> {
  const bindings = input.bindings ?? {};
  const set = input.definition !== undefined ? { id: 'definition', definition: input.definition }
    : await deps.services.call(getObjectSet, { params: { objectSetId: input.objectSetId! } }, callOptions(call));
  const definition = set.definition;
  let typeId: string;
  let properties: string[] = [];
  let test: (subject: Record<string, unknown>, objectId: string) => boolean;
  if (definition.kind === 'filter' && 'objectTypeId' in definition.base) {
    typeId = definition.base.objectTypeId;
    properties = [...definition.predicate.properties];
    const holds = predicateTest(definition.predicate.cel, bindings);
    test = (subject) => holds(subject);
  } else if (definition.kind === 'explicit') {
    typeId = definition.objectTypeId;
    const ids = new Set(definition.ids);
    test = (_subject, objectId) => ids.has(objectId);
  } else {
    if (input.asOf !== undefined) {
      return { outcome: 'refusal', refusal: { code: 'plan.as_of_unsupported', reason: 'a set walked over links, or over an interface, is not answered as it stood at an instant' } };
    }
    return runWalkedSet(deps, call, definition, { setId: set.id, select: input.select, trigger: input.trigger, useCache: input.useCache, bindings });
  }
  const version = await activeVersion(deps, call);
  const search = definition.kind === 'filter' ? definition.search : undefined;
  const plan = queryPlan.parse({
    schemaVersion: PLAN_SCHEMA_VERSION, ontologyVersionId: version.id,
    nodes: [{ objectTypeId: typeId, filters: search === undefined ? [] : [{ property: search.property, op: 'search', value: { param: 'p1' } }] }],
    select: [...new Set([...input.select, ...properties, ...(input.through ?? []).map((t) => t.via)])].map((property) => ({ node: 0, property })),
    // ENG-611: as it stood at an instant, answered from the Warehouse's history or refused.
    ...(input.asOf === undefined ? {} : { asOf: { at: { param: 'p2' }, asWritten: 'as it stood then' } }),
  });
  const keyed = Object.keys(bindings).length === 0 ? definition : { definition, bindings };
  const hash = createHash('sha256').update(JSON.stringify(input.asOf === undefined ? keyed : { keyed, asOf: input.asOf })).digest('hex');
  return runPlan(deps, call, {
    plan, parameters: { ...(search === undefined ? {} : { p1: search.words }), ...(input.asOf === undefined ? {} : { p2: input.asOf }) },
    trigger: input.trigger, useCache: input.useCache, references: input.references === true,
    ...(input.through === undefined || input.through.length === 0 ? {} : { through: input.through }),
    keep: { hash, properties, test: (subject, objectId) => test(subject, objectId) },
  });
}

/**
 * Their own model: a walked set's members for a plan carrying it (planner setsOf), worked out here by the engine's own run
 * of the set as the runner, every page of it read from the result kept.
 */
export function walkSetFor(deps: ExecutorDeps) {
  return async (call: PlanCall, objectSetId: string): Promise<{ ids: string[]; total: number; types: string[] } | Refusal> => {
    const out = await runObjectSet(deps, { ...call, signal: call.signal ?? AbortSignal.timeout(deps.bounds.wallTimeMs) },
      { objectSetId, select: [], trigger: 'structured', useCache: true });
    if (out.outcome !== 'answer') return out.refusal;
    const ids = out.result.page.objects.map((o) => o.id);
    for (let index = 1; ids.length < out.result.total && ids.length <= WALKED_LIMIT; index += 1) {
      const page = await deps.results.page(call.request, out.result.queryId, index);
      const more = (page?.items ?? []).flatMap((item) => ('id' in item ? [item.id as string] : []));
      if (more.length === 0) break;
      ids.push(...more);
    }
    return { ids, total: out.result.total, types: (out.result.contributingTypes ?? []).filter((t) => t.objects > 0).map((t) => t.objectTypeId) };
  };
}
