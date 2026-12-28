// The validation engine (C.H.A.O.S, D441; docs/siloChaos.doc.md): a deterministic test of one relationship pattern
// against its source records, run before any value crosses a link that is neither confirmed nor validated. No model is
// in it; the AI follows the map and this engine decides (CH-53).
//
// 1. Existence: the holder's field is read now, from the system as it is.
// 2. Match rate: its distinct values across the whole object (or, where they cannot be had, both ends of them in sort
//    order; discovery read the source's own order), at most 1,000 spread evenly across them, are looked up in the target
//    system by an `in` filter: exact containment for each value tested, never containment in a sample of keys.
// 3. Uniqueness and cardinality: a value matching more than one target record means the key is not unique there.
// 4. Coincidence: whole numbers count only where the field's name says what they refer to; a few short codes must be
//    distinctive (D408's rules).
// 5. Coverage: whether the whole population was read. A sample adds evidence; it never proves a universal rule (CH-51).
//
// Independence (CH-34): each value is fingerprinted with the organisation's keyed hash (purpose relationship_evidence),
// and only values never tested before add to confidence. The verdict stands on every value this test read (its exact
// lookup is not discovery's containment in a sample of keys); confidence on every independent value ever tested. A
// source that cannot be read is not evidence against a link (CH-98): it says so and changes nothing.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { hashForEntityGraph } from '../../contracts/credential/entityHash.contract.ts';
import type { AsOf, RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';
import { probabilityAbove } from '../../utils/bayes.util.ts';
import { bareNumber, candidateTransforms, toTarget, tupleKey, type KeyTransform } from '../../utils/keyFormat.util.ts';
import { inEffect, instantOf, periodsOf } from '../../utils/effective.util.ts';
import { isAppError } from '../../utils/errors.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { affinity, CREDIBILITY, MIN_CONTAINMENT, MIN_DISTINCT, READ_ROWS } from './linksAcross.service.ts';

export const VALIDATION_METHOD = 'containment_beta_v1';
/** Distinct values one test looks up, at most: the bound value overlap reads (D98). */
export const VALIDATION_VALUES = 1_000;
/** Values looked up per read of the target system. */
export const LOOKUP_CHUNK = 200;
/** A fingerprint: the first 8 bytes of the keyed hash, as 16 hex characters. */
export const FINGERPRINT_HEX = 16;

export type TestOutcome = 'pass' | 'fail' | 'insufficient';
export interface TestResult { test: 'existence' | 'match_rate' | 'uniqueness' | 'coincidence' | 'coverage' | 'exceptions' | 'hierarchy' | 'meaning' | 'time'; outcome: TestOutcome; detail: string }

/**
 * One value read: its fingerprint, whether the target holds it (once, or more than once), and, for each of the holder's
 * grouping fields, which group its record is in (an index; the group's value never leaves the read). Never the value.
 */
export interface Observation {
  fingerprint: string; held: boolean; ambiguous: boolean; groups?: number[] | undefined;
  /** D-54: how many of the holder's records read hold the value; absent where the read did not count them. */
  rows?: number | undefined;
}

/** What one read of the sources found, before it is judged against what was tested before. */
export interface Observed {
  kind: 'observed';
  observations: Observation[];
  complete: boolean;
  integers: boolean;
  distinctive: boolean;
  named: boolean;
  /** ENG-802: named for the key by Silo's AI's reading of the name, not by the name's own words (whole numbers fitting several kinds). */
  namedByAi?: boolean | undefined;
  hmacKeyVersionId: string;
  scope: Record<string, string | number | boolean>;
  /** The holder's fields the failures are examined by (CH-73), in the order each observation's groups give. */
  groupFields?: readonly string[] | undefined;
  /** Each group field's values by index (ENG-641): held for this test only, so an excepted group's own key can be read. */
  groupValues?: readonly (readonly string[])[] | undefined;
  /** Stage 6: why the link cannot mean a reference (a value, not a key); set, nothing was read and the link fails. */
  meaningConflict?: string | undefined;
  /** Stage 6: whether its meaning is established, said in the evidence; never part of the verdict on the values. */
  meaning?: { established: boolean; detail: string } | undefined;
  /** Stage 6: a key held once per period, each record resolved at its own date: what that found, in counts. */
  time?: TimeResolution | undefined;
}

/**
 * Stage 6 (ENG-642; v1.2 item 2): records of the holder resolved at their own date against the target's periods: how many
 * were tested, how many fell in one period, how many in two at once (the periods overlap: not one record), and how many
 * the target holds no period for at that date (before any it holds, or between two): their state then is unknown.
 */
export interface TimeResolution { tested: number; resolved: number; overlapping: number; unknown: number; undated: number }
export interface Unread { kind: 'unread'; statement: string; test: TestResult['test'] }

export interface Judgement {
  outcome: TestOutcome;
  tests: TestResult[];
  statement: string;
  tested: number;
  matched: number;
  ambiguous: number;
  newTested: number;
  newMatched: number;
  /** The pattern's independent totals and confidence after this test. */
  totalTested: number;
  totalMatched: number;
  confidence: number;
  /** CH-74: the link holds except for one group of this field, whose values it does not find: the field and counts only. */
  exception?: { field: string; tested: number; matched: number } | undefined;
  /** That group, as an index into the read's groups of the field (ENG-641: its own key is looked for); never stored. */
  exceptionGroup?: number | undefined;
  /** D-54: the link holds over the records read, not their distinct values: how many records hold a key, of how many. */
  rows?: { matched: number; tested: number } | undefined;
}

/** A pattern's ends as the engine names them: the field holding the key, and the key it holds. */
export interface PatternEnds {
  cardinality: RouteEnds['cardinality'];
  holder: { connectionId: string; object: string; field: string };
  target: { connectionId: string; object: string; field: string };
}

/** The ends a test reads, each with the connector version it reads through. */
export interface TestEnds extends PatternEnds {
  holder: PatternEnds['holder'] & { connectorVersion: string };
  target: PatternEnds['target'] & { connectorVersion: string };
  /** The holder's low-cardinality fields its failures are examined by (CH-73). */
  groupFields?: readonly string[] | undefined;
  /** CH-78: the key written differently on the two sides: each value is looked up as the target writes it. */
  transform?: KeyTransform | undefined;
  /** ENG-641: a key of several fields: the pairs beyond holder.field and target.field; values are tuples. */
  extraKeyFields?: readonly { foreignKeyField: string; referencedField: string }[] | undefined;
  /** Stage 6: the target holds the key once per period; each holder record is resolved at its own date. */
  asOf?: AsOf | undefined;
  /**
   * ENG-802: whole numbers fitting several kinds of record, this one chosen by Silo's AI from the field's name: named for
   * it for the coincidence test, so its values are tested; its meaning still rests on that reading and waits for a person
   * unless its records check it.
   */
  namedByAi?: boolean | undefined;
}

/** The holder's key fields and the target's, in order (ENG-641: more than one for a key of several fields). */
const keyFieldsOf = (ends: TestEnds) => ({
  holder: [ends.holder.field, ...(ends.extraKeyFields ?? []).map((k) => k.foreignKeyField)],
  target: [ends.target.field, ...(ends.extraKeyFields ?? []).map((k) => k.referencedField)],
});
/** A record's key: one field's value, or a tuple of several (ENG-641). */
const keyOfRow = (row: Record<string, unknown>, fields: readonly string[]): string | null =>
  fields.length === 1 ? text(row[fields[0]!]) : tupleKey(fields.map((f) => row[f]));

const label = (e: PatternEnds['holder']) => `${e.object}.${e.field}`;
const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10_000) / 10_000;

