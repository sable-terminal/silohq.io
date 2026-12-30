// What a field means, from its values (D409): what an older database stores as text but means as something else.
// The benchmark's legacy ERP keeps dates as YYYYMMDD text, yes and no as Y and N, and its currency in a column called
// CURR; Silo read them all as text, so no question about a date, a flag or money could be answered.
//
// When a connection is derived, a bounded sample of each object's text fields is read (values in this process's memory
// for the derivation only, as for value overlap and links found from the values) and judged:
//   - a date: nearly every value a calendar date written YYYYMMDD (ISO 8601's basic form), or empty, or all zeros (a
//     date not yet set, as SAP writes one); with too few values to tell, every one, in a field named as a date; the
//     property is a date, read from that form (values.service.ts);
//   - a flag: every value Y or N (any case), or with a name that says it is one (_flg, _flag, is_, has_) and only one
//     of them seen; the property is yes/no, through a code map;
//   - a currency: every value a currency code (ISO 4217's, the common ones); the amounts beside it are money in it.
// Each judgement is the evidence on the proposal, said with its counts. Codes with meanings only a person knows (a
// usage decision A, C or R) are not guessed here.

import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import type { SourceObject, SourceSchema } from './sourceSchema.service.ts';
import { isAppError } from '../../utils/errors.util.ts';

export const SAMPLE_ROWS = 2_000;
/** At least this share of the values present must read as a date. */
export const DATE_SHARE = 0.98;
/** Fewer values present than this decide nothing. */
export const MIN_PRESENT = 5;

export type Meaning =
  | { kind: 'date'; written: 'yyyymmdd'; dates: number; present: number }
  | { kind: 'flag'; valueMap: Record<string, 'true' | 'false'>; present: number }
  | { kind: 'currency'; codes: number; present: number };

const BASIC = /^(\d{4})(\d{2})(\d{2})$/;
/** A calendar date written YYYYMMDD, in a plausible span (pure). */
export function basicDate(v: string): boolean {
  const m = BASIC.exec(v);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1) return false;
  const at = new Date(Date.UTC(y, mo - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d;
}
/** A date not set: empty, or all zeros. */
const unset = (v: string) => v === '' || /^0+$/.test(v);

const CURRENCIES = new Set(['GBP', 'EUR', 'USD', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN', 'CNY', 'HKD',
  'SGD', 'INR', 'KRW', 'ZAR', 'BRL', 'MXN', 'AED', 'SAR', 'ILS', 'TRY', 'TWD', 'THB', 'MYR', 'IDR', 'PHP', 'ISK']);
const FLAG_NAME = /(^|_)(flg|flag|ind|yn)$|^(is|has|can)_/i;
const DATE_NAME = /(^|_)(dt|date|dte)$/i;

/** What a text field's values mean, or undefined where they are text (pure). */
export function meaningOf(field: string, values: readonly string[]): Meaning | undefined {
  const present = values.filter((v) => v.trim() !== '');
  const set = new Set(present.map((v) => v.trim()));
  if (set.size > 0 && [...set].every((v) => /^[yn]$/i.test(v)) && (set.size === 2 || FLAG_NAME.test(field)) && present.length >= 2) {
    return { kind: 'flag', valueMap: Object.fromEntries([...set].map((v) => [v, /^y$/i.test(v) ? 'true' : 'false'])), present: present.length };
  }
  const set8 = present.filter((v) => !unset(v.trim()));
  // Enough values to tell, or a field named as a date (RAISED_DT) whose few values all are (a table of three reports).
  if (set8.length >= MIN_PRESENT || (set8.length >= 1 && DATE_NAME.test(field))) {
    const dates = set8.filter((v) => basicDate(v.trim())).length;
    if (dates / set8.length >= (set8.length >= MIN_PRESENT ? DATE_SHARE : 1)) return { kind: 'date', written: 'yyyymmdd', dates, present: set8.length };
  }
  if (present.length >= MIN_PRESENT && [...set].every((v) => CURRENCIES.has(v))) return { kind: 'currency', codes: set.size, present: present.length };
  return undefined;
}

/** The meanings of every text field of the objects being derived: one bounded read each, best effort. */
export async function readMeanings(deps: OntologyDeps, ctx: Context, source: SourceSchema, only?: readonly string[])
  : Promise<Map<string, Map<string, Meaning>>> {
  const out = new Map<string, Map<string, Meaning>>();
  const objects: SourceObject[] = source.objects.filter((o) => only === undefined || only.includes(o.name));
  for (const o of objects) {
    const fields = o.fields.filter((f) => f.type === 'string').map((f) => f.name);
    if (fields.length === 0) continue;
    try {
      const call = (reason: 'query' | 'probe') => deps.services.call(readObject, { body: { connectionId: source.connectionId, reason, step: { object: o.name, fields, limit: SAMPLE_ROWS } } },
        { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 });
      // ENG-814: a system's types are made when it is confirmed, before it goes live: read as it is being built, a probe.
      const read = await call('query').catch((error: unknown) => {
        if (isAppError(error) && error.code === 'connection.not_active') return call('probe');
        throw error;
      });
      const meanings = new Map<string, Meaning>();
      for (const f of fields) {
        const meaning = meaningOf(f, read.rows.map((r) => r[f]).filter((v) => v !== null && v !== undefined).map((v) => String(v)));
        if (meaning !== undefined) meanings.set(f, meaning);
      }
      out.set(o.name, meanings);
    } catch {
      deps.logger.warn('an object could not be read for what its fields mean', { event: 'ontology.meanings_unread', resourceType: 'connection', resourceId: source.connectionId });
    }
  }
  return out;
}
