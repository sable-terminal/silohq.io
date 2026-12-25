// An app in names and an app in ids (8 Dec 2026): what Silo's AI writes and reads, and what Studio validates and runs.
// Pure over its inputs: the asker's own vocabulary (what they may see, in their names), the Action types and metrics
// they may use. Every name is found as the vocabulary lists it (an API name, else a display or plural name, in any
// case); what is not found is said, never guessed. Where the AI follows a link the wrong way round and only the other
// way fits, it is read the way that fits; a selection a widget picks into that the app does not declare is declared,
// of the source's type. Everything else the validator checks, as it checks a person's save.
//
// Changing an app, the AI reads its draft in names. An element the asker may not see (a co-editor's column of a
// property withheld from them) is shown as a token with no name and put back as it was if the AI keeps it, so an app
// is never cut down to what one co-editor may see.

import type { z } from 'zod';
import type { vocabulary as modelVocabulary } from '../../contracts/model-gateway/call.contract.ts';
import { APP_SCHEMA_VERSION, type AppDefinition, type AppVariable, type AppWidget } from '../../contracts/studio/definition.contract.ts';
import type { NamedApp, NamedVariable, NamedWidget } from '../../contracts/studio/drafting.contract.ts';

export interface LookupProperty {
  identityId: string; apiName: string; displayName: string; dataType: string; description: string | null; masked: boolean; isTimeField: boolean; values: readonly string[];
  /** ENG-567: the type whose records its values name, where there is one. */
  pointsAt?: string | undefined;
}
export interface LookupType {
  id: string; apiName: string; displayName: string; pluralName: string; description: string | null; titleProperty: string | null; properties: readonly LookupProperty[];
}
export interface LookupLink { id: string; apiName: string; forwardName: string; reverseName: string; fromTypeId: string; toTypeId: string }
export interface LookupAction { id: string; apiName: string; displayName: string; description: string | null; objectTypeId: string | null; parameters: readonly { name: string; type: string }[] }
export interface LookupMetric { id: string; apiName: string; displayName: string; description: string | null; objectTypeId: string }

/** What the asker may see and use, as the AI is told it and as its names are found again. */
export interface Lookup {
  types: readonly LookupType[];
  links: readonly LookupLink[];
  actions: readonly LookupAction[];
  metrics: readonly LookupMetric[];
}

const norm = (s: string): string => s.trim().toLowerCase().replace(/[\s-]+/g, '_');
const matches = (wanted: string, ...candidates: (string | null | undefined)[]): boolean =>
  candidates.some((c) => c !== null && c !== undefined && norm(c) === norm(wanted));

function finder<T>(items: readonly T[], namesOf: (t: T) => (string | null | undefined)[]) {
  return (wanted: string): T | undefined => {
    const exact = items.find((t) => namesOf(t)[0] === wanted);
    return exact ?? items.find((t) => matches(wanted, ...namesOf(t)));
  };
}