/** Confidence from the independent values tested (a uniform prior, as D408 and D75 compute it). */
export function confidenceOf(matched: number, tested: number): number {
  return round(probabilityAbove(MIN_CONTAINMENT, matched, tested));
}

/** Whether these values hold as a link by the engine's rule: the whole population at 90%, or a credible sample. */
function holds(matched: number, tested: number, complete: boolean): boolean {
  if (tested === 0) return false;
  return complete ? matched / tested >= MIN_CONTAINMENT && (tested >= MIN_DISTINCT || matched === tested)
    : tested >= MIN_DISTINCT && probabilityAbove(MIN_CONTAINMENT, matched, tested) >= CREDIBILITY;
}
/** Whether these values clearly do not hold. */
function fails(matched: number, tested: number): boolean {
  if (tested === 0) return false;
  return tested >= MIN_DISTINCT ? probabilityAbove(MIN_CONTAINMENT, matched, tested) <= 1 - CREDIBILITY : matched / tested < MIN_CONTAINMENT;
}

/**
 * CH-73, CH-74 (pure): whether the values not found share a cause. For each grouping field, the group holding the most
 * values not found; a shared cause where that group clearly fails and every other value holds by the same rule. The
 * field and counts, never the group's value.
 */
export function sharedCause(set: readonly Observation[], fields: readonly string[], complete: boolean)
  : { field: string; group: number; tested: number; matched: number; failing: number; restTested: number; restMatched: number } | undefined {
  const failing = set.filter((o) => !o.held).length;
  if (failing === 0) return undefined;
  const matchedAll = set.length - failing;
  for (const [i, field] of fields.entries()) {
    const by = new Map<number, { tested: number; matched: number }>();
    for (const o of set) {
      const g = o.groups?.[i];
      if (g === undefined) continue;
      const c = by.get(g) ?? { tested: 0, matched: 0 };
      c.tested += 1;
      if (o.held) c.matched += 1;
      by.set(g, c);
    }
    const ranked = [...by.entries()].sort(([, a], [, b]) => (b.tested - b.matched) - (a.tested - a.matched))[0];
    if (ranked === undefined) continue;
    const [group, worst] = ranked;
    const restTested = set.length - worst.tested;
    const restMatched = matchedAll - worst.matched;
    if (restTested > 0 && holds(restMatched, restTested, complete) && fails(worst.matched, worst.tested)) {
      return { field, group, tested: worst.tested, matched: worst.matched, failing: worst.tested - worst.matched, restTested, restMatched };
    }
  }
  return undefined;
}

/**
 * The verdict on one read (pure): pass, fail or not enough evidence, each test's result and a statement in words. `prior`
 * is the fingerprints already tested for this pattern; only the rest count as new evidence.
 */
