// Where a type's objects come from, by the systems' names, and a type told apart from another of the same name (UI
// polish, 8 Dec 2026: Explore listed "Parts" twice, one from the ERP and one from the PLM, with nothing between them).
// The systems are named where the person may list connections; otherwise by how many systems a type reads.

import { usePermit, useQuery } from '../data/query.data.ts';
import type { ObjectType, Vocabulary } from './vocabulary.hook.ts';

export interface TypeSources {
  /** "Kestrel ERP", "Kestrel ERP and Kestrel PLM", or "From one system" where systems cannot be named. */
  sourcesOf(type: ObjectType): string;
  /** Another type the person may see has the same name. */
  sameNamed(type: ObjectType): boolean;
  /** The type's name, with its systems after it where another type shares the name. */
  nameOf(type: ObjectType, plural?: boolean): string;
}

export function useTypeSources(vocabulary: Vocabulary | undefined): TypeSources {
  const can = usePermit('listConnections').allowed;
  const connections = useQuery('listConnections', can === true ? { query: { limit: 500 } } : null, { staleMs: 5 * 60_000 });
  const names = new Map((connections.data?.connections ?? []).map((c) => [c.id, c.name]));
  const key = (t: ObjectType) => t.pluralName.trim().toLowerCase();
  const counts = new Map<string, number>();
  for (const t of vocabulary?.objectTypes ?? []) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1);
  const sourcesOf = (t: ObjectType) => {
    const named = t.connections.map((id) => names.get(id)).filter((n): n is string => n !== undefined);
    if (named.length > 0) return named.length === 1 ? named[0]! : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
    if (t.resolutionClass === 'resolvable') return `Merged across ${t.connections.length} systems`;
    return t.connections.length > 1 ? `From ${t.connections.length} systems` : 'From one system';
  };
  const sameNamed = (t: ObjectType) => (counts.get(key(t)) ?? 0) > 1;
  const nameOf = (t: ObjectType, plural = true) => {
    const name = plural ? t.pluralName : t.displayName;
    return sameNamed(t) ? `${name} · ${sourcesOf(t)}` : name;
  };
  return { sourcesOf, sameNamed, nameOf };
}

/**
 * ENG-815: a type picker's options, a type sharing its name with another told apart by its systems ("Contracts · Quellbrook
 * ERP", "Contracts · Ostrey business system"), as Explore names them; one name for one type stays as it is.
 */
export function useTypeOptions(vocabulary: Vocabulary | undefined): (plural?: boolean, types?: readonly ObjectType[]) => { value: string; label: string }[] {
  const sources = useTypeSources(vocabulary);
  return (plural = false, types = vocabulary?.objectTypes ?? []) => types.map((t) => ({ value: t.id, label: sources.nameOf(t, plural) }));
}
