// What an answer's values point at, by name (D388). A property that holds another object's key (an order's supplier, a
// delivery's site: the foreign key of a link type's route) is shown as that object's title, never its identifier: "where
// did my amplifier come from" is answered "Acme Ltd", not "s01". Nothing about one type or question: the link types say
// which properties point where. The titles are read as the asker, by the same engine, so a title they may not see is not
// shown (the identifier stays); the identifiers stay the values, for grouping, filtering and following.

import type { OntologyManifest, PropertyView } from '../../contracts/ontology/manifest.contract.ts';
import { PLAN_SCHEMA_VERSION, queryPlan } from '../../contracts/planner/plan.contract.ts';
import type { QueryResult, ResultGroup, ResultObject } from '../../contracts/executor/result.contract.ts';

/** Distinct values one column is named for, at most: an answer of more is named for its first ones. */
export const MAX_NAMED = 500;
/** Where the key is a record's identifier with no property of its own, the objects of the type read to find them, at most. */
export const MAX_SCANNED = 5_000;

type Manifest = Pick<OntologyManifest, 'objectTypes' | 'linkTypes'>;
type ObjectType = OntologyManifest['objectTypes'][number];

/** Where a reference points: the type, and either the property holding the key there or the source records' identifier. */
export interface Reference {
  type: ObjectType;
  key: PropertyView | undefined;
  /** The system and source object whose records' identifiers the values are, where no property holds them. */
  identifier: { connectionId: string; sourceObject: string } | undefined;
}

/**
 * The type a property points at, and how its values are found there: where one of its mappings is a link route's foreign
 * key (the route's system, source object and field), the other end of that link and the property mapped from the route's
 * referenced field, or, where that field is the source records' identifier and no property holds it, the records
 * themselves. A junction (many to many) points at nothing by itself.
 */
export function referenceOf(manifest: Manifest, typeId: string, property: PropertyView): Reference | undefined {
  for (const m of property.mappings) {
    for (const link of manifest.linkTypes) {
      if (link.status === 'retired' || (link.fromTypeId !== typeId && link.toTypeId !== typeId)) continue;
      for (const route of link.routes) {
        if (route.junctionObject !== null || route.connectionId !== m.connectionId || route.sourceObject !== m.sourceObject || route.foreignKeyField !== m.fieldPath) continue;
        const other = manifest.objectTypes.find((t) => t.id === (link.fromTypeId === typeId ? link.toTypeId : link.fromTypeId));
        if (other === undefined) continue;
        const connection = route.referencedConnectionId ?? route.connectionId;
        const object = route.referencedObject ?? other.contributingObjects.find((c) => c.connectionId === connection)?.sourceObject;
        if (object === undefined) continue;
        const key = other.properties.find((p) => p.status !== 'retired'
          && p.mappings.some((x) => x.connectionId === connection && x.sourceObject === object && x.fieldPath === route.referencedField));
        // Its own key is not a reference (a supplier's id names the supplier already).
        if (key !== undefined && !(other.id === typeId && key.identityId === property.identityId)) return { type: other, key, identifier: undefined };
        const identified = other.contributingObjects.some((c) => c.connectionId === connection && c.sourceObject === object && c.identifierFieldPath === route.referencedField);
        if (key === undefined && identified) return { type: other, key: undefined, identifier: { connectionId: connection, sourceObject: object } };
      }
    }
  }
  return undefined;
}

/** Runs a plan as the asker: its answer, or undefined where it was refused. */
export type ReadTitles = (input: { plan: ReturnType<typeof queryPlan.parse>; parameters: Record<string, unknown>; references: boolean }) => Promise<QueryResult | undefined>;

