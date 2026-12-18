// Records in effect over time (C.H.A.O.S stage 6, ENG-642; v1.2 item 2). Some systems hold one record of a key per
// period: a part's revisions, each effective from a date; a price list's rates; a cost centre as it stood before and after
// a reorganisation. Following such a key without a date gives every period's record, and taking the latest by default
// gives today's for a batch made last year. Here a record dated `at` is resolved to the one record whose period holds
// that date: the business time asked about, never the latest by default. Pure; dates only.
//
// A period runs from its start to its end where the records give one, else to the next record's start. An end the same
// day as the next start is exclusive (the next takes over that day); otherwise a date-only end is the last day in effect.
// A date before every period, or between two, is unknown: the system holds nothing for it then, and that is said, not
// guessed. Two periods holding one date overlap: the key does not name one record then.

/** One record's period: its start, its end where given, and its index among the rows given. */
export interface Period { from: number; to: number | null; inclusiveTo: boolean; row: number }

const DAY = 86_400_000;
const dateOnly = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** A date as milliseconds since the epoch, or null where it is not one (pure). A date written YYYYMMDD is read too. */
export function instantOf(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  let s = String(v).trim();
  if (s === '') return null;
  if (/^\d{8}$/.test(s)) s = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const t = Date.parse(dateOnly(s) ? `${s}T00:00:00Z` : s);
  return Number.isNaN(t) ? null : t;
}

/**
 * Each key's periods, in order of start (pure). Rows with no key or no start are left out. `to` is the field giving a
 * period's end, where the records have one.
 */
export function periodsOf(rows: readonly Record<string, unknown>[], keyOf: (row: Record<string, unknown>) => string | null, from: string, to?: string): Map<string, Period[]> {
  const out = new Map<string, Period[]>();
  for (const [i, row] of rows.entries()) {
    const key = keyOf(row);
    const start = instantOf(row[from]);
    if (key === null || start === null) continue;
    const endValue = to === undefined ? null : row[to];
    const end = instantOf(endValue);
    const list = out.get(key) ?? [];
    list.push({ from: start, to: end, inclusiveTo: end !== null && dateOnly(String(endValue).trim()), row: i });
    out.set(key, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => a.from - b.from);
    for (const [i, p] of list.entries()) {
      const next = list[i + 1];
      // An end on the day the next begins hands that day over: exclusive.
      if (p.to !== null && next !== undefined && p.to === next.from) p.inclusiveTo = false;
    }
  }
  return out;
}

/** The periods holding a date (pure): none (unknown then), one, or more than one (they overlap). */
export function inEffect(periods: readonly Period[], at: number): Period[] {
  return periods.filter((p, i) => {
    if (at < p.from) return false;
    const end = p.to !== null ? (p.inclusiveTo ? p.to + DAY : p.to) : periods[i + 1]?.from ?? null;
    return end === null || at < end;
  });
}

/** Whether a key's periods are disjoint and in order (pure): each ends no later than the next begins. */
export function disjoint(periods: readonly Period[]): boolean {
  return periods.every((p, i) => {
    const next = periods[i + 1];
    if (next === undefined) return p.to === null || p.to >= p.from;
    if (p.from === next.from) return false;
    return p.to === null ? true : p.to >= p.from && (p.inclusiveTo ? p.to + DAY : p.to) <= next.from;
  });
}

/** A field named for the day a record takes effect (source metadata): effective, valid or in force from. */
export const EFFECTIVE_FROM = /(^|_)(effective|valid|eff|applicable|in_force)(_(from|since|start|date|on|dt))?$|^(effective|valid|eff)_(from|since|start|date|on|dt)(_|$)|^(valid|effective)_?(from|since)/;
/** A field named for the day it stops: effective, valid or in force to or until, or its expiry. */
export const EFFECTIVE_TO = /(^|_)(effective|valid|eff|applicable|in_force)_(to|until|till|end|thru|through|end_date)(_|$)|(^|_)(expiry|expiration|expires|expired)(_(on|at|date|dt))?$|(^|_)superseded_(on|at|date|dt)$/;

/** A field named for when a record was last changed in its system (its recorded time): updated, modified, changed. */
export const RECORDED = /(^|_)(updated|modified|changed|amended|edited|last_?(updated|modified|changed|update|change|edit|edited))(_?(at|on|date|dt|time|ts))?$/;

/** A field named for when a record happened, its usual date (D407): received, ordered, built, raised and the like. */
export const WHEN_NAMES = /^(received|rcv|recv|sent|created|occurred|issued|ordered|ord|posted|published|recorded|logged|happened|built|build|raised|returned|ret|inspected|insp|date|timestamp|time)(_?(at|on|date|dt|time))?$/i;

/** A record's usual date among its date fields (pure): the one named for when it happened, else its only one. */
export function usualDateOf(dated: readonly string[]): string | undefined {
  return dated.find((f) => WHEN_NAMES.test(f)) ?? (dated.length === 1 ? dated[0] : undefined);
}
