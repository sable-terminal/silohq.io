// A record value as the client shows it (spec 23.4, 23.5, 31): by its property's kind, in
// British English. A disputed value is never resolved here, an empty one is a dash, and one no
// system could be asked about says so rather than looking empty.

import { formatAmount } from './format.util.ts';

const numbers = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 6 });
const dates = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const moments = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export type DataType = 'array' | 'boolean' | 'date' | 'decimal' | 'duration' | 'enum' | 'geopoint' | 'geoshape' | 'integer' | 'map' | 'money' | 'string' | 'struct' | 'timeseries' | 'timestamp';
export type ValueState = 'declared' | 'agreed' | 'only' | 'disputed' | 'empty' | 'unchecked';

/**
 * D388: a value in an answer as people read it: where its column points at other objects (an order's supplier), the title
 * of the one it points at ("Acme Ltd", never "s01"); else the value by its kind.
 */
export function columnValue(column: ShownColumn | undefined, value: unknown, row?: Record<string, unknown>): string {
  if ((typeof value === 'string' || typeof value === 'number') && column?.references?.titles[String(value)] !== undefined) return column.references.titles[String(value)]!;
  // D401: an amount in its currency, the column's own or the one its row holds.
  const code = typeof value === 'number' ? currencyOf(column?.currency, row) : undefined;
  return code !== undefined ? formatAmount(value as number, code) : formatValue(column?.dataType as DataType | undefined, value);
}

/** A column of an answer as a value is shown by it. */
export interface ShownColumn {
  dataType?: string | undefined;
  references?: { titles: Record<string, string> } | undefined;
  /** D401: money: its currency, one (code) or each row's from another column (from). */
  currency?: { code?: string | undefined; from?: string | undefined } | undefined;
}

const SYMBOLS: Readonly<Record<string, string>> = { '£': 'GBP', $: 'USD', '€': 'EUR', '¥': 'JPY', '₹': 'INR', 'US$': 'USD', 'A$': 'AUD', 'C$': 'CAD' };

/** £ → GBP: a currency a record holds, read as the server reads it (server utils/money.util.ts). */
export function codeOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (SYMBOLS[v] !== undefined) return SYMBOLS[v];
  return /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined;
}

/** A row's currency for a money column: the column's own, or the one the row holds in another column. */
export function currencyOf(currency: ShownColumn['currency'], row: Record<string, unknown> | undefined): string | undefined {
  if (currency === undefined) return undefined;
  if (currency.code !== undefined) return currency.code;
  return currency.from === undefined ? undefined : codeOf(row?.[currency.from]);
}

export function formatValue(dataType: DataType | undefined, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (dataType) {
    case 'integer':
    case 'decimal':
    case 'money':
      return typeof value === 'number' ? numbers.format(value) : String(value);
    case 'boolean':
      return value === true ? 'Yes' : value === false ? 'No' : String(value);
    case 'date': {
      const parsed = typeof value === 'string' ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
      return Number.isNaN(parsed) ? String(value) : dates.format(parsed);
    }
    case 'timestamp': {
      const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
      return Number.isNaN(parsed) ? String(value) : moments.format(parsed);
    }
    // D317: each key and its value, in the map's order.
    case 'map':
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const entries = Object.entries(value as Record<string, unknown>);
        return entries.length === 0 ? 'None' : entries.map(([k, v]) => `${k}: ${typeof v === 'number' ? numbers.format(v) : String(v)}`).join(', ');
      }
      return String(value);
    default:
      if (typeof value === 'number') return numbers.format(value);
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

/** What a cell says when its state is not a plain value. */
export function stateText(state: ValueState | undefined): string | undefined {
  if (state === 'disputed') return 'Systems disagree';
  if (state === 'unchecked') return 'Not checked: a system could not be asked';
  return undefined;
}

/**
 * A disputed value as the systems hold it, side by side: "Acme Ltd / Acme Ltd (erp)". Undefined where the
 * answer carries no candidates (redacted, or nothing held), so the caller says only that the systems disagree.
 */
export function heldText(dataType: DataType | undefined, held: { value: unknown }[] | undefined): string | undefined {
  if (held === undefined || held.length === 0) return undefined;
  return [...new Set(held.map((h) => formatValue(dataType, h.value)))].join(' / ');
}