/** The vocabulary as the model is told it: API names, with display names, values and readings in the descriptions (62.1). */
export function vocabularyFor(lookup: Lookup): z.input<typeof modelVocabulary> {
  const typeName = new Map(lookup.types.map((t) => [t.id, t.apiName]));
  const say = (display: string, description: string | null) => (description === null || description.trim() === '' ? display : `${display}: ${description}`).slice(0, 2_000);
  return {
    objectTypes: lookup.types.slice(0, 500).map((t) => ({
      name: t.apiName,
      description: say(`${t.displayName} (plural ${t.pluralName})`, t.description),
      properties: t.properties.slice(0, 500).map((p) => ({
        name: p.apiName, type: p.dataType,
        description: say(`${p.displayName}${p.masked ? '; masked for this person: shown but never filtered, sorted or grouped on' : ''}${t.titleProperty === p.identityId ? '; the title of each record' : ''}${p.pointsAt !== undefined && typeName.has(p.pointsAt) ? `; names a ${typeName.get(p.pointsAt)}, whose other properties a table can show as linked columns` : ''}`, p.description),
        ...(p.values.length === 0 ? {} : { values: p.values.slice(0, 50) }),
      })),
      ...(t.properties.some((p) => p.isTimeField) ? { timeFields: t.properties.filter((p) => p.isTimeField).map((p) => p.apiName).slice(0, 50) } : {}),
    })),
    linkTypes: lookup.links.filter((l) => typeName.has(l.fromTypeId) && typeName.has(l.toTypeId)).slice(0, 1_000).map((l) => ({
      name: l.apiName, from: typeName.get(l.fromTypeId)!, to: typeName.get(l.toTypeId)!,
      description: `Followed forward (from ${typeName.get(l.fromTypeId)} to ${typeName.get(l.toTypeId)}) it reads "${l.forwardName}"; reverse, "${l.reverseName}".`.slice(0, 2_000),
    })),
    actionTypes: lookup.actions.slice(0, 500).map((a) => ({
      name: a.apiName,
      description: say(`${a.displayName}${a.objectTypeId !== null && typeName.has(a.objectTypeId) ? `; acts on one ${typeName.get(a.objectTypeId)}` : ''}`, a.description),
      parameters: a.parameters.slice(0, 100).map((p) => ({ name: p.name, type: p.type })),
    })),
    metrics: lookup.metrics.filter((m) => typeName.has(m.objectTypeId)).slice(0, 500).map((m) => ({
      name: m.apiName, objectType: typeName.get(m.objectTypeId)!, description: say(m.displayName, m.description),
    })),
  };
}

// ----------------------------------------------------------------------------- names to ids

/** Tokens standing for elements the asker may not see, each put back as the id it was. */
export type Hidden = ReadonlyMap<string, string>;

export interface Resolved {
  definition: AppDefinition;
  /** What could not be found or bound, in words for the AI (corrected once) and the person (if it stays). */
  problems: string[];
}

const HIDDEN = /^#hidden:\d{1,4}$/;

