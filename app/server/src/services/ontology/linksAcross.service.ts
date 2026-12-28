// Links found from the values (D408): where a field holds the keys of other records (an inspection's supplier code, a
// traced part's lot number), in another system or in its own without a declared key, derivation proposes the link.
// No manifest declares a key into another system, and older databases declare none at all, so until now a person
// declared every one (the Harrowgate demo's nine); value overlap (spec 22.4) only joined the same thing held twice, and
// inference inside one system was opt-in (D75). Tommy, 2026-12-02: always on, the confident ones applied automatically
// (marked inferred, with their evidence, undoable), the rest left for a person.
//
// Both directions are read when a connection is derived: its fields against the keys of its own other objects and of
// the objects other systems already feed into types, and those systems' fields against its keys. A key is a record's
// identifier, a field the source declares unique, or a field whose values were all different when it was profiled
// (said so in the evidence).
//
// The evidence is containment: of a field's distinct values (a bounded read), how many are keys of the other object.
//   - Ten or more distinct values: it counts where the chance that at least 90% of them are keys is at least 0.9 (a
//     uniform prior), as for inferred links in one system (D75).
//   - Too few for that (a handful of suppliers, four products, seven failure codes): every one must be a key, and the
//     field named for it, or each value distinctive (three characters or more with a letter in it), so a few short
//     codes cannot coincide by chance; distinctive but unnamed, a person confirms it.
//   - Whole numbers fall in any run of record numbers, so a column of them counts only where its name says what it
//     refers to (affinity: the same field name, the same name less _code/_no/_id, or the other object's name in it).
//   - C.H.A.O.S (CH-78, ENG-641): where the values are not the keys as written, the keys written differently: a prefix
//     or suffix added or dropped, zero padding, a check digit, case (utils/keyFormat.util.ts), learned from both sides'
//     values and judged by the same rule from ten or more values. The transform goes on the route.
//   - ENG-802: a column of whole numbers named as a reference but for no kind of record it matches (SupportRepId, ReportsTo,
//     ShipVia, owner_id, created_by) is collected with every kind of record whose whole-number keys hold all its values,
//     and Silo's AI reads which of them, if any, its name refers to (`chooseRoleTargets`: names only, never a value, one
//     call for a derivation). Only that one is proposed, as a candidate, validated and given meaning as any link: read by
//     the AI alone, it waits for a person unless its records check it. No model, nothing is proposed.
// Affinity also raises confidence; without it a small set is left for a person. Values live only in this process's
// memory for the derivation, as for overlap and inferred links; only counts reach the proposal.

import { z } from 'zod';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import { probabilityAbove } from '../../utils/bayes.util.ts';
import { bareNumber, candidateTransforms, toTarget, tupleKey, type KeyTransform } from '../../utils/keyFormat.util.ts';
import { affinity, noun, snake, stem } from '../../utils/linkMeaning.util.ts';
import { disjoint, EFFECTIVE_FROM, EFFECTIVE_TO, periodsOf, usualDateOf } from '../../utils/effective.util.ts';
import type { AsOf } from '../../contracts/ontology/manifest.contract.ts';
import { isAppError } from '../../utils/errors.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import type { ProfileView } from './profiles.service.ts';
import { PROPOSED_TYPE, type SourceObject, type SourceSchema } from './sourceSchema.service.ts';

export const READ_ROWS = 5_000;
export const MAX_VALUES = 5_000;
/** Other systems' objects read for one derivation, at most. */
export const MAX_OBJECTS = 120;
export const MIN_CONTAINMENT = 0.9;
export const CREDIBILITY = 0.9;
export const MIN_DISTINCT = 10;
/** Every nth of a list, to at most `n`: an even spread, never the first n (pure). */
const evenly = <T>(xs: readonly T[], n: number): T[] => (xs.length <= n ? [...xs] : Array.from({ length: n }, (_, i) => xs[Math.floor((i * xs.length) / n)]!));
/** ENG-658: a partly read target's lookups, bounded as reads are: values a pair, values an ask, asks a derivation. */
export const LOOKUP_VALUES = 1_000;
export const LOOKUP_CHUNK = 200;
export const MAX_LOOKUPS = 200;
/** A small set of distinctive codes, all keys of the other object: a person confirms it without affinity. */
export const SMALL_SET_CONFIDENCE = 0.75;
export const AFFINITY_CONFIDENCE = 0.9;

export type KeyKind = 'identifier' | 'unique' | 'distinct' | 'dated';

/** ENG-802: a key's own words and a relation's, ending a field named as a reference (SupportRepId, ReportsTo, ShipVia). */
const KEY_WORDS: ReadonlySet<string> = new Set(['id', 'no', 'nr', 'num', 'number', 'ref', 'key', 'code']);
const RELATION_WORDS: ReadonlySet<string> = new Set(['to', 'by', 'via', 'from', 'for', 'of']);
/** A name written run together, as many databases keep them (supportrepid, reportsto, shipvia), ending in such a word. */
const RUN_TOGETHER = new RegExp(`^[a-z]{3,}(${[...KEY_WORDS, ...RELATION_WORDS].join('|')})$`);
/**
 * ENG-802: whether a field is named as a reference to something (pure): two words or more, the last a key's word (id, no,
 * ref, code) or a relation's (to, by, via, from, for, of); or one word, written run together, ending in one of them. A
 * measure or detail (Quantity, Milliseconds, rental_duration) is not. Silo's AI reads what each refers to, if anything.
 */
