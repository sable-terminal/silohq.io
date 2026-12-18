// A link route's two ends as the relationship map knows them (C.H.A.O.S, D441): the field holding the key, in its
// system and source object, and the key it holds, each with the connector version it is read through. The executor and
// compile ask the map where each inferred route stands (contracts/ontology/relationshipMap.contract.ts) by these.

import type { LinkTypeView, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';
import type { PlanFoundLink } from '../../contracts/planner/plan.contract.ts';
import type { LinkAccess } from './access.service.ts';

type LinkRouteView = LinkTypeView['routes'][number];

/**
 * Whether a route must stand on the map before a value crosses it: one inferred from the values or the names (D408,
 * D75, C.H.A.O.S). A key the source declares, or a link a person declared through governance, is deterministic (CH-21),
 * and a many-to-many route is declared through its junction.
 */
export function needsStanding(route: LinkRouteView): boolean {
  return route.origin === 'inferred' && route.junctionObject === null;
}

/** The route's ends from the manifest, or undefined where the manifest does not hold both (a type no longer fed there). */
export function routeEndsOf(manifest: OntologyManifest, link: LinkTypeView, route: LinkRouteView): RouteEnds | undefined {
  if (route.junctionObject !== null) return undefined;
  const typeOf = (id: string) => manifest.objectTypes.find((t) => t.id === id);
  const ends = [typeOf(link.fromTypeId), typeOf(link.toTypeId)];
  const holds = (t: (typeof ends)[number]) => t?.contributingObjects.some((c) => c.connectionId === route.connectionId && c.sourceObject === route.sourceObject) === true;
  const holderType = ends.find(holds);
  if (holderType === undefined) return undefined;
  const holder = holderType.contributingObjects.find((c) => c.connectionId === route.connectionId && c.sourceObject === route.sourceObject)!;
  // A link of a type to itself (a part's parent part) holds and refers within one type.
  const otherType = link.fromTypeId === link.toTypeId ? holderType : ends.find((t) => t !== holderType);
  if (otherType === undefined) return undefined;
  const targetConnectionId = route.referencedConnectionId ?? route.connectionId;
  const target = route.referencedObject !== null && route.referencedObject !== undefined
    ? otherType.contributingObjects.find((c) => c.connectionId === targetConnectionId && c.sourceObject === route.referencedObject)
    : link.fromTypeId === link.toTypeId ? holder : otherType.contributingObjects.find((c) => c.connectionId === targetConnectionId);
  if (target === undefined) return undefined;
  return {
    linkTypeId: link.id, routeId: route.id, origin: route.origin, cardinality: link.cardinality,
    holder: { connectionId: holder.connectionId, object: holder.sourceObject, field: route.foreignKeyField, connectorVersion: holder.connectorVersion },
    target: { connectionId: target.connectionId, object: target.sourceObject, field: route.referencedField, connectorVersion: target.connectorVersion },
    ...(route.keyTransform === undefined ? {} : { keyTransform: route.keyTransform }),
    ...(route.extraKeyFields === undefined ? {} : { extraKeyFields: route.extraKeyFields }),
    ...(route.asOf === undefined ? {} : { asOf: route.asOf }),
  };
}

/**
 * A link found on the map that a plan carries, as the planner follows it (CH-40): one route, inferred, from the field
 * holding the key to the key it names. Never in the ontology; the executor tests it before any value crosses it.
 */
export function foundLinkAccess(f: PlanFoundLink, names: { forward?: string; reverse?: string; apiName?: string } = {}): LinkAccess {
  const route: LinkRouteView = {
    id: f.id, position: 0, connectionId: f.route.connectionId, sourceObject: f.route.sourceObject, foreignKeyField: f.route.foreignKeyField,
    referencedField: f.route.referencedField, junctionObject: null, referencedConnectionId: f.route.referencedConnectionId,
    referencedObject: f.route.referencedObject, origin: 'inferred',
    ...(f.route.keyTransform === undefined ? {} : { keyTransform: f.route.keyTransform }),
    ...(f.route.extraKeyFields === undefined ? {} : { extraKeyFields: f.route.extraKeyFields }),
    ...(f.route.asOf === undefined ? {} : { asOf: f.route.asOf }),
  };
  return {
    link: {
      id: f.id, apiName: names.apiName ?? `found_${f.id.replace(/-/g, '').slice(-12)}`, status: 'active',
      forwardName: names.forward ?? 'refers to', reverseName: names.reverse ?? 'is referred to by',
      fromTypeId: f.fromTypeId, toTypeId: f.toTypeId, cardinality: f.cardinality, routes: [route], defaultRouteId: route.id,
    },
    routes: [route],
  };
}

/** Whether a hop's link is one found on the map rather than the ontology's (the manifest does not hold it). */
export const isFoundLink = (manifest: OntologyManifest, linkTypeId: string): boolean => !manifest.linkTypes.some((l) => l.id === linkTypeId);

