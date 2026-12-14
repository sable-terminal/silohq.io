// A Warehouse aggregate counted over the rows of a table kept in the organisation's own store
// (ENG-587): the same answer, row for row, as the warehouse generator's aggregateCurrent gives in
// BigQuery, with the engine's rules for disputes (generator/warehouse.generator.ts):
// - filters in order: an object whose first filter not met is disputed is left out and counted
//   (state 'filter'); one meeting every filter is kept;
// - a kept object with a disputed group key is left out of the groups and counted ('key'); the
//   rest are grouped ('ok');
// - each measure over its non-null values, with their count; sums, minima and maxima as JSON text;
// - per column counted, its non-null and disputed values;
// - across one link (D116): each group's distinct linked objects, each counted once per group.
// The rows come from one bounded read (store.service.ts); the caller declines past it.

import { jsonText, type AggregateInput, type WarehouseRow } from './store.service.ts';
import { ID_COLUMN, type AcrossLink, type AggregateOp, type ColumnType } from './generator/warehouse.generator.ts';

type Row = Record<string, unknown>;

/** Two values of a column's type compared as the warehouse compares them; JSON by its text. */
export function compareAs(a: unknown, b: unknown, type: ColumnType): number {
  switch (type) {
    case 'INT64': case 'NUMERIC': return Number(a) - Number(b);
    case 'BOOL': return Number(a === true || a === 'true') - Number(b === true || b === 'true');
    case 'TIMESTAMP': return Date.parse(String(a)) - Date.parse(String(b));
    case 'STRING': case 'DATE': {
      const x = String(a);
      const y = String(b);
      return x < y ? -1 : x > y ? 1 : 0;
    }
    default: {
      const x = JSON.stringify(a);
      const y = JSON.stringify(b);
      return x < y ? -1 : x > y ? 1 : 0;
    }
  }
}

/** Whether a value meets a filter; null meets nothing but is_null (SQL's unknown, as false). */
function meets(value: unknown, disputed: boolean, op: AggregateOp, target: unknown, type: ColumnType): boolean {
  if (op === 'is_null') return (value === null || value === undefined) && !disputed;
  if (value === null || value === undefined) return false;
  if (op === 'not_null') return true;
  if (op === 'in') return (target as unknown[]).some((t) => t !== null && compareAs(value, t, type) === 0);
  if (target === null || target === undefined) return false;
  const c = compareAs(value, target, type);
  return { eq: c === 0, neq: c !== 0, lt: c < 0, lte: c <= 0, gt: c > 0, gte: c >= 0 }[op];
}

/** One measure's running value over a group: its non-null values, counted, summed, distinct, least and greatest. */
class Measure {
  n = 0;
  sum = 0;
  distinct = new Set<string>();
  min: unknown = null;
  max: unknown = null;
  readonly type: ColumnType;

  constructor(type: ColumnType) {
    this.type = type;
  }

  add(value: unknown): void {
    if (value === null || value === undefined) return;
    this.n += 1;
    this.sum += Number(value);
    this.distinct.add(JSON.stringify(value));
    if (this.min === null || compareAs(value, this.min, this.type) < 0) this.min = value;
    if (this.max === null || compareAs(value, this.max, this.type) > 0) this.max = value;
  }

  /** The measure's value column as the generator writes it; undefined for a plain count, which has none. */
  value(fn: AggregateInput['measures'][number]['fn']): unknown {
    switch (fn) {
      case 'count': return undefined;
      case 'count_distinct': return this.distinct.size;
      case 'sum': case 'avg': return this.n === 0 ? 'null' : JSON.stringify(this.sum);
      case 'min': return jsonText(this.min, this.type);
      case 'max': return jsonText(this.max, this.type);
    }
  }
}

export interface Linked {
  links: Row[];
  targets: Row[];
  typeOf: (column: string) => ColumnType;
}