export function namedAsReference(field: string): boolean {
  const words = snake(field).split('_').filter((w) => w !== '');
  if (words.length >= 2) return KEY_WORDS.has(words.at(-1)!) || RELATION_WORDS.has(words.at(-1)!);
  return words.length === 1 && RUN_TOGETHER.test(words[0]!);
}

/**
 * ENG-802: a column of whole numbers named as a reference but for no kind of record it matches, and the kinds of record
 * whose whole-number keys (identifier or declared unique) hold every one of its values. Its values stay in this process.
 */
export interface RoleNumberField {
  holder: Place & { system: string };
  values: string[];
  oneToOne: boolean;
  candidates: (Place & { system: string; kind: KeyKind })[];
}
export interface Place { connectionId: string; object: string; field: string }
export interface AcrossFinding {
  holder: Place & { system: string };
  target: Place & { system: string; kind: KeyKind };
  contained: number;
  distinct: number;
  confidence: number;
  affinity: boolean;
  /** Every value the holder read was different: one record each side. */
  oneToOne: boolean;
  /**
   * D-54 (Tommy, 25 December 2026): found over rows, not distinct values: of the holder's records read, how many hold a
   * key. Set only where the distinct values alone fell short; the values naming no record are never part of the link.
   */
  rows?: { contained: number; total: number } | undefined;
  /** CH-78: the key written differently on the two sides, as the values showed; absent, written the same way. */
  transform?: KeyTransform | undefined;
  /** ENG-641: a key of several fields: the pairs beyond holder.field and target.field; observed values are then tuples. */
  extra?: { holderField: string; targetField: string }[] | undefined;
  /** Stage 6 (ENG-642): the target holds the key once per period; followed at the holder's usual date. */
  asOf?: AsOf | undefined;
  /** ENG-802: whole numbers fitting several kinds of record, this one chosen by Silo's AI from the field's name: why, and among how many. */
  chosen?: { reasons: string; among: number } | undefined;
  /**
   * C.H.A.O.S (D441): each distinct value read, and whether the other's keys held it, for the map to fingerprint and
   * drop. In this process's memory only, like every value here.
   */
  observed: { value: string; held: boolean }[];
  /** Stage 7: a finding from the fingerprint index carries its fingerprints in place of values (it never read them). */
  observedFingerprints?: { fingerprint: string; held: boolean }[] | undefined;
  /** The key version those fingerprints were made under. */
  fingerprintKeyVersionId?: string | undefined;
}

const KEYABLE = new Set(['string', 'integer']);
/** Whether a field's name says it refers to the other object's key (D408; utils/linkMeaning.util.ts, shared with the map). */
export { affinity };

/**
 * ENG-792: whether a field's values could name records of its own object (pure): every one a code with a letter and a
 * digit, of three characters or more, so a run of record numbers cannot match them by chance. How many it takes is
 * judged as for any link (D408: many, or a handful named for what they refer to).
 */
export function ownCodes(values: readonly string[]): boolean {
  return values.length >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v) && /\d/.test(v));
}

/** The judgement on one holder field against one key (pure): its counts and confidence, or undefined where it is no link. */
export function judgeAcross(values: readonly string[], keys: ReadonlySet<string>, named: boolean): { contained: number; distinct: number; confidence: number } | undefined {
  if (values.length === 0 || keys.size === 0) return undefined;
  return judgeCounts(values.filter((v) => keys.has(v)).length, values.length, named,
    values.every((v) => /^-?\d+$/.test(v)), values.length >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v)));
}

/**
 * The same judgement from counts (pure; stage 7, ENG-643): how many of a field's distinct values are keys, of how many,
 * whether its name says it refers to them, whether its values are all whole numbers, and whether they are all distinctive
 * codes. What the fingerprint index gives, never the values themselves.
 */
export function judgeCounts(contained: number, distinct: number, named: boolean, integers: boolean, distinctive: boolean)
  : { contained: number; distinct: number; confidence: number } | undefined {
  if (distinct === 0) return undefined;
  if (integers && !named) return undefined;
  const round = (n: number) => Math.round(Math.min(0.99, n) * 10_000) / 10_000;
  // Credible from the values alone: enough of them, nearly all keys.
  const probability = distinct >= MIN_DISTINCT ? probabilityAbove(MIN_CONTAINMENT, contained, distinct) : 0;
  if (probability >= CREDIBILITY) return { contained, distinct, confidence: round(named ? Math.max(probability, AFFINITY_CONFIDENCE) : probability * 0.95) };
  // Too few to be credible alone: every one a key, and either named for it or distinctive codes (left for a person).
  if (contained !== distinct) return undefined;
  if (named) return { contained, distinct, confidence: AFFINITY_CONFIDENCE };
  return distinctive ? { contained, distinct, confidence: SMALL_SET_CONFIDENCE } : undefined;
}

