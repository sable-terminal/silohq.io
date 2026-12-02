// Federated object search (spec 24.5, 33.5, 34.1). For each object type the person may see,
// the search term is pushed to each contributing system through the type's title property:
// the source must declare a native contains (or starts-with) filter on the title's field,
// which the pushdown compiler confirms before any source is called. Each source is asked for
// one more match than the bound: more is refused for that source, never truncated.
//
// Never matched for the person: a type their markings withhold (it does not exist for them),
// a title they may not see (masked, redacted or denied), a connection their grants do not
// reach. A source that cannot search is named, with the reason.
//
// Results merge by identity: within a single-source type by the source identifier. A
// resolvable type's results stay per source until resolution's identities are applied
// (mergedByIdentity false), so one object found in two systems appears twice for now.
//
// The Object Index (spec 69.3): a type an Object Index holds with its title is asked of the
// index (index-builder answers in the person's own request, through both gates) instead of
// its sources; a type the index cannot answer for this person is searched federated as
// before. Every group names its route, and every index result its refresh time.
//
// D402, one box: asked to, the records whose text mentions the words too: each type's main text property (its body,
// description or notes, else its subject), searched by its system's own word search (the search filter, Gmail's q, a
// database's lower(column) like), or a contains it declares; a system that cannot search its text is not read whole for
// it, and is named. By meaning too, where asked: an index's types by their titles and by their meaning, both.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { searchObjectIndex } from '../../contracts/index-builder/index.contract.ts';
import type { StepFilter } from '../../contracts/connect/step.contract.ts';
import type { ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { explainPushdown } from '../../contracts/pushdown-compiler/pushdown.contract.ts';
import type { NOT_SEARCHED_REASONS } from '../../contracts/search/search.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { indexDefinitionRepo } from '../../repos/siloes/index.repo.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { activeManifest, demandView, recordExplorerSearch, type Context, type SearchDeps } from './deps.service.ts';

type Reason = (typeof NOT_SEARCHED_REASONS)[number];
const FIELD = /^[a-z][a-z0-9_]{0,62}$/;
const PARALLEL = 8;
/** The most records a source without a title filter has read, to be searched in Silo. */
const SCAN_ROWS = 2_000;

export interface ObjectQuery {
  text: string;
  objectTypeIds?: readonly string[] | undefined;
  perSourceLimit: number;
  surface: 'cmdk' | 'explorer';
  /** D389: by meaning, where the index holds a type for it. */
  meaning?: boolean | undefined;
  /** D402: the records whose text mentions it too. */
  inText?: boolean | undefined;
}

interface SourceTask {
  type: ObjectTypeView;
  connectionId: string;
  sourceObject: string;
  identifierField: string;
  titleField: string;
  /** D402: a search of the type's text (this field), not its titles. */
  textField?: string;
}

/** D402: what a person means by a record mentioning something: its body, description or notes; else its subject. */
const TEXT_NAMES = /(body|text|content|message|description|notes?|snippet|summary|comments?|details?)/i;
const SUBJECT_NAMES = /(subject|headline)/i;
export function textPropertyOf(t: ObjectTypeView): ObjectTypeView['properties'][number] | undefined {
  const rank = (name: string) => (TEXT_NAMES.test(name) ? 0 : SUBJECT_NAMES.test(name) ? 1 : 9);
  return t.properties
    .filter((p) => p.dataType === 'string' && p.status !== 'retired' && p.computedFunctionVersionId == null && p.identityId !== t.titlePropertyIdentityId
      && p.mappings.length > 0 && rank(p.apiName) < 9)
    .sort((a, b) => rank(a.apiName) - rank(b.apiName))[0];
}

interface SourceOutcome {
  task: SourceTask;
  rows?: { identifier: string; title: string | null }[];
  reason?: Reason;
  /** Its titles were read whole and matched in Silo, as it cannot filter by them. */
  scanned?: boolean;
}

export interface ObjectSearchResult {
  method: 'federated' | 'index' | 'mixed';
  ontologyVersionId: string;
  results: {
    objectTypeId: string; identifier: string; title: string | null; sources: { connectionId: string; sourceObject: string }[]; refreshedAt: string | null;
    similarity: number | null; found: 'title' | 'text' | 'meaning';
  }[];
  groups: {
    objectTypeId: string; count: number; exact: boolean; mergedByIdentity: boolean; route: 'federated' | 'index'; refreshedAt: string | null;
  }[];
  searched: { objectTypeId: string; connectionId: string; sourceObject: string; matches: number; in: 'title' | 'text' }[];
  notSearched: { objectTypeId: string; connectionId: string | null; sourceObject: string | null; reason: Reason; in: 'title' | 'text' }[];
}

async function inBatches<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(work)));
  return out;
}

