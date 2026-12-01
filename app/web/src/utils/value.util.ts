// A record value as the client shows it (spec 23.4, 23.5, 31): by its property's kind, in
// British English. A disputed value is never resolved here, an empty one is a dash, and one no
// system could be asked about says so rather than looking empty.

const numbers = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 6 });
const dates = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const moments = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export type DataType = 'array' | 'boolean' | 'date' | 'decimal' | 'duration' | 'enum' | 'geopoint' | 'geoshape' | 'integer' | 'map' | 'money' | 'string' | 'struct' | 'timeseries' | 'timestamp';
export type ValueState = 'declared' | 'agreed' | 'only' | 'disputed' | 'empty' | 'unchecked';

/**
 * D388: a value in an answer as people read it: where its column points at other objects (an order's supplier), the title
 * of the one it points at ("Acme Ltd", never "s01"); else the value by its kind.
 */
export function columnValue(column: { dataType?: string | undefined; references?: { titles: Record<string, string> } | undefined } | undefined, value: unknown): string {
  if ((typeof value === 'string' || typeof value === 'number') && column?.references?.titles[String(value)] !== undefined) return column.references.titles[String(value)]!;
  return formatValue(column?.dataType as DataType | undefined, value);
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