export function judge(observed: Observed, prior: ReadonlySet<string>, before: { tested: number; matched: number }, ends: PatternEnds,
  basis: 'new' | 'all' = 'all'): Judgement {
  const all = observed.observations;
  const fresh = all.filter((o) => !prior.has(o.fingerprint));
  const tested = all.length;
  const matched = all.filter((o) => o.held).length;
  const ambiguous = all.filter((o) => o.ambiguous).length;
  const newTested = fresh.length;
  const newMatched = fresh.filter((o) => o.held).length;
  const totalTested = before.tested + newTested;
  const totalMatched = before.matched + newMatched;
  const confidence = confidenceOf(totalMatched, totalTested);
  // A key of several fields is named by all of them (ENG-641): "batches.(site, bay)".
  const extra = (ends as Partial<TestEnds>).extraKeyFields ?? [];
  const holder = extra.length === 0 ? label(ends.holder) : `${ends.holder.object}.(${[ends.holder.field, ...extra.map((k) => k.foreignKeyField)].join(', ')})`;
  const target = extra.length === 0 ? label(ends.target) : `${ends.target.object}.(${[ends.target.field, ...extra.map((k) => k.referencedField)].join(', ')})`;
  // Stage 6: a link into a value, not a key, fails on its meaning; nothing was read.
  if (observed.meaningConflict !== undefined) {
    return {
      outcome: 'fail', tests: [{ test: 'meaning', outcome: 'fail', detail: observed.meaningConflict.slice(0, 280) }], statement: observed.meaningConflict,
      tested: 0, matched: 0, ambiguous: 0, newTested: 0, newMatched: 0, totalTested: before.tested, totalMatched: before.matched, confidence: confidenceOf(before.matched, before.tested),
    };
  }
  const tests: TestResult[] = [{ test: 'existence', outcome: 'pass', detail: `${holder} and ${target} were read` }];
  const done = (outcome: TestOutcome, statement: string, onRate = false): Judgement => {
    // Stage 6: what it means, beside what its values showed; established or not, the verdict on the values stands.
    if (observed.meaning !== undefined) tests.push({ test: 'meaning', outcome: observed.meaning.established ? 'pass' : 'insufficient', detail: observed.meaning.detail });
    // Failures examined before the link is let go (CH-73): a shared cause keeps it for the rest (CH-74).
    if (outcome === 'fail' && onRate && (observed.groupFields?.length ?? 0) > 0) {
      const set = observed.complete || basis === 'all' ? all : fresh;
      const cause = sharedCause(set, observed.groupFields!, observed.complete);
      if (cause !== undefined) {
        const failingAll = set.filter((o) => !o.held).length;
        tests.push({ test: 'exceptions', outcome: 'pass',
          detail: `${cause.failing} of the ${failingAll} values not found share one value of ${ends.holder.object}.${cause.field}; the rest hold (${cause.restMatched} of ${cause.restTested})` });
        return {
          outcome: 'pass', tests, tested, matched, ambiguous, newTested, newMatched, totalTested, totalMatched, confidence,
          statement: `${holder} holds ${target} keys except for one group of ${ends.holder.object}.${cause.field}: ${cause.restMatched} of ${cause.restTested} values elsewhere are keys, ${cause.matched} of ${cause.tested} in that group`,
          exception: { field: cause.field, tested: cause.tested, matched: cause.matched }, exceptionGroup: cause.group,
        };
      }
    }
    return { outcome, tests, statement, tested, matched, ambiguous, newTested, newMatched, totalTested, totalMatched, confidence };
  };

  /**
   * D-54 (Tommy, 25 December 2026; stage 13): short over distinct values, the same values judged over the records holding
   * them: credibly 90% of the records hold a key (the whole population at 90%), with at least ten distinct values keys.
   * Only where every value read was counted. The records naming no record are never part of the link: once it holds, the
   * dangling-reference detector raises them as findings (stage 8).
   */
  const overRows = (set: readonly Observation[], complete: boolean): Judgement | undefined => {
    if (set.length === 0 || set.some((o) => o.rows === undefined)) return undefined;
    // A group of records keyed elsewhere (CH-74) explains the strays better: it is learned, not counted past.
    if ((observed.groupFields?.length ?? 0) > 0 && sharedCause(set, observed.groupFields!, complete) !== undefined) return undefined;
    const keys = set.filter((o) => o.held).length;
    if (keys < MIN_DISTINCT) return undefined;
    const rowsTested = set.reduce((n, o) => n + o.rows!, 0);
    const rowsMatched = set.reduce((n, o) => n + (o.held ? o.rows! : 0), 0);
    const ok = complete ? rowsMatched / rowsTested >= MIN_CONTAINMENT : probabilityAbove(MIN_CONTAINMENT, rowsMatched, rowsTested) >= CREDIBILITY;
    if (!ok) return undefined;
    const naming = set.length - keys;
    tests.push({ test: 'match_rate', outcome: 'pass', detail: `${keys} of ${set.length} values found; over records, ${rowsMatched} of ${rowsTested}` });
    const j = done('pass', `${rowsMatched} of the ${rowsTested} ${ends.holder.object} records ${complete ? '' : 'read '}hold ${target} keys in ${holder}`
      + `; ${naming} ${naming === 1 ? 'value names' : 'values name'} no record of ${target}, raised as findings rather than part of the link`);
    return { ...j, rows: { matched: rowsMatched, tested: rowsTested } };
  };

  if (tested === 0) {
    tests.push({ test: 'match_rate', outcome: 'insufficient', detail: `${holder} holds no values to test` });
    return done('insufficient', `${holder} holds no values, so the link could not be tested`);
  }
  // Coincidence: whole numbers fall in any run of record numbers.
  if (observed.integers && !observed.named) {
    tests.push({ test: 'coincidence', outcome: 'insufficient', detail: `${holder} holds whole numbers and its name does not say they are ${target}` });
    return done('insufficient', `${holder} holds whole numbers and its name does not say they refer to ${target}, so a match could be chance`);
  }
  tests.push({
    test: 'coincidence', outcome: 'pass',
    detail: !observed.integers ? 'values that are not whole numbers' : observed.namedByAi === true ? 'whole numbers, in a field Silo\'s AI read as naming them' : 'whole numbers, in a field named for them',
  });
  // Uniqueness: a key that names several records is not a key there.
  const time = observed.time;
  if (ambiguous > 0 && ends.cardinality !== 'many_to_many') {
    // Stage 6: a key held once per period names two records where its periods overlap.
    if (time !== undefined) {
      tests.push({ test: 'uniqueness', outcome: 'fail', detail: `${ambiguous} of the values have two records of ${target} in effect at once` });
      return done('fail', `${ambiguous} of ${tested} values in ${holder} have two records of ${target} in effect at once, so ${target} does not identify one record at a date`);
    }
    tests.push({ test: 'uniqueness', outcome: 'fail', detail: `${ambiguous} of the values matched more than one record of ${target}` });
    return done('fail', `${ambiguous} of ${tested} values in ${holder} match more than one record of ${target}, so ${target} does not identify one record`);
  }
  tests.push({ test: 'uniqueness', outcome: 'pass', detail: time === undefined ? `each value found names one record of ${target}` : `each value found names one record of ${target} at each date` });
  // Stage 6 (item 2): each record resolved at its own date. One the target holds no period for then is unknown history:
  // said, never a failure, and never the latest record in its place.
  if (time !== undefined) {
    const unknown = time.unknown + time.undated;
    tests.push({ test: 'time', outcome: 'pass', detail: `${time.resolved} of ${time.tested} records fall in one period at their own date`
      + (unknown === 0 ? '' : `; ${unknown} fall in none${time.undated === 0 ? '' : ` (${time.undated} undated)`}, so their state then is unknown`) });
  }

  if (observed.complete) {
    tests.push({ test: 'coverage', outcome: 'pass', detail: `every value of ${holder} was read (${tested})` });
    const share = matched / tested;
    if (tested < MIN_DISTINCT) {
      // A handful: every one a key, and named for it or distinctive codes, or chance cannot be ruled out.
      if (matched < tested) {
        tests.push({ test: 'match_rate', outcome: 'fail', detail: `${matched} of ${tested} values found` });
        return done('fail', `only ${matched} of the ${tested} values in ${holder} are ${target} keys`, true);
      }
      if (!observed.named && !observed.distinctive) {
        tests.push({ test: 'match_rate', outcome: 'insufficient', detail: `${tested} values, all found, but too few and too short to rule out chance` });
        return done('insufficient', `all ${tested} values in ${holder} are ${target} keys, but so few short codes could match by chance`);
      }
      tests.push({ test: 'match_rate', outcome: 'pass', detail: `all ${tested} values found` });
      return done('pass', `all ${tested} values in ${holder} are ${target} keys: every value was read`);
    }
    if (share >= MIN_CONTAINMENT) {
      tests.push({ test: 'match_rate', outcome: 'pass', detail: `${matched} of ${tested} values found` });
      return done('pass', `${matched} of the ${tested} values in ${holder} are ${target} keys: every value was read`);
    }
    const rows = overRows(all, true);
    if (rows !== undefined) return rows;
    tests.push({ test: 'match_rate', outcome: 'fail', detail: `${matched} of ${tested} values found` });
    return done('fail', `only ${matched} of the ${tested} values in ${holder} are ${target} keys`, true);
  }

  tests.push({ test: 'coverage', outcome: 'insufficient', detail: `a sample of ${tested} values; ${holder} holds more` });
  // A sample (CH-51): the verdict stands on what this read found ('all'), or, where a caller asks, on the values never
  // tested before ('new'). Confidence counts only the new values either way (CH-34).
  const [n, m, of] = basis === 'new' ? [newTested, newMatched, ' not tested before'] : [tested, matched, ''];
  if (n < MIN_DISTINCT) {
    tests.push({ test: 'match_rate', outcome: 'insufficient', detail: `only ${n} values${of}` });
    return done('insufficient', `only ${n} of the values read from ${holder}${of ? ' had not been tested before' : ' could be tested'}, too few to add evidence`);
  }
  const ownProbability = probabilityAbove(MIN_CONTAINMENT, m, n);
  if (ownProbability >= CREDIBILITY) {
    tests.push({ test: 'match_rate', outcome: 'pass', detail: `${m} of ${n} values${of} found` });
    return done('pass', `${m} of ${n} values in ${holder}${of} are ${target} keys`);
  }
  const rows = overRows(basis === 'new' ? fresh : all, false);
  if (rows !== undefined) return rows;
  if (ownProbability <= 1 - CREDIBILITY) {
    tests.push({ test: 'match_rate', outcome: 'fail', detail: `${m} of ${n} values${of} found` });
    return done('fail', `only ${m} of ${n} values in ${holder}${of} are ${target} keys`, true);
  }
  tests.push({ test: 'match_rate', outcome: 'insufficient', detail: `${m} of ${n} values found: neither clearly a link nor clearly not` });
  return done('insufficient', `${m} of ${n} values in ${holder}${of} are ${target} keys: not enough to say either way`);
}

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).trim() || null);