/**
 * D-54 (Tommy, 25 December 2026; stage 13): the judgement over rows as well as distinct values (pure). A field whose
 * distinct values fall short of D408's rule, because a few rows each name a different record that does not exist, is a
 * link where credibly 90% of its records hold a key (0.9, the same uniform prior) and at least ten of its distinct values
 * are keys. Whole numbers still count only where the field's name says what they refer to. `rows` gives how many records
 * hold each value; a value it does not give counts as one record.
 */
export function judgeRows(values: readonly string[], rows: ReadonlyMap<string, number>, keys: ReadonlySet<string>, named: boolean)
  : { contained: number; distinct: number; confidence: number; rows: { contained: number; total: number } } | undefined {
  if (values.length === 0 || keys.size === 0) return undefined;
  if (!named && values.every((v) => /^-?\d+$/.test(v))) return undefined;
  let contained = 0;
  let rowsIn = 0;
  let total = 0;
  for (const v of values) {
    const n = Math.max(1, rows.get(v) ?? 1);
    total += n;
    if (keys.has(v)) {
      contained += 1;
      rowsIn += n;
    }
  }
  if (contained < MIN_DISTINCT) return undefined;
  const probability = probabilityAbove(MIN_CONTAINMENT, rowsIn, total);
  if (probability < CREDIBILITY) return undefined;
  const round = (n: number) => Math.round(Math.min(0.99, n) * 10_000) / 10_000;
  return { contained, distinct: values.length, confidence: round(named ? Math.max(probability, AFFINITY_CONFIDENCE) : probability * 0.95), rows: { contained: rowsIn, total } };
}

/**
 * C.H.A.O.S (CH-78, ENG-641): the judgement on a holder field whose values are the target's keys written differently
 * (pure). Each candidate transform (utils/keyFormat.util.ts) converts the values; the one finding the most keys is
 * judged by the same rule as an exact match, from ten or more values (a format on fewer could be chance). A side that
 * writes bare numbers counts only where the field is named for the key, as whole numbers do in an exact match.
 */
export function judgeTransformed(values: readonly string[], keys: readonly string[], keySet: ReadonlySet<string>, named: boolean)
  : { contained: number; distinct: number; confidence: number; transform: KeyTransform; mapped: (string | null)[] } | undefined {
  const distinct = values.length;
  if (distinct < MIN_DISTINCT || keySet.size === 0) return undefined;
  let best: { transform: KeyTransform; mapped: (string | null)[]; contained: number } | undefined;
  for (const transform of candidateTransforms(values, keys, MIN_CONTAINMENT)) {
    if (transform.kind === 'numbered' && (bareNumber(transform.holder) || bareNumber(transform.target)) && !named) continue;
    const mapped = values.map((v) => toTarget(transform, v));
    const contained = mapped.filter((m) => m !== null && keySet.has(m)).length;
    if (best === undefined || contained > best.contained) best = { transform, mapped, contained };
  }
  if (best === undefined) return undefined;
  const probability = probabilityAbove(MIN_CONTAINMENT, best.contained, distinct);
  if (probability < CREDIBILITY) return undefined;
  const round = (n: number) => Math.round(Math.min(0.99, n) * 10_000) / 10_000;
  return { contained: best.contained, distinct, confidence: round(named ? Math.max(probability, AFFINITY_CONFIDENCE) : probability * 0.95), transform: best.transform, mapped: best.mapped };
}

/** Composite keys (ENG-641): an identifier of two or three fields, or such a declared unique key, where no one of its fields is a key alone (pure). */
export function compositeKeysOf(o: SourceObject, single: readonly { field: string }[]): string[][] {
  const lone = new Set(single.map((k) => k.field));
  const out: string[][] = [];
  for (const k of [o.identifier, ...(o.uniqueKeys ?? [])]) {
    if (k.length < 2 || k.length > 3 || k.some((f) => lone.has(f) || !KEYABLE.has(o.fields.find((x) => x.name === f)?.type ?? ''))) continue;
    if (!out.some((x) => x.join('|') === k.join('|'))) out.push([...k]);
  }
  return out;
}

/** The keys of an object: its identifier, fields it declares unique, and fields profiled with every value different. */
export function keysOf(o: SourceObject, profiles: ReadonlyMap<string, ProfileView> | undefined): { field: string; kind: KeyKind }[] {
  const keyable = (name: string) => KEYABLE.has(o.fields.find((f) => f.name === name)?.type ?? '');
  const out: { field: string; kind: KeyKind }[] = [];
  if (o.identifier.length === 1 && keyable(o.identifier[0]!)) out.push({ field: o.identifier[0]!, kind: 'identifier' });
  for (const k of o.uniqueKeys ?? []) if (k.length === 1 && keyable(k[0]!) && !out.some((x) => x.field === k[0])) out.push({ field: k[0]!, kind: 'unique' });
  for (const [field, p] of profiles ?? []) {
    if (out.some((x) => x.field === field) || !keyable(field)) continue;
    // Every value present and different, in an object profiled whole, of more than one record.
    if (p.distinctCount !== null && p.rowCount >= 2 && p.nullCount === 0 && p.emptyCount === 0 && p.distinctCount === p.rowCount) out.push({ field, kind: 'distinct' });
  }
  return out;
}

const DATED = new Set(['date', 'date-time']);

