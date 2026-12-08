// A value that names another record, named by that record's title (UI polish, 8 Dec 2026: an approval read
// "Supplier Id SUP-01 → SUP-02"; now "Supplier Avonside Castings → Northgate Metals", the codes kept beside them).
//
// A field names another record when its name is that record's kind followed by a key word ("Supplier Id", "Part number",
// "customer_ref") and the organisation's model links the two kinds. The record is then read by its key in a system that
// holds that kind, as the person reading; a value that names nothing they may see stays as it is. Nothing is guessed: a
// title is shown only once the record it names has been read.

import { useQuery } from '../data/query.data.ts';
import { humanise } from '../utils/format.util.ts';
import type { Vocabulary } from './vocabulary.hook.ts';

const KEY_WORD = /[\s_-]*(id|ref|reference|code|key|number|no)$/i;

export interface Reference {
  /** The kind of record the field names. */
  objectTypeId: string;
  /** The field said as the kind it names: "Supplier". */
  label: string;
  /** The systems that hold that kind. */
  connections: readonly string[];
}

/** The kind of record a field of a type names, where its name and the model's links both say so. */
export function referenceOf(vocabulary: Vocabulary | undefined, objectTypeId: string, field: string): Reference | undefined {
  if (vocabulary === undefined) return undefined;
  const type = vocabulary.objectTypes.find((t) => t.id === objectTypeId);
  const shown = type?.properties.find((p) => p.apiName === field)?.displayName ?? humanise(field);
  const named = humanise(field.replace(/([a-z])([A-Z])/g, '$1 $2'));
  for (const words of [shown, named]) {
    if (!KEY_WORD.test(words)) continue;
    const stem = words.replace(KEY_WORD, '').trim().toLowerCase();
    if (stem === '') continue;
    const target = vocabulary.objectTypes.find((t) => t.id !== objectTypeId
      && [t.displayName, t.pluralName].some((n) => n.toLowerCase() === stem || n.toLowerCase() === `${stem}s`)
      && vocabulary.linkTypes.some((l) => (l.fromTypeId === objectTypeId && l.toTypeId === t.id) || (l.fromTypeId === t.id && l.toTypeId === objectTypeId)));
    if (target !== undefined) return { objectTypeId: target.id, label: target.displayName, connections: target.connections };
  }
  return undefined;
}

/** The title of the record a value names, read in the system the change is in where it holds that kind; else undefined. */
export function useReferenceTitle(reference: Reference | undefined, connectionId: string, value: unknown): string | undefined {
  const key = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  const connection = reference === undefined ? undefined : reference.connections.includes(connectionId) ? connectionId : reference.connections[0];
  const read = useQuery('readObjectView', reference !== undefined && connection !== undefined && key !== ''
    ? { body: { objectTypeId: reference.objectTypeId, object: { connectionId: connection, reference: key } } } : null, { staleMs: 5 * 60_000 });
  const view = read.data?.outcome === 'object' ? read.data.view : undefined;
  const title = view?.title;
  return title === null || title === undefined || String(title) === '' || String(title) === key ? undefined : String(title);
}
