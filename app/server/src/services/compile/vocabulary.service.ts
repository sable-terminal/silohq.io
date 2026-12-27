// The vocabulary as the model is told it (spec 26.4, 62.1): names, descriptions, types,
// declared time fields and link routes, from the reader's own vocabulary only. No sample,
// no value, no row. Names are API names, so what the model says back resolves exactly;
// display names go in the descriptions, in the organisation's own words.

import type { z } from 'zod';
import type { getVocabulary } from '../../contracts/compile/compile.contract.ts';
import type { vocabulary } from '../../contracts/model-gateway/call.contract.ts';
import type { LinkAccess, OwnNames, ReaderAccess, TypeAccess } from '../planner/access.service.ts';
import { needsStanding } from '../planner/routeEnds.service.ts';
import type { MetricView } from '../../contracts/ontology/manifest.contract.ts';
import { referenceOf } from '../executor/references.service.ts';
import { describeRecipe } from '../planner/calculation.service.ts';
import type { LinkMeaningView } from '../../contracts/ontology/relationshipMap.contract.ts';
import { meaningOf, meaningPhrase } from '../../utils/linkMeaning.util.ts';

/** How a route is named to the model, when a link has more than one. */
export const routeName = (position: number): string => `route_${position}`;

const describe = (displayName: string, description: string | null): string =>
  (description === null ? displayName : `${displayName}: ${description}`).slice(0, 2_000);

export type { OwnNames };
export const NO_OWN_NAMES: OwnNames = { types: new Map(), properties: new Map(), links: new Map(), metrics: new Map() };
export const ownKey = (typeId: string, identityId: string): string => `${typeId}\u0000${identityId}`;

export function ownNamesOf(rows: readonly { elementKind: string; elementId: string; objectTypeId: string | null; name: string; pluralName: string | null; reverseName?: string | null }[]): OwnNames {
  return {
    types: new Map(rows.filter((r) => r.elementKind === 'object_type').map((r) => [r.elementId, { name: r.name, pluralName: r.pluralName }])),
    properties: new Map(rows.filter((r) => r.elementKind === 'property' && r.objectTypeId !== null).map((r) => [ownKey(r.objectTypeId!, r.elementId), r.name])),
    links: new Map(rows.filter((r) => r.elementKind === 'link_type').map((r) => [r.elementId, { name: r.name, reverseName: r.reverseName ?? null }])),
    metrics: new Map(rows.filter((r) => r.elementKind === 'metric').map((r) => [r.elementId, r.name])),
  };
}

const quoted = (words: string): string => `"${words.replaceAll('"', '\'')}"`;

/** The organisation's aliases by column (spec 21.6), as compile reads them for the vocabulary. */
export type ColumnAliases = ReadonlyMap<string, string>;
export const columnKey = (connectionId: string, fieldPath: string): string => `${connectionId}\u0000${fieldPath}`;

/** A property's names besides its API name: its display name, and its columns' aliases (26.7: an alias is inherited everywhere). */
function aliasesOf(p: { displayName: string; apiName: string; mappings: readonly { connectionId: string; fieldPath: string }[] }, columns: ColumnAliases): string[] {
  const names = new Set<string>();
  if (p.displayName.toLowerCase() !== p.apiName.replaceAll('_', ' ')) names.add(p.displayName.slice(0, 200));
  for (const m of p.mappings) {
    const alias = columns.get(columnKey(m.connectionId, m.fieldPath));
    if (alias !== undefined && alias.toLowerCase() !== p.displayName.toLowerCase()) names.add(alias.slice(0, 200));
  }
  return [...names].slice(0, 20);
}

/**
 * D423: the organisation's metrics this reader may use: over a type they may see, every property the metric reads one
 * they may see (the property it measures, one they may read whole).
 */
export function metricsOf(access: ReaderAccess): MetricView[] {
  // Their own model: the reader's own metrics beside the organisation's, under the same rule.
  return [...(access.manifest.metrics ?? []), ...(access.own?.metrics ?? [])].filter((m) => {
    if (m.status === 'retired' || m.status === 'proposed') return false;
    const t = access.types.get(m.objectTypeId);
    if (t === undefined) return false;
    const read = [...m.where, ...m.share].map((c) => c.propertyIdentityId).concat(m.timePropertyIdentityId === null ? [] : [m.timePropertyIdentityId]);
    if (read.some((id) => !t.properties.has(id))) return false;
    return m.propertyIdentityId === null || t.properties.get(m.propertyIdentityId)?.effect === 'allow';
  });
}

