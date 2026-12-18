// Each person's own model (docs/siloPersonalModel.doc.md): something of theirs proposed to the organisation, as them, by
// the usual proposal: a working branch, the change put on it, and a proposal decided and merged as any is.
//
// - A calculation of theirs, or a set of conditions on one type, becomes a computed property of the type: a function of
//   kind computed_property whose expression Silo wrote (from their recipe, or their set's condition), never they, so it is
//   published under ontology.propose; and the type with the property added.
// - Their name for a kind of thing, a property, a link (read from each end) or a metric becomes the organisation's name for it.

import type { z } from 'zod';
import type { LinkTypeDefinition, MetricDefinition } from '../../contracts/ontology/element.contract.ts';
import type { proposeOwnElement as contract } from '../../contracts/ontology/proposal.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { Content } from './content.service.ts';
import { demand, mainBranch, person, type Context, type OntologyDeps } from './deps.service.ts';
import { putFunction, putLinkType, putMetric, putObjectType } from './elements.service.ts';
import { definitionOf } from './overlap.service.ts';
import { readContent } from './store.service.ts';
import { openBranch, submitProposal } from './versioning.service.ts';

type Input = z.output<typeof contract.body>;

/** An API name from words, apart from those taken: "Days late" is days_late, then days_late_2. */
function apiNameFrom(words: string, taken: ReadonlySet<string>): string {
  const base = (words.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'n_$1') || 'calculation').slice(0, 56);
  let name = /^[a-z]/.test(base) ? base : `p_${base}`.slice(0, 56);
  for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, 52)}_${n}`;
  return name;
}

/** An organisation link type as a definition putLinkType reads back: its ends by API name, its routes by position. */
function linkDefinitionOf(id: string, content: Content): LinkTypeDefinition | undefined {
  const l = content.linkTypes.find((x) => x.id === id && x.status !== 'retired');
  const from = l === undefined ? undefined : content.objectTypes.find((t) => t.id === l.fromTypeId);
  const to = l === undefined ? undefined : content.objectTypes.find((t) => t.id === l.toTypeId);
  if (l === undefined || from === undefined || to === undefined) return undefined;
  const routes = [...l.routes].sort((a, b) => a.position - b.position);
  const position = new Map(routes.map((r, i) => [r.id, i]));
  return {
    forwardName: l.forwardName, reverseName: l.reverseName, from: from.apiName, to: to.apiName, cardinality: l.cardinality,
    routes: routes.map((r) => ({
      connectionId: r.connectionId, sourceObject: r.sourceObject, foreignKeyField: r.foreignKeyField, referencedField: r.referencedField,
      ...(r.junctionObject === null ? {} : { junctionObject: r.junctionObject }),
      ...(r.referencedConnectionId == null ? {} : { referencedConnectionId: r.referencedConnectionId }),
      ...(r.referencedObject == null ? {} : { referencedObject: r.referencedObject }),
      origin: r.origin,
      ...(r.keyTransform === undefined ? {} : { keyTransform: r.keyTransform }),
      ...(r.extraKeyFields === undefined ? {} : { extraKeyFields: r.extraKeyFields }),
      ...(r.asOf === undefined ? {} : { asOf: r.asOf }),
    })),
    ...(l.defaultRouteId === null || !position.has(l.defaultRouteId) ? {} : { defaultRoute: position.get(l.defaultRouteId)! }),
    ...(l.properties === undefined ? {} : {
      properties: l.properties.map((p) => ({
        apiName: p.apiName, displayName: p.displayName, ...(p.description === null ? {} : { description: p.description }), dataType: p.dataType,
        fields: p.mappings.flatMap((m) => (position.has(m.routeId) ? [{ route: position.get(m.routeId)!, field: m.fieldPath }] : [])),
      })),
    }),
  } as LinkTypeDefinition;
}

/** An organisation metric as a definition putMetric reads back, its properties by API name. */
function metricDefinitionOf(id: string, content: Content): MetricDefinition | undefined {
  const m = content.metrics.find((x) => x.id === id);
  const type = m === undefined ? undefined : content.objectTypes.find((t) => t.id === m.objectTypeId);
  if (m === undefined || type === undefined) return undefined;
  const name = (identityId: string) => type.properties.find((p) => p.identityId === identityId)?.apiName ?? '';
  const conditions = (list: typeof m.where) => list.map((c) => ({ property: name(c.propertyIdentityId), op: c.op, ...(c.value === undefined ? {} : { value: c.value }) }));
  return {
    displayName: m.displayName, ...(m.description === null ? {} : { description: m.description }), objectType: type.apiName, measure: m.measure,
    ...(m.propertyIdentityId === null ? {} : { property: name(m.propertyIdentityId) }),
    where: conditions(m.where), share: conditions(m.share), unit: m.unit, better: m.better, target: m.target,
    ...(m.timePropertyIdentityId === null ? {} : { timeProperty: name(m.timePropertyIdentityId) }),
  } as MetricDefinition;
}

export async function proposeOwnElement(deps: OntologyDeps, ctx: Context, input: Input): Promise<{ proposalId: string; apiName: string }> {
  const actor = person(ctx, 'proposing from your own model');
  await demand(deps, ctx, 'ontology.propose');
  const main = await mainBranch(deps, actor);
  const content = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => readContent(db, actor.organisationId, main.headVersionId!), { readOnly: true });
  const type = input.objectTypeId === undefined ? undefined : content.objectTypes.find((t) => t.id === input.objectTypeId && t.status !== 'retired');
  if (input.objectTypeId !== undefined && type === undefined) throw new AppError('not_found', 'no such kind of thing in the organisation\'s model', { code: 'ontology.element_not_found' });
  const branch = await openBranch(deps, ctx, `own ${input.kind} ${uuidv7().slice(-8)}`);
  let apiName: string;
  if (input.kind === 'property') {
    const t = type!;
    apiName = apiNameFrom(input.displayName, new Set(t.properties.map((p) => p.apiName)));
    const fn = await putFunction(deps, ctx, branch.id, `${t.apiName.slice(0, 30)}_${apiName}`.slice(0, 63), {
      kind: 'computed_property', description: input.description,
      expression: input.expression,
      inputs: { objectTypes: [t.apiName], properties: input.inputs.map((property) => ({ objectType: t.apiName, property })), linkTypes: [], parameters: {} },
      outputType: { dataType: input.dataType, typeParams: {} }, costLimit: input.costLimit,
    }, { writtenBySilo: true });
    const def = definitionOf(t, content);
    def.properties.push({
      apiName, displayName: input.displayName, description: input.description, dataType: input.dataType, typeParams: {}, nullable: true,
      computedFunctionVersionId: fn.element.version.id, mappings: [],
    });
    await putObjectType(deps, ctx, branch.id, t.apiName, def);
  } else if (input.element === 'link_type') {
    const def = linkDefinitionOf(input.elementId, content);
    const link = content.linkTypes.find((l) => l.id === input.elementId);
    if (def === undefined || link === undefined) throw new AppError('not_found', 'no such link in the organisation\'s model', { code: 'ontology.element_not_found' });
    apiName = link.apiName;
    await putLinkType(deps, ctx, branch.id, link.apiName, { ...def, forwardName: input.displayName, ...(input.reverseName === undefined ? {} : { reverseName: input.reverseName }) });
  } else if (input.element === 'metric') {
    const def = metricDefinitionOf(input.elementId, content);
    const metric = content.metrics.find((m) => m.id === input.elementId);
    if (def === undefined || metric === undefined) throw new AppError('not_found', 'no such metric in the organisation\'s model', { code: 'ontology.element_not_found' });
    apiName = metric.apiName;
    await putMetric(deps, ctx, branch.id, metric.apiName, { ...def, displayName: input.displayName });
  } else {
    const t = input.element === 'object_type' ? content.objectTypes.find((x) => x.id === input.elementId && x.status !== 'retired') : type;
    if (t === undefined) throw new AppError('not_found', 'no such kind of thing in the organisation\'s model', { code: 'ontology.element_not_found' });
    const def = definitionOf(t, content);
    if (input.element === 'object_type') {
      apiName = t.apiName;
      def.displayName = input.displayName;
      if (input.pluralName !== undefined) def.pluralName = input.pluralName;
    } else {
      const property = t.properties.find((p) => p.identityId === input.elementId && p.status !== 'retired');
      const entry = property === undefined ? undefined : def.properties.find((p) => p.apiName === property.apiName);
      if (property === undefined || entry === undefined) throw new AppError('not_found', 'no such property in the organisation\'s model', { code: 'ontology.element_not_found' });
      apiName = property.apiName;
      entry.displayName = input.displayName;
    }
    await putObjectType(deps, ctx, branch.id, t.apiName, def);
  }
  const proposal = await submitProposal(deps, ctx, branch.id, {
    title: input.title, description: 'Proposed from its maker\'s own model, where they use it now.',
  });
  return { proposalId: proposal.id, apiName };
}
