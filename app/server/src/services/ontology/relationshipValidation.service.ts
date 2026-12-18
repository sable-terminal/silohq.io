// The validation engine (C.H.A.O.S, D441; docs/siloChaos.doc.md): a deterministic test of one relationship pattern
// against its source records, run before any value crosses a link that is neither confirmed nor validated. No model is
// in it; the AI follows the map and this engine decides (CH-53).
//
// 1. Existence: the holder's field is read now, from the system as it is.
// 2. Match rate: a bounded sample of its values, read in the field's descending order (discovery read the source's own
//    order), is looked up in the target system by an `in` filter: exact containment for each value tested, never
//    containment in a sample of keys.
// 3. Uniqueness and cardinality: a value matching more than one target record means the key is not unique there.
// 4. Coincidence: whole numbers count only where the field's name says what they refer to; a few short codes must be
//    distinctive (D408's rules).
// 5. Coverage: whether the whole population was read. A sample adds evidence; it never proves a universal rule (CH-51).
//
// Independence (CH-34): each value is fingerprinted with the organisation's keyed hash (purpose relationship_evidence),
// and only values never tested before count. The verdict stands on this test's own new values, or on the whole
// population; confidence on every independent value ever tested. A source that cannot be read is not evidence against a
// link (CH-98): it says so and changes nothing.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { hashForEntityGraph } from '../../contracts/credential/entityHash.contract.ts';
import type { RouteEnds } from '../../contracts/ontology/relationshipMap.contract.ts';
import { probabilityAbove } from '../../utils/bayes.util.ts';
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
export interface TestResult { test: 'existence' | 'match_rate' | 'uniqueness' | 'coincidence' | 'coverage' | 'exceptions'; outcome: TestOutcome; detail: string }

/**
 * One value read: its fingerprint, whether the target holds it (once, or more than once), and, for each of the holder's
 * grouping fields, which group its record is in (an index; the group's value never leaves the read). Never the value.
 */
export interface Observation { fingerprint: string; held: boolean; ambiguous: boolean; groups?: number[] | undefined }

/** What one read of the sources found, before it is judged against what was tested before. */
export interface Observed {
  kind: 'observed';
  observations: Observation[];
  complete: boolean;
  integers: boolean;
  distinctive: boolean;
  named: boolean;
  hmacKeyVersionId: string;
  scope: Record<string, string | number | boolean>;
  /** The holder's fields the failures are examined by (CH-73), in the order each observation's groups give. */
  groupFields?: readonly string[] | undefined;
}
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
}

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
  : { field: string; tested: number; matched: number; failing: number; restTested: number; restMatched: number } | undefined {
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
    const worst = [...by.values()].sort((a, b) => (b.tested - b.matched) - (a.tested - a.matched))[0];
    if (worst === undefined) continue;
    const restTested = set.length - worst.tested;
    const restMatched = matchedAll - worst.matched;
    if (restTested > 0 && holds(restMatched, restTested, complete) && fails(worst.matched, worst.tested)) {
      return { field, tested: worst.tested, matched: worst.matched, failing: worst.tested - worst.matched, restTested, restMatched };
    }
  }
  return undefined;
}

/**
 * The verdict on one read (pure): pass, fail or not enough evidence, each test's result and a statement in words. `prior`
 * is the fingerprints already tested for this pattern; only the rest count as new evidence.
 */
export function judge(observed: Observed, prior: ReadonlySet<string>, before: { tested: number; matched: number }, ends: PatternEnds,
  basis: 'new' | 'all' = 'new'): Judgement {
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
  const holder = label(ends.holder);
  const target = label(ends.target);
  const tests: TestResult[] = [{ test: 'existence', outcome: 'pass', detail: `${holder} and ${target} were read` }];
  const done = (outcome: TestOutcome, statement: string, onRate = false): Judgement => {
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
          exception: { field: cause.field, tested: cause.tested, matched: cause.matched },
        };
      }
    }
    return { outcome, tests, statement, tested, matched, ambiguous, newTested, newMatched, totalTested, totalMatched, confidence };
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
  tests.push({ test: 'coincidence', outcome: 'pass', detail: observed.integers ? 'whole numbers, in a field named for them' : 'values that are not whole numbers' });
  // Uniqueness: a key that names several records is not a key there.
  if (ambiguous > 0 && ends.cardinality !== 'many_to_many') {
    tests.push({ test: 'uniqueness', outcome: 'fail', detail: `${ambiguous} of the values matched more than one record of ${target}` });
    return done('fail', `${ambiguous} of ${tested} values in ${holder} match more than one record of ${target}, so ${target} does not identify one record`);
  }
  tests.push({ test: 'uniqueness', outcome: 'pass', detail: `each value found names one record of ${target}` });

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
    tests.push({ test: 'match_rate', outcome: 'fail', detail: `${matched} of ${tested} values found` });
    return done('fail', `only ${matched} of the ${tested} values in ${holder} are ${target} keys`, true);
  }

  tests.push({ test: 'coverage', outcome: 'insufficient', detail: `a sample of ${tested} values; ${holder} holds more` });
  // A sample. A first validation stands on the values never tested before, so repeating what discovery read proves
  // nothing (CH-34, CH-51); a re-check of a link validated before asks whether it holds now, on all it read. Confidence
  // counts only the new values either way.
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

