// Clause comparison (D314), pure: a contract's text split into clauses, each aligned to the
// standard clause of a library it most resembles, and compared word by word. What it finds is a
// fact, not a judgement: a standard clause with nothing like it (missing), one whose words differ
// (changed, with the words added and removed), a clause the library has nothing like (added).
//
// Splitting reads headings as people number them: "1.", "1)", "12.3", "Clause 4", "Section 4.2",
// "Article IV", and, in a document numbered nowhere, short headings in capitals. The shallowest
// numbering a document uses at least twice is its clauses; deeper numbers are their sub-clauses.
// Text before the first heading is the preamble, compared only where the library has one.
//
// Words are letters and digits, case and accents folded (documentTerms.util.ts), so punctuation,
// line breaks and capitals never count as a change and a number always does ("30 days" against
// "60 days"). Alignment is one to one: the most alike pairs first (cosine of their word counts,
// with a heading that names the standard's title counted in full), each above a floor.
// The word diff is Myers' (shortest edit script), bounded; past the bound a clause is changed
// with its likeness given and no diff.

import { foldTerm } from './documentTerms.util.ts';

export interface StandardClause {
  key: string;
  title: string;
  text: string;
  /** A required clause missing from a contract is raised; an optional one is not. */
  required: boolean;
}

export interface Clause {
  /** Its number as written ("4", "4.2", "IV"), or null for a heading in capitals or the preamble. */
  number: string | null;
  heading: string;
  text: string;
  /** The page, slide or sheet it starts on. */
  page: number;
  pageLabel: string;
  preamble: boolean;
}

export type DiffOp = { op: 'same' | 'added' | 'removed'; text: string };

export interface ClauseResult {
  kind: 'matched' | 'changed' | 'missing' | 'added';
  standard: StandardClause | null;
  clause: Clause | null;
  /** How alike the clause's words are to the standard's, 0 to 1 (2 x common words / all words); null for missing and added. */
  similarity: number | null;
  /** The words, the contract's against the standard's: removed is the standard's, added the contract's. Null past the bound. */
  diff: DiffOp[] | null;
}

const ROMAN = /^(?=[MDCLXVI])M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
const NUMBERED = /^\s*(?:(clause|section|article|schedule|part)\s+)?(\d{1,3}(?:\.\d{1,3}){0,4}|[IVXLCDM]{1,7})(?:[.):]|\s)\s*(.{0,160})$/i;
const WORD = /[\p{L}\p{N}]+/gu;

/** A heading line: its number and depth, or a heading in capitals (no number). */
function headingOf(line: string): { number: string | null; depth: number; heading: string } | undefined {
  const t = line.trim();
  if (t.length === 0 || t.length > 200) return undefined;
  const m = NUMBERED.exec(t);
  if (m !== null) {
    const [, word, number, rest] = m;
    const roman = ROMAN.test(number!);
    // A roman numeral is a heading only after "Article", "Section"... (else "I agree" would be one).
    if (/^[IVXLCDM]+$/i.test(number!) && (word === undefined || !roman)) return undefined;
    // A bare number with nothing after it on the line, or a sentence that only starts with a figure ("30 days..."), is not a heading.
    if (word === undefined && !/[.):]/.test(t.slice(number!.length, number!.length + 1)) && !/^\d+(\.\d+)+$/.test(number!)) return undefined;
    return { number: number!.toUpperCase(), depth: roman ? 1 : number!.split('.').length, heading: rest!.replace(/[.:]\s*$/, '').trim() };
  }
  // A short heading in capitals: two to eight words, letters only, no full stop.
  const words = t.split(/\s+/);
  if (words.length >= 1 && words.length <= 8 && t === t.toUpperCase() && /\p{Lu}{3}/u.test(t) && !/[.!?]$/.test(t)) return { number: null, depth: 1, heading: t };
  return undefined;
}

