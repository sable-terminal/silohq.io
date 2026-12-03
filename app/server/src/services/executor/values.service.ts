// Values as the engine compares them: a source's field value typed by the ontology
// property it maps to, compared in that type, and shown under the reader's field policy.
//
// - Numbers compare as numbers, dates as calendar dates (YYYY-MM-DD), timestamps as
//   instants (a value with no offset is the mapping's source time zone, else UTC), text by
//   code point, booleans false before true. A date may be written YYYYMMDD (D409).
// - Coded fields go through the mapping's declared value map.
// - Masked values keep at most the last four characters of text; redacted values are gone.
//   Neither is ever filtered, sorted, grouped or measured (the planner refuses that).

import type { z } from 'zod';
import type { FilterOp } from '../../contracts/connect/manifest.contract.ts';
import type { DataType, propertyMappingView } from '../../contracts/ontology/manifest.contract.ts';
import type { FilterValue, Scalar } from '../planner/decompose.service.ts';
import { spatialMatch, spatialOperand } from '../../utils/spatialFilter.util.ts';

type Mapping = z.infer<typeof propertyMappingView>;
export type Json = z.core.util.JSONType;

const OFFSET = /(Z|[+-]\d{2}:?\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}/;
const BASIC_DATE = /^(\d{4})(\d{2})(\d{2})$/;

/** The zone's wall time as an instant: the offset that zone had then. */
function wallToInstant(text: string, timeZone: string): number {
  const guess = Date.parse(`${text.replace(' ', 'T')}Z`);
  const offset = (at: number) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(at));
    const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(at / 1000) * 1000;
  };
  const first = guess - offset(guess);
  return guess - offset(first);
}

/** A mapping with nothing declared: a map's values are typed through it. */
const PLAIN: Mapping = { valueMap: null, sourceTimeZone: null } as unknown as Mapping;

/** A source value as the property's type. Unreadable values are empty, never guessed. */
export function typed(raw: unknown, type: DataType, mapping: Mapping, typeParams?: Record<string, unknown>): Json | null {
  if (raw === null || raw === undefined) return null;
  if (mapping.valueMap !== null) {
    const mapped = mapping.valueMap[String(raw)];
    // D409: a code nobody has said the meaning of yet is shown as itself, never as empty (it is asked about at setup).
    if (mapped === undefined) return type === 'enum' && (typeof raw === 'string' || typeof raw === 'number') ? String(raw) : null;
    if (type === 'boolean') return mapped === 'true' ? true : mapped === 'false' ? false : null;
    return mapped;
  }
  switch (type) {
    case 'integer':
    case 'decimal': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
      if (!Number.isFinite(n)) return null;
      return type === 'integer' && !Number.isInteger(n) ? null : n;
    }
    case 'boolean':
      return typeof raw === 'boolean' ? raw : raw === 'true' ? true : raw === 'false' ? false : null;
    case 'date': {
      if (typeof raw !== 'string') return null;
      // D409: ISO 8601's basic form (YYYYMMDD), as older systems keep dates in text; a date not set (zeros) is empty.
      const basic = BASIC_DATE.exec(raw.trim());
      if (basic !== null) {
        const [y, m, d] = [Number(basic[1]), Number(basic[2]), Number(basic[3])];
        const at = new Date(Date.UTC(y, m - 1, d));
        return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? `${basic[1]}-${basic[2]}-${basic[3]}` : null;
      }
      if (!DATE.test(raw)) return null;
      return raw.slice(0, 10);
    }
    case 'timestamp': {
      if (typeof raw !== 'string') return null;
      const instant = OFFSET.test(raw) ? Date.parse(raw)
        : mapping.sourceTimeZone !== null ? wallToInstant(raw, mapping.sourceTimeZone) : Date.parse(`${raw.replace(' ', 'T')}${DATE.test(raw) && raw.length === 10 ? 'T00:00:00' : ''}Z`);
      return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
    }
    case 'string':
    case 'enum':
    // D311: a time series' value is the name of its series.
    case 'timeseries':
      return typeof raw === 'object' ? null : String(raw);
    // D317: text keys to values of one type; JSON text read as its object; a value not of the type left out, never guessed.
    case 'map': {
      let object: unknown = raw;
      if (typeof raw === 'string') { try { object = JSON.parse(raw); } catch { return null; } }
      if (object === null || typeof object !== 'object' || Array.isArray(object)) return null;
      const values = typeof typeParams?.['values'] === 'string' ? typeParams['values'] as DataType : undefined;
      const out: Record<string, Json> = {};
      for (const [k, v] of Object.entries(object as Record<string, unknown>)) {
        const value = values === undefined ? (v !== null && typeof v === 'object' ? null : (v as Json)) : typed(v, values, PLAIN);
        if (value !== null) out[k] = value;
      }
      return out;
    }
    default:
      return raw as Json;
  }
}

