// Screening (D307): whether a person or organisation in one population (customers, owners,
// suppliers) is someone on a list (a sanctions list, a watch list), as a probability that says
// why. Pure: populations in, scored candidate pairs out; values live only in the caller's memory.
//
// 1. Candidates by blocking: each list entry's names give keys (nameMatch.util.ts blockingKeys:
//    sound codes, consonant skeletons, equivalence classes; identifiers too); a subject is
//    compared only with entries sharing a key. A key so common it would compare most of the list
//    (a Mohammed, a legal form) is set aside unless it is the only one a name has. Each subject
//    meets at most MAX_CANDIDATES entries, those sharing most keys first.
// 2. Each pair graded field by field: the name (compareNames: exact, strong, medium, weak, none;
//    its best alias pair where a side has several names), the date of birth (exact; day and month
//    transposed; year and month; year; near, a day or a year apart; disagree; missing), the
//    country or nationality (agree, disagree, missing; countries.util.ts), and identifiers such
//    as passport or registration numbers (agree, disagree, missing). Missing says nothing.
// 3. Fellegi-Sunter: the probability that a pair is one person is the prior odds times, for each
//    field, how much likelier its grade is among true matches (m) than among the rest (u). The
//    weights start from expert values and are refined from the run's own pairs by
//    expectation-maximisation, with analysts' decisions on earlier findings (a confirmed match,
//    a dismissed one) counted as labelled pairs. Every probability carries each field's
//    contribution (its log-likelihood ratio), so a finding says why it was raised.

import { countryCodes } from './countries.util.ts';
import { blockingKeys, compareNames, rarityOf, type NameComparison, type NameLevel, type ParsedName, type Rarity } from './nameMatch.util.ts';

export type DobLevel = 'exact' | 'transposed' | 'year_month' | 'year' | 'near' | 'disagree' | 'missing';
export type AgreeLevel = 'agree' | 'disagree' | 'missing';
export interface Levels { name: NameLevel; dob: DobLevel; country: AgreeLevel; identifier: AgreeLevel }
export type Feature = keyof Levels;

export const LEVELS: { readonly [F in Feature]: readonly Levels[F][] } = {
  name: ['exact', 'strong', 'medium', 'weak', 'none'],
  dob: ['exact', 'transposed', 'year_month', 'year', 'near', 'disagree', 'missing'],
  country: ['agree', 'disagree', 'missing'],
  identifier: ['agree', 'disagree', 'missing'],
};

// ----------------------------------------------------------------------------- fields

interface DatePart { y: number; m?: number; d?: number }

/** The dates a value gives: ISO, day first with / . or -, a year and month, or a year; several where it lists several. */
export function datesOf(value: unknown): DatePart[] {
  const items = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  const out: DatePart[] = [];
  for (const item of items) {
    for (const text of String(item).split(/[;,]|\bor\b/)) {
      const t = text.trim();
      let m: RegExpExecArray | null;
      if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t)) !== null) out.push({ y: +m[1]!, m: +m[2]!, d: +m[3]! });
      else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t)) !== null) out.push({ y: +m[3]!, m: +m[2]!, d: +m[1]! });
      else if ((m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(t)) !== null) out.push({ y: +m[1]!, m: +m[2]!, d: +m[3]! });
      else if ((m = /^(\d{4})-(\d{1,2})$/.exec(t)) !== null || (m = /^(\d{1,2})[/.](\d{4})$/.exec(t)) !== null) {
        const [y, mo] = m[1]!.length === 4 ? [+m[1]!, +m[2]!] : [+m[2]!, +m[1]!];
        out.push({ y, m: mo });
      } else if ((m = /^(?:circa |c\.? ?|about )?(\d{4})$/i.exec(t)) !== null) out.push({ y: +m[1]! });
    }
  }
  return out.filter((p) => p.y > 1800 && p.y < 2200 && (p.m === undefined || (p.m >= 1 && p.m <= 12)) && (p.d === undefined || (p.d >= 1 && p.d <= 31)));
}

