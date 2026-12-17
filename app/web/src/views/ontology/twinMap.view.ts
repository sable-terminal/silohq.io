// The organisation's map of what Silo understands (D411), pure: each system's types and how many of their columns Silo
// knows; each link by the system that holds the key and the one it names, and how Silo knows it; the types linked to nothing.

import { meaningOf, type Manifest, type Row } from '../connect/meanings.view.ts';

type ObjectType = Manifest['objectTypes'][number];

export interface SystemRow { connectionId: string; types: ObjectType[]; columns: number; known: number; linksOut: number }
export interface LinkRow { id: string; routeId: string; from: ObjectType; fromSystem: string; fromField: string; to: ObjectType; toSystem: string; toField: string; how: Row['how']; across: boolean }

const howOf = (origin: string): Row['how'] => (origin === 'declared_fk' ? 'system' : origin === 'person_declared' ? 'person' : 'values');

/** The map (pure): each system's types and columns understood, each link's route, and the types linked to nothing. */
export function mapOf(manifest: Manifest): { systems: SystemRow[]; links: LinkRow[]; islands: ObjectType[] } {
  const types = manifest.objectTypes.filter((t) => t.status !== 'retired');
  const byId = new Map(types.map((t) => [t.id, t]));
  const links: LinkRow[] = [];
  for (const l of manifest.linkTypes.filter((x) => x.status === 'active')) {
    const ends = [byId.get(l.fromTypeId), byId.get(l.toTypeId)];
    if (ends[0] === undefined || ends[1] === undefined) continue;
    for (const r of l.routes) {
      // The route's holder is the type fed by its source object; the other end is what its key names.
      const holder = ends.find((t) => t!.contributingObjects.some((c) => c.connectionId === r.connectionId && c.sourceObject === r.sourceObject)) ?? ends[0]!;
      const other = holder === ends[0] ? ends[1]! : ends[0]!;
      const toSystem = r.referencedConnectionId ?? r.connectionId;
      links.push({
        id: `${l.id}:${r.id}`, routeId: r.id, from: holder!, fromSystem: r.connectionId, fromField: `${r.sourceObject}.${r.foreignKeyField}`,
        to: other, toSystem, toField: `${r.referencedObject ?? other.contributingObjects.find((c) => c.connectionId === toSystem)?.sourceObject ?? ''}.${r.referencedField}`,
        how: howOf(r.origin), across: toSystem !== r.connectionId,
      });
    }
  }
  const connections = [...new Set(types.flatMap((t) => t.contributingObjects.map((c) => c.connectionId)))];
  const systems = connections.map((connectionId): SystemRow => {
    const fed = types.filter((t) => t.contributingObjects.some((c) => c.connectionId === connectionId));
    const rows = fed.flatMap((t) => t.properties.filter((p) => p.status !== 'retired').flatMap((p) => meaningOf(t, p, connectionId, manifest) ?? []));
    return { connectionId, types: fed, columns: rows.length, known: rows.filter((r) => r.how !== 'name').length, linksOut: links.filter((x) => x.across && x.fromSystem === connectionId).length };
  });
  const linked = new Set(links.flatMap((x) => [x.from.id, x.to.id]));
  return { systems, links, islands: types.filter((t) => !linked.has(t.id)) };
}