/**
 * Stage 6 (ENG-642; v1.2 item 2): where an object may hold a key once per period (a part's revisions, a price list's
 * rates), from its declared metadata (pure): one date field named for the day a record takes effect, and at most one for
 * the day it stops; the fields that may be the key, a field named for a key (part_number, cost_centre_code) or declared
 * in a key with others, not already a key alone. Each is confirmed from the records (datedKeyHolds).
 */
export function datedCandidatesOf(o: SourceObject, single: readonly { field: string }[]): { fields: string[]; from: string; to?: string | undefined } | undefined {
  const dates = o.fields.filter((f) => DATED.has(f.type));
  const froms = dates.filter((f) => EFFECTIVE_FROM.test(snake(f.name)));
  if (froms.length !== 1) return undefined;
  const tos = dates.filter((f) => f.name !== froms[0]!.name && EFFECTIVE_TO.test(snake(f.name)));
  const lone = new Set(single.map((k) => k.field));
  const declared = new Set([o.identifier, ...(o.uniqueKeys ?? [])].filter((k) => k.length > 1).flat());
  const fields = o.fields.filter((f) => KEYABLE.has(f.type) && !lone.has(f.name) && (declared.has(f.name) || stem(f.name) !== snake(f.name))).map((f) => f.name);
  return fields.length === 0 ? undefined : { fields, from: froms[0]!.name, ...(tos.length === 1 ? { to: tos[0]!.name } : {}) };
}

/** Whether a field is a key held once per period in these records (pure): some key held more than once, none twice from one day, no two periods overlapping. */
export function datedKeyHolds(rows: readonly Record<string, unknown>[], field: string, from: string, to?: string): boolean {
  const periods = periodsOf(rows, (r) => text(r[field]), from, to);
  if (periods.size === 0 || ![...periods.values()].some((p) => p.length > 1)) return false;
  return [...periods.values()].every((p) => disjoint(p));
}

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null);
const RANK: Record<KeyKind, number> = { identifier: 0, unique: 1, distinct: 2, dated: 3 };

/**
 * The links found from the values for one connection being derived: its fields against the keys of its own objects and
 * the others', and theirs against its keys. `others` are the systems already feeding types; `profiles` each connection's latest field profiles.
 * Best effort: an object that cannot be read gives nothing.
 */
