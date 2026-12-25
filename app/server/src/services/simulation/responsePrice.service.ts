// A possible response, priced (ENG-562), the pure part: each of the organisation's metrics (D423) worked
// out again with a branch's staged changes laid over the records they touch, from the metric's value now
// over everything and the touched records as they stand. No I/O, and nothing estimated: where the value
// with the response cannot be known from these alone, it says why instead.
//
// A record counts towards a metric when it meets the metric's conditions (its `where`), compared as the
// engine compares values (numbers as numbers, dates as dates, text by code point; an empty value meets
// only is_null). With V the value now over everything and N how many values it measured:
//   count            V + (records meeting it after) - (before)
//   sum              V + (their values after) - (before)
//   avg              (V*N + values after - before) / (N + values after - before, counted)
//   share            part and whole each moved by the records entering and leaving them
//   min, max         the touched values after, against V, where a touched record did not hold V;
//                    where one did and nothing after reaches V, the rest decide it: not priced
// A custom Action's effect is known only once it runs, so a metric it could move is not priced; nor
// is one the reader may not work out whole, nor a total that could not be added up now.

import type { DataType } from '../../contracts/ontology/manifest.contract.ts';

export type MetricOp = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'in' | 'is_null' | 'is_not_null';
export type Measure = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'share';

/** A condition by property API name, with the property's type. */
export interface PricedCondition {
  property: string;
  dataType: DataType;
  op: MetricOp;
  value?: string | number | boolean | readonly (string | number)[];
}

export interface PricedMetric {
  id: string;
  objectTypeId: string;
  measure: Measure;
  /** The measured property (count may have one: its values, counted). */
  property: { apiName: string; dataType: DataType } | null;
  where: readonly PricedCondition[];
  share: readonly PricedCondition[];
  better: 'higher' | 'lower';
}

/** The metric now, over everything, as the reader: its value, and how many values it measured (a share: its whole). */
export interface MeasuredNow {
  value: number | null;
  counted: number | null;
  refused: string | null;
}

/** One record a response changes: as it stands (null: created) and as it would be (null: deleted). */
export interface RecordChange {
  objectTypeId: string;
  before: Readonly<Record<string, unknown>> | null;
  after: Readonly<Record<string, unknown>> | null;
  /** A custom Action's: what it writes is known only once it runs. */
  unknown: boolean;
}

export interface Price {
  now: number | null;
  withResponse: number | null;
  /** withResponse - now, where both are known. */
  change: number | null;
  verdict: 'better' | 'worse' | 'unchanged' | null;
  /** Records of the metric's type the response changes. */
  records: number;
  unpriced: string | null;
}

const EPSILON = 1e-9;

/** A value as the engine compares it, by the property's type; null where it is empty or unreadable. */
function comparable(raw: unknown, type: DataType): number | string | boolean | null {
  if (raw === null || raw === undefined || raw === '') return null;
  switch (type) {
    case 'integer':
    case 'decimal': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
      return Number.isFinite(n) ? n : null;
    }
    case 'boolean':
      return raw === true || raw === 'true' ? true : raw === false || raw === 'false' ? false : null;
    case 'date':
      return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
    case 'timestamp': {
      const t = typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
      return Number.isFinite(t) ? t : null;
    }
    default:
      return typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : null;
  }
}