const DOB_RANK: Readonly<Record<DobLevel, number>> = { exact: 0, transposed: 1, year_month: 2, year: 3, near: 4, disagree: 5, missing: 6 };

function compareDate(a: DatePart, b: DatePart): DobLevel {
  if (a.y === b.y && a.m !== undefined && b.m !== undefined && a.d !== undefined && b.d !== undefined) {
    if (a.m === b.m && a.d === b.d) return 'exact';
    if (a.m === b.d && a.d === b.m) return 'transposed';
    if (a.m === b.m && Math.abs(a.d - b.d) <= 1) return 'near';
  }
  if (a.y === b.y && a.m !== undefined && b.m !== undefined && a.m === b.m && (a.d === undefined || b.d === undefined)) return 'year_month';
  if (a.y === b.y && (a.m === undefined || b.m === undefined)) return 'year';
  if (Math.abs(a.y - b.y) === 1 && a.m === b.m && a.d === b.d) return 'near';
  return 'disagree';
}

/** The closest grade between any date of one side and any of the other's. */
export function compareDates(a: unknown, b: unknown): DobLevel {
  const da = datesOf(a);
  const db = datesOf(b);
  if (da.length === 0 || db.length === 0) return 'missing';
  let best: DobLevel = 'disagree';
  for (const x of da) for (const y of db) { const l = compareDate(x, y); if (DOB_RANK[l] < DOB_RANK[best]) best = l; }
  return best;
}

export function compareCountries(a: unknown, b: unknown): AgreeLevel {
  const ca = countryCodes(a);
  const cb = new Set(countryCodes(b));
  if (ca.length === 0 || cb.size === 0) return 'missing';
  return ca.some((c) => cb.has(c)) ? 'agree' : 'disagree';
}

/**
 * Identifiers as compared: letters and digits only, upper case, five characters at least with a
 * digit among them. Each value as a whole and each of its words: a list's "Passport A1234567"
 * gives A1234567, and "AB 12 34 56 C" gives AB123456C.
 */
export function identifiersOf(value: unknown): string[] {
  const out = new Set<string>();
  const keep = (text: string) => {
    const v = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (v.length >= 5 && /\d/.test(v)) out.add(v);
  };
  for (const item of Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]) {
    for (const piece of String(item).split(/[;,]/)) {
      // The whole (a number written in groups, letters and all), the words with a digit together, and each word alone.
      keep(piece);
      keep(piece.split(/\s+/).filter((w) => /\d/.test(w)).join(''));
      for (const word of piece.split(/\s+/)) keep(word);
    }
  }
  return [...out];
}

export function compareIdentifiers(a: unknown, b: unknown): AgreeLevel {
  const ia = identifiersOf(a);
  const ib = new Set(identifiersOf(b));
  if (ia.length === 0 || ib.size === 0) return 'missing';
  return ia.some((i) => ib.has(i)) ? 'agree' : 'disagree';
}

// ----------------------------------------------------------------------------- the model

type Table = { [F in Feature]: Record<string, number> };

export interface Model { lambda: number; m: Table; u: Table }

/** Expert starting weights (see the header), before the data refines them. Missing is no evidence. */
export const PRIOR: Model = {
  lambda: 0.001,
  m: {
    name: { exact: 0.55, strong: 0.3, medium: 0.1, weak: 0.04, none: 0.01 },
    dob: { exact: 0.8, transposed: 0.02, year_month: 0.03, year: 0.06, near: 0.04, disagree: 0.05 },
    country: { agree: 0.85, disagree: 0.15 },
    identifier: { agree: 0.92, disagree: 0.08 },
  },
  u: {
    name: { exact: 0.0002, strong: 0.001, medium: 0.006, weak: 0.03, none: 0.9628 },
    dob: { exact: 0.0003, transposed: 0.0003, year_month: 0.003, year: 0.03, near: 0.002, disagree: 0.9644 },
    country: { agree: 0.05, disagree: 0.95 },
    identifier: { agree: 0.00001, disagree: 0.99999 },
  },
};