const MEASURE_SAID: Readonly<Record<string, string>> = { count: 'how many', sum: 'the total', avg: 'the average', min: 'the lowest', max: 'the highest', share: 'the share' };

/** D423: a metric as the model is told it: its name, what it is, how it is measured, and which way is better (names, never its conditions' values). */
function describeMetric(m: MetricView, t: TypeAccess): string {
  const property = m.propertyIdentityId === null ? '' : ` of ${t.properties.get(m.propertyIdentityId)?.property.displayName ?? 'a property'}`;
  const how = m.measure === 'share' ? `the share of ${t.type.pluralName.toLowerCase()} meeting its condition` : `${MEASURE_SAID[m.measure]}${property} over ${t.type.pluralName.toLowerCase()}`;
  return describe(m.displayName, `${m.description === null ? '' : `${m.description} `}It is ${how}; ${m.better} is better.`);
}

export function modelVocabulary(access: ReaderAccess, columns: ColumnAliases = new Map(), own: OwnNames = access.own?.names ?? NO_OWN_NAMES,
  /** C.H.A.O.S (D441): the inferred routes that stand as fact now (compile/linkStanding.service.ts). */
  proven: ReadonlySet<string> = new Set(),
  /** CH-79: routes proven end to end, in words, by the type each starts from (compile/linkStanding.service.ts). */
  chains: ReadonlyMap<string, readonly string[]> = new Map(),
  /** ENG-641: proven routes between records of the same kind, measured as hierarchies, by route id. */
  hierarchies: ReadonlyMap<string, { levels: number; deeper: boolean; cycles: number }> = new Map(),
  /** Stage 6 (ENG-642): what each inferred route means on the map, by route id; the rest are read from their names. */
  meanings: ReadonlyMap<string, LinkMeaningView> = new Map(),
  /** ENG-783: a category column's values, by `${type id}:${property identity id}` (the planning-values carve-out). */
  held: ReadonlyMap<string, readonly string[]> = new Map()): z.input<typeof vocabulary> {
  const types = [...access.types.values()];
  const nameOf = new Map(types.map((t) => [t.type.id, t.type.apiName]));
  return {
    objectTypes: types.map((t) => ({
      name: t.type.apiName,
      description: (() => {
        // Their own model: the asker's words for the type come first, so a question in them means this type.
        const theirs = own.types.get(t.type.id);
        const said = theirs === undefined ? '' : `The asker calls these ${quoted(theirs.pluralName ?? theirs.name)} (one: ${quoted(theirs.name)}). `;
        // Stage 5: made from the asker's own spreadsheet, theirs alone (its name is their words, never a value).
        const source = t.type.contributingObjects.map((c) => access.own?.sources?.get(c.connectionId)).find((x) => x !== undefined);
        const theirData = source === undefined ? '' : `The asker's own data, from their spreadsheet ${quoted(source)}. `;
        // CH-79: routes proven end to end from these, so a question needing them reuses the route rather than finding it.
        const routes = chains.get(t.type.id) ?? [];
        const proven = routes.length === 0 ? '' : ` Routes Silo has proven from these, each record still checked: ${routes.join('; ')}.`;
        // ENG-783: the usual date, so "in 2026" with no date named is on it ("spend in 2026": when ordered, not when received).
        const usual = t.type.timeFields.find((f) => f.isDefault && t.properties.has(f.propertyIdentityId));
        const dated = usual === undefined || t.type.timeFields.length < 2 ? ''
          : ` Their usual date is ${t.properties.get(usual.propertyIdentityId)!.property.apiName}: a period the question puts on them without naming a date is on it.`;
        const told = `${proven}${dated}`;
        return describe(`${theirData}${said}${t.type.displayName}`, t.type.description === null && told === '' ? t.type.description : `${t.type.description ?? ''}${told}`.trim());
      })(),
      properties: [...t.properties.values()].map((p) => ({
        name: p.property.apiName, type: p.property.dataType,
        description: (() => {
          // Their own calculation: told as the asker's, with how it is worked out.
          const calculation = access.own?.calculations.get(p.property.identityId);
          // Their own set (stage 3): a question about it is about this type, where this is true.
          if (calculation?.recipe.kind === 'in_set') {
            const things = (own.types.get(t.type.id)?.pluralName ?? t.type.pluralName).toLowerCase();
            return describe(`The asker's own set ${quoted(p.property.displayName)}`,
              `true for the ${things} in it. A question about ${quoted(p.property.displayName.toLowerCase())} is about ${things} where this is true.`);
          }
          if (calculation !== undefined) {
            return describe(`The asker's own calculation, ${quoted(p.property.displayName)}`,
              describeRecipe(calculation.recipe, (id) => t.properties.get(id)?.property.displayName ?? 'a property', { numbers: false }));
          }
          const theirs = own.properties.get(ownKey(t.type.id, p.property.identityId));
          return describe(`${theirs === undefined ? '' : `The asker calls this ${quoted(theirs)}. `}${p.property.displayName}`, p.property.description);
        })(),
        ...(() => {
          const theirs = own.properties.get(ownKey(t.type.id, p.property.identityId));
          const names = [...new Set([...(theirs === undefined ? [] : [theirs.slice(0, 200)]), ...aliasesOf(p.property, columns)])].slice(0, 20);
          return names.length === 0 ? {} : { aliases: names };
        })(),
        // D409: an enum's declared values, the meanings its code maps give.
        ...(() => {
          if (p.property.dataType !== 'enum') return {};
          const values = [...new Set(p.property.mappings.flatMap((m) => Object.values(m.valueMap ?? {})))].filter((v) => v.length > 0 && v.length <= 200).slice(0, 50);
          return values.length === 0 ? {} : { values };
        })(),
        // ENG-783: what a category column's records hold, where its system lets Silo's AI read them.
        ...(() => {
          const values = held.get(`${t.type.id}:${p.property.identityId}`) ?? [];
          return values.length === 0 ? {} : { held: [...values] };
        })(),
      })),
      // The usual date first (ENG-783).
      timeFields: [...t.type.timeFields].sort((a, b) => Number(b.isDefault) - Number(a.isDefault)).filter((f) => t.properties.has(f.propertyIdentityId))
        .map((f) => t.properties.get(f.propertyIdentityId)!.property.apiName),
    })),
    linkTypes: [...access.links.values()].flatMap((l: LinkAccess) => {
      const theirs = own.links.get(l.link.id);
      const said = theirs === undefined ? '' : `The asker calls these ${quoted(theirs.name)} / ${quoted(theirs.reverseName ?? l.link.reverseName)}. `;
      // C.H.A.O.S (D441): a link inferred from the values is proven against its source records before a value crosses it.
      // Stage 6: one whose values hold but whose meaning nothing establishes is refused until a person confirms it.
      const standing = (r: (typeof l.routes)[number]) => (!needsStanding(r) ? '' : proven.has(r.id)
        ? ' (inferred from the values and proven against its source records)'
        : meanings.get(r.id)?.established === false
          ? ' (inferred from the values, but what it means is not established: Silo refuses it until a person confirms it)'
          : ' (inferred from the values and not yet proven: Silo tests it against its source records before using it, and refuses it if it does not hold; where a proven link joins the same things, prefer that)');
      // Stage 6 (ENG-642): what each route means, so two links between the same types are never taken for each other.
      const meant = (r: (typeof l.routes)[number]) => {
        const said = routeMeaning(access, l, r, meanings.get(r.id));
        return said === undefined ? '' : ` ${said}.`;
      };
      // ENG-783: a link from a type to itself says which way each name goes, so a hop's along can choose.
      const self = (() => {
        if (l.link.fromTypeId !== l.link.toTypeId) return '';
        const t = access.types.get(l.link.fromTypeId)?.type;
        const one = t?.displayName.toLowerCase() ?? 'record';
        const many = t?.pluralName.toLowerCase() ?? 'records';
        const key = l.routes[0]?.foreignKeyField.replace(/_+/g, ' ') ?? 'key';
        return ` (joins ${one} to ${one}, by ${key}. A hop along forward goes from a ${one} to the ${many} whose ${key} is it ("${l.link.forwardName}": the ${many} under or belonging to it). `
          + `A hop along reverse goes from a ${one} to the ${one} its own ${key} names ("${l.link.reverseName}": the one it is under))`;
      })();
      const base = { name: l.link.apiName, from: nameOf.get(l.link.fromTypeId)!, to: nameOf.get(l.link.toTypeId)!,
        description: `${said}${l.link.forwardName} / ${l.link.reverseName}${self}`.slice(0, 2_000) };
      // ENG-641: records of the same kind within each other: a question follows one level per hop, as deep as it says.
      const hierarchy = (r: (typeof l.routes)[number]) => {
        const h = hierarchies.get(r.id);
        if (h === undefined) return '';
        const loops = h.cycles === 0 ? '' : `, with ${h.cycles} loop${h.cycles === 1 ? '' : 's'}`;
        // Stage 6: one record replacing another is a succession in time, not records within each other.
        if (meanings.get(r.id)?.says === 'replacement') {
          return ` (one replacing another: up to ${h.deeper ? `more than ${h.levels}` : h.levels} in a row${loops}; each hop of a plan follows one replacement, so a record named at the time is the one asked about unless the question asks what replaced it)`;
        }
        return ` (records of the same kind within each other: ${h.deeper ? `more than ${h.levels}` : h.levels} level${h.levels === 1 ? '' : 's'} deep at most${loops}; each hop of a plan follows one level)`;
      };
      const described = (r: (typeof l.routes)[number]) => ({ description: `${base.description}${standing(r)}${hierarchy(r)}${meant(r)}`.slice(0, 2_000) });
      // D424: the link's own properties held on a route, by name and type.
      const linkProperties = (routeId: string) => {
        const properties = (l.link.properties ?? []).filter((p) => p.mappings.some((m) => m.routeId === routeId))
          .map((p) => ({ name: p.apiName, type: p.dataType, ...(p.description === null ? {} : { description: p.description.slice(0, 2_000) }) }));
        return properties.length === 0 ? {} : { properties };
      };
      return l.routes.length === 1 ? [{ ...base, ...described(l.routes[0]!), ...linkProperties(l.routes[0]!.id) }]
        : l.routes.map((r) => ({ ...base, ...described(r), route: routeName(r.position), ...linkProperties(r.id) }));
    }),
    // D423: the organisation's metrics the reader may use, each on its type.
    ...(() => {
      const metrics = metricsOf(access);
      return metrics.length === 0 ? {} : {
        metrics: metrics.map((m) => {
          // Their own model: their own metrics, and their names for the organisation's.
          const theirs = own.metrics.get(m.id);
          const said = access.own?.metrics.some((x) => x.id === m.id) === true ? 'The asker\'s own metric. ' : theirs === undefined ? '' : `The asker calls this ${quoted(theirs)}. `;
          return { name: m.apiName, objectType: access.types.get(m.objectTypeId)!.type.apiName, description: `${said}${describeMetric(m, access.types.get(m.objectTypeId)!)}`.slice(0, 2_000) };
        }),
      };
    })(),
    ...(() => {
      const interfaces = interfaceRoots(access);
      return interfaces.length === 0 ? {} : {
        interfaces: interfaces.map((i) => ({
          name: i.type.type.apiName, description: describe(i.type.type.displayName, i.type.type.description),
          properties: [...i.type.properties.values()].map((p) => ({ name: p.property.apiName, type: p.property.dataType, description: describe(p.property.displayName, p.property.description) })),
          implementedBy: i.implementedBy,
        })),
      };
    })(),
  };
}

