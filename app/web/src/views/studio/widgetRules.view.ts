// The app builder's widget settings (8 Dec 2026, B4), worked out the same way wherever a widget is drawn: a table's
// order and its rows' colours by rule, a metric's format and where it stands against its thresholds, and a chart's
// largest groups. Pure: the widgets draw what these say.

export type Tone = 'danger' | 'warn' | 'ok' | 'info';
export type RowRule = { property: string; op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains'; value: string | number | boolean; tone: Tone; label?: string | undefined };

const comparable = (v: unknown): number | string | boolean | null => (v === null || v === undefined ? null
  : typeof v === 'number' || typeof v === 'boolean' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : String(v));

/** Whether one value meets a rule. A value that is not there meets none (an absent value is never coloured as if it were). */
export function meets(rule: RowRule, raw: unknown): boolean {
  const v = comparable(raw);
  if (v === null) return false;
  const want = comparable(rule.value);
  if (rule.op === 'contains') return String(v).toLowerCase().includes(String(rule.value).toLowerCase());
  if (rule.op === 'eq') return typeof v === 'string' && typeof want === 'string' ? v.toLowerCase() === want.toLowerCase() : v === want;
  if (rule.op === 'neq') return typeof v === 'string' && typeof want === 'string' ? v.toLowerCase() !== want.toLowerCase() : v !== want;
  if (typeof v !== typeof want || typeof v === 'boolean') return false;
  return rule.op === 'gt' ? v > want! : rule.op === 'gte' ? v >= want! : rule.op === 'lt' ? v < want! : v <= want!;
}

/** The first rule a row meets, or none. */
export function rowRule(rules: readonly RowRule[] | undefined, valueOf: (property: string) => unknown): RowRule | undefined {
  return (rules ?? []).find((r) => meets(r, valueOf(r.property)));
}

/** Rows in the order asked, values that are not there last either way. */
export function sortRows<T>(rows: readonly T[], valueOf: (row: T) => unknown, direction: 'asc' | 'desc'): T[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = comparable(valueOf(a));
    const y = comparable(valueOf(b));
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * factor;
    return String(x).localeCompare(String(y), 'en-GB', { numeric: true }) * factor;
  });
}

/** A metric written as the author asked: a number, whole, pounds, or a percentage of 100. */
export function metricText(value: number, format: 'number' | 'integer' | 'money' | 'percent' | undefined, decimals: number | undefined): string {
  const d = format === 'integer' ? 0 : decimals ?? (format === 'money' ? 0 : 2);
  const n = value.toLocaleString('en-GB', { minimumFractionDigits: format === undefined || format === 'number' ? 0 : d, maximumFractionDigits: d });
  return format === 'money' ? `${value < 0 ? '−' : ''}£${n.replace('-', '')}` : format === 'percent' ? `${n}%` : n;
}

/** Where a metric stands against its thresholds: danger, then warn, at or beyond each figure in the direction given. */
export function thresholdTone(value: number, t: { direction: 'above' | 'below'; warn?: number | undefined; danger?: number | undefined } | undefined): 'danger' | 'warn' | undefined {
  if (t === undefined) return undefined;
  const beyond = (limit: number | undefined) => limit !== undefined && (t.direction === 'above' ? value >= limit : value <= limit);
  return beyond(t.danger) ? 'danger' : beyond(t.warn) ? 'warn' : undefined;
}

/** The n largest groups by their first measure; how many were left out, said by the chart. */
export function topGroups<G extends { measures: Record<string, number | null> }>(groups: readonly G[], n: number | undefined): { kept: G[]; left: number } {
  if (n === undefined || groups.length <= n) return { kept: [...groups], left: 0 };
  const first = (g: G) => Object.values(g.measures)[0] ?? Number.NEGATIVE_INFINITY;
  const kept = [...groups].sort((a, b) => first(b) - first(a)).slice(0, n);
  return { kept, left: groups.length - kept.length };
}