export async function findLinksAcross(deps: OntologyDeps, ctx: Context, source: SourceSchema, others: readonly SourceSchema[],
  profiles: ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<string, ProfileView>>>, only?: readonly string[],
  roleNumbers?: RoleNumberField[]): Promise<AcrossFinding[]> {
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const values = new Map<string, Map<string, string[]> | undefined>();
  /** D-54: how many of the records read hold each value, by object and field (in this process's memory only). */
  const rowCounts = new Map<string, Map<string, Map<string, number>>>();
  /** ENG-658: objects read only in part (READ_ROWS records or more): a value not among those read may still be a key. */
  const partial = new Set<string>();
  let reads = 0;
  let lookups = 0;
  /** The distinct values of an object's fields, read once (bounded: MAX_OBJECTS reads in all). */
  const read = async (s: SourceSchema, o: SourceObject, fields: string[]): Promise<Map<string, string[]> | undefined> => {
    const key = `${s.connectionId}/${o.name}`;
    const known = values.get(key);
    if (values.has(key) && (known === undefined || fields.every((f) => known.has(f)))) return known;
    if (reads >= MAX_OBJECTS) return undefined;
    reads += 1;
    try {
      const step = { object: o.name, fields: [...new Set([...(known?.keys() ?? []), ...fields])], limit: READ_ROWS };
      const call = (reason: 'query' | 'probe') => deps.services.call(readObject, { body: { connectionId: s.connectionId, reason, step } }, options);
      let out: Awaited<ReturnType<typeof call>>;
      try {
        out = await call('query');
      } catch (error) {
        // Walkthrough, 6 Dec 2026: a system's types are made when a person confirms them, before it goes live, and a
        // query of a connection that is not live is refused, so its links into the other systems were never found. The
        // system being derived is read as it is being built: a probe, as the builder reads it.
        if (!(s.connectionId === source.connectionId && isAppError(error) && error.code === 'connection.not_active')) throw error;
        out = await call('probe');
      }
      const by = new Map<string, string[]>();
      const counted = new Map<string, Map<string, number>>();
      for (const f of new Set([...(known?.keys() ?? []), ...fields])) {
        const n = new Map<string, number>();
        for (const r of out.rows) {
          const v = text(r[f]);
          if (v !== null) n.set(v, (n.get(v) ?? 0) + 1);
        }
        by.set(f, [...n.keys()].slice(0, MAX_VALUES));
        counted.set(f, n);
      }
      rowCounts.set(key, counted);
      if (out.rows.length >= READ_ROWS) partial.add(key);
      values.set(key, by);
      return by;
    } catch {
      deps.logger.warn('an object could not be read for links across systems', { event: 'ontology.links_across_unread', resourceType: 'connection', resourceId: s.connectionId });
      values.set(key, undefined);
      return undefined;
    }
  };
  /**
   * ENG-658: a target read only in part is asked which of these values it holds, as overlap asks (a bounded semi-join:
   * an `in` filter, chunked). Only where enough of the holder's values were already among the keys read that the field
   * plausibly refers to them (MIN_DISTINCT, D408's own); at most LOOKUP_VALUES values a pair and MAX_LOOKUPS asks in all.
   */
  const lookUp = async (s: SourceSchema, o: SourceObject, field: string, wanted: readonly string[]): Promise<Set<string> | undefined> => {
    const held = new Set<string>();
    for (let i = 0; i < Math.min(wanted.length, LOOKUP_VALUES); i += LOOKUP_CHUNK) {
      if (lookups >= MAX_LOOKUPS) return held.size === 0 ? undefined : held;
      lookups += 1;
      const chunk = wanted.slice(i, Math.min(i + LOOKUP_CHUNK, LOOKUP_VALUES));
      try {
        const out = await deps.services.call(readObject, {
          body: { connectionId: s.connectionId, reason: 'query', step: { object: o.name, fields: [field], filters: [{ field, op: 'in', value: chunk }] } },
        }, options);
        for (const r of out.rows) { const v = text(r[field]); if (v !== null && chunk.includes(v)) held.add(v); }
      } catch {
        return held.size === 0 ? undefined : held;
      }
    }
    return held;
  };
  /** The distinct tuples of an object's fields, read together (ENG-641: a key of several fields); bounded as `read` is. */
  const tuples = new Map<string, string[] | undefined>();
  const readTuples = async (s: SourceSchema, o: SourceObject, fields: string[]): Promise<string[] | undefined> => {
    const key = `${s.connectionId}/${o.name}/${fields.join('+')}`;
    if (tuples.has(key)) return tuples.get(key);
    if (reads >= MAX_OBJECTS) return undefined;
    reads += 1;
    try {
      const reason = s.connectionId === source.connectionId ? 'probe' as const : 'query' as const;
      const out = await deps.services.call(readObject, { body: { connectionId: s.connectionId, reason, step: { object: o.name, fields, limit: READ_ROWS } } }, options);
      const found = [...new Set(out.rows.map((r) => tupleKey(fields.map((f) => r[f]))).filter((v): v is string => v !== null))].slice(0, MAX_VALUES);
      tuples.set(key, found);
      return found;
    } catch {
      tuples.set(key, undefined);
      return undefined;
    }
  };
  /** An object's records, some fields of them (stage 6: a key held once per period is confirmed from them); bounded as `read` is. */
  const rows = new Map<string, Record<string, unknown>[] | undefined>();
  const readRows = async (s: SourceSchema, o: SourceObject, fields: string[]): Promise<Record<string, unknown>[] | undefined> => {
    const key = `${s.connectionId}/${o.name}/rows/${fields.join('+')}`;
    if (rows.has(key)) return rows.get(key);
    if (reads >= MAX_OBJECTS) return undefined;
    reads += 1;
    try {
      const reason = s.connectionId === source.connectionId ? 'probe' as const : 'query' as const;
      const out = await deps.services.call(readObject, { body: { connectionId: s.connectionId, reason, step: { object: o.name, fields, limit: READ_ROWS } } }, options);
      rows.set(key, out.rows as Record<string, unknown>[]);
      return out.rows as Record<string, unknown>[];
    } catch {
      rows.set(key, undefined);
      return undefined;
    }
  };
  const typeOf = (o: SourceObject, field: string) => PROPOSED_TYPE[o.fields.find((f) => f.name === field)?.type ?? 'string'];
  /** One side's holders against the other side's keys. */
  const scan = async (holders: SourceSchema, holderObjects: readonly SourceObject[], targets: readonly SourceSchema[]) => {
    const found: AcrossFinding[] = [];
    const targetKeys: { s: SourceSchema; o: SourceObject; field: string; kind: KeyKind }[] = [];
    const composites: { s: SourceSchema; o: SourceObject; fields: string[] }[] = [];
    const dated: { s: SourceSchema; o: SourceObject; field: string; from: string; to?: string | undefined }[] = [];
    for (const s of targets) {
      for (const o of s.objects) {
        const single = keysOf(o, profiles.get(s.connectionId)?.get(o.name));
        for (const k of single) targetKeys.push({ s, o, ...k });
        for (const fields of compositeKeysOf(o, single)) composites.push({ s, o, fields });
        // Stage 6: a key held once per period, confirmed from the records read.
        const candidate = datedCandidatesOf(o, single);
        if (candidate === undefined) continue;
        const rows = await readRows(s, o, [...candidate.fields, candidate.from, ...(candidate.to === undefined ? [] : [candidate.to])]);
        for (const field of candidate.fields) {
          if (rows !== undefined && datedKeyHolds(rows, field, candidate.from, candidate.to)) dated.push({ s, o, field, from: candidate.from, ...(candidate.to === undefined ? {} : { to: candidate.to }) });
        }
      }
    }
    if (targetKeys.length === 0 && composites.length === 0 && dated.length === 0) return found;
    for (const h of holderObjects) {
      const declared = new Set(h.relationships.map((r) => r.field));
      const candidates = h.fields.filter((f) => KEYABLE.has(f.type) && !h.identifier.includes(f.name) && !declared.has(f.name)).map((f) => f.name);
      if (candidates.length === 0) continue;
      const held = await read(holders, h, candidates);
      if (held === undefined) continue;
      for (const field of candidates) {
        const vs = held.get(field) ?? [];
        const matches: AcrossFinding[] = [];
        for (const t of targetKeys) {
          // ENG-792: a field naming records of its own object (a parent site, the record one replaces) is proposed only
          // where its values are codes with letters, written as the key is: bare numbers fall in any run of record numbers
          // by chance, the key's own numbers above all. Never the key itself; validated and given meaning as any link.
          const own = t.s.connectionId === holders.connectionId && t.o.name === h.name;
          if (own && (field === t.field || !ownCodes(vs))) continue;
          // The same type for an exact match; a number held against a code (204 against PN-00204) only converted.
          const sameType = typeOf(h, field) === typeOf(t.o, t.field);
          const keys = (await read(t.s, t.o, [t.field]))?.get(t.field);
          if (keys === undefined) continue;
          const named = affinity(field, t.o.name, t.field);
          const keySet = new Set(keys);
          // ENG-658: the target read only in part (a master larger than READ_ROWS): the holder's values not among the keys
          // read are looked up, where enough were among them to make it plausible, so a large master's links are found.
          // Judged then on an even spread of at most LOOKUP_VALUES of the holder's values, every one of them asked about.
          let judgedValues = vs;
          if (sameType && partial.has(`${t.s.connectionId}/${t.o.name}`)) {
            const found = vs.filter((v) => keySet.has(v)).length;
            if (found >= MIN_DISTINCT && found < vs.length) {
              judgedValues = vs.length > LOOKUP_VALUES ? evenly(vs, LOOKUP_VALUES) : vs;
              const held = await lookUp(t.s, t.o, t.field, judgedValues.filter((v) => !keySet.has(v)));
              if (held === undefined) judgedValues = vs;
              else for (const v of held) keySet.add(v);
            }
          }
          const distinctly = sameType ? judgeAcross(judgedValues, keySet, named) : undefined;
          // D-54: short over distinct values, judged over the records that hold them.
          const byRows = sameType && distinctly === undefined
            ? judgeRows(judgedValues, rowCounts.get(`${holders.connectionId}/${h.name}`)?.get(field) ?? new Map(), keySet, named) : undefined;
          const exact = distinctly ?? byRows;
          // CH-78: where the values are not the keys as written, the keys written differently (never into the field's own object).
          const converted = exact === undefined && !own ? judgeTransformed(vs, keys, keySet, named) : undefined;
          const judged = exact ?? converted;
          if (judged === undefined) continue;
          const holderProfile = profiles.get(holders.connectionId)?.get(h.name)?.get(field);
          matches.push({
            holder: { connectionId: holders.connectionId, object: h.name, field, system: holders.connectionName },
            target: { connectionId: t.s.connectionId, object: t.o.name, field: t.field, system: t.s.connectionName, kind: t.kind },
            contained: judged.contained, distinct: judged.distinct, confidence: judged.confidence, affinity: named,
            oneToOne: holderProfile !== undefined && holderProfile.distinctCount !== null && holderProfile.distinctCount === holderProfile.rowCount - holderProfile.nullCount,
            ...(converted === undefined ? {} : { transform: converted.transform }),
            ...(byRows === undefined || distinctly !== undefined ? {} : { rows: byRows.rows }),
            observed: (converted === undefined ? judgedValues : vs).map((value, i) => {
              const looked = converted === undefined ? value : converted.mapped[i];
              return { value, held: looked !== null && looked !== undefined && keySet.has(looked) };
            }),
          });
        }
        // A key's home before a copy of it: an identifier or declared key, where there is one, over fields merely seen unique.
        const best = Math.min(...matches.map((m) => RANK[m.target.kind]));
        found.push(...matches.filter((m) => RANK[m.target.kind] === best || m.target.kind !== 'distinct'));
        // ENG-802: whole numbers named as a reference, matching no kind of record by name: every kind whose whole-number
        // key (its identifier or a declared one) holds them all, its own included (a manager among the same people), for
        // Silo's AI to read which, if any, the name refers to.
        if (roleNumbers !== undefined && matches.length === 0 && vs.length > 0 && vs.every((v) => /^-?\d+$/.test(v)) && namedAsReference(field)) {
          const candidates: RoleNumberField['candidates'] = [];
          for (const t of targetKeys) {
            if ((t.kind !== 'identifier' && t.kind !== 'unique') || typeOf(h, field) !== typeOf(t.o, t.field)) continue;
            if (t.s.connectionId === holders.connectionId && t.o.name === h.name && t.field === field) continue;
            const keys = (await read(t.s, t.o, [t.field]))?.get(t.field);
            if (keys === undefined || keys.length === 0) continue;
            const keySet = new Set(keys);
            if (vs.every((v) => keySet.has(v))) candidates.push({ connectionId: t.s.connectionId, object: t.o.name, field: t.field, system: t.s.connectionName, kind: t.kind });
          }
          if (candidates.length > 0) {
            const holderProfile = profiles.get(holders.connectionId)?.get(h.name)?.get(field);
            const place = { connectionId: holders.connectionId, object: h.name, field };
            const known = roleNumbers.find((x) => x.holder.connectionId === place.connectionId && x.holder.object === place.object && x.holder.field === place.field);
            if (known === undefined) {
              roleNumbers.push({
                holder: { ...place, system: holders.connectionName }, values: vs,
                oneToOne: holderProfile !== undefined && holderProfile.distinctCount !== null && holderProfile.distinctCount === holderProfile.rowCount - holderProfile.nullCount,
                candidates,
              });
            } else {
              for (const c of candidates) if (!known.candidates.some((k) => k.connectionId === c.connectionId && k.object === c.object && k.field === c.field)) known.candidates.push(c);
            }
          }
        }
      }
      // ENG-641: a key of several fields (a site and its local number). Each of the target's key fields is matched to the
      // holder's fields whose values it nearly all holds; the tuples the holder holds are then judged by the same rule.
      for (const c of composites) {
        if (c.s.connectionId === holders.connectionId && c.o.name === h.name) continue;
        const parts = await read(c.s, c.o, c.fields);
        if (parts === undefined) continue;
        const choices = c.fields.map((tf) => {
          const keys = new Set(parts.get(tf) ?? []);
          return candidates
            .filter((hf) => typeOf(h, hf) === typeOf(c.o, tf))
            .map((hf) => {
              const vs = held.get(hf) ?? [];
              // Whole numbers fall in any run: only a field named for the part counts (as in a single key).
              const integers = vs.length > 0 && vs.every((v) => /^-?\d+$/.test(v));
              const share = vs.length === 0 ? 0 : vs.filter((v) => keys.has(v)).length / vs.length;
              return { hf, share, ok: share >= MIN_CONTAINMENT && (!integers || affinity(hf, c.o.name, tf)) };
            })
            .filter((x) => x.ok).sort((a, b) => b.share - a.share).slice(0, c.fields.length === 2 ? 3 : 2).map((x) => x.hf);
        });
        if (choices.some((x) => x.length === 0)) continue;
        const combos = choices.reduce<string[][]>((acc, xs) => acc.flatMap((a) => xs.filter((x) => !a.includes(x)).map((x) => [...a, x])), [[]]);
        const targetTuples = await readTuples(c.s, c.o, c.fields);
        if (targetTuples === undefined) continue;
        const keySet = new Set(targetTuples);
        const matches: AcrossFinding[] = [];
        for (const combo of combos) {
          const vs = await readTuples(holders, h, combo);
          if (vs === undefined) continue;
          const named = combo.some((hf, i) => affinity(hf, c.o.name, c.fields[i]!));
          const judged = judgeAcross(vs, keySet, named);
          if (judged === undefined) continue;
          matches.push({
            holder: { connectionId: holders.connectionId, object: h.name, field: combo[0]!, system: holders.connectionName },
            target: { connectionId: c.s.connectionId, object: c.o.name, field: c.fields[0]!, system: c.s.connectionName, kind: 'unique' },
            contained: judged.contained, distinct: judged.distinct, confidence: judged.confidence, affinity: named, oneToOne: false,
            extra: combo.slice(1).map((hf, i) => ({ holderField: hf, targetField: c.fields[i + 1]! })),
            observed: vs.map((value) => ({ value, held: keySet.has(value) })),
          });
        }
        // The holder's fields that hold the most of the key, one pairing per key.
        const top = matches.sort((a, b) => b.confidence - a.confidence || b.contained - a.contained)[0];
        if (top !== undefined) found.push(top);
      }
      // Stage 6: a key held once per period, followed at the holder's usual date; a holder with no usual date cannot be.
      const when = usualDateOf(h.fields.filter((f) => DATED.has(f.type)).map((f) => f.name));
      if (when === undefined) continue;
      for (const d of dated) {
        if (d.s.connectionId === holders.connectionId && d.o.name === h.name) continue;
        const keys = (await read(d.s, d.o, [d.field]))?.get(d.field);
        if (keys === undefined) continue;
        const keySet = new Set(keys);
        for (const field of candidates) {
          if (typeOf(h, field) !== typeOf(d.o, d.field)) continue;
          const vs = held.get(field) ?? [];
          const named = affinity(field, d.o.name, d.field);
          const judged = judgeAcross(vs, keySet, named);
          if (judged === undefined) continue;
          found.push({
            holder: { connectionId: holders.connectionId, object: h.name, field, system: holders.connectionName },
            target: { connectionId: d.s.connectionId, object: d.o.name, field: d.field, system: d.s.connectionName, kind: 'dated' },
            contained: judged.contained, distinct: judged.distinct, confidence: judged.confidence, affinity: named, oneToOne: false,
            asOf: { holderTime: when, from: d.from, ...(d.to === undefined ? {} : { to: d.to }) },
            observed: vs.map((value) => ({ value, held: keySet.has(value) })),
          });
        }
      }
    }
    return found;
  };
  const mine = source.objects.filter((o) => only === undefined || only.includes(o.name));
  const outward = await scan(source, mine, [source, ...others]);
  const inward: AcrossFinding[] = [];
  const own = { ...source, objects: mine };
  for (const other of others) inward.push(...await scan(other, other.objects, [own]));
  // The system's own objects already typed, against the new ones' keys.
  const rest = source.objects.filter((o) => !mine.includes(o));
  if (rest.length > 0) inward.push(...await scan(source, rest, [own]));
  // Two fields each holding the other's keys (both unique, the same lot numbers) are one link, not two.
  const out: AcrossFinding[] = [];
  const seen = new Set<string>();
  const at = (p: Place) => `${p.connectionId}/${p.object}/${p.field}`;
  for (const f of [...outward, ...inward].sort((a, b) => b.confidence - a.confidence)) {
    const pair = [at(f.holder), at(f.target)].sort().join('|') + (f.extra ?? []).map((e) => `+${e.holderField}>${e.targetField}`).join('') + (f.asOf === undefined ? '' : '@dated');
    if (seen.has(pair)) continue;
    seen.add(pair);
    out.push(f);
  }
  return out;
}

