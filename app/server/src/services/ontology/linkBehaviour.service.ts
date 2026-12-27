// How a found link's records behave (ENG-790): the reads behind utils/linkBehaviour.util.ts, for one link at a time.
//
// - Time: the holder's dated records, grouped at the source by the link's field and their dates (the distinct pairs, or
//   one date at a time where there are too many), and the records their values name, looked up by key with their own
//   dates. Each of the holder's dates is set against each life the named records' dates make (from one to another, or
//   from one on) and tested against chance.
// - Agreement: where another path of established links reaches the same kind of record from the same holder, the holder
//   records' pairs of values, and the records the other path passes through, looked up by key.
//
// Values and dates live only in this call; what it returns is counts and words. Reads are bounded as the engine's are,
// and a source that will not give what is asked leaves the link as it was.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import { instantOf } from '../../utils/effective.util.ts';
import { agreementTest, couldContradict, findingWords, isLife, timeTest, type AgreementPair, type BehaviourVerdict, type DatedPair, type TestFinding } from '../../utils/linkBehaviour.util.ts';
import { noun } from '../../utils/linkMeaning.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { READ_ROWS } from './linksAcross.service.ts';
import { DISTINCT_GROUPS, GROUPED_READ_MS, LOOKUP_CHUNK, spread } from './relationshipValidation.service.ts';

/** The most keys looked up for one test, spread across those read. */
export const BEHAVIOUR_KEYS = 1_000;
/** The most of the holder's dates, and the named records' dates, tested. */
const HOLDER_DATES = 3;
const TARGET_DATES = 4;

/**
 * What a link's records showed: the verdict, the test that gave it, and why in words (never a value); and (ENG-794)
 * whether a time test could have contradicted it, which alone lets Silo's AI's reading settle it.
 */
export interface Behaviour { verdict: BehaviourVerdict; test: 'time' | 'agreement' | 'none'; words: string; checked: boolean }

/** An end of a link, as the map names it. */
interface End { connectionId: string; object: string; field: string }
/** A path to the same record by established links: through another kind of record (via), or back from the record named. */
export interface OtherPath {
  /** The holder's own field the other path starts from, and where its first link goes. */
  first: { holderField: string; target: End };
  /** The second link: from the first's record to the link's own target (closes on the record named), or from the link's own target to the first's record. */
  second: { holder: End; target: End; closes: 'named' | 'first' };
}

/** The dated fields of each object, from its connector's manifest. */
export type DatesOf = (connectionId: string, object: string) => Promise<string[]>;

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null);
const pairKey = (a: string, b: string) => `${a}\u0000${b}`;

/** The holder's records grouped at the source by the given fields, at most DISTINCT_GROUPS; undefined if more or refused. */
async function grouped(deps: OntologyDeps, ctx: Context, end: { connectionId: string; object: string }, by: readonly string[]): Promise<Record<string, unknown>[] | undefined> {
  try {
    const as = by.includes('silo_records') ? 'silo_records_n' : 'silo_records';
    const out = await deps.services.call(readObject, {
      body: { connectionId: end.connectionId, reason: 'query', step: { object: end.object, aggregate: { groupBy: [...by], measures: [{ fn: 'count', as }] }, limit: DISTINCT_GROUPS + 1 } },
    }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: GROUPED_READ_MS });
    return out.rows.length > DISTINCT_GROUPS ? undefined : out.rows as Record<string, unknown>[];
  } catch {
    return undefined;
  }
}

/** Both ends of the holder's records in the order of its field, as the engine reads a source that will not group. */
async function ends(deps: OntologyDeps, ctx: Context, end: { connectionId: string; object: string }, field: string, fields: readonly string[]): Promise<Record<string, unknown>[]> {
  const sorted = async (direction: 'asc' | 'desc') => (await deps.services.call(readObject, {
    body: { connectionId: end.connectionId, reason: 'query', step: { object: end.object, fields: [...fields], sort: [{ field, direction }], limit: READ_ROWS } },
  }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 })).rows as Record<string, unknown>[];
  const desc = await sorted('desc');
  return desc.length < READ_ROWS ? desc : [...desc, ...await sorted('asc')];
}

