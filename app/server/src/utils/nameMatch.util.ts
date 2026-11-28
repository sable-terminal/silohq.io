// Name matching for screening (D307): how alike two names are, part by part, explained. Not one
// fuzzy algorithm: the layered method screening engines use, deterministic and pure.
//
// Parsing: a name (one string, or given and family names apart) becomes typed parts in folded
// Latin (nameText.util.ts): given, middle, family, particle (al, bin, van), honorific (Sheikh,
// Dr), suffix (Jr), initial, and for an organisation its legal form (Ltd, OOO) and common words
// (group, trading). The family name is taken from what says it: names given apart, a comma
// ("PETROV, Ivan"), or capitals among mixed case ("PETROV Ivan"); otherwise the last part, with
// the types marked unsure.
//
// Comparing two parts grades them: exact; equivalent by the variant dictionary
// (nameVariants.util.ts: Mohammed and Muhammad, Ivan and John); alike in sound (Double Metaphone
// codes shared, or the same consonant skeleton, which is how a name written without vowels, as
// Arabic and Hebrew write it, meets its Latin spelling); alike in spelling (Jaro-Winkler, or one
// edit in a longer name); or an initial standing for a name. Every grade has a fixed score.
//
// Aligning: the parts of one name are paired with the other's one to one, maximising the
// weighted score, by an exhaustive search over which parts are used (names of up to six parts;
// longer ones greedily, best pair first). Two neighbouring parts may stand together for one (Abd Allah and
// Abdullah; Al Tikriti and Altikriti), on exact, dictionary or sound evidence, never spelling
// alone. Order does not matter, so "Petrov Ivan" meets "Ivan
// Petrov"; where both names' types are sure, a given name meeting a family name scores less.
//
// Scoring: each part weighs by its type (an initial, a particle or a legal form little; an
// honorific nothing) and, where the caller gives one, by how rare it is in the population, so a
// shared rare surname counts for more than a shared Mohammed. What met counts for the names;
// against it, what contradicts them (parts left on both sides, and what a partial grade fell
// short by) counts fully, and what one name has and the other omits (a middle name, a second
// surname) a third as much. The score is met / (met + contradicted + omitted / 3), from 0 to 1,
// with a level: exact, strong, medium, weak or none. Two names the dictionary knows as different
// (Maria and Marina) never meet by spelling or sound. The match
// keeps which parts met and how, for the explanation an analyst reads; it is worked out from the
// values when asked, and kept nowhere.

import { doubleMetaphone } from 'double-metaphone';
import { scriptOf, skeleton, toLatin, type Script } from './nameText.util.ts';
import { equivalenceClasses, equivalent, HONORIFICS, LEGAL_FORMS, ORGANISATION_WORDS, PARTICLES, SUFFIXES } from './nameVariants.util.ts';

export type NameKind = 'person' | 'organisation' | 'unknown';
export type PartType = 'given' | 'middle' | 'family' | 'particle' | 'honorific' | 'suffix' | 'initial' | 'legal_form' | 'organisation_word' | 'word';

export interface NamePart {
  text: string;
  type: PartType;
  metaphone: readonly [string, string];
  skeleton: string;
  classes: readonly number[];
}

export interface ParsedName {
  kind: NameKind;
  script: Script;
  parts: NamePart[];
  /** Whether the parts' types come from what the name says (apart, comma, capitals), not from their order. */
  typesSure: boolean;
}

export type MatchHow = 'exact' | 'equivalent' | 'phonetic' | 'spelling' | 'initial';
export type NameLevel = 'exact' | 'strong' | 'medium' | 'weak' | 'none';

export interface PartMatch { a: number[]; b: number[]; how: MatchHow; score: number }

export interface NameComparison {
  score: number;
  level: NameLevel;
  matches: PartMatch[];
  unmatchedA: number[];
  unmatchedB: number[];
}

// ----------------------------------------------------------------------------- strings

/** Jaro-Winkler similarity, 0 to 1 (prefix scale 0.1, up to four characters). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return a.length === 0 ? 0 : 1;
  if (a.length === 0 || b.length === 0) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const matchedA = new Array<boolean>(a.length).fill(false);
  const matchedB = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (matchedB[j] || a[i] !== b[j]) continue;
      matchedA[i] = true;
      matchedB[j] = true;
      matches += 1;
      break;
    }
  }
  if (matches === 0) return 0;
  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!matchedA[i]) continue;
    while (!matchedB[k]) k += 1;
    if (a[i] !== b[k]) transpositions += 1;
    k += 1;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix += 1;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Optimal string alignment distance: insertions, deletions, substitutions and adjacent transpositions. */
