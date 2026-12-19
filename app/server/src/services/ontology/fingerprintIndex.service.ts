// Fingerprint-indexed discovery (C.H.A.O.S stage 7, ENG-643). D408 compares each field it reads with each key it reads,
// within one derivation's bounds: at most 30 other systems and 120 object reads. Past those bounds nothing is compared.
//
// Here each field that may hold a key, and each key, is read once when its connection is derived (one bounded read per
// object, as D408 reads it) and kept only as fingerprints: the first 8 bytes of the organisation's keyed hash (the
// evidence's own scheme), never a value. A key's distinct values are kept whole up to D408's bound; a holder's, up to
// 1,000 spread across them. A field's containment in every key of every indexed system is then one query
// (fieldFingerprintRepo.containment), judged by D408's rule from the counts (linksAcross.judgeCounts).
//
// What it finds is what D408 would find for a key matched as written. A key written differently, a key of several fields
// and a key held once per period need the values themselves, and keep D408's bounded read. Values live only in this
// process's memory while being hashed.
//
// ENG-658: a master larger than that one read (15,000 people, 9,000 parts) has its keys read again alone, in full up to
// KEY_ROWS, so a field naming records past the first 5,000 is still contained in it. A holder's values stay a sample.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { fieldFingerprintRepo, fieldFingerprintSetRepo } from '../../repos/ontology/index.repo.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { affinity } from '../../utils/linkMeaning.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { judgeCounts, keysOf, MAX_VALUES, READ_ROWS, type AcrossFinding, type KeyKind } from './linksAcross.service.ts';
import type { ProfileView } from './profiles.service.ts';
import { fingerprintsOf, spread, VALIDATION_VALUES } from './relationshipValidation.service.ts';
import type { SourceObject, SourceSchema } from './sourceSchema.service.ts';

const KEYABLE = new Set(['string', 'integer']);
/**
 * ENG-658: the most rows of an object's keys read for the index: the connector runtime's own bound on one step's rows
 * (executor maxRowsPerSourceStep, 100,000 by default). A source refusing that many keeps the first read's keys.
 */
export const KEY_ROWS = 100_000;
/** The values hashed in one call (entityHash.contract.ts, MAX_ENTITY_HASH_VALUES). */
const HASH_BATCH = 5_000;
const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null);
/** A fingerprint (16 hex characters) as the signed 64-bit integer the index keeps. */
export const fingerprintNumber = (hex: string): string => BigInt.asIntN(64, BigInt(`0x${hex}`)).toString();

/** The fields of an object the index keeps (pure): its keys, and the fields that may hold another's. */
export function indexedFields(o: SourceObject, profiles: ReadonlyMap<string, ProfileView> | undefined): { field: string; isKey: boolean }[] {
  const keys = new Set(keysOf(o, profiles).map((k) => k.field));
  const declared = new Set(o.relationships.map((r) => r.field));
  return o.fields.filter((f) => KEYABLE.has(f.type) && (keys.has(f.name) || (!o.identifier.includes(f.name) && !declared.has(f.name))))
    .map((f) => ({ field: f.name, isKey: keys.has(f.name) }));
}

/**
 * A connection's fields indexed afresh: each object read once (bounded), each field's distinct values fingerprinted and
 * dropped, its rows replaced whole. Best effort: an object that cannot be read is left out, and says so in the log.
 */