/**
 * Stage 6 (ENG-642; v1.2 item 1): what one route of a link means, in words: the type holding the key, the field it is
 * held in, and what that field calls the record it names, as the map holds it (a person's words, where they confirmed it)
 * or as the route's names say. Names only, never a value; undefined where the route's ends are not both known.
 */
export function routeMeaning(access: ReaderAccess, l: LinkAccess, r: LinkAccess['routes'][number], onMap: LinkMeaningView | undefined): string | undefined {
  // A many-to-many route is held by the records between them, each naming both: what it means is the link's name.
  if (r.junctionObject !== null) return undefined;
  const holds = (typeId: string) => access.types.get(typeId)?.type.contributingObjects.some((c) => c.connectionId === r.connectionId && c.sourceObject === r.sourceObject) === true;
  const holderId = holds(l.link.toTypeId) ? l.link.toTypeId : holds(l.link.fromTypeId) ? l.link.fromTypeId : undefined;
  if (holderId === undefined) return undefined;
  const targetId = holderId === l.link.toTypeId ? l.link.fromTypeId : l.link.toTypeId;
  const holder = access.types.get(holderId)!.type;
  const target = access.types.get(targetId)?.type;
  if (target === undefined) return undefined;
  const targetConnection = r.referencedConnectionId ?? r.connectionId;
  const targetObject = r.referencedObject ?? target.contributingObjects.find((c) => c.connectionId === targetConnection)?.sourceObject;
  if (targetObject === undefined) return undefined;
  const m = onMap ?? meaningOf(
    { holder: { connectionId: r.connectionId, object: r.sourceObject, field: r.foreignKeyField }, target: { connectionId: targetConnection, object: targetObject, field: r.referencedField } },
    r.origin === 'declared_fk' ? 'declared_key' : r.origin === 'person_declared' ? 'person_declared' : 'earlier_inference', false, null,
    (r.extraKeyFields ?? []).map((k) => ({ holderField: k.foreignKeyField, targetField: k.referencedField })),
  );
  const field = [r.foreignKeyField, ...(r.extraKeyFields ?? []).map((k) => k.foreignKeyField)].join(' and ');
  const h = holder.displayName.toLowerCase();
  const t = target.displayName.toLowerCase();
  const phrase = m.words !== null ? `each ${h} names a ${t} in ${field}: in a person's words, ${m.words}` : meaningPhrase(m, h, t, field);
  // Stage 6 (item 2): a key held once per period is followed at the holding record's own date.
  const when = r.asOf === undefined ? '' : `, the one in effect on its ${r.asOf.holderTime} (never the latest by default)`;
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}${when}`;
}

/**
 * The interfaces the reader may stand a plan on (21.9): those they may see that a type they may
 * see implements, each as a type-shaped vocabulary entry whose properties are its shared
 * properties (an identity id here is the shared property's id).
 */
export function interfaceRoots(access: ReaderAccess): { type: TypeAccess; implementedBy: string[] }[] {
  const types = [...access.types.values()];
  return access.manifest.interfaces.filter((i) => access.interfaces.has(i.id)).flatMap((i) => {
    const implementedBy = types.filter((t) => t.type.implements.some((x) => x.interfaceId === i.id)).map((t) => t.type.apiName);
    if (implementedBy.length === 0) return [];
    const properties = new Map(access.manifest.sharedProperties.filter((s) => i.requiredSharedPropertyIds.includes(s.id)).map((s) => [s.id, {
      property: {
        identityId: s.id, apiName: s.apiName, displayName: s.displayName, description: s.description, dataType: s.dataType, typeParams: {},
        nullable: true, isMatchKey: false, sharedPropertyId: s.id, computedFunctionVersionId: null, status: 'active' as const, mappings: [],
      },
      effect: 'allow' as const,
    }]));
    const type = {
      id: i.id, apiName: i.apiName, displayName: i.displayName, pluralName: i.displayName, description: i.description, timeFields: [], implements: [],
    } as unknown as TypeAccess['type'];
    return [{ type: { type, properties, withheld: [] } as TypeAccess, implementedBy }];
  });
}

export function vocabularyView(access: ReaderAccess, own: OwnNames = access.own?.names ?? NO_OWN_NAMES): z.output<typeof getVocabulary.response> {
  const implemented = new Set([...access.types.values()].flatMap((t) => t.type.implements.map((i) => i.interfaceId)));
  return {
    ontologyVersionId: access.manifest.version.id,
    objectTypes: [...access.types.values()].map((t) => {
      const times = new Set(t.type.timeFields.map((f) => f.propertyIdentityId));
      const fallback = t.type.defaultTimeFieldPropertyIdentityId;
      // Their own model: their names in place of the organisation's, the organisation's kept beside them.
      const theirs = own.types.get(t.type.id);
      const names = theirs === undefined ? { displayName: t.type.displayName, pluralName: t.type.pluralName } : {
        displayName: theirs.name, pluralName: theirs.pluralName ?? theirs.name, organisationName: t.type.displayName, organisationPluralName: t.type.pluralName,
      };
      // Stage 5: made from their own data, said so.
      const ownData = t.type.contributingObjects.map((c) => access.own?.sources?.get(c.connectionId)).find((x) => x !== undefined);
      return {
        id: t.type.id, apiName: t.type.apiName, ...names, ...(ownData === undefined ? {} : { ownData }), description: t.type.description,
        resolutionClass: t.type.resolutionClass,
        titleProperty: t.properties.has(t.type.titlePropertyIdentityId) ? t.type.titlePropertyIdentityId : null,
        // The identifying property, where the reader may see it unshaped: one object can then be named in a filter (37.8).
        primaryKey: t.type.primaryKeyPropertyIdentityId !== null && t.properties.get(t.type.primaryKeyPropertyIdentityId)?.effect === 'allow' ? t.type.primaryKeyPropertyIdentityId : null,
        interfaces: t.type.implements.map((i) => i.interfaceId).filter((id) => access.interfaces.has(id)),
        properties: [...t.properties.values()].map((p) => {
          const own_ = own.properties.get(ownKey(t.type.id, p.property.identityId));
          return {
            identityId: p.property.identityId, apiName: p.property.apiName,
            ...(own_ === undefined ? { displayName: p.property.displayName } : { displayName: own_, organisationName: p.property.displayName }),
            dataType: p.property.dataType, description: p.property.description ?? null, effect: p.effect, isTimeField: times.has(p.property.identityId),
            // Their own calculation: theirs alone, worked out from the type's own properties; or their own set (stage 3).
            ...(access.own?.calculations.has(p.property.identityId) === true ? { yours: true } : {}),
            ...(access.own?.calculations.get(p.property.identityId)?.recipe.kind === 'in_set' ? { inSet: p.property.identityId } : {}),
            // ENG-567: where its values name another type's objects (by that type's key), and the reader may see that type.
            ...((): { pointsAt?: string } => {
              const target = referenceOf(access.manifest, t.type.id, p.property);
              return target !== undefined && (target.key !== undefined || target.identifier !== undefined) && access.types.has(target.type.id) ? { pointsAt: target.type.id } : {};
            })(),
          };
        }),
        defaultTimeField: fallback !== null && t.properties.has(fallback) ? fallback : null,
        // The connections it reads from, by id only: so Ask can say which connected systems nothing reads yet.
        connections: [...new Set((t.type.contributingObjects ?? []).map((c) => c.connectionId))],
      };
    }),
    linkTypes: [...access.links.values()].map((l) => ({
      id: l.link.id, apiName: l.link.apiName,
      // Their own model: their names for the link, the organisation's kept beside them.
      ...(() => {
        const theirs = own.links.get(l.link.id);
        return theirs === undefined ? { forwardName: l.link.forwardName, reverseName: l.link.reverseName } : {
          forwardName: theirs.name, reverseName: theirs.reverseName ?? l.link.reverseName,
          organisationForwardName: l.link.forwardName, organisationReverseName: l.link.reverseName,
        };
      })(),
      fromTypeId: l.link.fromTypeId, toTypeId: l.link.toTypeId,
      routes: l.routes.map((r) => ({ id: r.id, position: r.position })),
      defaultRouteId: l.routes.some((r) => r.id === l.link.defaultRouteId) ? l.link.defaultRouteId : null,
      ...(() => {
        const own = (l.link.properties ?? []).filter((p) => p.mappings.some((m) => l.routes.some((r) => r.id === m.routeId)));
        return own.length === 0 ? {} : { properties: own.map((p) => ({ apiName: p.apiName, displayName: p.displayName, dataType: p.dataType })) };
      })(),
    })),
    interfaces: access.manifest.interfaces.filter((i) => implemented.has(i.id) && access.interfaces.has(i.id))
      .map((i) => ({ id: i.id, apiName: i.apiName, displayName: i.displayName, description: i.description })),
  };
}
