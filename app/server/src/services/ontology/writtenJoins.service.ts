// Joins already written down (C.H.A.O.S stage 7, ENG-643; v1.2 item 3, CH-20 to CH-24): what an organisation's own work
// already says joins its systems. A view's or report's SQL, an export of query history, an integration's field mapping,
// a data dictionary. Given to Silo by a person who may propose to the model (or an AI FDE acting as one), read
// deterministically (utils/sqlJoins.util.ts) and dropped: the text is never stored, and a literal in it never read.
//
// Each join between two connected objects becomes a candidate on the map (origin written), the key's holder decided by
// which side is a key (an identifier, a field declared unique, or one profiled with every value different), with
// evidence saying what wrote it and how often. A join written down proposes; it never proves. The values are tested as
// for any found link before it is used (CH-24: validated independently). A dictionary's description of a field that
// names what it refers to is documentation: it establishes the link's meaning (stage 6), never that its values join.

import type { z } from 'zod';
import type { recordWrittenJoins as recordContract } from '../../contracts/ontology/relationshipMap.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import { fieldProfileRepo, ontologyBranchRepo, relationshipEvidenceRepo, relationshipPatternEventRepo, relationshipPatternRepo } from '../../repos/ontology/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { affinity, namesKey, snake } from '../../utils/linkMeaning.util.ts';
import { joinsOf, type ColumnRef } from '../../utils/sqlJoins.util.ts';
import { demand, recordEvent, type Context, type OntologyDeps } from './deps.service.ts';
import { keysOf } from './linksAcross.service.ts';
import { profileView, type ProfileView } from './profiles.service.ts';
import { queueRelationshipTests } from './relationshipMap.service.ts';
import { insertEvidence, visibleSchemas } from './relationshipAccess.service.ts';
import { createSourceSchemas, type SourceObject, type SourceSchema } from './sourceSchema.service.ts';
import { readContent } from './store.service.ts';
import { confidenceOf } from './relationshipValidation.service.ts';

type Body = z.output<typeof recordContract.body>;
type Response = z.output<typeof recordContract.response>;
export interface Place { connectionId: string; object: string; field: string }

const KIND_WORDS: Record<Body['kind'], string> = {
  view: 'the view', report: 'the report', query_history: 'the query history', integration_mapping: 'the integration mapping', dictionary: 'the data dictionary',
};

/**
 * Where a written column is among the organisation's connected objects (pure): a SQL object reading that table (its
 * schema too where the text names one), or an object of that name; then its field reading that column, or of that name.
 * Undefined where none is, or more than one is: never a guess between two.
 */
export function resolveColumn(schemas: readonly SourceSchema[], ref: { schema?: string | null; table: string; column: string; connectionId?: string | undefined },
  /** A mapping or dictionary may name the object as Silo does, not only its table. */
  byName = false): Place | undefined {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const found: Place[] = [];
  for (const s of schemas) {
    if (ref.connectionId !== undefined && s.connectionId !== ref.connectionId) continue;
    for (const o of s.objects) {
      // An object read from a SQL table is that table (in that schema, where the text names one); any other is its name.
      const matches = (o.table !== undefined
        ? same(o.table.table, ref.table) && (ref.schema === null || ref.schema === undefined || o.table.schema === null || same(o.table.schema, ref.schema))
        : same(o.name, ref.table)) || (byName && same(o.name, ref.table));
      if (!matches) continue;
      const field = o.fields.find((f) => same(f.column ?? f.name, ref.column)) ?? o.fields.find((f) => same(f.name, ref.column));
      if (field !== undefined) found.push({ connectionId: s.connectionId, object: o.name, field: field.name });
    }
  }
  const distinct = [...new Map(found.map((p) => [`${p.connectionId}/${p.object}/${p.field}`, p])).values()];
  return distinct.length === 1 ? distinct[0] : undefined;
}