/** The AI's app in names, as a definition of ids bound to the ontology version given. */
export function resolveNamed(named: NamedApp, lookup: Lookup, ontologyVersion: number, hidden: Hidden = new Map()): Resolved {
  const problems: string[] = [];
  const findType = finder(lookup.types, (t) => [t.apiName, t.displayName, t.pluralName]);
  const findLink = finder(lookup.links, (l) => [l.apiName, l.forwardName, l.reverseName]);
  const findAction = finder(lookup.actions, (a) => [a.apiName, a.displayName]);
  const findMetric = finder(lookup.metrics, (m) => [m.apiName, m.displayName]);
  const typeById = new Map(lookup.types.map((t) => [t.id, t]));
  const typeOf = (wanted: string, where: string): LookupType | undefined => {
    if (HIDDEN.test(wanted) && hidden.has(wanted)) return typeById.get(hidden.get(wanted)!) ?? { id: hidden.get(wanted)!, apiName: wanted, displayName: wanted, pluralName: wanted, description: null, titleProperty: null, properties: [] };
    const t = findType(wanted);
    if (t === undefined) problems.push(`${where}: there is no object type called ${wanted}`);
    return t;
  };
  const propertyOf = (type: LookupType | undefined, wanted: string, where: string): string | undefined => {
    if (HIDDEN.test(wanted)) {
      const id = hidden.get(wanted);
      if (id === undefined) problems.push(`${where}: ${wanted} is not one of the app's elements`);
      return id;
    }
    if (type === undefined) return undefined;
    const p = finder(type.properties, (x) => [x.apiName, x.displayName])(wanted);
    if (p === undefined) problems.push(`${where}: ${type.apiName} has no property called ${wanted}`);
    return p?.identityId;
  };
  const properties = (type: LookupType | undefined, wanted: readonly string[], where: string): string[] =>
    [...new Set(wanted.map((n, i) => propertyOf(type, n, `${where}.${i}`)).filter((x): x is string => x !== undefined))];

  // ---- Variables, each with the type it stands at.
  const variables: Record<string, AppVariable> = {};
  const standsAt = new Map<string, LookupType | undefined>();
  for (const v of named.variables) {
    const where = `variable ${v.name}`;
    if (variables[v.name] !== undefined) {
      problems.push(`${where}: declared twice`);
      continue;
    }
    if (v.kind === 'parameter') {
      variables[v.name] = { kind: 'parameter', type: v.type, ...(v.options === undefined ? {} : { options: v.options }) };
      continue;
    }
    if (v.kind === 'scenario') {
      variables[v.name] = { kind: 'scenario' };
      continue;
    }
    const type = typeOf(v.objectType, where);
    if (type === undefined) continue;
    if (v.kind === 'selection') {
      variables[v.name] = { kind: 'selection', objectTypeId: type.id };
      standsAt.set(v.name, type);
      continue;
    }
    let at: LookupType | undefined = type;
    const traversal: { linkTypeId: string; direction: 'forward' | 'reverse' }[] = [];
    for (const [i, hop] of (v.follow ?? []).entries()) {
      const link = findLink(hop.link);
      if (link === undefined) {
        problems.push(`${where}.follow.${i}: there is no link called ${hop.link}`);
        at = undefined;
        break;
      }
      const fits = (direction: 'forward' | 'reverse') => (direction === 'forward' ? link.fromTypeId : link.toTypeId) === at?.id;
      const direction = fits(hop.direction) ? hop.direction : fits(hop.direction === 'forward' ? 'reverse' : 'forward') ? (hop.direction === 'forward' ? 'reverse' : 'forward') : undefined;
      if (direction === undefined) {
        problems.push(`${where}.follow.${i}: ${link.apiName} does not continue from ${at?.apiName ?? 'where the set stands'}`);
        at = undefined;
        break;
      }
      traversal.push({ linkTypeId: link.id, direction });
      at = typeById.get(direction === 'forward' ? link.toTypeId : link.fromTypeId);
    }
    // The filter reads the start type's properties as object.<name>; each is declared by its identity.
    let filter: { cel: string; properties: string[] } | undefined;
    if (v.filter !== undefined) {
      const read = new Set<string>();
      let cel = v.filter;
      for (const m of v.filter.matchAll(/\bobject\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
        const p = finder(type.properties, (x) => [x.apiName, x.displayName])(m[1]!);
        if (p === undefined) {
          problems.push(`${where}.filter: ${type.apiName} has no property called ${m[1]}`);
          continue;
        }
        read.add(p.identityId);
        if (p.apiName !== m[1]) cel = cel.replaceAll(`object.${m[1]}`, `object.${p.apiName}`);
      }
      filter = { cel, properties: [...read] };
    }
    variables[v.name] = { kind: 'objectSet', objectTypeId: type.id, ...(filter === undefined ? {} : { filter }), ...(traversal.length === 0 ? {} : { traversal }) };
    standsAt.set(v.name, at);
  }
  const sourceType = (name: string | undefined): LookupType | undefined => (name === undefined ? undefined : standsAt.get(name));
  /** A selection a widget picks into: declared, of the source's type, where the app does not declare it. */
  const selection = (name: string | undefined, of: LookupType | undefined): string | undefined => {
    if (name === undefined) return undefined;
    if (variables[name] === undefined && of !== undefined) {
      variables[name] = { kind: 'selection', objectTypeId: of.id };
      standsAt.set(name, of);
    }
    return name;
  };

  // ---- Widgets.
  const actions = new Set<string>();
  const actionOf = (wanted: string, where: string): string | undefined => {
    if (HIDDEN.test(wanted) && hidden.has(wanted)) {
      actions.add(hidden.get(wanted)!);
      return hidden.get(wanted);
    }
    const a = findAction(wanted);
    if (a === undefined) {
      problems.push(`${where}: there is no Action called ${wanted}`);
      return undefined;
    }
    actions.add(a.id);
    return a.id;
  };
  const pages: AppDefinition['pages'] = named.pages.map((page) => ({
    id: page.id, title: page.title,
    widgets: page.widgets.flatMap((nw): AppWidget[] => {
      const where = `widget ${nw.id}`;
      const base = { id: nw.id, grid: nw.grid, ...(nw.title === undefined ? {} : { title: nw.title }) };
      const type = sourceType('source' in nw ? nw.source : 'target' in nw && typeof nw.target === 'string' ? nw.target : undefined);
      const emits = (into: string | undefined) => (into === undefined ? {} : { emits: { selectionChanged: selection(into, type)! } });
      switch (nw.kind) {
        case 'objectTable': {
          const sort = nw.sort === undefined ? undefined : propertyOf(type, nw.sort.column, `${where}.sort`);
          const rules = (nw.rowRules ?? []).flatMap((r, k) => {
            const property = propertyOf(type, r.column, `${where}.rowRules.${k}`);
            return property === undefined ? [] : [{ property, op: r.op, value: r.value, tone: r.tone, ...(r.label === undefined ? {} : { label: r.label }) }];
          });
          // ENG-567: other properties of the records a column names, through that column.
          const linked = (nw.linked ?? []).flatMap((l, k) => {
            const via = propertyOf(type, l.through, `${where}.linked.${k}.through`);
            const pointsAt = type?.properties.find((p) => p.identityId === via)?.pointsAt;
            const target = pointsAt === undefined ? undefined : typeById.get(pointsAt);
            if (via !== undefined && target === undefined) {
              problems.push(`${where}.linked.${k}: ${l.through} does not name another record, so nothing is read through it`);
              return [];
            }
            const property = propertyOf(target, l.field, `${where}.linked.${k}.field`);
            return via === undefined || property === undefined ? [] : [{ via, property }];
          });
          return [{
            ...base, kind: 'objectTable', source: nw.source, columns: properties(type, nw.columns, `${where}.columns`), ...emits(nw.selects),
            ...(sort === undefined ? {} : { sort: { property: sort, direction: nw.sort!.direction } }), ...(rules.length === 0 ? {} : { rowRules: rules }),
            ...(linked.length === 0 ? {} : { linkedColumns: linked }),
          }];
        }
        case 'objectList':
          return [{ ...base, kind: 'objectList', source: nw.source, properties: properties(type, nw.properties, `${where}.properties`), ...emits(nw.selects) }];
        case 'propertyList':
          return [{ ...base, kind: 'propertyList', source: nw.source, properties: properties(type, nw.properties, `${where}.properties`) }];
        case 'objectViewEmbed':
          return [{ ...base, kind: 'objectViewEmbed', source: nw.source }];
        case 'timeline':
          return [{ ...base, kind: 'timeline', source: nw.source }];
        case 'canvasEmbed':
          return [{ ...base, kind: 'canvasEmbed', source: nw.source, layout: nw.layout, ...emits(nw.selects) }];
        case 'chart': {
          const measure = nw.measure === undefined ? undefined : propertyOf(type, nw.measure, `${where}.measure`);
          const groupBy = nw.groupBy === undefined ? undefined : propertyOf(type, nw.groupBy, `${where}.groupBy`);
          return [{
            ...base, kind: 'chart', source: nw.source, measure: { aggregate: nw.aggregate, ...(measure === undefined ? {} : { property: measure }) },
            ...(groupBy === undefined ? {} : { groupBy }), ...(nw.archetype === undefined ? {} : { archetype: nw.archetype }),
            ...(nw.topN === undefined ? {} : { topN: nw.topN }),
          }];
        }
        case 'metric': {
          if (nw.metric !== undefined) {
            const m = HIDDEN.test(nw.metric) ? hidden.get(nw.metric) : findMetric(nw.metric)?.id;
            if (m === undefined) problems.push(`${where}: there is no metric called ${nw.metric}`);
            else return [{ ...base, kind: 'metric', aggregate: nw.aggregate, metricId: m }];
          }
          const property = nw.measure === undefined ? undefined : propertyOf(type, nw.measure, `${where}.measure`);
          return [{
            ...base, kind: 'metric', ...(nw.source === undefined ? {} : { source: nw.source }), aggregate: nw.aggregate, ...(property === undefined ? {} : { property }),
            ...(nw.format === undefined ? {} : { format: nw.format }), ...(nw.decimals === undefined ? {} : { decimals: nw.decimals }),
            ...(nw.thresholds === undefined ? {} : { thresholds: nw.thresholds }),
          }];
        }
        case 'filterControls': {
          const period = nw.period === undefined ? undefined : propertyOf(type, nw.period, `${where}.period`);
          return [{ ...base, kind: 'filterControls', target: nw.target, facets: properties(type, nw.facets, `${where}.facets`), search: nw.search, ...(period === undefined ? {} : { period }) }];
        }
        case 'actionForm':
        case 'actionButton': {
          const id = actionOf(nw.action, where);
          if (id === undefined) return [];
          const params = nw.target === undefined ? {} : { target: nw.target };
          return [nw.kind === 'actionForm' ? { ...base, kind: 'actionForm', actionTypeId: id, params } : { ...base, kind: 'actionButton', actionTypeId: id, params, label: nw.label }];
        }
        case 'askPanel':
          return [{ ...base, kind: 'askPanel', scope: nw.scope }];
        case 'approvalInbox':
          return [{ ...base, kind: 'approvalInbox' }];
        case 'scenarioControl':
          return [{ ...base, kind: 'scenarioControl', variable: nw.variable }];
        case 'map': {
          const geo = propertyOf(type, nw.location, `${where}.location`);
          return geo === undefined ? [] : [{ ...base, kind: 'map', source: nw.source, geoPropertyId: geo }];
        }
        case 'markdown': {
          // {{label:<type name>}} as the type's id; counts stay by variable.
          const text = nw.text.replace(/\{\{label:([^}]+)\}\}/g, (whole, wanted: string) => {
            const t = findType(wanted.trim());
            if (t === undefined) {
              problems.push(`${where}: there is no object type called ${wanted.trim()} to name`);
              return wanted.trim();
            }
            return `{{label:${t.id}}}`;
          });
          return [{ ...base, kind: 'markdown', text }];
        }
        case 'custom': {
          // Each source's properties on its own type; its Actions declared; a pick of the first source's type.
          const sources = nw.sources.map((s, k) => ({ variable: s.variable, properties: properties(sourceType(s.variable), s.properties, `${where}.sources.${k}.properties`) }));
          const ids = (nw.actions ?? []).map((a) => actionOf(a, where)).filter((x): x is string => x !== undefined);
          const picks = nw.selects === undefined ? {} : { emits: { selectionChanged: selection(nw.selects, sourceType(nw.sources[0]?.variable))! } };
          return [{ ...base, kind: 'custom', sources, actions: ids, code: nw.code, ...picks }];
        }
      }
    }),
  }));

  // ---- Events.
  const events: AppDefinition['events'] = named.events.flatMap((e, i) => {
    const effects = e.then.flatMap((f): AppDefinition['events'][number]['effects'] => {
      switch (f.kind) {
        case 'navigate': return [{ kind: 'navigate', pageId: f.page }];
        case 'openActionForm': {
          const id = actionOf(f.action, `event ${i + 1}`);
          return id === undefined ? [] : [{ kind: 'openActionForm', actionTypeId: id, params: f.target === undefined ? {} : { target: f.target } }];
        }
        default: return [f];
      }
    });
    return effects.length === 0 ? [] : [{ source: { widget: e.widget, event: e.event }, ...(e.condition === undefined ? {} : { condition: e.condition }), effects }];
  });

  return {
    definition: { schemaVersion: APP_SCHEMA_VERSION, ontologyVersion, variables, pages: pages.map((p) => ({ ...p, widgets: settle(p.widgets) })), events, functions: [], actions: [...actions] },
    problems,
  };
}