export function aggregateKept(rows: readonly Row[], input: AggregateInput, typeOf: (column: string) => ColumnType, linked?: Linked, across?: AcrossLink)
  : WarehouseRow[] {
  const disputed = (row: Row, column: string): boolean => row[`${column}__disputed`] === true;
  interface Group { state: string; keys: string[]; rows: number; measures: Measure[]; values: number[]; disputes: number[]; linked: Map<string, Row> }
  const groups = new Map<string, Group>();
  const kept: { row: Row; group: Group }[] = [];

  for (const row of rows) {
    const met = input.filters.map((f) => meets(row[f.column], disputed(row, f.column), f.op, f.value, f.type));
    const passes = met.every(Boolean);
    // Left out on a dispute: the first filter not met is a disputed one.
    const filterDisputed = input.filters.some((f, i) => disputed(row, f.column) && met.slice(0, i).every(Boolean));
    if (!passes && !filterDisputed) continue;
    const state = filterDisputed ? 'filter' : input.groupBy.some((c) => disputed(row, c)) ? 'key' : 'ok';
    const keys = input.groupBy.map((c) => (state === 'ok' ? jsonText(row[c], typeOf(c)) : 'null'));
    const id = `${state}\u0000${keys.join('\u0001')}`;
    let group = groups.get(id);
    if (group === undefined) {
      group = {
        state, keys, rows: 0, measures: input.measures.map((m) => new Measure(m.column === null ? 'INT64' : typeOf(m.column))),
        values: input.counted.map(() => 0), disputes: input.counted.map(() => 0), linked: new Map(),
      };
      groups.set(id, group);
    }
    group.rows += 1;
    input.measures.forEach((m, i) => { if (m.column !== null) group!.measures[i]!.add(row[m.column]); });
    input.counted.forEach((c, i) => {
      if (row[c] !== null && row[c] !== undefined) group!.values[i]! += 1;
      if (disputed(row, c)) group!.disputes[i]! += 1;
    });
    kept.push({ row, group });
  }

  // Across the link: each group's distinct linked objects.
  if (linked !== undefined && across !== undefined) {
    const near = across.reverse ? 'to_object_id' : 'from_object_id';
    const far = across.reverse ? 'from_object_id' : 'to_object_id';
    const targets = new Map(linked.targets.map((t) => [String(t[ID_COLUMN.name]), t]));
    const byNear = new Map<string, string[]>();
    for (const l of linked.links) {
      const list = byNear.get(String(l[near])) ?? [];
      list.push(String(l[far]));
      byNear.set(String(l[near]), list);
    }
    for (const { row, group } of kept) {
      for (const to of byNear.get(String(row[ID_COLUMN.name])) ?? []) {
        const target = targets.get(to);
        if (target !== undefined) group.linked.set(to, target);
      }
    }
  }

  const ordered = [...groups.values()].sort((a, b) => {
    if (a.state !== b.state) return a.state < b.state ? -1 : 1;
    for (let i = 0; i < a.keys.length; i += 1) if (a.keys[i] !== b.keys[i]) return a.keys[i]! < b.keys[i]! ? -1 : 1;
    return 0;
  }).slice(0, input.limit);

  return ordered.map((g) => {
    const out: WarehouseRow = { _state: g.state, _rows: g.rows };
    g.keys.forEach((k, i) => { out[`_k${i}`] = k; });
    input.measures.forEach((m, i) => {
      if (m.column === null) return;
      const measure = g.measures[i]!;
      out[`_m${i}_n`] = measure.n;
      const value = measure.value(m.fn);
      if (value !== undefined) out[`_m${i}`] = value;
    });
    input.counted.forEach((_, i) => {
      out[`_v${i}`] = g.values[i];
      out[`_w${i}`] = g.disputes[i];
    });
    if (linked !== undefined && across !== undefined) {
      const objects = [...g.linked.values()];
      across.measures.forEach((m, i) => {
        // A group without linked objects has none of these (the left join's nulls).
        if (objects.length === 0) return;
        if (m.column === null) {
          out[`_l${i}`] = objects.length;
          return;
        }
        const measure = new Measure(linked.typeOf(m.column));
        for (const t of objects) measure.add(t[m.column]);
        out[`_l${i}_all`] = objects.length;
        out[`_l${i}_n`] = measure.n;
        const value = measure.value(m.fn);
        if (value !== undefined) out[`_l${i}`] = value;
      });
    }
    return out;
  });
}