/**
 * Which side of a written join holds the key (pure): the side whose field is not a key, where the other's is; where both
 * are keys, the side whose field is not its object's identifier. Undefined where neither is a key: two fields holding the
 * same key elsewhere join through it, but name no record of each other.
 */
export function holderOf(a: Place, b: Place, isKey: (p: Place) => boolean, isIdentifier: (p: Place) => boolean): { holder: Place; target: Place } | undefined {
  const ka = isKey(a);
  const kb = isKey(b);
  if (kb && !ka) return { holder: a, target: b };
  if (ka && !kb) return { holder: b, target: a };
  if (!ka && !kb) return undefined;
  if (isIdentifier(b) && !isIdentifier(a)) return { holder: a, target: b };
  if (isIdentifier(a) && !isIdentifier(b)) return { holder: b, target: a };
  return { holder: a, target: b };
}

/** Whether a dictionary's description says what the field refers to (pure): the target's name, or its key's, in its words. */
export function describes(description: string, target: Place): boolean {
  const words = snake(description);
  return affinity(words, target.object, target.field) || namesKey(words, target.field) || words.split('_').includes(snake(target.object).replace(/s$/, ''));
}

const placeKey = (p: Place) => `${p.connectionId}/${p.object}/${p.field}`;
const ends = (holder: Place, target: Place) => ({
  holderConnectionId: holder.connectionId, holderObject: holder.object, holderField: holder.field,
  targetConnectionId: target.connectionId, targetObject: target.object, targetField: target.field,
});

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function recordWrittenJoins(deps: OntologyDeps, ctx: Context, body: Body): Promise<Response> {
  await demand(deps, ctx, 'ontology.propose');
  const organisationId = ctx.request.organisationId!;
  const membershipId = ctx.request.membershipId ?? null;
  // The connections Silo reads into the model, and the one named: their objects, fields and profiles.
  const read = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const main = await ontologyBranchRepo.findMain(db);
    const content = main?.headVersionId === null || main?.headVersionId === undefined ? undefined : await readContent(db, organisationId, main.headVersionId);
    const ids = new Set(content?.objectTypes.filter((t) => t.status === 'active').flatMap((t) => t.contributingObjects.map((c) => c.connectionId)) ?? []);
    if (body.connectionId !== undefined) ids.add(body.connectionId);
    const schemas: SourceSchema[] = [];
    const profiles = new Map<string, Map<string, Map<string, ProfileView>>>();
    for (const id of ids) {
      try {
        schemas.push(await createSourceSchemas(db).of(id));
      } catch {
        continue;
      }
      const byObject = new Map<string, Map<string, ProfileView>>();
      for (const p of (await fieldProfileRepo.latestForConnection(db, id)).map(profileView)) {
        if (!byObject.has(p.sourceObject)) byObject.set(p.sourceObject, new Map());
        byObject.get(p.sourceObject)!.set(p.fieldPath, p);
      }
      profiles.set(id, byObject);
    }
    return { schemas, profiles };
  }, { readOnly: true });
  // Stage 9 (ENG-645): resolved only against the systems the person may read and the fields not denied them, so a
  // statement naming any other resolves no further than one naming nothing, and nothing is learned of them.
  read.schemas = await visibleSchemas(deps, ctx, read.schemas);
  const objectOf = (p: Place): SourceObject | undefined => read.schemas.find((s) => s.connectionId === p.connectionId)?.objects.find((o) => o.name === p.object);
  const keyFields = new Map<string, Set<string>>();
  const isKey = (p: Place) => {
    const k = `${p.connectionId}/${p.object}`;
    if (!keyFields.has(k)) {
      const o = objectOf(p);
      keyFields.set(k, new Set(o === undefined ? [] : keysOf(o, read.profiles.get(p.connectionId)?.get(p.object)).map((x) => x.field)));
    }
    return keyFields.get(k)!.has(p.field);
  };
  const isIdentifier = (p: Place) => {
    const o = objectOf(p);
    return o !== undefined && o.identifier.length === 1 && o.identifier[0] === p.field;
  };

  // Every join written, as two columns; a statement is read and dropped.
  let unread = 0;
  const written: { left: ColumnRef & { connectionId?: string | undefined }; right: ColumnRef & { connectionId?: string | undefined }; byName?: boolean }[] = [];
  for (const statement of body.statements ?? []) {
    const out = joinsOf(statement);
    if (out.unread) unread += 1;
    for (const j of out.joins) written.push({ left: { ...j.left, connectionId: body.connectionId }, right: { ...j.right, connectionId: body.connectionId } });
  }
  const end = (e: { connectionId?: string | undefined; object: string; field: string }) => ({ schema: null, table: e.object, column: e.field, connectionId: e.connectionId ?? body.connectionId });
  for (const m of body.mappings ?? []) written.push({ left: end(m.from), right: end(m.to), byName: true });
  for (const d of body.dictionary ?? []) if (d.references !== undefined) written.push({ left: end({ object: d.object, field: d.field }), right: end(d.references), byName: true });

  let unresolved = 0;
  let notKeys = 0;
  const found = new Map<string, { holder: Place; target: Place; times: number }>();
  for (const w of written) {
    const a = resolveColumn(read.schemas, w.left, w.byName === true);
    const b = resolveColumn(read.schemas, w.right, w.byName === true);
    if (a === undefined || b === undefined) { unresolved += 1; continue; }
    if (placeKey(a) === placeKey(b)) continue;
    const pair = holderOf(a, b, isKey, isIdentifier);
    if (pair === undefined) { notKeys += 1; continue; }
    const k = `${placeKey(pair.holder)}>${placeKey(pair.target)}`;
    const was = found.get(k);
    found.set(k, { ...pair, times: (was?.times ?? 0) + 1 });
  }

  // A dictionary's descriptions: documentation of what a field refers to, where it says so.
  const descriptions = new Map<string, string>();
  for (const d of body.dictionary ?? []) {
    const place = resolveColumn(read.schemas, { table: d.object, column: d.field, connectionId: body.connectionId }, true);
    if (place !== undefined && d.description !== undefined && d.description.trim() !== '') descriptions.set(placeKey(place), d.description.trim().slice(0, 300));
  }

  const kindWords = KIND_WORDS[body.kind];
  let entered = 0;
  let seen = 0;
  let documented = 0;
  const patterns: Response['patterns'] = [];
  const holders = new Set<string>();
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    for (const f of found.values()) {
      const statement = `${kindWords} "${body.name}" joins ${f.holder.object}.${f.holder.field} to ${f.target.object}.${f.target.field}${f.times > 1 ? ` (${f.times} times)` : ''}`.slice(0, 1000);
      const p = await enterWritten(db, organisationId, f.holder, f.target, statement, membershipId);
      if (p.entered) entered += 1; else seen += 1;
      await insertEvidence(db, p.pattern, {
        id: uuidv7(), organisationId, patternId: p.pattern.id, kind: 'discovery', outcome: 'supports', method: 'written', statement,
        scope: { written: body.kind, times: f.times, read_at: new Date().toISOString() } as never, membershipId,
      });
      patterns.push({ id: p.pattern.id, holder: f.holder, target: f.target, times: f.times });
      holders.add(f.holder.connectionId);
    }
    // Documentation: a description naming what the field refers to establishes the meaning of each link from it there.
    for (const [key, description] of descriptions) {
      const [connectionId, object, field] = key.split('/') as [string, string, string];
      for (const p of await relationshipPatternRepo.onEnd(db, connectionId, object, field)) {
        if (p.holderConnectionId !== connectionId || p.holderObject !== object || p.holderField !== field) continue;
        const target = { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField };
        const named = found.has(`${key}>${placeKey(target)}`) || describes(description, target);
        if (!named) continue;
        const locked = (await relationshipPatternRepo.lock(db, p.id))!;
        await relationshipPatternRepo.update(db, p.id, { meaning: { ...(locked.meaning as object ?? {}), documented: description, documentedIn: body.name.slice(0, 200) } as never });
        await relationshipPatternEventRepo.insert(db, {
          id: uuidv7(), organisationId, patternId: p.id, fromState: locked.state, toState: locked.state, stale: locked.stale,
          confidenceBefore: locked.confidence, confidenceAfter: locked.confidence, cause: `documented in ${kindWords} "${body.name}"`.slice(0, 500), evidenceId: null, membershipId,
        });
        documented += 1;
      }
    }
    await recordEvent(db, { organisationId, membershipId: ctx.request.membershipId, servicePrincipalId: ctx.request.servicePrincipalId }, ctx.correlationId, {
      event: 'relationship_written_joins_recorded', resource: { type: 'organisation', id: organisationId },
      detail: { kind: body.kind, statements: (body.statements ?? []).length, joins: written.length, entered, seen, unresolved, documented },
    });
  });
  // Tested against the values in the background, as for any found link (CH-23, CH-24).
  for (const id of holders) await queueRelationshipTests(deps, ctx, id);
  return { statements: (body.statements ?? []).length, unread, joins: written.length, unresolved, notKeys, entered, seen, documented, patterns: patterns.slice(0, 200) };
}