// ------------------------------------------------------------------------ whole numbers named for a role (ENG-802)

/** The most fields read in one call, and kinds of record offered for each. */
export const ROLE_FIELDS_PER_CALL = 30;
const ROLE_CANDIDATES = 40;
/** A link Silo's AI chose by name among many that the whole numbers fit: a candidate, never applied untested. */
export const ROLE_NUMBER_CONFIDENCE = 0.5;

const roleChoice = z.object({
  judgements: z.array(z.object({
    index: z.int().min(0).max(ROLE_FIELDS_PER_CALL - 1),
    /** The number of the kind of record its name refers to, as listed for it; null where it refers to none of them. */
    refersTo: z.int().min(0).max(ROLE_CANDIDATES - 1).nullable(),
    reasons: z.string().min(1).max(240),
  })).max(ROLE_FIELDS_PER_CALL),
});

const ROLE_INSTRUCTIONS = [
  'Silo connected an organisation\'s systems and found fields holding whole numbers whose names say they refer to something, but not',
  'what. Whole numbers fall within any run of record numbers, so each such field\'s values are the keys of several kinds of record at',
  'once, and its values cannot tell which. For each numbered field below, read its name in the records it sits in and say which of the',
  'kinds of record listed for it, by its number in that list, the name refers to: the part that record plays (who a record reports to',
  'is a person; what an order ships via is a carrier; a record\'s parent is one of its own kind). Where the name could mean several of',
  'them, or none, or something not listed, refersTo is null. reasons: one short sentence. Give one judgement for every numbered field.',
].join('\n');