/** A contract's clauses, in order. */
export function splitClauses(pages: readonly { n: number; label: string; text: string }[]): Clause[] {
  const lines: { text: string; page: number; label: string }[] = [];
  for (const p of pages) for (const text of p.text.split('\n')) lines.push({ text, page: p.n, label: p.label });
  const heads = lines.map((l) => headingOf(l.text));
  // The clause depth: the shallowest numbered depth used at least twice; capitals only where nothing is numbered.
  const depths = new Map<number, number>();
  for (const h of heads) if (h?.number !== undefined && h.number !== null) depths.set(h.depth, (depths.get(h.depth) ?? 0) + 1);
  const numbered = [...depths].filter(([, n]) => n >= 2).map(([d]) => d).sort((a, b) => a - b);
  const depth = numbered[0];
  const isClause = (h: ReturnType<typeof headingOf>) => h !== undefined && (depth === undefined ? h.number === null : h.number !== null && h.depth === depth);
  const out: Clause[] = [];
  let current: Clause = { number: null, heading: '', text: '', page: lines[0]?.page ?? 1, pageLabel: lines[0]?.label ?? '', preamble: true };
  const body: string[] = [];
  const close = () => {
    current.text = body.join('\n').trim();
    if (current.text !== '' || !current.preamble) out.push(current);
    body.length = 0;
  };
  lines.forEach((l, i) => {
    const h = heads[i];
    if (isClause(h)) {
      close();
      current = { number: h!.number, heading: h!.heading, text: '', page: l.page, pageLabel: l.label, preamble: false };
      if (h!.heading !== '') body.push(h!.heading);
      return;
    }
    body.push(l.text);
  });
  close();
  return out;
}

const wordsOf = (text: string): string[] => [...text.matchAll(WORD)].map((m) => foldTerm(m[0]));

function cosine(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const count = (ws: readonly string[]) => { const m = new Map<string, number>(); for (const w of ws) m.set(w, (m.get(w) ?? 0) + 1); return m; };
  const ca = count(a);
  const cb = count(b);
  let dot = 0;
  for (const [w, n] of ca) dot += n * (cb.get(w) ?? 0);
  const norm = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, n) => s + n * n, 0));
  return dot / (norm(ca) * norm(cb));
}

/** Words one diff compares at most (each side); past it, a clause's likeness is given without its diff. */
export const DIFF_MAX_WORDS = 20_000;
/** Edits one diff explores at most (each step's work grows with the words; its memory with the edits squared). */
const DIFF_MAX_EDITS = 2_000;

/** The words of a and b with their original spelling, and their folded forms. */
const tokens = (text: string) => [...text.matchAll(WORD)].map((m) => ({ word: m[0], folded: foldTerm(m[0]) }));

/** Myers' shortest edit script between two word lists, as runs; undefined past the bound. */
export function wordDiff(standard: string, contract: string): DiffOp[] | undefined {
  const a = tokens(standard);
  const b = tokens(contract);
  if (a.length > DIFF_MAX_WORDS || b.length > DIFF_MAX_WORDS) return undefined;
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  // Each step's diagonals that the next can reach (k from -d-1 to d+1), so memory grows with the edits squared, never with the words.
  const trace: Int32Array[] = [];
  const at = (d: number, k: number) => trace[d]![k + d + 1]!;
  let found = -1;
  for (let d = 0; d <= Math.min(max, DIFF_MAX_EDITS); d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    // In place: a step reads the diagonals of the other parity, which only the step before wrote.
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x]!.folded === b[y]!.folded) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found >= 0) break;
  }
  if (found < 0) return undefined;
  // Back through the trace: each step one word removed (from the standard) or added (in the contract), then words in common.
  const ops: { op: DiffOp['op']; word: string }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const k = x - y;
    const down = k === -d || (k !== d && at(d, k - 1) < at(d, k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = at(d, pk);
    const py = px - pk;
    while (x > px + (down ? 0 : 1) && y > py + (down ? 1 : 0)) { ops.push({ op: 'same', word: b[y - 1]!.word }); x--; y--; }
    if (down) { ops.push({ op: 'added', word: b[y - 1]!.word }); y--; } else { ops.push({ op: 'removed', word: a[x - 1]!.word }); x--; }
  }
  while (x > 0 && y > 0) { ops.push({ op: 'same', word: b[y - 1]!.word }); x--; y--; }
  ops.reverse();
  // Runs of one kind, words joined by spaces.
  const runs: DiffOp[] = [];
  for (const o of ops) {
    const last = runs.at(-1);
    if (last?.op === o.op) last.text += ` ${o.word}`; else runs.push({ op: o.op, text: o.word });
  }
  return runs;
}