function order(a: number | string | boolean, b: number | string | boolean): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const [x, y] = [String(a), String(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Whether a record meets one condition. */
export function meets(record: Readonly<Record<string, unknown>>, c: PricedCondition): boolean {
  const value = comparable(record[c.property], c.dataType);
  if (c.op === 'is_null') return value === null;
  if (c.op === 'is_not_null') return value !== null;
  if (value === null || c.value === undefined) return false;
  if (c.op === 'in') {
    const list = Array.isArray(c.value) ? c.value : [c.value];
    return list.some((x) => {
      const operand = comparable(x, c.dataType);
      return operand !== null && order(value, operand) === 0;
    });
  }
  const operand = comparable(c.value, c.dataType);
  if (operand === null) return false;
  const d = order(value, operand);
  switch (c.op) {
    case 'eq': return d === 0;
    case 'ne': return d !== 0;
    case 'lt': return d < 0;
    case 'lte': return d <= 0;
    case 'gt': return d > 0;
    case 'gte': return d >= 0;
    default: return false;
  }
}

const meetsAll = (record: Readonly<Record<string, unknown>> | null, cs: readonly PricedCondition[]) => record !== null && cs.every((c) => meets(record, c));

/** The measured value of a record, as a number (dates and instants as the engine measures them: milliseconds). */
function measured(record: Readonly<Record<string, unknown>> | null, property: PricedMetric['property']): number | null {
  if (record === null || property === null) return null;
  const v = comparable(record[property.apiName], property.dataType);
  if (typeof v === 'number') return v;
  if (property.dataType === 'date' && typeof v === 'string') return Date.parse(`${v}T00:00:00Z`);
  return null;
}

/** The metric with the response's changes laid over the records they touch. */
export function priceMetric(metric: PricedMetric, now: MeasuredNow, changes: readonly RecordChange[]): Price {
  const mine = changes.filter((c) => c.objectTypeId === metric.objectTypeId);
  const base = { now: now.value, records: mine.length };
  const unpriced = (why: string): Price => ({ ...base, withResponse: null, change: null, verdict: null, unpriced: why });
  if (now.refused !== null) return unpriced(now.refused);
  if (mine.length === 0) return { ...base, withResponse: now.value, change: now.value === null ? null : 0, verdict: now.value === null ? null : 'unchanged', unpriced: null };
  if (mine.some((c) => c.unknown)) return unpriced('a custom Action changes these records, and what it writes is known only once it runs');

  const V = now.value;
  const N = now.counted;
  let next: number | null;
  const inBefore = (c: RecordChange) => meetsAll(c.before, metric.where);
  const inAfter = (c: RecordChange) => meetsAll(c.after, metric.where);
  const valuesIn = (pick: 'before' | 'after') => mine.flatMap((c) => {
    if (!(pick === 'before' ? inBefore(c) : inAfter(c))) return [];
    const v = measured(c[pick], metric.property);
    return v === null ? [] : [v];
  });
  const total = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

  switch (metric.measure) {
    case 'count': {
      // A count of a property counts its values; of the records, each one meeting the conditions.
      const property = metric.property;
      const counted = (pick: 'before' | 'after') => mine.filter((c) => (pick === 'before' ? inBefore(c) : inAfter(c))
        && (property === null || comparable(c[pick]![property.apiName], property.dataType) !== null)).length;
      next = (V ?? 0) + counted('after') - counted('before');
      break;
    }
    case 'sum': {
      if (V === null && (N ?? 0) > 0) return unpriced('it could not be added up now (amounts in more than one currency)');
      const [before, after] = [valuesIn('before'), valuesIn('after')];
      next = V === null && after.length === 0 ? null : (V ?? 0) + total(after) - total(before);
      break;
    }
    case 'avg': {
      if (N === null) return unpriced('how many values it averages could not be read');
      if (V === null && N > 0) return unpriced('it could not be averaged now (amounts in more than one currency)');
      const [before, after] = [valuesIn('before'), valuesIn('after')];
      const n = N + after.length - before.length;
      next = n <= 0 ? null : ((V ?? 0) * N + total(after) - total(before)) / n;
      break;
    }
    case 'share': {
      if (N === null) return unpriced('how many records it is a share of could not be read');
      const part = N === 0 || V === null ? 0 : Math.round((V / 100) * N);
      const inPart = (r: Readonly<Record<string, unknown>> | null) => meetsAll(r, metric.where) && meetsAll(r, metric.share);
      const wholeAfter = N + mine.filter(inAfter).length - mine.filter(inBefore).length;
      const partAfter = part + mine.filter((c) => inPart(c.after)).length - mine.filter((c) => inPart(c.before)).length;
      next = wholeAfter <= 0 ? null : (partAfter / wholeAfter) * 100;
      break;
    }
    case 'min':
    case 'max': {
      const beyond = (a: number, b: number) => (metric.measure === 'max' ? a > b : a < b);
      const extreme = (xs: readonly number[]) => xs.reduce((a, b) => (beyond(b, a) ? b : a));
      const [before, after] = [valuesIn('before'), valuesIn('after')];
      if (V === null) {
        if ((N ?? 0) > 0) return unpriced('it could not be read now (amounts in more than one currency)');
        next = after.length === 0 ? null : extreme(after);
        break;
      }
      const heldIt = before.some((b) => Math.abs(b - V) < EPSILON);
      const reached = after.length > 0 && !beyond(V, extreme(after));
      if (!heldIt) next = after.length === 0 ? V : extreme([V, ...after]);
      else if (reached) next = extreme(after);
      else return unpriced(`a record it changes holds the ${metric.measure === 'max' ? 'highest' : 'lowest'} value now, and what comes after it depends on records it does not change`);
      break;
    }
  }

  const change = V === null || next === null ? null : next - V;
  const verdict = change === null ? null : Math.abs(change) < EPSILON ? 'unchanged' as const
    : (change > 0) === (metric.better === 'higher') ? 'better' as const : 'worse' as const;
  return { ...base, withResponse: next, change, verdict, unpriced: null };
}

/** An ISO 8601 duration in seconds ("P1DT2H" is 93600); null where it is not one. */
export function durationSeconds(iso: string): number | null {
  const m = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (m === null || iso === 'P' || iso.endsWith('T')) return null;
  const [w, d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0));
  return w! * 604_800 + d! * 86_400 + h! * 3_600 + min! * 60 + s!;
}
