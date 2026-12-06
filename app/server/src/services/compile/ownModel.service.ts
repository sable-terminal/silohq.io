// Each person's own model (docs/siloPersonalModel.doc.md), as compile lays it over the reader's access: their names, their
// calculated properties (each a property of its type where the reader may see every input in full), and their metrics
// (beside the organisation's, under the same rule). Read once a call from ontology.personal_*; none for a service.
//
// A plan that uses one of their calculations carries it (completeOwn), so the planner and executor never read a person's
// layer: whoever runs the plan, whenever, it means what it meant, worked out under the runner's own access.
//
// Stage 3: their sets (a saved set of theirs, or one shared with them, put in their model) are each a yes-or-no
// calculation of the set's type (in_set): a plan names the set by id, and the planner reads the set when the plan runs,
// so the set's condition and its values stay with the set.

import type { PersonalMetricDefinition } from '../../contracts/compile/personalModel.contract.ts';
import type { CarriedMetric } from '../../contracts/compile/compile.contract.ts';
import { personalMetricDefinition } from '../../contracts/compile/personalModel.contract.ts';
import type { MetricView } from '../../contracts/ontology/manifest.contract.ts';
import { setDefinition, type SetDefinition } from '../../contracts/ontology/objectSet.contract.ts';
import { calculationRecipe, type PlanCalculation, type QueryPlan } from '../../contracts/planner/plan.contract.ts';
import type { ObjectSet, PersonalMetric, PersonalProperty, PersonalSet } from '../../models/ontology/index.model.ts';
import type { Queryable } from '../../repos/base.repo.ts';
import { linkTypeRepo, objectSetRepo, personalMetricRepo, personalNameRepo, personalPropertyRepo, personalSetRepo } from '../../repos/ontology/index.repo.ts';
import { personalSourceRepo } from '../../repos/workspace/index.repo.ts';
import type { ReaderAccess, TypeAccess } from '../planner/access.service.ts';
import { calculationAccess, type SetDefinitions } from '../planner/calculation.service.ts';
import { NO_OWN_NAMES, ownNamesOf, type OwnNames } from './vocabulary.service.ts';

export interface OwnLayer {
  names: OwnNames;
  /** Their calculations, as a plan carries them (rows whose recipe no longer reads are left out). */
  calculations: PlanCalculation[];
  /** Their metrics, with their definitions as stored (rows that no longer read are left out). */
  metrics: { row: PersonalMetric; definition: PersonalMetricDefinition }[];
  /** Stage 3: the sets in their model, each with the set as they may use it now (undefined: removed, or no longer theirs to use). */
  sets: { row: PersonalSet; set: ObjectSet | undefined }[];
  /** The definitions of the sets they may use, by set id, as saved: what an in_set calculation reads. */
  setDefinitions: ReadonlyMap<string, SetDefinition | undefined>;
  /** Stage 5: the connections of their own data (a file of theirs), each with its source's name. */
  sources: ReadonlyMap<string, string>;
  /** Their calculations and sets proposed to the organisation, by calculation id: the API name each would have on its type. */
  proposed: ReadonlyMap<string, string>;
}
export const NO_OWN_LAYER: OwnLayer = { names: NO_OWN_NAMES, calculations: [], metrics: [], sets: [], setDefinitions: new Map(), sources: new Map(), proposed: new Map() };

/** A lower snake case name made from a person's words, apart from those taken: "Days late" to days_late. */
export function apiNameFrom(words: string, takenNames: ReadonlySet<string>): string {
  let base = words.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (base === '') base = 'mine';
  if (!/^[a-z]/.test(base)) base = `my_${base}`;
  base = base.slice(0, 56).replace(/_+$/, '');
  let candidate = base;
  for (let n = 2; takenNames.has(candidate); n += 1) candidate = `${base}_${n}`;
  return candidate;
}

/** The type a set is a yes-or-no property of, where it is one: a set of conditions on a type, or a list of its objects. */
export function setTypeOf(definition: SetDefinition): string | undefined {
  if (definition.kind === 'explicit') return definition.objectTypeId;
  if (definition.kind === 'filter' && 'objectTypeId' in definition.base && definition.search === undefined) return definition.base.objectTypeId;
  return undefined;
}

/**
 * The kind of thing a set's members are, where they are of one: a set of conditions or a list is its type's; a set found
 * by a system's search, its type's; one walked over links, the type its last link reaches; one combined from sets, its
 * first's. A set over an interface, whose members are of several kinds, has none. Nested sets are read to a depth of five.
 */