/** Order within one type; empty values are handled by the caller (they sort last). */
export function compareTyped(a: Json, b: Json, type: DataType): number {
  if (type === 'timestamp') return Date.parse(a as string) - Date.parse(b as string);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** A decided value against a filter. Empty values match only is_null. */
export function satisfies(value: Json | null, op: FilterOp, operand: FilterValue, type: DataType): boolean {
  if (op === 'is_null') return value === null;
  if (op === 'is_not_null') return value !== null;
  if (value === null) return false;
  const cmp = (o: Scalar) => compareTyped(value, o as Json, type);
  switch (op) {
    case 'eq': return cmp(operand as Scalar) === 0;
    case 'ne': return cmp(operand as Scalar) !== 0;
    case 'lt': return cmp(operand as Scalar) < 0;
    case 'lte': return cmp(operand as Scalar) <= 0;
    case 'gt': return cmp(operand as Scalar) > 0;
    case 'gte': return cmp(operand as Scalar) >= 0;
    case 'in': return (operand as Scalar[]).some((o) => cmp(o) === 0);
    // D399: a list is any of its alternatives.
    case 'contains': return typeof value === 'string' && alternatives(operand).some((o) => value.includes(String(o)));
    case 'search': return alternatives(operand).some((o) => hasWords(value, o));
    case 'starts_with': return typeof value === 'string' && alternatives(operand).some((o) => value.startsWith(String(o)));
    case 'within_distance': case 'within': case 'intersects': case 'in_bbox': {
      const checked = spatialOperand(op, operand);
      return typeof checked !== 'string' && spatialMatch(value, checked);
    }
  }
}

/** Values two systems agree on are equal as JSON. */
export const sameValue = (a: Json, b: Json): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A masked value: at most the last four characters of text; other types show nothing. */
export function masked(value: Json | null): Json | null {
  if (value === null) return null;
  const text = typeof value === 'string' ? value : null;
  if (text === null) return null;
  return text.length <= 4 ? '****' : `****${text.slice(-4)}`;
}

/** D380: a search's stand-in where a read is checked after the source answered it: every word, any case. */
const alternatives = (operand: unknown): unknown[] => (Array.isArray(operand) ? operand : [operand]);

/** One of a word, as English writes the many (bolts, boxes, batteries): what a search for the many also finds (D413). */
export function singularOf(word: string): string {
  if (word.length <= 3) return word;
  if (/[^aeiou]ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (/[^su]s$/.test(word)) return word.slice(0, -1);
  return word;
}

export function hasWords(value: unknown, words: unknown): boolean {
  if (typeof value !== 'string') return false;
  const text = value.toLowerCase();
  // D413: "bolts" finds "M6 titanium bolt": each word as written, or one of it.
  return String(words).toLowerCase().split(/\s+/).filter((w) => w !== '').every((w) => text.includes(w) || text.includes(singularOf(w)));
}