/** 2 x the words in common over all the words: 1 for the same words, 0 for none in common. */
export function likeness(diff: readonly DiffOp[]): number {
  let same = 0;
  let all = 0;
  for (const d of diff) {
    const n = d.text.split(' ').length;
    if (d.op === 'same') { same += n; all += 2 * n; } else all += n;
  }
  return all === 0 ? 1 : (2 * same) / all;
}

export interface CompareOptions {
  /** A clause less alike than this to its standard is changed (default 1: any word that differs). */
  changedBelow?: number;
  /** Clauses less alike than this are never aligned (default 0.3). */
  alignFloor?: number;
}

const sameTitle = (heading: string, title: string) => {
  const h = wordsOf(heading).join(' ');
  return h !== '' && h === wordsOf(title).join(' ');
};

/** A contract's clauses against a library: each standard clause matched, changed or missing; each clause the library lacks, added. */
export function compareClauses(clauses: readonly Clause[], library: readonly StandardClause[], options: CompareOptions = {}): ClauseResult[] {
  const changedBelow = options.changedBelow ?? 1;
  const floor = options.alignFloor ?? 0.3;
  const hasPreamble = library.some((s) => s.key === 'preamble');
  const candidates = clauses.filter((c) => !c.preamble || hasPreamble);
  const cw = candidates.map((c) => wordsOf(c.text));
  const sw = library.map((s) => wordsOf(`${s.title}\n${s.text}`));
  const pairs: { c: number; s: number; score: number }[] = [];
  candidates.forEach((c, i) => library.forEach((s, j) => {
    const score = (c.preamble && s.key === 'preamble') || sameTitle(c.heading, s.title) ? 1 + cosine(cw[i]!, sw[j]!) : cosine(cw[i]!, sw[j]!);
    if (score >= floor) pairs.push({ c: i, s: j, score });
  }));
  pairs.sort((x, y) => y.score - x.score || x.c - y.c || x.s - y.s);
  const toStandard = new Map<number, number>();
  const taken = new Set<number>();
  for (const p of pairs) {
    if (toStandard.has(p.c) || taken.has(p.s)) continue;
    toStandard.set(p.c, p.s);
    taken.add(p.s);
  }
  const results: ClauseResult[] = [];
  // In the contract's order, each missing standard clause where it would have come (after the clause aligned to its predecessor).
  const placed = new Set<number>();
  const missingBefore = (j: number) => {
    for (let k = 0; k < j; k++) {
      if (placed.has(k) || taken.has(k)) continue;
      placed.add(k);
      if (library[k]!.required) results.push({ kind: 'missing', standard: library[k]!, clause: null, similarity: null, diff: null });
    }
  };
  candidates.forEach((c, i) => {
    const j = toStandard.get(i);
    if (j === undefined) {
      results.push({ kind: 'added', standard: null, clause: c, similarity: null, diff: null });
      return;
    }
    missingBefore(j);
    placed.add(j);
    const s = library[j]!;
    const body = (text: string, heading: string) => (heading !== '' && text.startsWith(heading) ? text.slice(heading.length) : text);
    const diff = wordDiff(body(s.text, ''), body(c.text, c.heading)) ?? null;
    const similarity = diff === null ? cosine(cw[i]!, wordsOf(s.text)) : likeness(diff);
    results.push({ kind: similarity < changedBelow ? 'changed' : 'matched', standard: s, clause: c, similarity: Math.round(similarity * 1000) / 1000, diff });
  });
  missingBefore(library.length);
  return results;
}