/** Fingerprints of values under the organisation's keyed hash: the values go to the credential service and nowhere else. */
export async function fingerprintsOf(deps: OntologyDeps, ctx: Context, values: readonly string[]): Promise<{ keyVersionId: string; fingerprints: string[] }> {
  const out = await deps.services.call(hashForEntityGraph, { body: { purpose: 'relationship_evidence', values: [...values] } }, { request: ctx.request, correlationId: ctx.correlationId });
  return { keyVersionId: out.keyVersionId, fingerprints: out.hashes.map((h) => h.slice(0, FINGERPRINT_HEX)) };
}

/** Distinct holder values (with their groups) one grouped read returns, at most. */
export const DISTINCT_GROUPS = 20_000;
/** A grouped read is given this long; past it, the test reads the ends of the sorted values instead. */
export const GROUPED_READ_MS = 30_000;

/** The holder's distinct values as one test read them, each with its first record's groups (indexes, never values). */
export interface HolderValues {
  values: string[];
  groupsOf: Map<string, number[]>;
  /** Each group field's values by index: this test's only. */
  groupValues: string[][];
  groupFields: string[];
  /** Every distinct value of the object was read. */
  whole: boolean;
  /** D-54: how many of the records read hold each value. */
  rowsOf: Map<string, number>;
  /** population: the distinct values across the whole object (grouped at the source where it can); ends: both ends of the values in sort order. */
  method: 'population' | 'ends';
  rowsRead: number;
}