/** The records of an object with the given keys, with the fields asked for: a map of key to its first record. */
async function lookUp(deps: OntologyDeps, ctx: Context, end: End, keys: readonly string[], fields: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < keys.length; i += LOOKUP_CHUNK) {
    const chunk = keys.slice(i, i + LOOKUP_CHUNK);
    const read = await deps.services.call(readObject, {
      body: { connectionId: end.connectionId, reason: 'query', step: { object: end.object, fields: [end.field, ...fields.filter((f) => f !== end.field)], filters: [{ field: end.field, op: 'in', value: chunk }], limit: chunk.length * 2 } },
    }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 });
    for (const r of read.rows as Record<string, unknown>[]) {
      const k = text(r[end.field]);
      if (k !== null && !out.has(k)) out.set(k, r);
    }
  }
  return out;
}

/** The holder's distinct (key, date) pairs for each of its dates: one read where the source groups them all, else one each. */
async function datedPairs(deps: OntologyDeps, ctx: Context, p: RelationshipPattern, dates: readonly string[]): Promise<Map<string, [string, number][]>> {
  const holder = { connectionId: p.holderConnectionId, object: p.holderObject };
  const out = new Map<string, [string, number][]>(dates.map((d) => [d, []]));
  const collect = (rows: readonly Record<string, unknown>[], ds: readonly string[]) => {
    const seen = new Set<string>();
    for (const r of rows) {
      const k = text(r[p.holderField]);
      if (k === null) continue;
      for (const d of ds) {
        const at = instantOf(r[d]);
        if (at === null || seen.has(`${d}|${pairKey(k, String(at))}`)) continue;
        seen.add(`${d}|${pairKey(k, String(at))}`);
        out.get(d)!.push([k, at]);
      }
    }
  };
  const all = await grouped(deps, ctx, holder, [p.holderField, ...dates]);
  if (all !== undefined) { collect(all, dates); return out; }
  for (const d of dates) {
    const one = await grouped(deps, ctx, holder, [p.holderField, d]) ?? await ends(deps, ctx, holder, p.holderField, [p.holderField, d]);
    collect(one, [d]);
  }
  return out;
}

/** Time: the holder's dated records against the lives of the records they name. The strongest finding, with its words. */
async function timeOf(deps: OntologyDeps, ctx: Context, p: RelationshipPattern, datesOf: DatesOf): Promise<{ finding: TestFinding; words: string; checked: boolean } | undefined> {
  const holderDates = (await datesOf(p.holderConnectionId, p.holderObject)).filter((f) => f !== p.holderField).slice(0, HOLDER_DATES);
  const targetDates = (await datesOf(p.targetConnectionId, p.targetObject)).filter((f) => f !== p.targetField).slice(0, TARGET_DATES);
  if (holderDates.length === 0 || targetDates.length === 0) return undefined;
  const pairs = await datedPairs(deps, ctx, p, holderDates);
  const keys = spread([...new Set([...pairs.values()].flat().map(([k]) => k))], BEHAVIOUR_KEYS);
  const wanted = new Set(keys);
  const target: End = { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField };
  const named = await lookUp(deps, ctx, target, keys, targetDates);
  // Each life the named records' dates make: from one date on, or from one to another where it always comes first.
  const lives: { from: string; to: string | null }[] = [];
  const at = (r: Record<string, unknown> | undefined, f: string) => (r === undefined ? null : instantOf(r[f]));
  for (const from of targetDates) {
    lives.push({ from, to: null });
    for (const to of targetDates) {
      if (to === from) continue;
      const rows = [...named.values()].map((r) => ({ from: at(r, from), to: at(r, to) }));
      if (rows.some((r) => r.to !== null) && isLife(rows)) lives.push({ from, to });
    }
  }
  const findings: { finding: TestFinding; words: string }[] = [];
  for (const [holderDate, list] of pairs) {
    const used = list.filter(([k]) => wanted.has(k) && named.has(k));
    for (const life of lives) {
      const dated: DatedPair[] = used.map(([k, when]) => ({ at: when, key: k, from: at(named.get(k), life.from), to: life.to === null ? null : at(named.get(k), life.to) }));
      const finding = timeTest(dated, life.to !== null);
      const span = life.to === null ? `on or after its ${life.from}` : `between its ${life.from} and ${life.to}`;
      findings.push({ finding, words: `${findingWords(finding, `${noun(p.holderObject)} records`)}: each record's ${holderDate} fell ${span} for the ${noun(p.targetObject)} its ${p.holderField} names` });
    }
  }
  const rank = (f: TestFinding) => (f.verdict === 'supports' ? 2 : f.verdict === 'contradicts' ? 1 : 0);
  const best = findings.sort((a, b) => rank(b.finding) - rank(a.finding) || a.finding.bound - b.finding.bound)[0];
  return best === undefined ? undefined : { ...best, checked: findings.some((f) => couldContradict(f.finding)) };
}