export async function indexConnection(deps: OntologyDeps, ctx: Context, source: SourceSchema, profiles: ReadonlyMap<string, ReadonlyMap<string, ProfileView>>,
  reason: 'query' | 'probe' = 'query'): Promise<{ fields: number; keyVersionId: string | undefined }> {
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const sets: { object: string; field: string; isKey: boolean; distinct: number; whole: boolean; integers: boolean; distinctive: boolean; fingerprints: string[] }[] = [];
  let keyVersionId: string | undefined;
  for (const o of source.objects) {
    const fields = indexedFields(o, profiles.get(o.name));
    if (fields.length === 0) continue;
    let rows: Record<string, unknown>[];
    try {
      const call = (why: 'query' | 'probe') => deps.services.call(readObject, {
        body: { connectionId: source.connectionId, reason: why, step: { object: o.name, fields: fields.map((f) => f.field), limit: READ_ROWS } },
      }, options);
      try {
        rows = (await call(reason)).rows as Record<string, unknown>[];
      } catch (error) {
        // A system read as it is being built, before it is live, is read as the builder reads it (as D408 does).
        if (!(reason === 'query' && isAppError(error) && error.code === 'connection.not_active')) throw error;
        rows = (await call('probe')).rows as Record<string, unknown>[];
      }
    } catch {
      deps.logger.warn('an object could not be read for the fingerprint index', { event: 'ontology.fingerprint_index_unread', resourceType: 'connection', resourceId: source.connectionId });
      continue;
    }
    const whole = rows.length < READ_ROWS;
    // ENG-658: read only in part, its keys are read again alone, as far as one step may read; a refusal keeps the first.
    let keyRows: Record<string, unknown>[] | undefined;
    const keyFields = fields.filter((f) => f.isKey).map((f) => f.field);
    if (!whole && keyFields.length > 0) {
      try {
        keyRows = (await deps.services.call(readObject, {
          body: { connectionId: source.connectionId, reason, step: { object: o.name, fields: keyFields, limit: KEY_ROWS } },
        }, { ...options, timeoutMs: 120_000 })).rows as Record<string, unknown>[];
      } catch {
        deps.logger.warn('a large object\'s keys could not be read whole for the fingerprint index', { event: 'ontology.fingerprint_keys_unread', resourceType: 'connection', resourceId: source.connectionId });
      }
    }
    for (const f of fields) {
      const read = f.isKey && keyRows !== undefined ? keyRows : rows;
      const distinct = [...new Set(read.map((r) => text(r[f.field])).filter((v): v is string => v !== null))];
      const values = f.isKey ? distinct.slice(0, keyRows !== undefined ? KEY_ROWS : MAX_VALUES) : spread(distinct, VALIDATION_VALUES);
      if (values.length === 0) continue;
      const fingerprints: string[] = [];
      let version: string | undefined;
      for (let i = 0; i < values.length; i += HASH_BATCH) {
        const hashed = await fingerprintsOf(deps, ctx, values.slice(i, i + HASH_BATCH));
        version ??= hashed.keyVersionId;
        if (hashed.keyVersionId !== version) { version = undefined; break; }
        fingerprints.push(...hashed.fingerprints);
      }
      if (version === undefined) continue;
      keyVersionId ??= version;
      if (version !== keyVersionId) continue;
      const wholeRead = f.isKey && keyRows !== undefined ? keyRows.length < KEY_ROWS : whole;
      sets.push({
        object: o.name, field: f.field, isKey: f.isKey, distinct: values.length, whole: wholeRead && values.length === distinct.length,
        integers: values.every((v) => /^-?\d+$/.test(v)), distinctive: values.length >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v)),
        fingerprints: [...new Set(fingerprints.map(fingerprintNumber))],
      });
    }
  }
  if (keyVersionId === undefined) return { fields: 0, keyVersionId };
  const organisationId = ctx.request.organisationId!;
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await fieldFingerprintSetRepo.removeForConnection(db, source.connectionId);
    for (const s of sets) {
      await fieldFingerprintSetRepo.insert(db, {
        organisationId, connectionId: source.connectionId, sourceObject: s.object, field: s.field, isKey: s.isKey, distinctCount: s.distinct, whole: s.whole,
        integers: s.integers, distinctive: s.distinctive, hmacKeyVersionId: keyVersionId!,
      });
      await fieldFingerprintRepo.insertMany(db, { organisationId, connectionId: source.connectionId, sourceObject: s.object, field: s.field, isKey: s.isKey }, s.fingerprints);
    }
  });
  return { fields: sets.length, keyVersionId };
}

/**
 * The links the index finds for a connection, both ways: its fields against every indexed key, and every indexed field
 * against its keys, judged by D408's rule from the counts. `typed` says which objects of other connections feed types (a
 * link needs both ends typed to be proposed); `schemas` names the systems and keys. Best effort: none where the index
 * cannot be read.
 */