/**
 * Up to `max` values spread evenly across them in sort order (pure): a sample of a large population that does not stand
 * on one end of it, where values in another format would sort together and be missed (ENG-640 found exactly that).
 */
export function spread(values: readonly string[], max: number): string[] {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sorted.length <= max) return sorted;
  return Array.from({ length: max }, (_, i) => sorted[Math.floor((i * sorted.length) / max)]!);
}

/** Each distinct value's groups, by the first record that holds it (pure). */
function valuesOf(rows: readonly Record<string, unknown>[], fields: readonly string[], groupFields: readonly string[], countField?: string)
  : { groupsOf: Map<string, number[]>; groupValues: string[][]; rowsOf: Map<string, number> } {
  const groupIndex = groupFields.map(() => new Map<string, number>());
  const groupsOf = new Map<string, number[]>();
  // D-54: how many records hold each value: a grouped read's count, else one a row read.
  const rowsOf = new Map<string, number>();
  for (const r of rows) {
    const v = keyOfRow(r, fields);
    if (v === null) continue;
    const n = countField === undefined ? 1 : Number(r[countField]);
    rowsOf.set(v, (rowsOf.get(v) ?? 0) + (Number.isFinite(n) && n > 0 ? n : 1));
    if (groupsOf.has(v)) continue;
    groupsOf.set(v, groupFields.map((f, i) => {
      const key = text(r[f]) ?? '';
      const at = groupIndex[i]!;
      if (!at.has(key)) at.set(key, at.size);
      return at.get(key)!;
    }));
  }
  return { groupsOf, groupValues: groupIndex.map((at) => [...at.keys()]), rowsOf };
}

/**
 * The holder's values for one test. First its distinct values across the whole object, grouped (pushed down where the
 * source can group, read and grouped by the engine where it cannot, within the engine's row bound). Where that cannot be
 * had (too many records to read, a source that refuses, too slow), both ends of the values in sort order: discovery read
 * the source's own order, so neither end is the sample it judged on. Never one end alone: values in another format sort
 * together, and a read from the other end never meets them.
 */