const FEATURES: readonly Feature[] = ['name', 'dob', 'country', 'identifier'];
/** Whether a grade is evidence: missing says nothing either way. */
const informative = (_f: Feature, level: string): boolean => level !== 'missing';

/** Each field's log-likelihood ratio (natural log), and the probability, for one pair. */
export function scorePair(model: Model, levels: Levels): { probability: number; contributions: Record<Feature, number | null> } {
  let logOdds = Math.log(model.lambda / (1 - model.lambda));
  const contributions = {} as Record<Feature, number | null>;
  for (const f of FEATURES) {
    const level = levels[f];
    if (!informative(f, level)) { contributions[f] = null; continue; }
    const c = Math.log(model.m[f][level]! / model.u[f][level]!);
    contributions[f] = Math.round(c * 1000) / 1000;
    logOdds += c;
  }
  const probability = 1 / (1 + Math.exp(-logOdds));
  return { probability, contributions };
}

export interface Labelled { levels: Levels; match: boolean }

/**
 * The model refined from the pairs by expectation-maximisation, the expert weights acting as
 * pseudo-counts (so a small or one-sided population cannot run away with them) and labelled
 * pairs (analysts' decisions) counted as certain, each worth LABEL_WEIGHT pairs.
 */
export function fitModel(pairs: readonly Levels[], labelled: readonly Labelled[] = [], prior: Model = PRIOR, iterations = 30): Model {
  const PSEUDO_M = 20;
  const PSEUDO_U = 200;
  const LABEL_WEIGHT = 5;
  let model: Model = JSON.parse(JSON.stringify(prior)) as Model;
  for (let it = 0; it < iterations; it++) {
    const mCount = {} as Table;
    const uCount = {} as Table;
    for (const f of FEATURES) {
      mCount[f] = Object.fromEntries(Object.entries(prior.m[f]).map(([l, p]) => [l, p * PSEUDO_M])) as never;
      uCount[f] = Object.fromEntries(Object.entries(prior.u[f]).map(([l, p]) => [l, p * PSEUDO_U])) as never;
    }
    let matchMass = prior.lambda * 10;
    let total = 10;
    const add = (levels: Levels, p: number, weight: number) => {
      matchMass += p * weight;
      total += weight;
      for (const f of FEATURES) {
        const level = levels[f];
        if (!informative(f, level)) continue;
        mCount[f][level] = (mCount[f][level] ?? 0) + p * weight;
        uCount[f][level] = (uCount[f][level] ?? 0) + (1 - p) * weight;
      }
    };
    for (const levels of pairs) add(levels, scorePair(model, levels).probability, 1);
    for (const l of labelled) add(l.levels, l.match ? 1 : 0, LABEL_WEIGHT);
    const normal = (t: Record<string, number>) => {
      const sum = Object.values(t).reduce((s, v) => s + v, 0);
      return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.max(v / sum, 1e-7)]));
    };
    model = {
      lambda: Math.min(0.5, Math.max(1e-6, matchMass / total)),
      m: Object.fromEntries(FEATURES.map((f) => [f, normal(mCount[f])])) as Table,
      u: Object.fromEntries(FEATURES.map((f) => [f, normal(uCount[f])])) as Table,
    };
  }
  return model;
}

// ----------------------------------------------------------------------------- screening

export interface Party {
  id: string;
  /** The party's names: its primary one and its aliases. */
  names: ParsedName[];
  dob?: unknown;
  countries?: unknown;
  identifiers?: unknown;
}