export function osaDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

// ----------------------------------------------------------------------------- parsing

function part(text: string, type: PartType): NamePart {
  const [primary, secondary] = doubleMetaphone(text);
  return { text, type, metaphone: [primary, secondary], skeleton: skeleton(text), classes: [...equivalenceClasses(text)] };
}

/** Words of a name in folded Latin: hyphens and slashes split, apostrophes and dots joined. */
const words = (text: string): string[] => toLatin(text).replace(/['’`.]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

/** Mixed-case Latin text whose capitalised words are the family name ("PETROV Ivan"). */
function capitalsAreFamily(raw: string): boolean[] | undefined {
  const tokens = raw.split(/[\s,]+/).filter((t) => /[A-Za-z]/.test(t));
  // An initial's capital says nothing: only words of more than one letter count.
  const upper = tokens.map((t) => { const letters = t.replace(/[^A-Za-z]/g, ''); return letters.length > 1 && letters === letters.toUpperCase(); });
  const mixed = tokens.some((t) => { const letters = t.replace(/[^A-Za-z]/g, ''); return letters.length > 1 && letters !== letters.toUpperCase(); });
  return upper.some(Boolean) && mixed ? upper : undefined;
}

function classify(word: string, at: number, count: number, kind: NameKind): PartType | undefined {
  if (kind !== 'person' && LEGAL_FORMS.has(word)) return 'legal_form';
  if (kind === 'organisation' && ORGANISATION_WORDS.has(word)) return 'organisation_word';
  if (kind !== 'organisation') {
    if (at === 0 && count > 1 && HONORIFICS.has(word)) return 'honorific';
    if (at === count - 1 && count > 1 && SUFFIXES.has(word)) return 'suffix';
    if (count > 1 && at < count - 1 && PARTICLES.has(word)) return 'particle';
    if (word.length === 1) return 'initial';
  }
  return undefined;
}

/**
 * A name's typed parts (see the header). Given one string, or given and family names apart;
 * kind says whether it is a person's, an organisation's or unknown (a legal form makes it an
 * organisation's).
 */
export function parseName(input: string | { given?: string | null | undefined; family?: string | null | undefined }, kind: NameKind = 'unknown'): ParsedName {
  if (typeof input !== 'string') {
    const given = words(input.given ?? '');
    const family = words(input.family ?? '');
    const all = [...given, ...family];
    const parts = all.map((w, i) => {
      const special = classify(w, i, all.length, 'person');
      return part(w, special ?? (i < given.length ? (i === 0 ? 'given' : 'middle') : 'family'));
    });
    return { kind: 'person', script: scriptOf(`${input.given ?? ''} ${input.family ?? ''}`), parts, typesSure: given.length > 0 && family.length > 0 };
  }
  const raw = input.normalize('NFC').trim();
  const list = words(raw);
  const effective: NameKind = kind === 'unknown' && list.some((w) => LEGAL_FORMS.has(w)) ? 'organisation' : kind;
  if (effective === 'organisation') {
    return { kind: effective, script: scriptOf(raw), parts: list.map((w, i) => part(w, classify(w, i, list.length, effective) ?? 'word')), typesSure: false };
  }
  // A comma: family name before it, given names after.
  const comma = raw.indexOf(',');
  if (comma > 0) {
    const family = words(raw.slice(0, comma));
    const given = words(raw.slice(comma + 1));
    if (family.length > 0 && given.length > 0) {
      const ordered = [...given, ...family];
      const parts = ordered.map((w, i) => part(w, classify(w, i, ordered.length, effective) ?? (i < given.length ? (i === 0 ? 'given' : 'middle') : 'family')));
      return { kind: effective, script: scriptOf(raw), parts, typesSure: true };
    }
  }
  const capitals = scriptOf(raw) === 'latin' ? capitalsAreFamily(raw) : undefined;
  if (capitals !== undefined && capitals.length === list.length) {
    let sawGiven = false;
    const parts = list.map((w, i) => {
      const special = classify(w, i, list.length, effective);
      if (special !== undefined) return part(w, special);
      if (capitals[i]) return part(w, 'family');
      const type: PartType = sawGiven ? 'middle' : 'given';
      sawGiven = true;
      return part(w, type);
    });
    return { kind: effective, script: scriptOf(raw), parts, typesSure: true };
  }
  // By order, titles, particles and suffixes aside: the first a given name, the last the family name, those between middle names; unsure.
  const specials = list.map((w, i) => classify(w, i, list.length, effective));
  const plain = specials.map((t, i) => (t === undefined ? i : -1)).filter((i) => i >= 0);
  // One plain part after initials is their family name ("J. R. Smith"); alone, just a word.
  const lone: PartType = specials.includes('initial') ? 'family' : 'word';
  const parts = list.map((w, i) => part(w, specials[i] ?? (plain.length === 1 ? lone : i === plain[0] ? 'given' : i === plain.at(-1) ? 'family' : 'middle')));
  return { kind: effective, script: scriptOf(raw), parts, typesSure: false };
}

// ----------------------------------------------------------------------------- comparing parts

/** A part's weight by its type, before rarity: what it says about who the name is. */
export const TYPE_WEIGHT: Readonly<Record<PartType, number>> = {
  given: 1, family: 1, word: 1, middle: 0.6, initial: 0.3, organisation_word: 0.2, legal_form: 0.15, particle: 0.1, suffix: 0.1, honorific: 0,
};

const SCORE: Readonly<Record<MatchHow, number>> = { exact: 1, equivalent: 0.95, phonetic: 0.88, spelling: 0.85, initial: 0.65 };
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const CONSONANTAL: ReadonlySet<Script> = new Set(['arabic', 'hebrew']);

interface Unit { mask: number; text: string; parts: number[]; initial: boolean; types: PartType[]; metaphone: readonly [string, string]; skeleton: string }

/** Two units' grade, or none (see the header). */
export function grade(a: { text: string; initial?: boolean; metaphone: readonly [string, string]; skeleton: string },
  b: { text: string; initial?: boolean; metaphone: readonly [string, string]; skeleton: string }, consonantal = false): { how: MatchHow; score: number } | undefined {
  if (a.initial === true || b.initial === true) {
    if (a.initial === true && b.initial === true) return a.text === b.text ? { how: 'initial', score: SCORE.initial } : undefined;
    const [initial, full] = a.initial === true ? [a, b] : [b, a];
    return full.text.startsWith(initial.text) ? { how: 'initial', score: SCORE.initial } : undefined;
  }
  if (a.text === b.text) return { how: 'exact', score: SCORE.exact };
  if (equivalent(a.text, b.text)) return { how: 'equivalent', score: SCORE.equivalent };
  // Two names the dictionary knows as different names (Maria and Marina, Yusuf and Yasin) are not a misspelling of each other.
  if (equivalenceClasses(a.text).size > 0 && equivalenceClasses(b.text).size > 0) return undefined;
  const jw = jaroWinkler(a.text, b.text);
  const sounds = (a.metaphone[0] !== '' && (a.metaphone[0] === b.metaphone[0] || a.metaphone[0] === b.metaphone[1]))
    || (a.metaphone[1] !== '' && (a.metaphone[1] === b.metaphone[0] || a.metaphone[1] === b.metaphone[1]));
  const bones = a.skeleton.length >= 2 && a.skeleton === b.skeleton;
  const shorter = Math.min(a.text.length, b.text.length);
  // A short name's sound code says little (John and Jane share one): it needs its spelling close too.
  const near = shorter >= 5 ? jw >= 0.7 : jw >= 0.85 || osaDistance(a.text, b.text) <= 1;
  // Alike in sound: scored by how alike they are in spelling too, between the grade's score and an equivalent's.
  if ((sounds && bones) || ((sounds || bones) && near) || (bones && consonantal)) return { how: 'phonetic', score: Math.max(SCORE.phonetic, Math.min(SCORE.equivalent, round4(jw))) };
  if (jw >= 0.92 || (shorter >= 5 && osaDistance(a.text, b.text) <= 1)) return { how: 'spelling', score: jw >= 0.96 ? 0.9 : SCORE.spelling };
  if (jw >= 0.88 && shorter >= 4) return { how: 'spelling', score: 0.75 };
  return undefined;
}

const GIVEN_LIKE: ReadonlySet<PartType> = new Set(['given', 'middle']);

function units(name: ParsedName): Unit[] {
  const out: Unit[] = [];
  const usable = (t: PartType) => t !== 'honorific';
  name.parts.forEach((p, i) => {
    if (!usable(p.type)) return;
    out.push({ mask: 1 << i, text: p.text, parts: [i], initial: p.type === 'initial', types: [p.type], metaphone: p.metaphone, skeleton: p.skeleton });
    const next = name.parts[i + 1];
    if (next !== undefined && usable(next.type) && p.type !== 'initial' && next.type !== 'initial') {
      const text = p.text + next.text;
      const [m0, m1] = doubleMetaphone(text);
      out.push({ mask: (1 << i) | (1 << (i + 1)), text, parts: [i, i + 1], initial: false, types: [p.type, next.type], metaphone: [m0, m1], skeleton: skeleton(text) });
    }
  });
  return out;
}

// ----------------------------------------------------------------------------- comparing names

/** A part's weight: its type's, times its rarity where the caller gives one (0 to 1). */
export type Rarity = (part: NamePart) => number;

function levelOf(score: number, matches: readonly PartMatch[], unmatched: number): NameLevel {
  if (score >= 0.999 && unmatched === 0 && matches.every((m) => m.how === 'exact')) return 'exact';
  if (score >= 0.9) return 'strong';
  if (score >= 0.8) return 'medium';
  if (score >= 0.65) return 'weak';
  return 'none';
}

/** The exact alignment for names of up to six parts and sixty meeting pairs; past that, greedily. */
const MAX_DP_PARTS = 6;
/** What a part one name has and the other omits costs, against a contradicting part's 1. */
const OMISSION_COST = 0.35;
const MAX_DP_PAIRS = 60;

/** Two names compared (see the header): their score, level, and which parts met how. */
export function compareNames(a: ParsedName, b: ParsedName, rarity?: Rarity): NameComparison {
  const weightA = a.parts.map((p) => TYPE_WEIGHT[p.type] * (rarity === undefined ? 1 : rarity(p)));
  const weightB = b.parts.map((p) => TYPE_WEIGHT[p.type] * (rarity === undefined ? 1 : rarity(p)));
  const totalA = weightA.reduce((s, w) => s + w, 0);
  const totalB = weightB.reduce((s, w) => s + w, 0);
  if (totalA === 0 || totalB === 0) return { score: 0, level: 'none', matches: [], unmatchedA: a.parts.map((_, i) => i), unmatchedB: b.parts.map((_, i) => i) };
  const ua = units(a);
  const ub = units(b);
  const consonantal = CONSONANTAL.has(a.script) || CONSONANTAL.has(b.script);
  const sure = a.typesSure && b.typesSure;
  const unitWeight = (u: Unit, weights: readonly number[]) => u.parts.reduce((s, i) => s + weights[i]!, 0);
  // Every pair of units that meet, with its value (weighted score) and grade.
  const pairs: { ia: number; ib: number; value: number; how: MatchHow; score: number }[] = [];
  ua.forEach((x, ia) => ub.forEach((y, ib) => {
    // Two parts standing together meet one part, never another two (that is two single pairs), and only on strong evidence.
    if (x.parts.length > 1 && y.parts.length > 1) return;
    const g = grade(x, y, consonantal);
    if (g === undefined) return;
    // Two parts standing for one are one name written apart: alike in length, on exact, dictionary or sound evidence.
    if ((x.parts.length > 1 || y.parts.length > 1) && (g.how === 'spelling' || g.how === 'initial' || Math.abs(x.text.length - y.text.length) > 2)) return;
    // Where both names' types are sure, a given name meeting a family name scores less.
    const clash = sure && x.types.length === 1 && y.types.length === 1
      && ((GIVEN_LIKE.has(x.types[0]!) && y.types[0] === 'family') || (x.types[0] === 'family' && GIVEN_LIKE.has(y.types[0]!)));
    const score = g.score * (clash ? 0.8 : 1);
    pairs.push({ ia, ib, value: score * (unitWeight(x, weightA) + unitWeight(y, weightB)), how: g.how, score });
  }));
  let chosen: typeof pairs;
  if (a.parts.length <= MAX_DP_PARTS && b.parts.length <= MAX_DP_PARTS && pairs.length <= MAX_DP_PAIRS) {
    // Best disjoint set of pairs: over the parts of a used so far, then those of b.
    const memo = new Map<string, { value: number; picks: number[] }>();
    const best = (k: number, usedA: number, usedB: number): { value: number; picks: number[] } => {
      if (k === pairs.length) return { value: 0, picks: [] };
      const key = `${k}:${usedA}:${usedB}`;
      const seen = memo.get(key);
      if (seen !== undefined) return seen;
      let out = best(k + 1, usedA, usedB);
      const p = pairs[k]!;
      const ma = ua[p.ia]!.mask;
      const mb = ub[p.ib]!.mask;
      if ((usedA & ma) === 0 && (usedB & mb) === 0) {
        const taken = best(k + 1, usedA | ma, usedB | mb);
        if (taken.value + p.value > out.value) out = { value: taken.value + p.value, picks: [k, ...taken.picks] };
      }
      memo.set(key, out);
      return out;
    };
    chosen = best(0, 0, 0).picks.map((k) => pairs[k]!);
  } else {
    chosen = [];
    let usedA = 0;
    let usedB = 0;
    for (const p of [...pairs].sort((x, y) => y.value - x.value)) {
      const ma = ua[p.ia]!.mask;
      const mb = ub[p.ib]!.mask;
      if ((usedA & ma) !== 0 || (usedB & mb) !== 0) continue;
      chosen.push(p);
      usedA |= ma;
      usedB |= mb;
    }
  }
  const matches: PartMatch[] = chosen.map((p) => ({ a: ua[p.ia]!.parts, b: ub[p.ib]!.parts, how: p.how, score: p.score }));
  const weightOf = (parts: readonly number[], weights: readonly number[]) => parts.reduce((t, i) => t + weights[i]!, 0);
  const covered = matches.reduce((s, m) => s + m.score * (weightOf(m.a, weightA) + weightOf(m.b, weightB)) / 2, 0);
  const shortfall = matches.reduce((s, m) => s + (1 - m.score) * (weightOf(m.a, weightA) + weightOf(m.b, weightB)) / 2, 0);
  const usedA = new Set(matches.flatMap((m) => m.a));
  const usedB = new Set(matches.flatMap((m) => m.b));
  const leftA = a.parts.reduce((s, _, i) => s + (usedA.has(i) ? 0 : weightA[i]!), 0);
  const leftB = b.parts.reduce((s, _, i) => s + (usedB.has(i) ? 0 : weightB[i]!), 0);
  // Parts left on both sides contradict each other; parts left on one side only are omitted there (a middle name, a second surname).
  const contradiction = Math.min(leftA, leftB) + shortfall;
  const omission = Math.abs(leftA - leftB);
  const score = covered === 0 ? 0 : Math.round(Math.min(1, covered / (covered + contradiction + OMISSION_COST * omission)) * 10_000) / 10_000;
  const unmatchedA = a.parts.map((_, i) => i).filter((i) => !usedA.has(i) && weightA[i]! > 0);
  const unmatchedB = b.parts.map((_, i) => i).filter((i) => !usedB.has(i) && weightB[i]! > 0);
  return { score, level: levelOf(score, matches, unmatchedA.length + unmatchedB.length), matches, unmatchedA, unmatchedB };
}

/**
 * Rarity from a population of names (for each part, by its equivalence class or its sound): a
 * part every name shares weighs 0.2, one no other name has weighs 1, logarithmically between.
 */
export function rarityOf(names: readonly ParsedName[]): Rarity {
  const counts = new Map<string, number>();
  const keyOf = (p: NamePart) => (p.classes.length > 0 ? `c${Math.min(...p.classes)}` : `m${p.metaphone[0] || p.text}`);
  for (const name of names) for (const key of new Set(name.parts.map(keyOf))) counts.set(key, (counts.get(key) ?? 0) + 1);
  const n = Math.max(names.length, 2);
  return (p) => {
    const count = counts.get(keyOf(p)) ?? 0;
    return Math.max(0.2, Math.min(1, Math.log(n / (1 + count)) / Math.log(n) + 0.2));
  };
}

/**
 * Keys for finding candidates without comparing every pair (blocking): each weighty part's (and
 * each neighbouring pair's) sound codes, consonant skeleton and equivalence classes. Two names
 * that could meet share at least one.
 */
export function blockingKeys(name: ParsedName): string[] {
  const keys = new Set<string>();
  const add = (text: string, metaphone: readonly [string, string], bones: string, classes: readonly number[]) => {
    if (metaphone[0] !== '') keys.add(`m:${metaphone[0]}`);
    if (metaphone[1] !== '') keys.add(`m:${metaphone[1]}`);
    if (bones.length >= 2) keys.add(`s:${bones}`);
    for (const c of classes) keys.add(`c:${c}`);
    keys.add(`t:${text}`);
  };
  name.parts.forEach((p, i) => {
    if (TYPE_WEIGHT[p.type] < 0.5) return;
    add(p.text, p.metaphone, p.skeleton, p.classes);
    const next = name.parts[i + 1];
    if (next !== undefined && TYPE_WEIGHT[next.type] > 0 && next.type !== 'initial') {
      const text = p.text + next.text;
      add(text, doubleMetaphone(text), skeleton(text), []);
    }
  });
  return [...keys];
}