async function holderValues(deps: OntologyDeps, ctx: Context, ends: TestEnds): Promise<HolderValues> {
  const options = (timeoutMs: number) => ({ request: ctx.request, correlationId: ctx.correlationId, timeoutMs });
  const holder = ends.holder;
  const keyFields = keyFieldsOf(ends).holder;
  const countAs = (by: readonly string[]) => (by.includes('silo_records') ? 'silo_records_n' : 'silo_records');
  const grouped = async (fields: string[]): Promise<{ rows: Record<string, unknown>[]; sourceRows: number }> => {
    const by = [...keyFields, ...fields];
    const as = countAs(by);
    const out = await deps.services.call(readObject, {
      body: { connectionId: holder.connectionId, reason: 'query', step: { object: holder.object, aggregate: { groupBy: by, measures: [{ fn: 'count', as }] }, limit: DISTINCT_GROUPS + 1 } },
    }, options(GROUPED_READ_MS));
    return { rows: out.rows as Record<string, unknown>[], sourceRows: out.stats.sourceRows };
  };
  const wanted = [...(ends.groupFields ?? [])];
  for (const fields of wanted.length === 0 ? [[]] : [wanted, []]) {
    const started = Date.now();
    try {
      const { rows, sourceRows } = await grouped(fields);
      // More groups than the bound: with the grouping fields, the values alone may fit; without, they are read by their
      // ends, never as the first groups the source happened to return (its own order, discovery's).
      if (rows.length > DISTINCT_GROUPS) continue;
      const { groupsOf, groupValues, rowsOf } = valuesOf(rows, keyFields, fields, countAs([...keyFields, ...fields]));
      return { values: [...groupsOf.keys()], groupsOf, groupValues, rowsOf, groupFields: fields, whole: true, method: 'population', rowsRead: sourceRows };
    } catch {
      // A source that will not group by these fields may by fewer; one too slow to group is read by its ends at once.
      if (Date.now() - started >= GROUPED_READ_MS * 0.9) break;
    }
  }
  let groupFields = wanted;
  const sorted = (direction: 'asc' | 'desc', fields: string[]) => deps.services.call(readObject, {
    body: { connectionId: holder.connectionId, reason: 'query', step: { object: holder.object, fields: [...keyFields, ...fields], sort: [{ field: holder.field, direction }], limit: READ_ROWS } },
  }, options(60_000));
  let desc: Record<string, unknown>[];
  try {
    desc = (await sorted('desc', groupFields)).rows as Record<string, unknown>[];
  } catch (error) {
    // A source that will not give the grouping fields is read without them.
    if (groupFields.length === 0) throw error;
    groupFields = [];
    desc = (await sorted('desc', groupFields)).rows as Record<string, unknown>[];
  }
  const whole = desc.length < READ_ROWS;
  const asc = whole ? [] : (await sorted('asc', groupFields)).rows as Record<string, unknown>[];
  const { groupsOf, groupValues, rowsOf } = valuesOf([...desc, ...asc], keyFields, groupFields);
  return { values: [...groupsOf.keys()], groupsOf, groupValues, rowsOf, groupFields, whole, method: 'ends', rowsRead: desc.length + asc.length };
}

/** Reads the sources for one test: what it found, or why it could not read them. Values live only in this call. */
export async function observe(deps: OntologyDeps, ctx: Context, ends: TestEnds): Promise<Observed | Unread> {
  if (ends.asOf !== undefined) return observeDated(deps, ctx, ends, ends.asOf);
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const why = (error: unknown, what: string) => (isAppError(error) ? `${what} could not be read: ${error.message}` : `${what} could not be read`);
  let read: HolderValues;
  try {
    read = await holderValues(deps, ctx, ends);
  } catch (error) {
    return { kind: 'unread', test: 'existence', statement: why(error, ends.holder.object) };
  }
  const { groupsOf, groupFields } = read;
  const values = spread(read.values, VALIDATION_VALUES);
  const complete = read.whole && read.values.length <= VALIDATION_VALUES;
  // CH-78: each value as the target writes it; one that does not fit the holder's format is no key.
  const looked = values.map((v) => (ends.transform === undefined ? v : toTarget(ends.transform, v)));
  const lookups = [...new Set(looked.filter((v): v is string => v !== null))];
  const counts = new Map<string, number>();
  const targetFields = keyFieldsOf(ends).target;
  const composite = targetFields.length > 1;
  for (let i = 0; i < lookups.length; i += LOOKUP_CHUNK) {
    const chunk = lookups.slice(i, i + LOOKUP_CHUNK);
    // A key of several fields is looked up by its first field and matched whole (ENG-641).
    const firsts = composite ? [...new Set(chunk.map((t) => (JSON.parse(t) as string[])[0]!))] : chunk;
    try {
      const out = await deps.services.call(readObject, {
        body: {
          connectionId: ends.target.connectionId, reason: 'query',
          step: { object: ends.target.object, fields: targetFields, filters: [{ field: ends.target.field, op: 'in', value: firsts }], limit: composite ? READ_ROWS : chunk.length * 2 },
        },
      }, options);
      const wanted = new Set(chunk);
      for (const r of out.rows as Record<string, unknown>[]) {
        const v = keyOfRow(r, targetFields);
        if (v !== null && wanted.has(v)) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    } catch (error) {
      return { kind: 'unread', test: 'match_rate', statement: why(error, ends.target.object) };
    }
  }
  const hashed = values.length === 0 ? { keyVersionId: '', fingerprints: [] } : await fingerprintsOf(deps, ctx, values);
  const countOf = (i: number) => (looked[i] === null ? 0 : counts.get(looked[i]!) ?? 0);
  const observations = values.map((v, i) => ({
    fingerprint: hashed.fingerprints[i]!, held: countOf(i) > 0, ambiguous: countOf(i) > 1,
    ...(groupFields.length === 0 ? {} : { groups: groupsOf.get(v) }),
    ...(read.rowsOf.has(v) ? { rows: read.rowsOf.get(v)! } : {}),
  }));
  return {
    kind: 'observed', observations, complete, groupFields, groupValues: read.groupValues,
    integers: values.length > 0 && values.every((v) => /^-?\d+$/.test(v)),
    distinctive: values.length >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v)),
    named: ends.namedByAi === true || keyFieldsOf(ends).holder.some((hf, i) => affinity(hf, ends.target.object, targetFields[i]!)),
    ...(ends.namedByAi === true ? { namedByAi: true } : {}),
    hmacKeyVersionId: hashed.keyVersionId,
    scope: {
      holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion,
      method: read.method, whole: read.whole, rows_read: read.rowsRead, distinct_read: read.values.length, values: values.length, read_at: new Date().toISOString(),
      ...(ends.transform === undefined ? {} : { compare: 'transform' }),
    },
  };
}

