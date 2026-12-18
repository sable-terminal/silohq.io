// Joins already written down (C.H.A.O.S stage 7, ENG-643; v1.2 item 3): the equality joins a SQL statement makes between
// tables (a view, a report's query, a query someone ran, an integration's mapping), read deterministically from its text.
// Structure only: which table's column is joined to which; a literal value in the text is never kept, and the text is
// dropped by the caller once read. No model is in it; a join written down is a candidate the values must still prove.
//
// Read: FROM and JOIN with their aliases (and schema-qualified names, quoted or not), ON and WHERE conditions of the form
// a.x = b.y between two tables, USING (x), comma joins, and subqueries, each in its own scope (an alias resolves to the
// nearest table of that name outward, as correlated subqueries do). Not read: joins through expressions or functions
// (upper(a.x) = b.y), conditions on unqualified columns, and anything after a parse it cannot follow (it says so).

export interface ColumnRef { schema: string | null; table: string; column: string }
export interface WrittenJoin { left: ColumnRef; right: ColumnRef }

type Token = { kind: 'word' | 'quoted' | 'symbol' | 'literal'; text: string };

const KEYWORDS = new Set([
  'select', 'from', 'join', 'inner', 'left', 'right', 'full', 'outer', 'cross', 'natural', 'on', 'using', 'where', 'group', 'order', 'having', 'limit',
  'union', 'intersect', 'except', 'as', 'and', 'or', 'not', 'in', 'is', 'null', 'by', 'with', 'lateral', 'offset', 'fetch', 'window', 'qualify', 'into',
  'values', 'set', 'update', 'delete', 'insert', 'create', 'view', 'replace', 'table', 'distinct', 'all', 'case', 'when', 'then', 'else', 'end', 'top',
]);

/** The statement's tokens (pure): words, quoted identifiers, symbols; strings and numbers as literals, never kept. */
export function tokens(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i += 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const end = sql.indexOf('*/', i + 2); i = end < 0 ? sql.length : end + 2; continue; }
    if (c === '\'') {
      // A string literal: skipped whole (doubled quotes inside it), its value never read.
      i += 1;
      while (i < sql.length) { if (sql[i] === '\'' && sql[i + 1] === '\'') { i += 2; continue; } if (sql[i] === '\'') break; i += 1; }
      i += 1;
      out.push({ kind: 'literal', text: '' });
      continue;
    }
    if (c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      let name = '';
      while (j < sql.length) { if (sql[j] === close && sql[j + 1] === close) { name += close; j += 2; continue; } if (sql[j] === close) break; name += sql[j]; j += 1; }
      out.push({ kind: 'quoted', text: name });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) { while (i < sql.length && /[0-9.eE]/.test(sql[i]!)) i += 1; out.push({ kind: 'literal', text: '' }); continue; }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < sql.length && /[A-Za-z0-9_$#@]/.test(sql[j]!)) j += 1;
      out.push({ kind: 'word', text: sql.slice(i, j) });
      i = j;
      continue;
    }
    if ((c === '<' || c === '>' || c === '!') && sql[i + 1] === '=') { out.push({ kind: 'symbol', text: c + '=' }); i += 2; continue; }
    if (c === ':' && sql[i + 1] === ':') { out.push({ kind: 'symbol', text: '::' }); i += 2; continue; }
    out.push({ kind: 'symbol', text: c });
    i += 1;
  }
  return out;
}

const isName = (t: Token | undefined): boolean => t !== undefined && (t.kind === 'quoted' || (t.kind === 'word' && !KEYWORDS.has(t.text.toLowerCase())));
const nameOf = (t: Token): string => (t.kind === 'quoted' ? t.text : t.text);
const keyword = (t: Token | undefined, ...words: string[]): boolean => t !== undefined && t.kind === 'word' && words.includes(t.text.toLowerCase());

interface Scope { parent: Scope | undefined; tables: Map<string, { schema: string | null; table: string }>; order: { schema: string | null; table: string; alias: string }[] }

/**
 * The equality joins between tables a statement writes (pure). `unread` says a statement could not be followed, so it is
 * counted, never half-read into a wrong join.
 */