export async function findIndexed(deps: OntologyDeps, ctx: Context, connectionId: string, schemas: readonly SourceSchema[],
  typed: (connectionId: string, object: string) => boolean): Promise<AcrossFinding[]> {
  try {
    return await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const mine = await fieldFingerprintSetRepo.forConnections(db, [connectionId]);
      const keyVersionId = mine[0]?.hmacKeyVersionId;
      if (keyVersionId === undefined) return [];
      const rows = await fieldFingerprintRepo.containment(db, connectionId, keyVersionId);
      const sets = new Map((await fieldFingerprintSetRepo.forConnections(db, [...new Set(rows.flatMap((r) => [r.holderConnectionId, r.targetConnectionId]))]))
        .map((s) => [`${s.connectionId}/${s.sourceObject}/${s.field}`, s]));
      const schemaOf = (id: string) => schemas.find((s) => s.connectionId === id);
      const out: AcrossFinding[] = [];
      for (const r of rows) {
        if (!typed(r.holderConnectionId, r.holderObject) || !typed(r.targetConnectionId, r.targetObject)) continue;
        const h = sets.get(`${r.holderConnectionId}/${r.holderObject}/${r.holderField}`);
        const holderSchema = schemaOf(r.holderConnectionId);
        const targetSchema = schemaOf(r.targetConnectionId);
        const targetObject = targetSchema?.objects.find((o) => o.name === r.targetObject);
        if (h === undefined || holderSchema === undefined || targetSchema === undefined || targetObject === undefined) continue;
        // A key held as a holder's field: the holder's own identifier names no other record.
        const holderObject = holderSchema.objects.find((o) => o.name === r.holderObject);
        if (holderObject === undefined || holderObject.identifier.includes(r.holderField) || holderObject.relationships.some((x) => x.field === r.holderField)) continue;
        // The same type for an exact match, as D408 asks.
        const typeOf = (o: SourceObject, field: string) => o.fields.find((f) => f.name === field)?.type;
        if (typeOf(holderObject, r.holderField) !== typeOf(targetObject, r.targetField)) continue;
        const named = affinity(r.holderField, r.targetObject, r.targetField);
        const judged = judgeCounts(r.contained, h.distinctCount, named, h.integers, h.distinctive);
        if (judged === undefined) continue;
        const kind: KeyKind = targetObject.identifier.length === 1 && targetObject.identifier[0] === r.targetField ? 'identifier'
          : (targetObject.uniqueKeys ?? []).some((k) => k.length === 1 && k[0] === r.targetField) ? 'unique' : 'distinct';
        const observed = await fieldFingerprintRepo.matching(db, { connectionId: r.holderConnectionId, object: r.holderObject, field: r.holderField },
          { connectionId: r.targetConnectionId, object: r.targetObject, field: r.targetField });
        out.push({
          holder: { connectionId: r.holderConnectionId, object: r.holderObject, field: r.holderField, system: holderSchema.connectionName },
          target: { connectionId: r.targetConnectionId, object: r.targetObject, field: r.targetField, system: targetSchema.connectionName, kind },
          contained: judged.contained, distinct: judged.distinct, confidence: judged.confidence, affinity: named, oneToOne: false,
          observed: [], observedFingerprints: observed, fingerprintKeyVersionId: keyVersionId,
        });
      }
      return out;
    }, { readOnly: true });
  } catch (error) {
    deps.logger.failure('the fingerprint index could not be read', error, { event: 'ontology.fingerprint_index_failed', resourceType: 'connection', resourceId: connectionId });
    return [];
  }
}

/**
 * D408's findings with the index's added (pure): each pair D408 did not reach, and, as D408 keeps them, a field matched to
 * an identifier or declared key over a field merely seen unique. D408's own findings are never removed.
 */
export function mergeFindings(d408: readonly AcrossFinding[], indexed: readonly AcrossFinding[]): AcrossFinding[] {
  const at = (p: { connectionId: string; object: string; field: string }) => `${p.connectionId}/${p.object}/${p.field}`;
  const pair = (f: AcrossFinding) => [at(f.holder), at(f.target)].sort().join('|');
  const seen = new Set(d408.map(pair));
  const ranked = new Map<string, number>();
  const RANK: Record<KeyKind, number> = { identifier: 0, unique: 1, distinct: 2, dated: 3 };
  for (const f of [...d408, ...indexed]) ranked.set(at(f.holder), Math.min(ranked.get(at(f.holder)) ?? 9, RANK[f.target.kind]));
  const added = indexed.filter((f) => !seen.has(pair(f)) && (f.target.kind !== 'distinct' || ranked.get(at(f.holder)) === RANK.distinct));
  const out = [...d408];
  const kept = new Set(seen);
  for (const f of added.sort((a, b) => b.confidence - a.confidence)) {
    if (kept.has(pair(f))) continue;
    kept.add(pair(f));
    out.push(f);
  }
  return out;
}