export async function searchObjects(deps: SearchDeps, ctx: Context, q: ObjectQuery): Promise<ObjectSearchResult> {
  await demandView(deps, ctx);
  const manifest = await activeManifest(deps, ctx);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const scope = q.objectTypeIds === undefined ? undefined : new Set(q.objectTypeIds);
  const candidates = manifest.objectTypes.filter((t) => t.status === 'active' && (scope === undefined || scope.has(t.id))).slice(0, 50);
  const titleOf = (t: ObjectTypeView) => t.properties.find((p) => p.identityId === t.titlePropertyIdentityId);
  // Properties are named to policy by identity, as everywhere (design D35, D36).
  const titleRow = (t: ObjectTypeView): string | undefined => t.titlePropertyIdentityId ?? undefined;
  const texts = new Map(q.inText === true ? candidates.flatMap((t) => { const p = textPropertyOf(t); return p === undefined ? [] : [[t.id, p] as const]; }) : []);
  const mappings = candidates.flatMap((t) => [...(titleOf(t)?.mappings ?? []), ...(texts.get(t.id)?.mappings ?? [])].map((m) => ({ type: t, mapping: m })));

  const access = await deps.services.call(resolveAccess, {
    body: {
      objectTypes: candidates.map((t) => t.id),
      properties: [...candidates.map(titleRow), ...[...texts.values()].map((p) => p.identityId)].filter((id): id is string => id !== undefined),
      connections: [...new Set(mappings.map((m) => m.mapping.connectionId))].slice(0, 500),
      fields: mappings.map((m) => ({ connectionId: m.mapping.connectionId, path: m.mapping.fieldPath })).slice(0, 2000),
    },
  }, options);
  const visibleType = new Set(access.objectTypes.filter((t) => t.visible).map((t) => t.id));
  const titleEffect = new Map(access.properties.map((p) => [p.id, p.visible ? p.effect : 'deny' as const]));
  const reach = new Map(access.connections.map((c) => [c.id, c.access]));
  const fieldEffect = new Map(access.fields.map((f) => [`${f.connectionId}:${f.path}`, f.effect]));

  // The types an Object Index can answer for this person, asked of the index first.
  const indexed = await fromIndex(deps, ctx, q, candidates.filter((t) => visibleType.has(t.id)).map((t) => t.id));
  const indexedTypes = new Map(indexed.searched.map((s) => [s.objectTypeId, s]));

  const notSearched: ObjectSearchResult['notSearched'] = [];
  const tasks: SourceTask[] = [];
  const searchedTypes: ObjectTypeView[] = [];
  for (const t of candidates) {
    if (!visibleType.has(t.id)) continue;
    searchedTypes.push(t);
    if (indexedTypes.has(t.id)) continue;
    const title = titleOf(t);
    const row = titleRow(t);
    if (title === undefined || row === undefined || titleEffect.get(row) !== 'allow') {
      notSearched.push({ objectTypeId: t.id, connectionId: null, sourceObject: null, reason: 'withheld', in: 'title' });
      continue;
    }
    for (const m of title.mappings) {
      const source = { objectTypeId: t.id, connectionId: m.connectionId, sourceObject: m.sourceObject };
      const contributing = t.contributingObjects.find((c) => c.connectionId === m.connectionId && c.sourceObject === m.sourceObject);
      if ((reach.get(m.connectionId) ?? 'none') === 'none') notSearched.push({ ...source, reason: 'no_access', in: 'title' });
      else if (fieldEffect.get(`${m.connectionId}:${m.fieldPath}`) !== 'allow') notSearched.push({ ...source, reason: 'withheld', in: 'title' });
      else if (contributing === undefined || !FIELD.test(m.fieldPath) || !FIELD.test(contributing.identifierFieldPath)) {
        notSearched.push({ ...source, reason: 'not_mappable', in: 'title' });
      } else {
        tasks.push({ type: t, connectionId: m.connectionId, sourceObject: m.sourceObject, identifierField: contributing.identifierFieldPath,
          titleField: m.fieldPath });
      }
    }
  }

  // D402: each searched type's text, at each system mapping it, as the person may read it there.
  for (const t of searchedTypes) {
    const p = texts.get(t.id);
    if (p === undefined) continue;
    if (titleEffect.get(p.identityId) !== 'allow') {
      notSearched.push({ objectTypeId: t.id, connectionId: null, sourceObject: null, reason: 'withheld', in: 'text' });
      continue;
    }
    for (const m of p.mappings) {
      const source = { objectTypeId: t.id, connectionId: m.connectionId, sourceObject: m.sourceObject };
      const contributing = t.contributingObjects.find((c) => c.connectionId === m.connectionId && c.sourceObject === m.sourceObject);
      const title = titleOf(t)?.mappings.find((x) => x.connectionId === m.connectionId && x.sourceObject === m.sourceObject);
      if ((reach.get(m.connectionId) ?? 'none') === 'none') notSearched.push({ ...source, reason: 'no_access', in: 'text' });
      else if (fieldEffect.get(`${m.connectionId}:${m.fieldPath}`) !== 'allow') notSearched.push({ ...source, reason: 'withheld', in: 'text' });
      else if (contributing === undefined || !FIELD.test(m.fieldPath) || !FIELD.test(contributing.identifierFieldPath)) {
        notSearched.push({ ...source, reason: 'not_mappable', in: 'text' });
      } else {
        // Named by its title where the title is readable at the same system; else by its identifier.
        const titled = title !== undefined && FIELD.test(title.fieldPath) && titleEffect.get(titleRow(t) ?? '') === 'allow' && fieldEffect.get(`${title.connectionId}:${title.fieldPath}`) === 'allow';
        tasks.push({ type: t, connectionId: m.connectionId, sourceObject: m.sourceObject, identifierField: contributing.identifierFieldPath,
          titleField: titled ? title.fieldPath : contributing.identifierFieldPath, textField: m.fieldPath });
      }
    }
  }

  const outcomes = await inBatches(tasks, PARALLEL, async (task): Promise<SourceOutcome> => {
    try {
      // D402: the system's own word search on the text, or a contains it declares; never its text read whole for it.
      if (task.textField !== undefined) {
        let filter: StepFilter | undefined;
        for (const op of ['search', 'contains'] as const) {
          const candidate: StepFilter = { field: task.textField, op, value: q.text };
          const step = { object: task.sourceObject, fields: [task.identifierField, task.titleField], filters: [candidate], sort: [], limit: q.perSourceLimit + 1 };
          const explained = await deps.services.call(explainPushdown, { body: { connectionId: task.connectionId, step } }, options);
          if (explained.split.residual.filters.length === 0) {
            filter = candidate;
            break;
          }
        }
        if (filter === undefined) return { task, reason: 'no_search_capability' };
        const read = await deps.services.call(readObject, {
          body: {
            connectionId: task.connectionId, reason: 'query',
            step: { object: task.sourceObject, fields: [...new Set([task.identifierField, task.titleField])], filters: [filter], sort: [], limit: q.perSourceLimit + 1 },
          },
        }, options);
        if (read.rows.length > q.perSourceLimit) return { task, reason: 'over_bound' };
        return {
          task,
          rows: read.rows.map((r) => {
            const title = r[task.titleField];
            return { identifier: String(r[task.identifierField] ?? ''), title: typeof title === 'string' ? title : title == null ? null : String(title) };
          }).filter((r) => r.identifier.length > 0),
        };
      }
      // The first operator the source declares natively on the title's field: its own word search first (every word, in
      // any case: "royal mint" finds "The Royal Mint"), then a contains or starts-with.
      let filter: StepFilter | undefined;
      for (const op of ['search', 'contains', 'starts_with'] as const) {
        const candidate: StepFilter = { field: task.titleField, op, value: q.text };
        const step = { object: task.sourceObject, fields: [task.identifierField, task.titleField], filters: [candidate], sort: [],
          limit: q.perSourceLimit + 1 };
        const explained = await deps.services.call(explainPushdown, { body: { connectionId: task.connectionId, step } }, options);
        if (explained.split.residual.filters.length === 0) {
          filter = candidate;
          break;
        }
      }
      // No title filter at the source: its titles read whole, bounded, and matched here (the UI
      // walkthrough: search found nothing in systems that cannot filter by text). Only the
      // identifier and title are read; a source holding more than SCAN_ROWS is not scanned.
      if (filter === undefined) {
        const scanned = await deps.services.call(readObject, {
          body: {
            connectionId: task.connectionId, reason: 'query',
            step: { object: task.sourceObject, fields: [...new Set([task.identifierField, task.titleField])], filters: [], sort: [], limit: SCAN_ROWS + 1 },
          },
        }, options);
        if (scanned.rows.length > SCAN_ROWS) return { task, reason: 'no_search_capability' };
        const needle = q.text.trim().toLocaleLowerCase('en-GB');
        const rows = scanned.rows.flatMap((r) => {
          const title = r[task.titleField];
          const text = typeof title === 'string' ? title : title == null ? null : String(title);
          const identifier = String(r[task.identifierField] ?? '');
          return identifier.length > 0 && text !== null && text.toLocaleLowerCase('en-GB').includes(needle) ? [{ identifier, title: text }] : [];
        });
        if (rows.length > q.perSourceLimit) return { task, reason: 'over_bound' };
        return { task, rows, scanned: true };
      }
      const read = await deps.services.call(readObject, {
        body: {
          connectionId: task.connectionId, reason: 'query',
          step: { object: task.sourceObject, fields: [...new Set([task.identifierField, task.titleField])], filters: [filter], sort: [],
            limit: q.perSourceLimit + 1 },
        },
      }, options);
      if (read.rows.length > q.perSourceLimit) return { task, reason: 'over_bound' };
      return {
        task,
        rows: read.rows.map((r) => {
          const title = r[task.titleField];
          return { identifier: String(r[task.identifierField] ?? ''), title: typeof title === 'string' ? title : title == null ? null : String(title) };
        }).filter((r) => r.identifier.length > 0),
      };
    } catch (error) {
      deps.logger.failure('a source did not answer a search', error, {
        event: 'search.source_failed', connectionId: task.connectionId, objectTypeId: task.type.id,
      });
      return { task, reason: isAppError(error) && error.category === 'bounds' ? 'over_bound' : 'source_unreachable' };
    }
  });

  const results: ObjectSearchResult['results'] = indexed.results.map((r) => ({
    objectTypeId: r.objectTypeId, identifier: r.objectId, title: r.title, sources: [], refreshedAt: r.refreshedAt, similarity: r.similarity,
    found: r.similarity === null ? 'title' as const : 'meaning' as const,
  }));
  const searched: ObjectSearchResult['searched'] = [];
  const merged = new Map<string, ObjectSearchResult['results'][number]>();
  // Titles first, so a record found by its title and its text is found by its title.
  for (const o of [...outcomes].sort((a, b) => Number(a.task.textField !== undefined) - Number(b.task.textField !== undefined))) {
    const source = { connectionId: o.task.connectionId, sourceObject: o.task.sourceObject };
    const where = o.task.textField === undefined ? 'title' as const : 'text' as const;
    if (o.rows === undefined) {
      notSearched.push({ objectTypeId: o.task.type.id, ...source, reason: o.reason!, in: where });
      continue;
    }
    searched.push({ objectTypeId: o.task.type.id, ...source, matches: o.rows.length, ...(o.scanned === true ? { scanned: true } : {}), in: where });
    const single = o.task.type.resolutionClass === 'single_source';
    for (const r of o.rows) {
      const key = single ? `${o.task.type.id}\u0000${r.identifier}` : `${o.task.type.id}\u0000${o.task.connectionId}\u0000${o.task.sourceObject}\u0000${r.identifier}`;
      const known = merged.get(key);
      if (known === undefined) {
        const result = { objectTypeId: o.task.type.id, identifier: r.identifier, title: r.title, sources: [source], refreshedAt: null, similarity: null, found: where };
        merged.set(key, result);
        results.push(result);
      } else if (!known.sources.some((s) => s.connectionId === source.connectionId && s.sourceObject === source.sourceObject)) {
        known.sources.push(source);
      }
    }
  }
  const groups = searchedTypes.map((t) => {
    const fromIndex = indexedTypes.get(t.id);
    return {
      objectTypeId: t.id,
      count: results.filter((r) => r.objectTypeId === t.id).length,
      // A text search the system cannot make is said apart; one cut short makes the count a lower bound.
      exact: (fromIndex !== undefined ? fromIndex.exact : !notSearched.some((n) => n.objectTypeId === t.id && n.in === 'title'))
        && !notSearched.some((n) => n.objectTypeId === t.id && n.in === 'text' && (n.reason === 'over_bound' || n.reason === 'source_unreachable')),
      // An index entry is one Silo object: merged across its sources already.
      mergedByIdentity: fromIndex !== undefined || t.resolutionClass === 'single_source',
      route: fromIndex !== undefined ? 'index' as const : 'federated' as const,
      refreshedAt: fromIndex?.refreshedAt ?? null,
    };
  });
  const routes = new Set(groups.map((g) => g.route));
  const method = routes.size > 1 ? 'mixed' as const : routes.has('index') ? 'index' as const : 'federated' as const;
  if (q.surface === 'explorer') {
    await recordExplorerSearch(deps, ctx, { method, types: searchedTypes.length, results: results.length, not_searched: notSearched.length });
  }
  return { method, ontologyVersionId: manifest.version.id, results, groups, searched, notSearched };
}