export function joinsOf(sql: string): { joins: WrittenJoin[]; unread: boolean } {
  let ts: Token[];
  try {
    ts = tokens(sql);
  } catch {
    return { joins: [], unread: true };
  }
  const joins: WrittenJoin[] = [];
  const pending: { scope: Scope; left: string[]; right: string[] }[] = [];
  const usings: { scope: Scope; leftAlias: string; rightAlias: string; columns: string[] }[] = [];
  const root: Scope = { parent: undefined, tables: new Map(), order: [] };
  const stack: { scope: Scope; depth: number }[] = [{ scope: root, depth: 0 }];
  let depth = 0;
  let clause: 'none' | 'from' | 'on' | 'where' = 'none';
  const scope = () => stack[stack.length - 1]!.scope;

  /** A dotted name starting at i: [parts], and the index after it. */
  const dotted = (i: number): { parts: string[]; next: number } | undefined => {
    if (!isName(ts[i]) && ts[i]?.kind !== 'quoted' && ts[i]?.kind !== 'word') return undefined;
    const parts = [nameOf(ts[i]!)];
    let j = i + 1;
    while (ts[j]?.text === '.' && (ts[j + 1]?.kind === 'word' || ts[j + 1]?.kind === 'quoted')) { parts.push(nameOf(ts[j + 1]!)); j += 2; }
    return { parts, next: j };
  };

  for (let i = 0; i < ts.length; i += 1) {
    const t = ts[i]!;
    if (t.text === '(') {
      depth += 1;
      if (keyword(ts[i + 1], 'select', 'with')) {
        stack.push({ scope: { parent: scope(), tables: new Map(), order: [] }, depth });
        clause = 'none';
      }
      continue;
    }
    if (t.text === ')') {
      if (stack.length > 1 && stack[stack.length - 1]!.depth === depth) {
        stack.pop();
        // A subquery's alias names no table: its columns are not a table's.
        let j = i + 1;
        if (keyword(ts[j], 'as')) j += 1;
        if (isName(ts[j])) i = j;
        clause = 'from';
      }
      depth -= 1;
      continue;
    }
    if (keyword(t, 'select')) { clause = 'none'; continue; }
    if (keyword(t, 'from', 'join')) {
      clause = 'from';
      // A table and its alias (FROM x.y AS z, JOIN "y" z); a subquery is handled by its parenthesis.
      const ref = dotted(i + 1);
      if (ref === undefined || !isName(ts[i + 1])) continue;
      let j = ref.next;
      if (keyword(ts[j], 'as')) j += 1;
      const table = ref.parts[ref.parts.length - 1]!;
      const schema = ref.parts.length > 1 ? ref.parts[ref.parts.length - 2]! : null;
      const alias = isName(ts[j]) ? nameOf(ts[j]!) : table;
      const s = scope();
      const previous = s.order[s.order.length - 1];
      s.tables.set(alias.toLowerCase(), { schema, table });
      s.order.push({ schema, table, alias });
      if (isName(ts[j])) j += 1;
      // USING (a, b): the same-named columns of this table and the one before it.
      if (keyword(ts[j], 'using') && ts[j + 1]?.text === '(' && previous !== undefined) {
        const columns: string[] = [];
        let k = j + 2;
        while (k < ts.length && ts[k]!.text !== ')') { if (isName(ts[k])) columns.push(nameOf(ts[k]!)); k += 1; }
        usings.push({ scope: s, leftAlias: previous.alias, rightAlias: alias, columns });
        i = k;
        continue;
      }
      i = j - 1;
      continue;
    }
    if (t.text === ',' && clause === 'from') {
      // A comma join: another table in the FROM list.
      const ref = dotted(i + 1);
      if (ref === undefined || !isName(ts[i + 1])) continue;
      let j = ref.next;
      if (keyword(ts[j], 'as')) j += 1;
      const table = ref.parts[ref.parts.length - 1]!;
      const schema = ref.parts.length > 1 ? ref.parts[ref.parts.length - 2]! : null;
      const alias = isName(ts[j]) ? nameOf(ts[j]!) : table;
      scope().tables.set(alias.toLowerCase(), { schema, table });
      scope().order.push({ schema, table, alias });
      i = (isName(ts[j]) ? j + 1 : j) - 1;
      continue;
    }
    if (keyword(t, 'on')) { clause = 'on'; continue; }
    if (keyword(t, 'where', 'having')) { clause = 'where'; continue; }
    if (keyword(t, 'group', 'order', 'limit', 'union', 'intersect', 'except')) { clause = 'none'; continue; }
    // a.x = b.y, in a join or a WHERE: two qualified columns, neither inside an expression.
    if ((clause === 'on' || clause === 'where') && t.text === '=' && ts[i - 1] !== undefined && ts[i + 1] !== undefined) {
      const left = backDotted(ts, i - 1);
      const right = dotted(i + 1);
      if (left === undefined || right === undefined || left.parts.length < 2 || right.parts.length < 2) continue;
      // Not inside an expression: no operator beside either side, and neither side an argument of a function.
      const before = ts[left.start - 1];
      const after = ts[right.next];
      const operator = (x: Token | undefined) => x !== undefined && x.kind === 'symbol' && ['+', '-', '*', '/', '|', '%', '::'].includes(x.text);
      if (operator(before) || operator(after)) continue;
      if (before?.text === '(' && (ts[left.start - 2]?.kind === 'word' || ts[left.start - 2]?.kind === 'quoted') && !keyword(ts[left.start - 2], 'on', 'where', 'and', 'or', 'not', 'having')) continue;
      pending.push({ scope: scope(), left: left.parts, right: right.parts });
    }
  }

  const resolve = (s: Scope, qualifier: string[]): { schema: string | null; table: string } | undefined => {
    const name = qualifier[qualifier.length - 1]!.toLowerCase();
    for (let at: Scope | undefined = s; at !== undefined; at = at.parent) {
      const found = at.tables.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  for (const p of pending) {
    const l = resolve(p.scope, p.left.slice(0, -1));
    const r = resolve(p.scope, p.right.slice(0, -1));
    if (l === undefined || r === undefined) continue;
    if (l.table.toLowerCase() === r.table.toLowerCase() && (l.schema ?? '').toLowerCase() === (r.schema ?? '').toLowerCase()
      && p.left[p.left.length - 1]!.toLowerCase() === p.right[p.right.length - 1]!.toLowerCase()) continue;
    joins.push({ left: { ...l, column: p.left[p.left.length - 1]! }, right: { ...r, column: p.right[p.right.length - 1]! } });
  }
  for (const u of usings) {
    const l = u.scope.tables.get(u.leftAlias.toLowerCase());
    const r = u.scope.tables.get(u.rightAlias.toLowerCase());
    if (l === undefined || r === undefined) continue;
    for (const c of u.columns) joins.push({ left: { ...l, column: c }, right: { ...r, column: c } });
  }
  return { joins: dedupe(joins), unread: depth !== 0 };
}

/** A dotted name ending at i, read backwards. */
function backDotted(ts: Token[], i: number): { parts: string[]; start: number } | undefined {
  const t = ts[i];
  if (t === undefined || (t.kind !== 'word' && t.kind !== 'quoted') || (t.kind === 'word' && KEYWORDS.has(t.text.toLowerCase()))) return undefined;
  const parts = [t.text];
  let j = i - 1;
  while (ts[j]?.text === '.' && (ts[j - 1]?.kind === 'word' || ts[j - 1]?.kind === 'quoted')) { parts.unshift(ts[j - 1]!.text); j -= 2; }
  return { parts, start: j + 1 };
}

const keyOf = (c: ColumnRef) => `${(c.schema ?? '').toLowerCase()}.${c.table.toLowerCase()}.${c.column.toLowerCase()}`;

/** Each join once, whichever way round it was written. */
function dedupe(joins: readonly WrittenJoin[]): WrittenJoin[] {
  const seen = new Set<string>();
  const out: WrittenJoin[] = [];
  for (const j of joins) {
    const k = [keyOf(j.left), keyOf(j.right)].sort().join('=');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(j);
  }
  return out;
}
