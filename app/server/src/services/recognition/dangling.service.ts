// References to nothing (C.H.A.O.S stage 8, ENG-644; v1.2 item 4, CH-70 to CH-77): a federated detector naming the
// records of a type whose link, proven against the data, names a record that does not exist: an order naming a supplier
// no supplier record has, a batch naming a part the product system lacks. A stated fact, never a judgement: the same
// records and the same links give the same findings.
//
// Told apart from what is not a business issue:
//   - a system that does not answer is a run that could not read its source, never a finding;
//   - a link not proven against the data (it does not hold, or cannot be tested) is not examined, and the run says how
//     many: an uncertain inference raises nothing;
//   - records a learned condition keys in another field (ENG-641) are followed there by the executor, so they resolve;
//   - a link followed at a date (stage 6) is not examined: a record dated before any period is unknown history, not a
//     reference to nothing.
// Each read goes through the executor as the runner, so its gate, its conditions and the runner's access all apply.

import { readResultPage, runPlan } from '../../contracts/executor/result.contract.ts';
import type { ObjectTypeView, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { RawFinding } from './detectors.service.ts';
import type { Context, RecognitionDeps } from './deps.service.ts';

export interface DanglingRead {
  findings: RawFinding[];
  population: number;
  detail: Record<string, string | number>;
  /** A system did not answer: the run could not read its source. */
  unreachable?: string | undefined;
}

/** The links a type holds the key of, each with the property that holds it (pure): never through a junction or at a date. */
export function heldLinks(manifest: OntologyManifest, type: ObjectTypeView, clear: (propertyId: string) => boolean)
  : { link: OntologyManifest['linkTypes'][number]; route: OntologyManifest['linkTypes'][number]['routes'][number]; other: string; property: ObjectTypeView['properties'][number] | undefined; skipped?: 'dated' | 'unseen' }[] {
  const out: ReturnType<typeof heldLinks> = [];
  for (const link of manifest.linkTypes.filter((l) => l.status === 'active')) {
    if (link.fromTypeId !== type.id && link.toTypeId !== type.id) continue;
    for (const route of link.routes) {
      if (route.junctionObject !== null) continue;
      if (!type.contributingObjects.some((c) => c.connectionId === route.connectionId && c.sourceObject === route.sourceObject)) continue;
      const other = link.fromTypeId === type.id ? link.toTypeId : link.fromTypeId;
      if (other === type.id && link.fromTypeId === link.toTypeId) continue;
      const property = type.properties.find((p) => p.status === 'active' && p.mappings.some((m) => m.connectionId === route.connectionId
        && m.sourceObject === route.sourceObject && m.fieldPath === route.foreignKeyField));
      const skipped = route.asOf !== undefined ? 'dated' as const : property === undefined || !clear(property.identityId) ? 'unseen' as const : undefined;
      out.push({ link, route, other, property, ...(skipped === undefined ? {} : { skipped }) });
    }
  }
  return out;
}

const present = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';

/** Each held link read with the type, through the executor: the records whose key names no record, per link. */
export async function readDangling(deps: RecognitionDeps, ctx: Context, manifest: OntologyManifest, type: ObjectTypeView,
  clear: (propertyId: string) => boolean): Promise<DanglingRead> {
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const held = heldLinks(manifest, type, clear);
  const findings: RawFinding[] = [];
  let examined = 0;
  let unproven = 0;
  let population = 0;
  const skipped = held.filter((h) => h.skipped !== undefined).length;
  for (const h of held.filter((x) => x.skipped === undefined)) {
    const other = manifest.objectTypes.find((t) => t.id === h.other);
    if (other === undefined) continue;
    const out = await deps.services.call(runPlan, {
      body: {
        plan: {
          schemaVersion: '1', ontologyVersionId: manifest.version.id,
          nodes: [{ objectTypeId: type.id, filters: [] }, { objectTypeId: other.id, filters: [] }],
          hops: [{ from: 0, to: 1, linkTypeId: h.link.id, routeId: h.route.id }],
          select: [{ node: 0, property: h.property!.identityId }, { node: 1, property: other.titlePropertyIdentityId }], sort: [],
        },
        parameters: {}, trigger: 'structured', useCache: false,
      },
    }, call);
    if (out.outcome === 'refusal') {
      if (out.refusal.code === 'query.source_unavailable') return { findings: [], population, detail: { examined, unproven, skipped }, unreachable: out.refusal.code };
      // Not proven against the data (it does not hold, or could not be tested), or past a bound: nothing is raised on it.
      unproven += 1;
      continue;
    }
    examined += 1;
    population = Math.max(population, out.result.population);
    const objects = [...out.result.page.objects];
    for (let index = 1; index < out.result.page.count; index += 1) {
      objects.push(...(await deps.services.call(readResultPage, { params: { queryId: out.result.queryId, page: index } }, call)).objects);
    }
    for (const o of objects) {
      if (!present(o.values[h.property!.apiName])) continue;
      if ((o.links?.['0'] ?? []).length > 0) continue;
      findings.push({
        objectIds: [o.id], properties: [h.property!.apiName], statistic: 'dangling_reference', value: 1, threshold: 1, thresholdProperty: null,
        sampleSize: out.result.population, score: 1,
      });
    }
  }
  return { findings, population, detail: { examined, unproven, skipped } };
}