/**
 * Stage 6 (ENG-642; v1.2 item 2): a key the target holds once per period, each holder record resolved at its own date.
 * The holder's distinct (key, date) pairs are read (grouped at the source where it can, else both ends of its records);
 * at most 1,000 keys spread across them are looked up, every period of each; each pair is resolved to the one period
 * holding its date. A key found is held; a key with two periods holding one date is not one record then (uniqueness); a
 * date no period holds is unknown history, counted and said. Values and dates live only in this call.
 */
async function observeDated(deps: OntologyDeps, ctx: Context, ends: TestEnds, asOf: AsOf): Promise<Observed | Unread> {
  const options = (timeoutMs: number) => ({ request: ctx.request, correlationId: ctx.correlationId, timeoutMs });
  const why = (error: unknown, what: string) => (isAppError(error) ? `${what} could not be read: ${error.message}` : `${what} could not be read`);
  // With the holder's grouping fields (CH-73), so failures sharing a cause are examined here as for a key held once.
  let groupFields = [...(ends.groupFields ?? [])].filter((f) => f !== asOf.holderTime);
  const fieldsOf = (groups: readonly string[]) => [ends.holder.field, asOf.holderTime, ...groups];
  let pairs: Record<string, unknown>[] | undefined;
  let whole = true;
  let method: 'population' | 'ends' = 'population';
  for (const groups of groupFields.length === 0 ? [[]] : [groupFields, []]) {
    const started = Date.now();
    try {
      const by = fieldsOf(groups);
      const as = by.includes('silo_records') ? 'silo_records_n' : 'silo_records';
      const rows = (await deps.services.call(readObject, {
        body: { connectionId: ends.holder.connectionId, reason: 'query', step: { object: ends.holder.object, aggregate: { groupBy: by, measures: [{ fn: 'count', as }] }, limit: DISTINCT_GROUPS + 1 } },
      }, options(GROUPED_READ_MS))).rows as Record<string, unknown>[];
      if (rows.length > DISTINCT_GROUPS) continue;
      pairs = rows;
      groupFields = [...groups];
      break;
    } catch {
      if (Date.now() - started >= GROUPED_READ_MS * 0.9) break;
    }
  }
  if (pairs === undefined) {
    // Both ends of the records in sort order, as for a key held once (never one end alone).
    method = 'ends';
    const sorted = async (direction: 'asc' | 'desc', groups: readonly string[]) => (await deps.services.call(readObject, {
      body: { connectionId: ends.holder.connectionId, reason: 'query', step: { object: ends.holder.object, fields: fieldsOf(groups), sort: [{ field: ends.holder.field, direction }], limit: READ_ROWS } },
    }, options(60_000))).rows as Record<string, unknown>[];
    try {
      let desc: Record<string, unknown>[];
      try {
        desc = await sorted('desc', groupFields);
      } catch (error) {
        if (groupFields.length === 0) throw error;
        groupFields = [];
        desc = await sorted('desc', groupFields);
      }
      whole = desc.length < READ_ROWS;
      pairs = whole ? desc : [...desc, ...await sorted('asc', groupFields)];
    } catch (error) {
      return { kind: 'unread', test: 'existence', statement: why(error, ends.holder.object) };
    }
  }
  const { groupsOf, groupValues } = valuesOf(pairs, [ends.holder.field], groupFields);
  // Each key's distinct dates (a pair read once per group it falls in counts once).
  const datesOf = new Map<string, Map<string, unknown>>();
  for (const r of pairs) {
    const k = text(r[ends.holder.field]);
    if (k === null) continue;
    const dates = datesOf.get(k) ?? new Map<string, unknown>();
    dates.set(String(r[asOf.holderTime] ?? ''), r[asOf.holderTime]);
    datesOf.set(k, dates);
  }
  const values = spread([...datesOf.keys()], VALIDATION_VALUES);
  const complete = whole && datesOf.size <= VALIDATION_VALUES;
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < values.length; i += LOOKUP_CHUNK) {
    const chunk = values.slice(i, i + LOOKUP_CHUNK);
    try {
      const out = await deps.services.call(readObject, {
        body: {
          connectionId: ends.target.connectionId, reason: 'query',
          step: { object: ends.target.object, fields: [ends.target.field, asOf.from, ...(asOf.to === undefined ? [] : [asOf.to])], filters: [{ field: ends.target.field, op: 'in', value: chunk }], limit: READ_ROWS },
        },
      }, options(60_000));
      rows.push(...out.rows as Record<string, unknown>[]);
    } catch (error) {
      return { kind: 'unread', test: 'match_rate', statement: why(error, ends.target.object) };
    }
  }
  const periods = periodsOf(rows, (r) => text(r[ends.target.field]), asOf.from, asOf.to);
  const time: TimeResolution = { tested: 0, resolved: 0, overlapping: 0, unknown: 0, undated: 0 };
  const overlaps = new Set<string>();
  for (const v of values) {
    const held = periods.get(v);
    if (held === undefined) continue;
    for (const d of (datesOf.get(v) ?? new Map()).values()) {
      time.tested += 1;
      const at = instantOf(d);
      if (at === null) { time.undated += 1; continue; }
      const found = inEffect(held, at).length;
      if (found === 1) time.resolved += 1;
      else if (found === 0) time.unknown += 1;
      else { time.overlapping += 1; overlaps.add(v); }
    }
  }
  const hashed = values.length === 0 ? { keyVersionId: '', fingerprints: [] } : await fingerprintsOf(deps, ctx, values);
  return {
    kind: 'observed', complete, time, groupFields, groupValues,
    observations: values.map((v, i) => ({
      fingerprint: hashed.fingerprints[i]!, held: periods.has(v), ambiguous: overlaps.has(v), ...(groupFields.length === 0 ? {} : { groups: groupsOf.get(v) }),
    })),
    integers: values.length > 0 && values.every((v) => /^-?\d+$/.test(v)),
    distinctive: values.length >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v)),
    named: affinity(ends.holder.field, ends.target.object, ends.target.field),
    hmacKeyVersionId: hashed.keyVersionId,
    scope: {
      holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion,
      method, whole, rows_read: pairs.length, distinct_read: datesOf.size, values: values.length, read_at: new Date().toISOString(), compare: 'as_of',
    },
  };
}

