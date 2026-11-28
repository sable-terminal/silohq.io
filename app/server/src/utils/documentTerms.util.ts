// Terms and passages of document text (D313). A term is a word as search compares it: Unicode
// letters and digits, case and accents folded (NFKD, marks dropped, lower case), two to 64
// characters; Chinese, Japanese and Korean, written without spaces, as overlapping pairs of
// characters. The same function reads a document and a query, so they meet exactly.
//
// A passage is a window of a page around the query's terms, cut at word boundaries, with where
// each term sits in it (marks), so a client highlights it without markup.

const WORD = /[\p{L}\p{N}]+/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const MIN = 2;
const MAX = 64;

/** A word as search compares it. */
export const foldTerm = (word: string): string => word.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();

/** The terms of one run of letters and digits: itself, or its character pairs where it is CJK. */
function termsOfWord(word: string): string[] {
  const folded = foldTerm(word);
  if (!CJK.test(folded)) return folded.length >= MIN && folded.length <= MAX ? [folded] : [];
  const chars = [...folded];
  if (chars.length === 1) return [];
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i]! + chars[i + 1]!);
  return out;
}

/** The distinct terms of a text in the order they first appear, at most max; whether there were more. */
export function termsOf(text: string, max: number): { terms: string[]; truncated: boolean } {
  const seen = new Set<string>();
  for (const m of text.matchAll(WORD)) {
    for (const t of termsOfWord(m[0])) {
      if (seen.has(t)) continue;
      if (seen.size >= max) return { terms: [...seen], truncated: true };
      seen.add(t);
    }
  }
  return { terms: [...seen], truncated: false };
}

export const MAX_QUERY_TERMS = 16;

/** A query's terms: every one must be in a file for it to match. */
export const queryTerms = (query: string): string[] => termsOf(query, MAX_QUERY_TERMS).terms;

/** Words too common to tell documents apart, dropped from a question before it is searched loosely. */
const COMMON = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our '
  + 'shall should so than that the their them then there these they this those to us was we were what when where which who whom why will with would '
  + 'you your about any all each every no not only other some such show tell list give find many much more most last next per').split(' '));

/** A question's terms, common words dropped: at least half must be in a file (Ask's context). */
export const questionTerms = (question: string): string[] => termsOf(question, MAX_QUERY_TERMS * 2).terms.filter((t) => !COMMON.has(t)).slice(0, MAX_QUERY_TERMS);

export interface Passage {
  /** The page, slide or sheet it is from. */
  n: number;
  label: string;
  text: string;
  /** [start, end) of each term found in text. */
  marks: [number, number][];
}

/** Where each of the terms sits in a page: [start, end, term]. */
function hitsIn(text: string, wanted: ReadonlySet<string>): [number, number, string][] {
  const hits: [number, number, string][] = [];
  for (const m of text.matchAll(WORD)) {
    const word = m[0];
    const at = m.index;
    const folded = foldTerm(word);
    if (!CJK.test(folded)) {
      if (wanted.has(folded)) hits.push([at, at + word.length, folded]);
      continue;
    }
    // A CJK run: each pair found, by its place in the original run (one code point each before and after folding, or the whole run).
    const original = [...word];
    const chars = [...folded];
    if (original.length !== chars.length) { if (termsOfWord(word).some((t) => wanted.has(t))) hits.push([at, at + word.length, folded]); continue; }
    let offset = at;
    const offsets = original.map((c) => { const o = offset; offset += c.length; return o; });
    for (let i = 0; i < chars.length - 1; i++) {
      const pair = chars[i]! + chars[i + 1]!;
      if (wanted.has(pair)) hits.push([offsets[i]!, offsets[i + 1]! + original[i + 1]!.length, pair]);
    }
  }
  return hits;
}

/**
 * The best passages of a document for a query: windows of about width characters, each holding as
 * many of its distinct terms as can be found together, at most perFile, best first.
 */
export function passagesOf(pages: readonly { n: number; label: string; text: string }[], terms: readonly string[], options: { perFile: number; width?: number }): Passage[] {
  const width = options.width ?? 320;
  const wanted = new Set(terms);
  const candidates: { score: number; spread: number; passage: Passage }[] = [];
  for (const page of pages) {
    const hits = hitsIn(page.text, wanted);
    if (hits.length === 0) continue;
    const used = new Set<number>();
    for (let i = 0; i < hits.length; i++) {
      if (used.has(i)) continue;
      // The window that starts at this hit: every hit that ends within width of it.
      const inside: number[] = [];
      for (let j = i; j < hits.length && hits[j]![1] - hits[i]![0] <= width; j++) inside.push(j);
      const distinct = new Set(inside.map((j) => hits[j]![2])).size;
      const first = hits[inside[0]!]!;
      const last = hits[inside.at(-1)!]!;
      // Centre the window on its hits, then widen it to word boundaries.
      const slack = Math.max(0, width - (last[1] - first[0]));
      let start = Math.max(0, first[0] - Math.floor(slack / 2));
      let end = Math.min(page.text.length, last[1] + Math.ceil(slack / 2));
      while (start > 0 && start > first[0] - width && /[\p{L}\p{N}]/u.test(page.text[start - 1]!)) start--;
      while (end < page.text.length && end < last[1] + width && /[\p{L}\p{N}]/u.test(page.text[end]!)) end++;
      // Lines joined into one; the marks found again in the text as shown.
      const text = page.text.slice(start, end).trim().replace(/\s*\n\s*/g, ' ');
      const marks = hitsIn(text, wanted).map(([a, b]) => [a, b] as [number, number]);
      inside.forEach((j) => used.add(j));
      candidates.push({ score: distinct * 1000 + inside.length, spread: last[1] - first[0], passage: { n: page.n, label: page.label, text, marks } });
    }
  }
  return candidates.sort((a, b) => b.score - a.score || a.spread - b.spread || a.passage.n - b.passage.n).slice(0, options.perFile).map((c) => c.passage);
}
