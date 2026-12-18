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
// Affinity also raises confidence; without it a small set is left for a person. Values live only in this process's
// memory for the derivation, as for overlap and inferred links; only counts reach the proposal.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { probabilityAbove } from '../../utils/bayes.util.ts';
import { bareNumber, candidateTransforms, toTarget, tupleKey, type KeyTransform } from '../../utils/keyFormat.util.ts';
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
/** A small set of distinctive codes, all keys of the other object: a person confirms it without affinity. */
export const SMALL_SET_CONFIDENCE = 0.75;
export const AFFINITY_CONFIDENCE = 0.9;

export type KeyKind = 'identifier' | 'unique' | 'distinct';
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
  /** CH-78: the key written differently on the two sides, as the values showed; absent, written the same way. */
  transform?: KeyTransform | undefined;
  /** ENG-641: a key of several fields: the pairs beyond holder.field and target.field; observed values are then tuples. */
  extra?: { holderField: string; targetField: string }[] | undefined;
  /**
   * C.H.A.O.S (D441): each distinct value read, and whether the other's keys held it, for the map to fingerprint and
   * drop. In this process's memory only, like every value here.
   */
  observed: { value: string; held: boolean }[];
}

const KEYABLE = new Set(['string', 'integer']);
const snake = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const stem = (s: string): string => snake(s).replace(/_(code|cd|no|nr|num|number|id|ref|key)$/, '');
const singular = (s: string): string => snake(s).replace(/ies$/, 'y').replace(/(?<!s)s$/, '');

/** Whether a field's name says it refers to the other object's key (pure). */
export function affinity(field: string, targetObject: string, targetField: string): boolean {
  const f = snake(field);
  const t = snake(targetField);
  const object = singular(targetObject);
  return f === t || (stem(f) !== '' && stem(f) === stem(t)) || (object.length >= 3 && (stem(f) === object || f.split('_').includes(object)));
}

/** The judgement on one holder field against one key (pure): its counts and confidence, or undefined where it is no link. */
export function judgeAcross(values: readonly string[], keys: ReadonlySet<string>, named: boolean): { contained: number; distinct: number; confidence: number } | undefined {
  const distinct = values.length;
  if (distinct === 0 || keys.size === 0) return undefined;
  const contained = values.filter((v) => keys.has(v)).length;
  if (values.every((v) => /^-?\d+$/.test(v)) && !named) return undefined;
  const round = (n: number) => Math.round(Math.min(0.99, n) * 10_000) / 10_000;
  // Credible from the values alone: enough of them, nearly all keys.
  const probability = distinct >= MIN_DISTINCT ? probabilityAbove(MIN_CONTAINMENT, contained, distinct) : 0;
  if (probability >= CREDIBILITY) return { contained, distinct, confidence: round(named ? Math.max(probability, AFFINITY_CONFIDENCE) : probability * 0.95) };
  // Too few to be credible alone: every one a key, and either named for it or distinctive codes (left for a person).
  if (contained !== distinct) return undefined;
  if (named) return { contained, distinct, confidence: AFFINITY_CONFIDENCE };
  const distinctive = distinct >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v));
  return distinctive ? { contained, distinct, confidence: SMALL_SET_CONFIDENCE } : undefined;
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

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null);
const RANK: Record<KeyKind, number> = { identifier: 0, unique: 1, distinct: 2 };

/**
 * The links found from the values for one connection being derived: its fields against the keys of its own objects and
 * the others', and theirs against its keys. `others` are the systems already feeding types; `profiles` each connection's latest field profiles.
 * Best effort: an object that cannot be read gives nothing.
 */
export async function findLinksAcross(deps: OntologyDeps, ctx: Context, source: SourceSchema, others: readonly SourceSchema[],
  profiles: ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<string, ProfileView>>>, only?: readonly string[]): Promise<AcrossFinding[]> {
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const values = new Map<string, Map<string, string[]> | undefined>();
  let reads = 0;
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
      for (const f of new Set([...(known?.keys() ?? []), ...fields])) {
        by.set(f, [...new Set(out.rows.map((r) => text(r[f])).filter((v): v is string => v !== null))].slice(0, MAX_VALUES));
      }
      values.set(key, by);
      return by;
    } catch {
      deps.logger.warn('an object could not be read for links across systems', { event: 'ontology.links_across_unread', resourceType: 'connection', resourceId: s.connectionId });
      values.set(key, undefined);
      return undefined;
    }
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
  const typeOf = (o: SourceObject, field: string) => PROPOSED_TYPE[o.fields.find((f) => f.name === field)?.type ?? 'string'];
  /** One side's holders against the other side's keys. */
  const scan = async (holders: SourceSchema, holderObjects: readonly SourceObject[], targets: readonly SourceSchema[]) => {
    const found: AcrossFinding[] = [];
    const targetKeys: { s: SourceSchema; o: SourceObject; field: string; kind: KeyKind }[] = [];
    const composites: { s: SourceSchema; o: SourceObject; fields: string[] }[] = [];
    for (const s of targets) {
      for (const o of s.objects) {
        const single = keysOf(o, profiles.get(s.connectionId)?.get(o.name));
        for (const k of single) targetKeys.push({ s, o, ...k });
        for (const fields of compositeKeysOf(o, single)) composites.push({ s, o, fields });
      }
    }
    if (targetKeys.length === 0 && composites.length === 0) return found;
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
          if (t.s.connectionId === holders.connectionId && t.o.name === h.name) continue;
          // The same type for an exact match; a number held against a code (204 against PN-00204) only converted.
          const sameType = typeOf(h, field) === typeOf(t.o, t.field);
          const keys = (await read(t.s, t.o, [t.field]))?.get(t.field);
          if (keys === undefined) continue;
          const named = affinity(field, t.o.name, t.field);
          const keySet = new Set(keys);
          const exact = sameType ? judgeAcross(vs, keySet, named) : undefined;
          // CH-78: where the values are not the keys as written, the keys written differently.
          const converted = exact === undefined ? judgeTransformed(vs, keys, keySet, named) : undefined;
          const judged = exact ?? converted;
          if (judged === undefined) continue;
          const holderProfile = profiles.get(holders.connectionId)?.get(h.name)?.get(field);
          matches.push({
            holder: { connectionId: holders.connectionId, object: h.name, field, system: holders.connectionName },
            target: { connectionId: t.s.connectionId, object: t.o.name, field: t.field, system: t.s.connectionName, kind: t.kind },
            contained: judged.contained, distinct: judged.distinct, confidence: judged.confidence, affinity: named,
            oneToOne: holderProfile !== undefined && holderProfile.distinctCount !== null && holderProfile.distinctCount === holderProfile.rowCount - holderProfile.nullCount,
            ...(converted === undefined ? {} : { transform: converted.transform }),
            observed: vs.map((value, i) => {
              const looked = converted === undefined ? value : converted.mapped[i];
              return { value, held: looked !== null && looked !== undefined && keySet.has(looked) };
            }),
          });
        }
        // A key's home before a copy of it: an identifier or declared key, where there is one, over fields merely seen unique.
        const best = Math.min(...matches.map((m) => RANK[m.target.kind]));
        found.push(...matches.filter((m) => RANK[m.target.kind] === best || m.target.kind !== 'distinct'));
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
    const pair = [at(f.holder), at(f.target)].sort().join('|') + (f.extra ?? []).map((e) => `+${e.holderField}>${e.targetField}`).join('');
    if (seen.has(pair)) continue;
    seen.add(pair);
    out.push(f);
  }
  return out;
}