/** A group of the holder's records keyed in another field (ENG-641): the group, the field and how it converts. */
export interface GroupKey { whenField: string; value: string; field: string; transform?: KeyTransform | undefined; tested: number; matched: number }

/**
 * Where a link holds except for one group of the holder's records (CH-74), the field those records hold the target's
 * keys in instead (ENG-641: one supplier writing the part number elsewhere), judged by the engine's rule: the group read
 * whole at 90%, or a credible sample. Exact first; then the keys written differently (CH-78), by the same rules as
 * discovery (bare numbers only in a field named for the key). Undefined where no field does. Values live only in this call.
 */
export async function groupOwnKey(deps: OntologyDeps, ctx: Context, ends: TestEnds, group: { field: string; value: string }, candidates: readonly string[])
  : Promise<GroupKey | undefined> {
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const fields = candidates.filter((f) => f !== ends.holder.field && f !== group.field);
  if (fields.length === 0) return undefined;
  let rows: Record<string, unknown>[];
  try {
    rows = (await deps.services.call(readObject, {
      body: { connectionId: ends.holder.connectionId, reason: 'query', step: { object: ends.holder.object, fields, filters: [{ field: group.field, op: 'eq', value: group.value }], limit: READ_ROWS } },
    }, options)).rows as Record<string, unknown>[];
  } catch {
    return undefined;
  }
  const whole = rows.length < READ_ROWS;
  const lookup = async (values: readonly string[]): Promise<Set<string> | undefined> => {
    const found = new Set<string>();
    for (let i = 0; i < values.length; i += LOOKUP_CHUNK) {
      const chunk = values.slice(i, i + LOOKUP_CHUNK);
      try {
        const out = await deps.services.call(readObject, {
          body: { connectionId: ends.target.connectionId, reason: 'query', step: { object: ends.target.object, fields: [ends.target.field], filters: [{ field: ends.target.field, op: 'in', value: chunk }], limit: chunk.length * 2 } },
        }, options);
        for (const r of out.rows as Record<string, unknown>[]) {
          const v = text(r[ends.target.field]);
          if (v !== null) found.add(v);
        }
      } catch {
        return undefined;
      }
    }
    return found;
  };
  let keys: string[] | undefined;
  let best: GroupKey | undefined;
  for (const field of fields) {
    const distinct = [...new Set(rows.map((r) => text(r[field])).filter((v): v is string => v !== null))];
    if (distinct.length === 0) continue;
    const values = spread(distinct, VALIDATION_VALUES);
    const complete = whole && distinct.length <= VALIDATION_VALUES;
    const named = affinity(field, ends.target.object, ends.target.field);
    const integers = values.every((v) => /^-?\d+$/.test(v));
    const consider = (transform: KeyTransform | undefined, matched: number) => {
      if (!holds(matched, values.length, complete)) return;
      // A few short codes all found could be chance: named for the key, or distinctive (D408's rule).
      if (values.length < MIN_DISTINCT && !named && !values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v))) return;
      if (best === undefined || matched > best.matched) {
        best = { whenField: group.field, value: group.value, field, ...(transform === undefined ? {} : { transform }), tested: values.length, matched };
      }
    };
    if (!integers || named) {
      const found = await lookup(values);
      if (found === undefined) return undefined;
      consider(undefined, values.filter((v) => found.has(v)).length);
    }
    if (best?.field === field) continue;
    // The target's keys as it writes them, read once, to learn how this field's values convert.
    if (values.length < MIN_DISTINCT) continue;
    keys ??= await (async () => {
      try {
        const out = await deps.services.call(readObject, {
          body: { connectionId: ends.target.connectionId, reason: 'query', step: { object: ends.target.object, fields: [ends.target.field], limit: READ_ROWS } },
        }, options);
        return [...new Set((out.rows as Record<string, unknown>[]).map((r) => text(r[ends.target.field])).filter((v): v is string => v !== null))];
      } catch {
        return [];
      }
    })();
    for (const transform of candidateTransforms(values, keys, MIN_CONTAINMENT)) {
      if (transform.kind === 'numbered' && (bareNumber(transform.holder) || bareNumber(transform.target)) && !named) continue;
      const looked = [...new Set(values.map((v) => toTarget(transform, v)).filter((v): v is string => v !== null))];
      const found = await lookup(looked);
      if (found === undefined) return undefined;
      consider(transform, values.filter((v) => { const t = toTarget(transform, v); return t !== null && found.has(t); }).length);
    }
  }
  return best;
}