/**
 * A candidate from what is written down (a join written, or a vendor pack's link): entered Inferred where the map has
 * not seen it; one seen and still Discovered is raised. Documented: what documentation says the field is, kept as its
 * meaning (stage 6's documentation authority).
 */
export async function enterWritten(db: Queryable, organisationId: string, holder: Place, target: Place, statement: string, membershipId: string | null,
  origin: 'written' | 'vendor_pack' = 'written', documented?: string): Promise<{ pattern: RelationshipPattern; entered: boolean }> {
  const key = { organisationId, ...ends(holder, target) };
  const existing = await relationshipPatternRepo.findByHolderConnectionIdAndHolderObjectAndHolderFieldAndTargetConnectionIdAndTargetObjectAndTargetField(db, key);
  if (existing !== undefined) {
    if (documented !== undefined && ((existing.meaning ?? {}) as { documented?: unknown }).documented === undefined) {
      await relationshipPatternRepo.update(db, existing.id, { meaning: { ...(existing.meaning as object ?? {}), documented } as never });
    }
    if (existing.state === 'discovered') {
      const raised = (await relationshipPatternRepo.update(db, existing.id, { state: 'inferred' }))!;
      await relationshipPatternEventRepo.insert(db, {
        id: uuidv7(), organisationId, patternId: existing.id, fromState: 'discovered', toState: 'inferred', stale: existing.stale,
        confidenceBefore: existing.confidence, confidenceAfter: existing.confidence, cause: `written down: ${statement}`.slice(0, 500), evidenceId: null, membershipId,
      });
      return { pattern: raised, entered: false };
    }
    return { pattern: existing, entered: false };
  }
  const confidence = confidenceOf(0, 0);
  const inserted = await relationshipPatternRepo.insertUnlessPresent(db, {
    id: uuidv7(), ...key, expectedCardinality: 'one_to_many', state: 'inferred', confidence: confidence.toFixed(4), confidenceMethod: 'containment_beta_v1',
    origin, discoveredBy: membershipId, ...(documented === undefined ? {} : { meaning: { documented } as never }),
  });
  const pattern = inserted ?? (await relationshipPatternRepo.findByHolderConnectionIdAndHolderObjectAndHolderFieldAndTargetConnectionIdAndTargetObjectAndTargetField(db, key))!;
  if (inserted !== undefined) {
    await relationshipPatternEventRepo.insert(db, {
      id: uuidv7(), organisationId, patternId: pattern.id, fromState: null, toState: 'inferred', stale: false,
      confidenceBefore: null, confidenceAfter: confidence.toFixed(4), cause: `written down: ${statement}`.slice(0, 500), evidenceId: null, membershipId,
    });
  }
  return { pattern, entered: inserted !== undefined };
}