/**
 * ENG-802: for each column of whole numbers named as a reference (findLinksAcross's `roleNumbers`), Silo's AI reads which
 * kind of record its name refers to among those its values fit; only that one is returned, as a candidate for the map to
 * test (ROLE_NUMBER_CONFIDENCE: discovered, never applied untested), with no reading of its meaning, which the map's own
 * reader gives as for any link named for a role. Names only reach the model: the field's, the kinds of record holding it
 * and those it may refer to, never a value. One call for at most ROLE_FIELDS_PER_CALL fields; a model that cannot be
 * reached or answers out of turn gives nothing, as before.
 */
export async function chooseRoleTargets(deps: OntologyDeps, ctx: Context, fields: readonly RoleNumberField[]): Promise<AcrossFinding[]> {
  const list = fields.filter((f) => f.candidates.length > 0).slice(0, ROLE_FIELDS_PER_CALL);
  if (list.length === 0) return [];
  const text = list.map((f, i) => {
    const offered = f.candidates.slice(0, ROLE_CANDIDATES).map((c, k) => `${k}) ${noun(c.object)} (${c.system})`).join('; ');
    return `${i}. a field named "${f.holder.field}" in ${noun(f.holder.object)} records (${f.holder.system}), holding whole numbers: ${offered}`;
  }).join('\n');
  let judged: z.output<typeof roleChoice>;
  try {
    const reply = await deps.services.call(callModel, {
      body: { role: 'compile_advanced', instructions: ROLE_INSTRUCTIONS, vocabulary: { documentation: [{ title: 'Fields to read', text: text.slice(0, 20_000) }] },
        output: outputSpec('RoleNumberTargets', roleChoice), cache: 'none' },
    }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 120_000 });
    judged = parseOutput(roleChoice, reply.output);
  } catch (error) {
    deps.logger.warn('Silo\'s AI could not read what some whole-number fields refer to', {
      event: 'ontology.role_numbers_unread', resourceType: 'connection', resourceId: list[0]!.holder.connectionId,
      reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
    });
    return [];
  }
  const out: AcrossFinding[] = [];
  for (const j of judged.judgements) {
    const f = list[j.index];
    const t = j.refersTo === null || f === undefined ? undefined : f.candidates.slice(0, ROLE_CANDIDATES)[j.refersTo];
    if (f === undefined || t === undefined || out.some((x) => x.holder.connectionId === f.holder.connectionId && x.holder.object === f.holder.object && x.holder.field === f.holder.field)) continue;
    out.push({
      holder: f.holder, target: t, contained: f.values.length, distinct: f.values.length, confidence: ROLE_NUMBER_CONFIDENCE, affinity: false,
      oneToOne: f.oneToOne, observed: f.values.map((value) => ({ value, held: true })),
      chosen: { reasons: j.reasons.trim(), among: f.candidates.length },
    });
  }
  return out;
}