/** Agreement: the link's value against the record another path of established links reaches from the same records. */
async function agreementOf(deps: OntologyDeps, ctx: Context, p: RelationshipPattern, path: OtherPath): Promise<{ finding: TestFinding; words: string } | undefined> {
  const holder = { connectionId: p.holderConnectionId, object: p.holderObject };
  const rows = await grouped(deps, ctx, holder, [p.holderField, path.first.holderField])
    ?? await ends(deps, ctx, holder, p.holderField, [p.holderField, path.first.holderField]);
  const both = rows.flatMap((r) => {
    const direct = text(r[p.holderField]);
    const firstKey = text(r[path.first.holderField]);
    return direct === null || firstKey === null ? [] : [{ direct, firstKey }];
  });
  if (both.length === 0) return undefined;
  let pairs: AgreementPair[];
  if (path.second.closes === 'named') {
    // Through the first link's record to the record named: the first's record holds the key the link should hold.
    const keys = spread([...new Set(both.map((b) => b.firstKey))], BEHAVIOUR_KEYS);
    const firsts = await lookUp(deps, ctx, path.first.target, keys, [path.second.holder.field]);
    pairs = both.flatMap((b) => {
      const via = text(firsts.get(b.firstKey)?.[path.second.holder.field]);
      return via === null ? [] : [{ direct: b.direct, via }];
    });
  } else {
    // From the record named back to the first's record: the record named holds the key the first link holds.
    const keys = spread([...new Set(both.map((b) => b.direct))], BEHAVIOUR_KEYS);
    const target: End = { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField };
    const namedRows = await lookUp(deps, ctx, target, keys, [path.second.holder.field]);
    pairs = both.flatMap((b) => {
      const back = text(namedRows.get(b.direct)?.[path.second.holder.field]);
      return back === null ? [] : [{ direct: b.firstKey, via: back }];
    });
  }
  const finding = agreementTest(pairs);
  const through = path.second.closes === 'named'
    ? `the ${noun(p.targetObject)} reached through its ${path.first.holderField} (${noun(path.first.target.object)}) and that record's ${path.second.holder.field}`
    : `its ${path.first.holderField} agreeing with the ${noun(path.first.target.object)} the ${noun(p.targetObject)} names in ${path.second.holder.field}`;
  return { finding, words: `${findingWords(finding, `${noun(p.holderObject)} records`)}: each record's ${p.holderField} gave ${through}` };
}

/**
 * Reads how one link's records behave and says what they show: supported by time or by agreement with another path, or
 * contradicted by time, or nothing either way. A source that cannot be read says nothing.
 */
export async function observeBehaviour(deps: OntologyDeps, ctx: Context, p: RelationshipPattern, datesOf: DatesOf, paths: readonly OtherPath[]): Promise<Behaviour> {
  let time: { finding: TestFinding; words: string; checked: boolean } | undefined;
  try {
    time = await timeOf(deps, ctx, p, datesOf);
  } catch {
    time = undefined;
  }
  const checked = time?.checked === true;
  if (time?.finding.verdict === 'supports') return { verdict: 'supports', test: 'time', words: time.words, checked };
  for (const path of paths.slice(0, 3)) {
    try {
      const agreed = await agreementOf(deps, ctx, p, path);
      if (agreed?.finding.verdict === 'supports') return { verdict: 'supports', test: 'agreement', words: agreed.words, checked };
    } catch {
      // A path whose records cannot be read shows nothing.
    }
  }
  if (time?.finding.verdict === 'contradicts') return { verdict: 'contradicts', test: 'time', words: time.words, checked };
  return {
    verdict: 'insufficient', test: time === undefined ? 'none' : 'time', checked,
    words: time === undefined ? 'no dates on both sides to test, and no other path to the same record'
      : checked ? time.words : `${time.words}; nothing in these dates could tell a reference from chance`,
  };
}
