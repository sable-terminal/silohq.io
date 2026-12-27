// The few questions Silo asks first (C.H.A.O.S ENG-800, pure): of the names it settled itself or that wait on a person,
// those whose answer teaches it most. A question is worth asking where Silo is unsure (a name or a reading nothing in the
// records could check, or one waiting) and where its answer decides much: the links listed under it, the other questions
// sharing its name, and (for a No, which teaches Silo the system holds others' look-alike codes) the unchecked links in
// the same systems. Taken in turn for its two purposes, catching a mistake and learning a name; at most one question for
// each name and two for each kind of record, so the few cover the estate.
// Names, counts and keys only.

/** What the ranking reads of one name in one question. */
export interface AskCandidate {
  /** Its question: the key the fields hold. */
  target: string;
  name: string;
  /** The links listed under it, and the systems holding them. */
  links: number;
  holders: readonly string[];
  /** Waiting on a person's word, or settled by Silo; settled, on what and whether its records could have said otherwise. */
  waiting: boolean;
  basis?: 'names' | 'behaviour' | 'learned' | 'ai' | undefined;
  checked?: boolean | undefined;
  /** Silo's AI read it as naming the record (yes, unsure, or no), where it read it. */
  ai?: { names: boolean; sure: boolean } | undefined;
  /** Its records contradicted it. */
  contradicted?: boolean | undefined;
}

/** How many questions Silo asks first: enough to learn the estate's patterns, few enough to answer at setup. */
export const ASK_FIRST = 5;

/**
 * How unsure Silo is of a name (pure): 0 where its records settled or checked it (nothing to learn by asking); 4 where
 * it is used and nothing could check it (a wrong one gives wrong answers until someone looks: the first to ask about);
 * 3 where it waits with no reading either way; 2 where it waits with a reading (the AI's yes or no) to confirm; 1 where
 * its records contradicted it (they already say why it waits). Waiting costs answers; used unchecked can cost the truth.
 */
export function unsureOf(c: AskCandidate): number {
  if (!c.waiting) return c.basis === 'behaviour' || c.checked === true ? 0 : 4;
  if (c.contradicted === true) return 1;
  if (c.ai === undefined || (c.ai.names && !c.ai.sure)) return 3;
  return 2;
}

/** The ranks of the questions Silo asks first (pure): index of the candidate to its rank from 1; the rest are not asked first. */
export function askFirst(candidates: readonly AskCandidate[], k = ASK_FIRST): Map<number, number> {
  const byName = new Map<string, number>();
  for (const c of candidates) byName.set(c.name.toLowerCase(), (byName.get(c.name.toLowerCase()) ?? 0) + 1);
  // The links in each system that a No there would hold back: used, and nothing could check them.
  const uncheckedIn = new Map<string, number>();
  for (const c of candidates) {
    if (c.waiting || c.basis === 'behaviour' || c.checked === true) continue;
    for (const h of c.holders) uncheckedIn.set(h, (uncheckedIn.get(h) ?? 0) + c.links);
  }
  const scored = candidates.map((c, i) => {
    const unsure = unsureOf(c);
    // Reach: the links it decides; the other questions with its name (a name that recurs teaches most, here and later);
    // and, for a No, the unchecked links it would hold back in the same systems.
    const reach = c.links + 2 * (byName.get(c.name.toLowerCase())! - 1) + c.holders.reduce((n, h) => n + (uncheckedIn.get(h) ?? 0), 0) - (c.waiting ? 0 : c.links);
    return { i, c, score: unsure * (1 + Math.log2(1 + Math.max(0, reach))) };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
  // Two purposes, taken in turn: to catch a mistake (a link used that nothing could check: its answer protects the answers
  // using it) and to learn (a link waiting: its answer teaches Silo the name, which recurs in this estate and the systems
  // connected later). A Yes about a link Silo already uses teaches it little for later systems, so neither crowds out the other.
  const risk = scored.filter((x) => !x.c.waiting);
  const learn = scored.filter((x) => x.c.waiting);
  const out = new Map<number, number>();
  const names = new Set<string>();
  const perTarget = new Map<string, number>();
  const take = (list: typeof scored): boolean => {
    for (const x of list) {
      const name = x.c.name.toLowerCase();
      if (out.has(x.i) || names.has(name) || (perTarget.get(x.c.target) ?? 0) >= 2) continue;
      names.add(name);
      perTarget.set(x.c.target, (perTarget.get(x.c.target) ?? 0) + 1);
      out.set(x.i, out.size + 1);
      return true;
    }
    return false;
  };
  for (let turn = 0; out.size < k; turn += 1) {
    const first = turn % 2 === 0 ? risk : learn;
    if (!take(first) && !take(first === risk ? learn : risk)) break;
  }
  return out;
}
