// A value as a page shows it, read as its field's type (D327): a screen shows figures, dates and
// yes-or-no as people read them ("£1,234.50", "(20.00)", "14/12/2026", "14 Dec 2026", "Yes"), not
// as a system stores them. Generic: a field's format says what the text leaves open (which way a
// date's day and month run, whether a comma is the decimal point); nothing here knows a system.
//
// Formats: dmy, mdy or ymd for a date's order (a date-time's date part, its time hh:mm[:ss], in
// UTC unless the text gives its offset); decimal_comma for figures written 1.234,50. Without one,
// a date is ISO 8601 or names its month, and a figure's point is the full stop.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TRUE = new Set(['yes', 'y', 'true', 't', 'on', '1', '✓', '✔', 'x']);
const FALSE = new Set(['no', 'n', 'false', 'f', 'off', '0', '✗', '✘', '-']);

/** The page's text for a field, as its type (a manifest field's: number, integer, boolean, date, date-time...): the text where it does not read as one. */
export function displayValue(value: unknown, type: string, format?: string): unknown {
  if (typeof value !== 'string') return value;
  const text = value.replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  switch (type) {
    case 'number':
    case 'integer':
      return figure(text, format === 'decimal_comma') ?? text;
    case 'boolean': {
      const t = text.toLowerCase();
      return TRUE.has(t) ? true : FALSE.has(t) ? false : text;
    }
    case 'date':
      return dateOf(text, format) ?? text;
    case 'date-time':
      return dateTimeOf(text, format) ?? text;
    default:
      return text;
  }
}

/** A figure as it is written: a currency's sign, grouping, a percent sign, a minus or brackets for negative. */
function figure(text: string, decimalComma: boolean): number | undefined {
  let t = text.replace(/[   ]/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  t = t.replace(/^[£$€¥₹]|[£$€¥₹]$|^(?:GBP|USD|EUR)|(?:GBP|USD|EUR)$|%$/gi, '');
  if (/^[-−–]/.test(t)) {
    negative = !negative;
    t = t.slice(1);
  }
  t = t.replace(/^[£$€¥₹]/, '');
  const [group, point] = decimalComma ? ['.', ','] : [',', '.'];
  const pattern = new RegExp(`^\\d{1,3}(?:\\${group}\\d{3})*(?:\\${point}\\d+)?$|^\\d+(?:\\${point}\\d+)?$|^\\${point}\\d+$`);
  if (!pattern.test(t)) return undefined;
  const n = Number(t.split(group).join('').replace(point, '.'));
  if (!Number.isFinite(n)) return undefined;
  return negative ? -n : n;
}

const pad = (n: number) => String(n).padStart(2, '0');

function valid(y: number, m: number, d: number): string | undefined {
  if (!(y >= 1 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;
}

function year(y: string): number {
  const n = Number(y);
  return y.length === 2 ? (n < 70 ? 2000 + n : 1900 + n) : n;
}

/** A date: ISO, a named month (14 Dec 2026, Dec 14, 2026), or numbers in the format's order. */
function dateOf(text: string, format?: string): string | undefined {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?[ -]([A-Za-z]{3,9})\.?,?[ -](\d{2}|\d{4})$/.exec(text);
  if (m) {
    const month = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase());
    return month < 0 ? undefined : valid(year(m[3]!), month + 1, Number(m[1]));
  }
  m = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(text);
  if (m) {
    const month = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase());
    return month < 0 ? undefined : valid(Number(m[3]), month + 1, Number(m[2]));
  }
  m = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/.exec(text);
  if (!m) return undefined;
  const [a, b, c] = [m[1]!, m[2]!, m[3]!];
  switch (format) {
    case 'dmy':
      return c.length === 4 || c.length === 2 ? valid(year(c), Number(b), Number(a)) : undefined;
    case 'mdy':
      return c.length === 4 || c.length === 2 ? valid(year(c), Number(a), Number(b)) : undefined;
    case 'ymd':
      return a.length === 4 ? valid(Number(a), Number(b), Number(c)) : undefined;
    default:
      // Only a year first is unambiguous without a format.
      return a.length === 4 ? valid(Number(a), Number(b), Number(c)) : undefined;
  }
}

/** A date and a time (hh:mm, hh:mm:ss, with am/pm), in UTC unless the text gives its offset. */
function dateTimeOf(text: string, format?: string): string | undefined {
  const iso = Date.parse(text);
  if (/^\d{4}-\d{2}-\d{2}T/.test(text) && Number.isFinite(iso)) return new Date(iso).toISOString();
  const m = /^(.*?)[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp][Mm])?(?: ?(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/.exec(text);
  if (!m) return undefined;
  const date = dateOf(m[1]!.trim(), format);
  if (date === undefined) return undefined;
  let hours = Number(m[2]);
  const minutes = Number(m[3]);
  const seconds = m[4] === undefined ? 0 : Number(m[4]);
  if (m[5] !== undefined) {
    if (hours < 1 || hours > 12) return undefined;
    hours = (hours % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59 || seconds > 59) return undefined;
  let offset = 0;
  const zone = m[6];
  if (zone !== undefined && /^[+-]/.test(zone)) {
    const z = zone.replace(':', '');
    offset = (zone.startsWith('-') ? -1 : 1) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5)));
  }
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d, hours, minutes, seconds) - offset * 60_000).toISOString();
}

/**
 * D327: a value written as the page writes it, for a search form or a page's address: a date in the
 * format's order (a date-time with its time, in UTC), a figure with a decimal comma where the format
 * says so; anything else as text.
 */
export function pageText(value: unknown, type: string, format?: string): string {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  if ((type === 'date' || type === 'date-time') && (format === 'dmy' || format === 'mdy' || format === 'ymd')) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(type === 'date-time' && /T/.test(text) ? new Date(text).toISOString() : text);
    if (m === null) return text;
    const [, y, mo, d, hh, mm] = m;
    const date = format === 'dmy' ? `${d}/${mo}/${y}` : format === 'mdy' ? `${mo}/${d}/${y}` : `${y}-${mo}-${d}`;
    return type === 'date-time' && hh !== undefined ? `${date} ${hh}:${mm}` : date;
  }
  if ((type === 'number' || type === 'integer') && format === 'decimal_comma') return text.replace('.', ',');
  return text;
}