// ----------------------------------------------------------------------------- the page laid out

/** The fewest rows a widget of a kind needs to show what it shows, a title above it where it has one. */
const MIN_ROWS: Readonly<Record<AppWidget['kind'], number>> = {
  objectTable: 4, objectList: 4, propertyList: 3, objectViewEmbed: 4, canvasEmbed: 4, chart: 4, metric: 2, filterControls: 1, actionForm: 4,
  actionButton: 1, askPanel: 4, approvalInbox: 3, scenarioControl: 1, map: 4, timeline: 3, markdown: 1, custom: 3,
};

/**
 * A page as the AI laid it out, made to show: each widget at least as tall as its kind needs (a row more for a title on
 * a one-row widget), within the grid, and none over another; in the AI's order, a widget that would overlap one above
 * it moved down below it. Nothing is reordered or resized smaller.
 */
export function settle(widgets: readonly AppWidget[]): AppWidget[] {
  const placed: AppWidget[] = [];
  const order = widgets.map((w, i) => ({ w, i })).sort((a, b) => a.w.grid[1] - b.w.grid[1] || a.w.grid[0] - b.w.grid[0] || a.i - b.i);
  for (const { w } of order) {
    const [col, row, width, height] = w.grid;
    const c = Math.min(Math.max(col, 1), 12);
    const wide = Math.min(Math.max(width, 1), 13 - c);
    const min = MIN_ROWS[w.kind] + (w.title !== undefined && MIN_ROWS[w.kind] === 1 ? 1 : 0);
    const tall = Math.min(Math.max(height, min), 50);
    let top = Math.max(row, 1);
    for (;;) {
      const under = placed.filter((p) => p.grid[0] < c + wide && c < p.grid[0] + p.grid[2] && p.grid[1] < top + tall && top < p.grid[1] + p.grid[3]);
      if (under.length === 0) break;
      top = Math.max(...under.map((p) => p.grid[1] + p.grid[3]));
    }
    placed.push({ ...w, grid: [c, Math.min(top, 200), wide, tall] });
  }
  const at = new Map(placed.map((w) => [w.id, w]));
  return widgets.map((w) => at.get(w.id) ?? w);
}