/**
 * The index's answer for the types it holds, or nothing: a type no live nomination holds is
 * never asked of it, and an index that cannot answer leaves every type to its sources.
 */
async function fromIndex(deps: SearchDeps, ctx: Context, q: ObjectQuery, typeIds: string[]): Promise<{
  searched: { objectTypeId: string; refreshedAt: string; exact: boolean }[];
  results: { objectTypeId: string; objectId: string; title: string | null; refreshedAt: string; similarity: number | null }[];
}> {
  const none = { searched: [], results: [] };
  if (typeIds.length === 0) return none;
  const held = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => indexDefinitionRepo.liveForTypes(db, typeIds), { readOnly: true });
  const ids = [...new Set(held.map((d) => d.objectTypeId))];
  if (ids.length === 0) return none;
  try {
    const ask = (meaning: boolean) => deps.services.call(searchObjectIndex, { body: { text: q.text, objectTypeIds: ids, limit: q.perSourceLimit, meaning } },
      { request: ctx.request, correlationId: ctx.correlationId });
    if (q.meaning !== true) return await ask(false);
    // D402: by meaning, and by title too: a type indexed for its meaning still finds what is named so.
    const [titles, meant] = await Promise.all([ask(false), ask(true)]);
    const seen = new Set(titles.results.map((r) => r.objectId));
    return {
      searched: titles.searched.map((t) => ({ ...t, exact: t.exact && (meant.searched.find((m) => m.objectTypeId === t.objectTypeId)?.exact ?? true) })),
      // Only what is near at all: nothing in common is not a match.
      results: [...titles.results, ...meant.results.filter((r) => !seen.has(r.objectId) && (r.similarity === null || r.similarity > 0))],
    };
  } catch (error) {
    deps.logger.failure('the Object Index did not answer a search; its types are searched at their sources', error, { event: 'search.index_failed' });
    return none;
  }
}
