// A link route's two ends as the relationship map knows them (C.H.A.O.S, D441): the field holding the key, in its
// system and source object, and the key it holds, each with the connector version it is read through. The executor and
// compile ask the map where each inferred route stands (contracts/ontology/relationshipMap.contract.ts) by these.

import type { LinkTypeView, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';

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
  };
}
