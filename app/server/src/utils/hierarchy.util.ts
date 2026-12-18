// Hierarchies (C.H.A.O.S, ENG-641; the workspace pipeline's traverse): records linked to records of the same kind (a
// bill of materials, a part's parent part), measured from their pairs: how many levels deep the longest path goes and
// how many loops there are. Pure: no I/O; the values passed in live only in the caller's memory.

/** The deepest a hierarchy is walked: a traversal is 1 to this many levels deep, and deeper is said, not walked. */
export const MAX_HIERARCHY_DEPTH = 50;

export interface Hierarchy {
  /** Links in the longest path without a loop, at most MAX_HIERARCHY_DEPTH; deeper says it went past that. */
  levels: number;
  deeper: boolean;
  /** Pairs that close a loop (a part found among its own components). */
  cycles: number;
  /** Distinct records at either end of a pair. */
  records: number;
}

/** The hierarchy that pairs (from, to) make (pure), walked without recursion so a long chain cannot exhaust the stack. */
export function hierarchyOf(pairs: readonly (readonly [string, string])[]): Hierarchy {
  const next = new Map<string, string[]>();
  const records = new Set<string>();
  for (const [from, to] of pairs) {
    records.add(from);
    records.add(to);
    if (from === to) continue;
    next.set(from, [...(next.get(from) ?? []), to]);
  }
  const state = new Map<string, 'open' | 'done'>();
  const depth = new Map<string, number>();
  let cycles = pairs.filter(([from, to]) => from === to).length;
  for (const start of records) {
    if (state.has(start)) continue;
    const stack: { node: string; i: number }[] = [{ node: start, i: 0 }];
    state.set(start, 'open');
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const children = next.get(top.node) ?? [];
      if (top.i < children.length) {
        const child = children[top.i++]!;
        const s = state.get(child);
        if (s === 'open') cycles += 1;
        else if (s === undefined) {
          state.set(child, 'open');
          stack.push({ node: child, i: 0 });
        }
        continue;
      }
      // Every child walked: this record's depth is one more than its deepest child's, loops left out.
      const below = children.map((c) => (state.get(c) === 'done' ? depth.get(c) ?? 0 : -1)).filter((d) => d >= 0);
      depth.set(top.node, Math.min(MAX_HIERARCHY_DEPTH + 1, below.length === 0 ? 0 : 1 + Math.max(...below)));
      state.set(top.node, 'done');
      stack.pop();
    }
  }
  const longest = Math.max(0, ...depth.values());
  return { levels: Math.min(longest, MAX_HIERARCHY_DEPTH), deeper: longest > MAX_HIERARCHY_DEPTH, cycles, records: records.size };
}