export async function memberTypeOf(db: Queryable, definition: SetDefinition, depth = 0): Promise<string | undefined> {
  if (depth > 5) return undefined;
  if (definition.kind === 'explicit') return definition.objectTypeId;
  if (definition.kind === 'filter') return 'objectTypeId' in definition.base ? definition.base.objectTypeId : undefined;
  const nested = async (id: string) => {
    const parsed = setDefinition.safeParse((await objectSetRepo.findById(db, id))?.definition);
    return parsed.success ? memberTypeOf(db, parsed.data, depth + 1) : undefined;
  };
  if (definition.kind === 'composite') return nested(definition.operands[0]!);
  let at = 'objectTypeId' in definition.start ? definition.start.objectTypeId : await nested(definition.start.objectSetId);
  for (const hop of definition.path) {
    const link = await linkTypeRepo.findById(db, hop.linkTypeId);
    if (at === undefined || link === undefined) return undefined;
    at = hop.direction === 'forward' ? link.toTypeId : link.fromTypeId;
  }
  return at;
}

/** A set the person may use now: theirs, or shared with them, and not removed. */
const usableBy = (set: ObjectSet | undefined, membershipId: string): set is ObjectSet =>
  set !== undefined && set.archivedAt === null && (set.ownerMembershipId === membershipId || set.visibility === 'shared');

/** A stored calculation as a plan carries it, or undefined where its recipe no longer reads. */
export function calculationOf(row: PersonalProperty): PlanCalculation | undefined {
  const recipe = calculationRecipe.safeParse(row.recipe);
  return recipe.success ? { id: row.id, objectTypeId: row.objectTypeId, apiName: row.apiName, displayName: row.name, recipe: recipe.data } : undefined;
}

export function metricDefinitionOf(row: PersonalMetric): PersonalMetricDefinition | undefined {
  const parsed = personalMetricDefinition.safeParse(row.definition);
  return parsed.success ? parsed.data : undefined;
}

/** The person's own layer; none for a service principal or a service. */
export async function readOwnLayer(db: Queryable, membershipId: string | undefined): Promise<OwnLayer> {
  if (membershipId === undefined) return NO_OWN_LAYER;
  const [names, calculations, metrics, inModel] = [
    await personalNameRepo.mine(db, membershipId), await personalPropertyRepo.mine(db, membershipId), await personalMetricRepo.mine(db, membershipId),
    await personalSetRepo.mine(db, membershipId),
  ];
  const sets = await Promise.all(inModel.map(async (row) => {
    const found = await objectSetRepo.findById(db, row.objectSetId);
    return { row, set: usableBy(found, membershipId) ? found : undefined };
  }));
  const setDefinitions = new Map<string, SetDefinition | undefined>();
  const taken = new Set<string>();
  const setCalculations: PlanCalculation[] = [];
  for (const { set } of sets) {
    const parsed = set === undefined ? undefined : setDefinition.safeParse(set.definition);
    if (set === undefined || parsed?.success !== true) continue;
    setDefinitions.set(set.id, parsed.data);
    // A set walked over links, combined, or found by a search is asked about too: its members worked out as a plan runs.
    const typeId = setTypeOf(parsed.data) ?? await memberTypeOf(db, parsed.data);
    if (typeId === undefined) continue;
    const apiName = apiNameFrom(`in ${set.name}`, taken);
    taken.add(apiName);
    setCalculations.push({ id: set.id, objectTypeId: typeId, apiName, displayName: set.name, recipe: { kind: 'in_set', objectSetId: set.id } });
  }
  const sources = new Map((await personalSourceRepo.mine(db, membershipId)).flatMap((r) => (r.connectionId === null ? [] : [[r.connectionId, r.name] as const])));
  const proposed = new Map<string, string>([
    ...calculations.flatMap((r) => (r.proposedApiName === null ? [] : [[r.id, r.proposedApiName] as const])),
    ...sets.flatMap(({ row, set }) => (row.proposedApiName === null || set === undefined ? [] : [[set.id, row.proposedApiName] as const])),
  ]);
  return {
    names: ownNamesOf(names),
    calculations: [...calculations.flatMap((r) => calculationOf(r) ?? []), ...setCalculations],
    sets, setDefinitions, sources, proposed,
    metrics: metrics.flatMap((row) => {
      const definition = metricDefinitionOf(row);
      return definition === undefined ? [] : [{ row, definition }];
    }),
  };
}

/** A person's metric as the organisation's metrics are read, under an API name apart from theirs. */
export function metricViewOf(row: PersonalMetric, definition: PersonalMetricDefinition, organisationNames: ReadonlySet<string>): MetricView {
  return {
    id: row.id, apiName: organisationNames.has(row.apiName) ? `${row.apiName.slice(0, 58)}_mine` : row.apiName, status: 'active',
    displayName: row.name, description: definition.description, objectTypeId: row.objectTypeId, measure: definition.measure,
    propertyIdentityId: definition.propertyIdentityId, where: definition.where, share: definition.share, unit: definition.unit,
    better: definition.better, target: definition.target, timePropertyIdentityId: definition.timePropertyIdentityId,
  };
}