/** Reads the sources for one test: what it found, or why it could not read them. Values live only in this call. */
export async function observe(deps: OntologyDeps, ctx: Context, ends: TestEnds, order: 'asc' | 'desc' = 'desc'): Promise<Observed | Unread> {
  const options = { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 };
  const why = (error: unknown, what: string) => (isAppError(error) ? `${what} could not be read: ${error.message}` : `${what} could not be read`);
  let rows: Record<string, unknown>[];
  // The holder's grouping fields come too, so failures can be examined (CH-73); a source that will not give them is read without.
  let groupFields = [...(ends.groupFields ?? [])];
  const readHolder = (fields: string[]) => deps.services.call(readObject, {
    body: { connectionId: ends.holder.connectionId, reason: 'query', step: { object: ends.holder.object, fields, sort: [{ field: ends.holder.field, direction: order }], limit: READ_ROWS } },
  }, options);
  try {
    try {
      rows = (await readHolder([ends.holder.field, ...groupFields])).rows as Record<string, unknown>[];
    } catch (error) {
      if (groupFields.length === 0) throw error;
      groupFields = [];
      rows = (await readHolder([ends.holder.field])).rows as Record<string, unknown>[];
    }
  } catch (error) {
    return { kind: 'unread', test: 'existence', statement: why(error, ends.holder.object) };
  }
  // Each distinct value's groups, by its first record: indexes only, the groups' values kept in this read alone.
  const groupIndex = groupFields.map(() => new Map<string, number>());
  const groupsOf = new Map<string, number[]>();
  for (const r of rows) {
    const v = text(r[ends.holder.field]);
    if (v === null || groupsOf.has(v)) continue;
    groupsOf.set(v, groupFields.map((f, i) => {
      const key = text(r[f]) ?? '';
      const at = groupIndex[i]!;
      if (!at.has(key)) at.set(key, at.size);
      return at.get(key)!;
    }));
  }
  const distinct = [...new Set(rows.map((r) => text(r[ends.holder.field])).filter((v): v is string => v !== null))];
  const values = distinct.slice(0, VALIDATION_VALUES);
  const complete = rows.length < READ_ROWS && distinct.length <= VALIDATION_VALUES;
  const counts = new Map<string, number>();
  for (let i = 0; i < values.length; i += LOOKUP_CHUNK) {
    const chunk = values.slice(i, i + LOOKUP_CHUNK);
    try {
      const out = await deps.services.call(readObject, {
        body: { connectionId: ends.target.connectionId, reason: 'query', step: { object: ends.target.object, fields: [ends.target.field], filters: [{ field: ends.target.field, op: 'in', value: chunk }], limit: chunk.length * 2 } },
      }, options);
      const wanted = new Set(chunk);
      for (const r of out.rows as Record<string, unknown>[]) {
        const v = text(r[ends.target.field]);
        if (v !== null && wanted.has(v)) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    } catch (error) {
      return { kind: 'unread', test: 'match_rate', statement: why(error, ends.target.object) };
    }
  }
  const hashed = values.length === 0 ? { keyVersionId: '', fingerprints: [] } : await fingerprintsOf(deps, ctx, values);
  const observations = values.map((v, i) => ({
    fingerprint: hashed.fingerprints[i]!, held: (counts.get(v) ?? 0) > 0, ambiguous: (counts.get(v) ?? 0) > 1,
    ...(groupFields.length === 0 ? {} : { groups: groupsOf.get(v) }),
  }));
  return {
    kind: 'observed', observations, complete, groupFields,
    integers: values.length > 0 && values.every((v) => /^-?\d+$/.test(v)),
    distinctive: values.length >= 2 && values.every((v) => v.length >= 3 && /[A-Za-z]/.test(v)),
    named: affinity(ends.holder.field, ends.target.object, ends.target.field),
    hmacKeyVersionId: hashed.keyVersionId,
    scope: {
      holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion,
      order: `holder_${order}`, rows_read: rows.length, values: values.length, read_at: new Date().toISOString(),
    },
  };
}