export interface ScreenedPair {
  subjectId: string;
  listId: string;
  levels: Levels;
  /** The best name pair's score, 0 to 1. */
  nameScore: number;
  probability: number;
  contributions: Record<Feature, number | null>;
}

/** Entries a subject is compared with, at most; a key in more entries than this share of the list is set aside. */
export const MAX_CANDIDATES = 50;
const COMMON_KEY_SHARE = 0.02;
const COMMON_KEY_FLOOR = 25;

/** The best name pair between two parties (each may have several names). */
export function bestNames(a: Party, b: Party, rarity?: Rarity): NameComparison & { aIndex: number; bIndex: number } {
  let best: NameComparison & { aIndex: number; bIndex: number } = { score: 0, level: 'none', matches: [], unmatchedA: [], unmatchedB: [], aIndex: 0, bIndex: 0 };
  a.names.forEach((na, i) => b.names.forEach((nb, j) => {
    const c = compareNames(na, nb, rarity);
    if (c.score > best.score) best = { ...c, aIndex: i, bIndex: j };
  }));
  return best;
}

export function levelsOf(subject: Party, entry: Party, rarity?: Rarity): { levels: Levels; nameScore: number } {
  const name = bestNames(subject, entry, rarity);
  return {
    levels: { name: name.level, dob: compareDates(subject.dob, entry.dob), country: compareCountries(subject.countries, entry.countries), identifier: compareIdentifiers(subject.identifiers, entry.identifiers) },
    nameScore: name.score,
  };
}

/**
 * Screen a population against a list (see the header). Returns every compared pair whose name
 * met at all or whose identifiers agree, scored by the fitted model, highest first; the caller
 * raises those over its floor.
 */
export function screen(subjects: readonly Party[], list: readonly Party[], labelled: readonly Labelled[] = []): { pairs: ScreenedPair[]; model: Model; compared: number; candidates: number } {
  const rarity = rarityOf([...subjects, ...list].flatMap((p) => p.names));
  const index = new Map<string, number[]>();
  list.forEach((entry, i) => {
    const keys = new Set([...entry.names.flatMap(blockingKeys), ...identifiersOf(entry.identifiers).map((id) => `i:${id}`)]);
    for (const k of keys) index.set(k, [...(index.get(k) ?? []), i]);
  });
  const common = Math.max(COMMON_KEY_FLOOR, Math.ceil(list.length * COMMON_KEY_SHARE));
  const found: { subject: Party; entry: Party; levels: Levels; nameScore: number }[] = [];
  let candidates = 0;
  for (const subject of subjects) {
    const keys = [...new Set([...subject.names.flatMap(blockingKeys), ...identifiersOf(subject.identifiers).map((id) => `i:${id}`)])];
    const usable = keys.filter((k) => k.startsWith('i:') || (index.get(k)?.length ?? 0) <= common);
    const chosen = usable.length > 0 ? usable : keys;
    const shared = new Map<number, number>();
    for (const k of chosen) for (const i of index.get(k) ?? []) shared.set(i, (shared.get(i) ?? 0) + 1);
    const nearest = [...shared.entries()].sort((x, y) => y[1] - x[1]).slice(0, MAX_CANDIDATES).map(([i]) => i);
    candidates += nearest.length;
    for (const i of nearest) {
      const entry = list[i]!;
      const { levels, nameScore } = levelsOf(subject, entry, rarity);
      if (levels.name === 'none' && levels.identifier !== 'agree') continue;
      found.push({ subject, entry, levels, nameScore });
    }
  }
  const model = fitModel(found.map((f) => f.levels), labelled);
  const pairs = found.map((f) => {
    const s = scorePair(model, f.levels);
    return { subjectId: f.subject.id, listId: f.entry.id, levels: f.levels, nameScore: f.nameScore, probability: s.probability, contributions: s.contributions };
  }).sort((a, b) => b.probability - a.probability || b.nameScore - a.nameScore);
  return { pairs, model, compared: found.length, candidates };
}