// ----------------------------------------------------------------------------- ids to names

/** A definition in names, for the AI to change; what the asker may not see becomes a token, kept in hidden. */
export function nameDefinition(def: AppDefinition, lookup: Lookup): { named: NamedApp; hidden: Map<string, string> } {
  const hidden = new Map<string, string>();
  const tokenFor = new Map<string, string>();
  const token = (id: string): string => {
    const known = tokenFor.get(id);
    if (known !== undefined) return known;
    const t = `#hidden:${hidden.size + 1}`;
    hidden.set(t, id);
    tokenFor.set(id, t);
    return t;
  };
  const types = new Map(lookup.types.map((t) => [t.id, t]));
  const links = new Map(lookup.links.map((l) => [l.id, l]));
  const actions = new Map(lookup.actions.map((a) => [a.id, a]));
  const metrics = new Map(lookup.metrics.map((m) => [m.id, m]));
  const propertyName = (id: string): string => {
    for (const t of lookup.types) {
      const p = t.properties.find((x) => x.identityId === id);
      if (p !== undefined) return p.apiName;
    }
    return token(id);
  };
  const typeName = (id: string): string => types.get(id)?.apiName ?? token(id);
  const actionName = (id: string): string => actions.get(id)?.apiName ?? token(id);
  const target = (params: Readonly<Record<string, string>>) => (params['target'] ?? Object.values(params)[0]);

  const variables: NamedVariable[] = Object.entries(def.variables).map(([name, v]): NamedVariable => {
    switch (v.kind) {
      case 'objectSet':
        return {
          name, kind: 'objectSet', objectType: typeName(v.objectTypeId),
          ...(v.filter === undefined ? {} : { filter: v.filter.cel }),
          ...(v.traversal === undefined || v.traversal.length === 0 ? {} : { follow: v.traversal.map((h) => ({ link: links.get(h.linkTypeId)?.apiName ?? token(h.linkTypeId), direction: h.direction })) }),
        };
      case 'selection': return { name, kind: 'selection', objectType: typeName(v.objectTypeId) };
      case 'parameter': return { name, kind: 'parameter', type: v.type, ...(v.options === undefined ? {} : { options: v.options }) };
      case 'scenario': return { name, kind: 'scenario' };
    }
  });

  const pages: NamedApp['pages'] = def.pages.map((p) => ({
    id: p.id, title: p.title,
    widgets: p.widgets.map((x): NamedWidget => {
      const base = { id: x.id, grid: x.grid, ...(x.title === undefined ? {} : { title: x.title }) };
      const selects = 'emits' in x && x.emits?.selectionChanged !== undefined ? { selects: x.emits.selectionChanged } : {};
      switch (x.kind) {
        case 'objectTable': return {
          ...base, kind: 'objectTable', source: x.source, columns: x.columns.map(propertyName), ...selects,
          ...(x.sort === undefined ? {} : { sort: { column: propertyName(x.sort.property), direction: x.sort.direction } }),
          ...(x.rowRules === undefined ? {} : { rowRules: x.rowRules.map((r) => ({ column: propertyName(r.property), op: r.op, value: r.value, tone: r.tone, ...(r.label === undefined ? {} : { label: r.label }) })) }),
          ...(x.linkedColumns === undefined || x.linkedColumns.length === 0 ? {} : { linked: x.linkedColumns.map((l) => ({ through: propertyName(l.via), field: propertyName(l.property) })) }),
        };
        case 'objectList': return { ...base, kind: 'objectList', source: x.source, properties: x.properties.map(propertyName), ...selects };
        case 'propertyList': return { ...base, kind: 'propertyList', source: x.source, properties: x.properties.map(propertyName) };
        case 'objectViewEmbed': return { ...base, kind: 'objectViewEmbed', source: x.source };
        case 'timeline': return { ...base, kind: 'timeline', source: x.source };
        case 'canvasEmbed': return { ...base, kind: 'canvasEmbed', source: x.source, layout: x.layout, ...selects };
        case 'chart': return {
          ...base, kind: 'chart', source: x.source, aggregate: x.measure.aggregate,
          ...(x.measure.property === undefined ? {} : { measure: propertyName(x.measure.property) }),
          ...(x.groupBy === undefined ? {} : { groupBy: propertyName(x.groupBy) }), ...(x.archetype === undefined ? {} : { archetype: x.archetype }),
          ...(x.topN === undefined ? {} : { topN: x.topN }),
        };
        case 'metric': return {
          ...base, kind: 'metric', aggregate: x.aggregate, ...(x.source === undefined ? {} : { source: x.source }),
          ...(x.property === undefined ? {} : { measure: propertyName(x.property) }),
          ...(x.metricId === undefined ? {} : { metric: metrics.get(x.metricId)?.apiName ?? token(x.metricId) }),
          ...(x.format === undefined ? {} : { format: x.format }), ...(x.decimals === undefined ? {} : { decimals: x.decimals }),
          ...(x.thresholds === undefined ? {} : { thresholds: x.thresholds }),
        };
        case 'filterControls': return {
          ...base, kind: 'filterControls', target: x.target, facets: x.facets.map(propertyName), search: x.search,
          ...(x.period === undefined ? {} : { period: propertyName(x.period) }),
        };
        case 'actionForm': {
          const t = target(x.params);
          return { ...base, kind: 'actionForm', action: actionName(x.actionTypeId), ...(t === undefined ? {} : { target: t }) };
        }
        case 'actionButton': {
          const t = target(x.params);
          return { ...base, kind: 'actionButton', action: actionName(x.actionTypeId), label: x.label, ...(t === undefined ? {} : { target: t }) };
        }
        case 'askPanel': return { ...base, kind: 'askPanel', scope: x.scope };
        case 'approvalInbox': return { ...base, kind: 'approvalInbox' };
        case 'scenarioControl': return { ...base, kind: 'scenarioControl', variable: x.variable };
        case 'map': return { ...base, kind: 'map', source: x.source, location: propertyName(x.geoPropertyId) };
        case 'markdown': return {
          ...base, kind: 'markdown', text: x.text.replace(/\{\{label:([0-9a-f-]{36})\}\}/g, (_m, id: string) => `{{label:${typeName(id)}}}`),
        };
        case 'custom': return {
          ...base, kind: 'custom', sources: x.sources.map((s) => ({ variable: s.variable, properties: s.properties.map(propertyName) })),
          ...(x.actions.length === 0 ? {} : { actions: x.actions.map(actionName) }), ...selects, code: x.code,
        };
      }
    }),
  }));

  const events: NamedApp['events'] = def.events.map((e) => ({
    widget: e.source.widget, event: e.source.event, ...(e.condition === undefined ? {} : { condition: e.condition }),
    then: e.effects.map((f) => {
      if (f.kind === 'navigate') return { kind: 'navigate' as const, page: f.pageId };
      if (f.kind === 'openActionForm') {
        const t = target(f.params);
        return { kind: 'openActionForm' as const, action: actionName(f.actionTypeId), ...(t === undefined ? {} : { target: t }) };
      }
      return f;
    }),
  }));

  return { named: { variables, pages, events }, hidden };
}