/**
 * The reader's access with their own layer laid over it: each calculation a property of its type where they may see every
 * input in full (otherwise left out, as a function over what they cannot see is), and their metrics beside the
 * organisation's (metricsOf keeps only those whose every property is theirs to see).
 */
export function layOwn(access: ReaderAccess, own: OwnLayer): ReaderAccess {
  const types = new Map(access.types);
  const calculations = new Map<string, PlanCalculation>();
  for (const c of own.calculations) {
    const type = types.get(c.objectTypeId);
    if (type === undefined) continue;
    // Proposed to the organisation and merged: theirs gives way to the organisation's property at once.
    const proposedAs = own.proposed.get(c.id);
    if (proposedAs !== undefined && [...type.properties.values()].some((p) => p.property.apiName === proposedAs)) continue;
    const p = calculationAccess(access.types.get(c.objectTypeId)!, c, own.setDefinitions);
    if ('code' in p) continue;
    types.set(type.type.id, { ...type, properties: new Map([...type.properties, [c.id, p]]) } satisfies TypeAccess);
    calculations.set(c.id, c);
  }
  const organisationNames = new Set((access.manifest.metrics ?? []).map((m) => m.apiName));
  // Stage 6: a metric of theirs proposed to the organisation gives way once main has it.
  const metrics = own.metrics.filter((m) => m.row.proposedApiName === null || !organisationNames.has(m.row.proposedApiName))
    .map((m) => metricViewOf(m.row, m.definition, organisationNames));
  return { ...access, types, own: { names: own.names, metrics, calculations, sources: own.sources } };
}

/**
 * Metrics something carries of a person's own (a Cron watching its owner's metric, as it was set), with the calculations
 * they read, laid over the caller's access as the owner's own layer would be: each calculation a property of its type where
 * the caller may see every input in full (otherwise left out, and the metric with it, metricsOf keeping only those whose
 * every property is theirs to see).
 */
export function layCarried(access: ReaderAccess, carried: readonly CarriedMetric[], sets?: SetDefinitions): ReaderAccess {
  if (carried.length === 0) return access;
  const types = new Map(access.types);
  const calculations = new Map(access.own?.calculations ?? []);
  for (const c of carried.flatMap((x) => x.calculations)) {
    const type = types.get(c.objectTypeId);
    if (calculations.has(c.id) || type === undefined) continue;
    const p = calculationAccess(type, c, sets);
    if ('code' in p) continue;
    types.set(type.type.id, { ...type, properties: new Map([...type.properties, [c.id, p]]) } satisfies TypeAccess);
    calculations.set(c.id, c);
  }
  const already = new Set((access.own?.metrics ?? []).map((m) => m.id));
  return {
    ...access, types,
    own: {
      names: access.own?.names ?? NO_OWN_NAMES, sources: access.own?.sources ?? new Map(), calculations,
      metrics: [...(access.own?.metrics ?? []), ...carried.map((x) => x.metric).filter((m) => !already.has(m.id))],
    },
  };
}

/** Every property id a plan refers to. */
function referenced(plan: QueryPlan): Set<string> {
  const ids = new Set<string>();
  for (const n of plan.nodes) {
    for (const f of n.filters) ids.add(f.property);
    if (n.period !== undefined) ids.add(n.period.property);
  }
  for (const s of plan.select) ids.add(s.property);
  for (const g of plan.aggregate?.groupBy ?? []) ids.add(g.property);
  for (const m of plan.aggregate?.measures ?? []) {
    if (m.property !== undefined) ids.add(m.property);
    for (const f of m.where ?? []) ids.add(f.property);
  }
  for (const s of plan.sort) if (s.property !== undefined) ids.add(s.property);
  for (const id of plan.distinct) ids.add(id);
  return ids;
}

/**
 * The plan carrying each of the person's calculations it refers to and does not carry yet. One it carries already (a
 * plan kept earlier, a shared view) is kept as it is, so it means what it meant.
 */
export function completeOwn(plan: QueryPlan, calculations: ReadonlyMap<string, PlanCalculation> | readonly PlanCalculation[] | undefined): QueryPlan {
  const byId = calculations === undefined ? new Map<string, PlanCalculation>()
    : Array.isArray(calculations) ? new Map((calculations as readonly PlanCalculation[]).map((c) => [c.id, c])) : calculations as ReadonlyMap<string, PlanCalculation>;
  if (byId.size === 0) return plan;
  const carried = new Set((plan.calculate ?? []).map((c) => c.id));
  const added = [...referenced(plan)].filter((id) => !carried.has(id)).flatMap((id) => byId.get(id) ?? []);
  return added.length === 0 ? plan : { ...plan, calculate: [...(plan.calculate ?? []), ...added] };
}