/** A title as the reader may see it: decided, or where the systems disagree, each value they hold ("Acme Ltd / Acme Ltd (erp)"). */
function titleOf(o: ResultObject, apiName: string): string | undefined {
  if (o.masked.includes(apiName) || o.redacted.includes(apiName)) return undefined;
  if (o.disputed.includes(apiName)) {
    const held = [...new Set((o.held?.[apiName] ?? []).map((h) => h.value).filter((v): v is string => typeof v === 'string' && v.trim() !== ''))];
    return held.length === 0 ? undefined : held.join(' / ');
  }
  const value = o.values[apiName];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** The titles of the objects these values point at, by value, and each one's id: undefined where none is found. */
export async function lookupTitles(manifest: Manifest & { version: { id: string } }, typeId: string, property: PropertyView,
  rawValues: readonly unknown[], read: ReadTitles): Promise<{ objectTypeId: string; titles: Record<string, string>; ids: Record<string, string> } | undefined> {
  const target = referenceOf(manifest, typeId, property);
  if (target === undefined || target.type.titlePropertyIdentityId === target.key?.identityId) return undefined;
  const title = target.type.properties.find((p) => p.identityId === target.type.titlePropertyIdentityId);
  if (title === undefined) return undefined;
  const values = [...new Set(rawValues.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number'))].slice(0, MAX_NAMED);
  if (values.length === 0) return undefined;
  const key = target.key;
  // By the key property where there is one (found at the source); else the type's objects, matched by their records.
  const plan = queryPlan.parse({
    schemaVersion: PLAN_SCHEMA_VERSION, ontologyVersionId: manifest.version.id,
    nodes: [{ objectTypeId: target.type.id, filters: key === undefined ? [] : [{ property: key.identityId, op: 'in', value: { param: 'p1' } }] }],
    select: [{ node: 0, property: title.identityId }, ...(key === undefined ? [] : [{ node: 0, property: key.identityId }])],
    limit: key === undefined ? MAX_SCANNED : MAX_NAMED,
  });
  const found = await read({ plan, parameters: key === undefined ? {} : { p1: values }, references: key === undefined }).catch(() => undefined);
  if (found === undefined || (key === undefined && found.population > MAX_SCANNED)) return undefined;
  const wanted = new Set(values.map(String));
  const titles: Record<string, string> = {};
  const ids: Record<string, string> = {};
  for (const o of found.page.objects) {
    const name = titleOf(o, title.apiName);
    if (name === undefined) continue;
    const keys = key !== undefined
      ? [o.values[key.apiName]].filter((v): v is string | number => typeof v === 'string' || typeof v === 'number').map(String)
      : (o.records ?? []).filter((r) => r.connectionId === target.identifier!.connectionId && r.sourceObject === target.identifier!.sourceObject && wanted.has(r.reference)).map((r) => r.reference);
    for (const k of keys) { titles[k] = name; ids[k] = o.id; }
  }
  return Object.keys(titles).length === 0 ? undefined : { objectTypeId: target.type.id, titles: tellApart(titles, ids), ids };
}

/**
 * ENG-816: one title held by different objects among those named (three presses at three sites, each "press 1") told
 * apart by the key each is pointed at by ("press 1 (AST-0012)"), so a count by asset never reads "press 1, press 1". Two
 * keys of one object (its records in two systems) are one object, so its title stands.
 */
export function tellApart(titles: Readonly<Record<string, string>>, ids: Readonly<Record<string, string>>): Record<string, string> {
  const holders = new Map<string, Set<string>>();
  for (const [k, title] of Object.entries(titles)) {
    const held = holders.get(title) ?? new Set<string>();
    held.add(ids[k] ?? k);
    holders.set(title, held);
  }
  return Object.fromEntries(Object.entries(titles).map(([k, title]) => [k, (holders.get(title)?.size ?? 0) > 1 && title !== k ? `${title} (${k})` : title]));
}

/**
 * Each column that points at another type named: its distinct values (at most MAX_NAMED) looked up there by key, and
 * each found one's title and id kept beside the column. A column whose type has no title, or that the asker cannot read, is left.
 */
export async function nameReferences(manifest: Manifest & { version: { id: string } }, nodeTypes: readonly (string | undefined)[],
  header: Pick<QueryResult, 'columns'>, items: readonly (ResultObject | ResultGroup)[], read: ReadTitles): Promise<void> {
  for (const column of header.columns) {
    const typeId = nodeTypes[column.node];
    const type = manifest.objectTypes.find((t) => t.id === typeId);
    const property = type?.properties.find((p) => p.identityId === column.property);
    if (type === undefined || property === undefined || column.effect !== 'allow') continue;
    const values = items.map((item) => ('key' in item ? item.key : item.values)[column.apiName]);
    const named = await lookupTitles(manifest, type.id, property, values, read);
    if (named !== undefined) column.references = { objectTypeId: named.objectTypeId, titles: named.titles, objects: named.ids };
  }
}

/** A value as text, for a linked column: what the reader may see of it, or undefined. */
function textOf(o: ResultObject, apiName: string): string | undefined {
  if (o.masked.includes(apiName) || o.redacted.includes(apiName)) return undefined;
  if (o.disputed.includes(apiName)) {
    const held = [...new Set((o.held?.[apiName] ?? []).map((h) => h.value).filter((v) => v !== null && v !== undefined).map(String))];
    return held.length === 0 ? undefined : held.join(' / ');
  }
  const value = o.values[apiName];
  if (value === null || value === undefined) return undefined;
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * ENG-567: other fields of the objects a column's values point at (a table's linked columns), as D388 names them: the
 * column's distinct values (at most MAX_NAMED) looked up by key in the type the column points at, read as the asker, and
 * each field's value kept beside the column by key. A column that points at nothing, or a field not on the type it points
 * at, is left; a value the asker may not see is not given.
 */
export async function linkedFields(manifest: Manifest & { version: { id: string } }, nodeTypes: readonly (string | undefined)[],
  header: Pick<QueryResult, 'columns'>, items: readonly (ResultObject | ResultGroup)[], through: readonly { via: string; property: string }[],
  read: ReadTitles): Promise<void> {
  for (const column of header.columns) {
    const wanted = through.filter((t) => t.via === column.property);
    if (wanted.length === 0 || column.effect !== 'allow') continue;
    const typeId = nodeTypes[column.node];
    const type = manifest.objectTypes.find((t) => t.id === typeId);
    const via = type?.properties.find((p) => p.identityId === column.property);
    if (type === undefined || via === undefined) continue;
    const target = referenceOf(manifest, type.id, via);
    if (target === undefined || (target.key === undefined && target.identifier === undefined)) continue;
    const fields = wanted.map((w) => target.type.properties.find((p) => p.identityId === w.property && p.status !== 'retired'))
      .filter((p): p is PropertyView => p !== undefined);
    if (fields.length === 0) continue;
    const values = [...new Set(items.map((item) => ('key' in item ? item.key : item.values)[column.apiName])
      .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number'))].slice(0, MAX_NAMED);
    if (values.length === 0) continue;
    const key = target.key;
    // By the key property where there is one; else the type's objects, matched by their records' identifiers, as D388 does.
    const plan = queryPlan.parse({
      schemaVersion: PLAN_SCHEMA_VERSION, ontologyVersionId: manifest.version.id,
      nodes: [{ objectTypeId: target.type.id, filters: key === undefined ? [] : [{ property: key.identityId, op: 'in', value: { param: 'p1' } }] }],
      select: [...(key === undefined ? [] : [{ node: 0, property: key.identityId }]), ...fields.map((f) => ({ node: 0, property: f.identityId }))],
      limit: key === undefined ? MAX_SCANNED : MAX_NAMED,
    });
    const found = await read({ plan, parameters: key === undefined ? {} : { p1: values }, references: key === undefined }).catch(() => undefined);
    if (found === undefined || (key === undefined && found.population > MAX_SCANNED)) continue;
    const wantedKeys = new Set(values.map(String));
    const keysOf = (o: ResultObject): string[] => (key !== undefined
      ? [o.values[key.apiName]].filter((v): v is string | number => typeof v === 'string' || typeof v === 'number').map(String)
      : (o.records ?? []).filter((r) => r.connectionId === target.identifier!.connectionId && r.sourceObject === target.identifier!.sourceObject && wantedKeys.has(r.reference))
        .map((r) => r.reference));
    column.linked = fields.map((f) => {
      const byKey: Record<string, string> = {};
      for (const o of found.page.objects) {
        const text = textOf(o, f.apiName);
        if (text !== undefined) for (const k of keysOf(o)) byKey[k] = text;
      }
      return { property: f.identityId, apiName: f.apiName, displayName: f.displayName, values: byKey };
    });
  }
}

