// Each person's own model (docs/siloPersonalModel.doc.md), as compile lays it over the reader's access: their names, their
// calculated properties (each a property of its type where the reader may see every input in full), and their metrics
// (beside the organisation's, under the same rule). Read once a call from ontology.personal_*; none for a service.
//
// A plan that uses one of their calculations carries it (completeOwn), so the planner and executor never read a person's
// layer: whoever runs the plan, whenever, it means what it meant, worked out under the runner's own access.

import type { PersonalMetricDefinition } from '../../contracts/compile/personalModel.contract.ts';
import { personalMetricDefinition } from '../../contracts/compile/personalModel.contract.ts';
import type { MetricView } from '../../contracts/ontology/manifest.contract.ts';
import { calculationRecipe, type PlanCalculation, type QueryPlan } from '../../contracts/planner/plan.contract.ts';
import type { PersonalMetric, PersonalProperty } from '../../models/ontology/index.model.ts';
import type { Queryable } from '../../repos/base.repo.ts';
import { personalMetricRepo, personalNameRepo, personalPropertyRepo } from '../../repos/ontology/index.repo.ts';
import type { ReaderAccess, TypeAccess } from '../planner/access.service.ts';
import { calculationAccess } from '../planner/calculation.service.ts';
import { NO_OWN_NAMES, ownNamesOf, type OwnNames } from './vocabulary.service.ts';

export interface OwnLayer {
  names: OwnNames;
  /** Their calculations, as a plan carries them (rows whose recipe no longer reads are left out). */
  calculations: PlanCalculation[];
  /** Their metrics, with their definitions as stored (rows that no longer read are left out). */
  metrics: { row: PersonalMetric; definition: PersonalMetricDefinition }[];
}
export const NO_OWN_LAYER: OwnLayer = { names: NO_OWN_NAMES, calculations: [], metrics: [] };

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
  const [names, calculations, metrics] = [await personalNameRepo.mine(db, membershipId), await personalPropertyRepo.mine(db, membershipId), await personalMetricRepo.mine(db, membershipId)];
  return {
    names: ownNamesOf(names),
    calculations: calculations.flatMap((r) => calculationOf(r) ?? []),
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
    const p = calculationAccess(access.types.get(c.objectTypeId)!, c);
    if ('code' in p) continue;
    types.set(type.type.id, { ...type, properties: new Map([...type.properties, [c.id, p]]) } satisfies TypeAccess);
    calculations.set(c.id, c);
  }
  const organisationNames = new Set((access.manifest.metrics ?? []).map((m) => m.apiName));
  const metrics = own.metrics.map((m) => metricViewOf(m.row, m.definition, organisationNames));
  return { ...access, types, own: { names: own.names, metrics, calculations } };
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
