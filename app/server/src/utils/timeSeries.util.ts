// Time series (D311): points (a time and a number) reduced by window and drawn without drawing
// every point. Pure: the same points always give the same answer, whatever holds them (a
// historian, a SQL table, a series Silo).
//
// - Windows: fixed widths (seconds to weeks), each window starting on a multiple of its width from
//   the Unix epoch in UTC (so a day's windows run midnight to midnight UTC and are the same in every
//   read); or calendar months, quarters and years in UTC. Each window gives its average, minimum,
//   maximum, sum, count, first and last (by time), and the time weighted average, where each value
//   holds until the next point (a sensor's step), clipped to the window.
// - Downsampling for charts: LTTB (largest triangle three buckets) keeps the shape of a line in a
//   given number of points; M4 keeps each pixel column's first, last, minimum and maximum, so a
//   spike survives at any zoom. Either way a billion points draw as a line.
// - Points are sorted by time; a point without a finite value is a gap, never a zero.

export interface Point { t: number; v: number }

export const WINDOW_UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'] as const;
export type WindowUnit = (typeof WINDOW_UNITS)[number];
export interface Window { every: number; unit: WindowUnit }
/** Units of a fixed width: what a source can bucket time by. Months, quarters and years are rolled up from days. */
export const FIXED_UNITS = ['second', 'minute', 'hour', 'day', 'week'] as const;
export type FixedUnit = (typeof FIXED_UNITS)[number];

export const WINDOW_FUNCTIONS = ['avg', 'min', 'max', 'sum', 'count', 'first', 'last', 'twa'] as const;
export type WindowFunction = (typeof WINDOW_FUNCTIONS)[number];

export interface Bucket { start: number; end: number; avg: number | null; min: number | null; max: number | null; sum: number; count: number; first: number | null; last: number | null; twa: number | null }

/** At most this many windows from one read: a wider read with a finer window is refused, never cut. */
export const MAX_WINDOWS = 1_000_000;

const FIXED_MS: Record<FixedUnit, number> = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
/** Weeks start on Monday 1970-01-05, four days after the epoch; every other fixed width at the epoch. */
export const WEEK_ORIGIN_MS = 4 * 86_400_000;

export const isFixed = (unit: WindowUnit): unit is FixedUnit => unit in FIXED_MS;
/** A fixed window's width and origin in milliseconds. */
export const fixedWindow = (every: number, unit: FixedUnit): { width: number; origin: number } =>
  ({ width: FIXED_MS[unit] * every, origin: unit === 'week' ? WEEK_ORIGIN_MS : 0 });

export class SeriesError extends Error {}

/** Where the window holding t starts, and where the next starts. Weeks start on Monday (the epoch was a Thursday). */
export function windowOf(t: number, w: Window): [number, number] {
  if (!Number.isInteger(w.every) || w.every < 1) throw new SeriesError('a window is a whole number of units, at least one');
  if (isFixed(w.unit)) {
    const { width, origin } = fixedWindow(w.every, w.unit);
    const start = Math.floor((t - origin) / width) * width + origin;
    return [start, start + width];
  }
  const d = new Date(t);
  const months = w.unit === 'month' ? w.every : w.unit === 'quarter' ? 3 * w.every : 12 * w.every;
  const index = d.getUTCFullYear() * 12 + d.getUTCMonth();
  const first = Math.floor(index / months) * months;
  return [Date.UTC(Math.floor(first / 12), first % 12, 1), Date.UTC(Math.floor((first + months) / 12), (first + months) % 12, 1)];
}

const OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * A time as epoch milliseconds: a number (already milliseconds), a Date, or ISO 8601 text. Text
 * without an offset is UTC, as a database's timestamp without a zone is read everywhere in Silo;
 * a date alone is its midnight UTC. Anything else is undefined, never guessed.
 */
export function instantOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (value instanceof Date) { const t = value.getTime(); return Number.isFinite(t) ? t : undefined; }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (DATE_ONLY.test(text)) return Date.parse(`${text}T00:00:00Z`);
  if (!DATE_TIME.test(text)) return undefined;
  const t = Date.parse(OFFSET.test(text) ? text.replace(' ', 'T') : `${text.replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? t : undefined;
}

/** Points sorted by time, gaps dropped (a value that is not a finite number). */
export function cleanPoints(points: Iterable<{ t: number; v: unknown }>): Point[] {
  const out: Point[] = [];
  for (const p of points) if (Number.isFinite(p.t) && typeof p.v === 'number' && Number.isFinite(p.v)) out.push({ t: p.t, v: p.v });
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Points reduced by window over [from, to): every window in the range, empty ones included (count
 * 0, values null) so a chart shows a gap as a gap. The time weighted average carries the value
 * before the range into its first window when given (`before`).
 */
export function windowed(points: readonly Point[], w: Window, from: number, to: number, before?: Point): Bucket[] {
  if (!(to > from)) throw new SeriesError('a range ends after it starts');
  const buckets: Bucket[] = [];
  for (let start = windowOf(from, w)[0]; start < to;) {
    const end = windowOf(start, w)[1];
    buckets.push(emptyBucket(start, end));
    if (buckets.length > MAX_WINDOWS) throw new SeriesError(`the range holds more than ${MAX_WINDOWS} windows: choose a wider window`);
    start = end;
  }
  return fill(buckets, points, from, to, before);
}

/** The whole of [from, to) as one window: what a Cron reads of a series over its look-back (D311). */
export function summarise(points: readonly Point[], from: number, to: number, before?: Point): Bucket {
  if (!(to > from)) throw new SeriesError('a range ends after it starts');
  return fill([emptyBucket(from, to)], points, from, to, before)[0]!;
}

const emptyBucket = (start: number, end: number): Bucket => ({ start, end, avg: null, min: null, max: null, sum: 0, count: 0, first: null, last: null, twa: null });

/** Each point in [from, to) into its window, in order; then each window's averages. */
function fill(buckets: Bucket[], points: readonly Point[], from: number, to: number, before: Point | undefined): Bucket[] {
  let b = 0;
  for (const p of points) {
    if (p.t < from || p.t >= to) continue;
    while (b < buckets.length && p.t >= buckets[b]!.end) b++;
    const k = buckets[b];
    if (k === undefined || p.t < k.start) continue;
    k.count += 1;
    k.sum += p.v;
    k.min = k.min === null ? p.v : Math.min(k.min, p.v);
    k.max = k.max === null ? p.v : Math.max(k.max, p.v);
    if (k.first === null) k.first = p.v;
    k.last = p.v;
  }
  for (const k of buckets) if (k.count > 0) k.avg = k.sum / k.count;
  // Time weighted: each value holds from its point to the next, clipped to each window.
  let held: Point | undefined = before !== undefined && before.t < from ? before : undefined;
  let i = 0;
  const inRange = points.filter((p) => p.t >= from && p.t < to);
  for (const k of buckets) {
    let area = 0;
    let covered = 0;
    // A first window starting before the range counts only the range's part of it.
    let cursor = Math.max(k.start, from);
    while (i < inRange.length && inRange[i]!.t < k.end) {
      const p = inRange[i]!;
      if (held !== undefined && p.t > cursor) { area += held.v * (p.t - cursor); covered += p.t - cursor; }
      held = p;
      cursor = Math.max(cursor, p.t);
      i++;
    }
    const end = Math.min(k.end, to);
    if (held !== undefined && end > cursor) { area += held.v * (end - cursor); covered += end - cursor; }
    k.twa = covered > 0 ? area / covered : null;
  }
  return buckets;
}

/** One function's value from each window. */
export const valuesOf = (buckets: readonly Bucket[], fn: WindowFunction): { t: number; v: number | null }[] =>
  buckets.map((k) => ({ t: k.start, v: fn === 'count' ? k.count : fn === 'sum' ? (k.count > 0 ? k.sum : null) : k[fn] }));

/** LTTB: at most `threshold` points keeping the line's shape; the first and last always kept. */
export function lttb(points: readonly Point[], threshold: number): Point[] {
  const n = points.length;
  if (threshold >= n || threshold < 3) return [...points];
  const out: Point[] = [points[0]!];
  const every = (n - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i++) {
    const nextStart = Math.floor((i + 1) * every) + 1;
    const nextEnd = Math.min(Math.floor((i + 2) * every) + 1, n);
    let avgT = 0;
    let avgV = 0;
    for (let j = nextStart; j < nextEnd; j++) { avgT += points[j]!.t; avgV += points[j]!.v; }
    const span = Math.max(1, nextEnd - nextStart);
    avgT /= span;
    avgV /= span;
    const start = Math.floor(i * every) + 1;
    const end = Math.floor((i + 1) * every) + 1;
    let best = -1;
    let chosen = start;
    const pa = points[a]!;
    for (let j = start; j < end; j++) {
      const p = points[j]!;
      const area = Math.abs((pa.t - avgT) * (p.v - pa.v) - (pa.t - p.t) * (avgV - pa.v));
      if (area > best) { best = area; chosen = j; }
    }
    out.push(points[chosen]!);
    a = chosen;
  }
  out.push(points[n - 1]!);
  return out;
}

/** M4: per pixel column across [from, to), its first, last, minimum and maximum points (at most 4 a column), in time order. */
export function m4(points: readonly Point[], from: number, to: number, width: number): Point[] {
  if (!(to > from) || width < 1) throw new SeriesError('a chart has a range and at least one pixel');
  const columns = new Map<number, { first: Point; last: Point; min: Point; max: Point }>();
  for (const p of points) {
    if (p.t < from || p.t >= to) continue;
    const c = Math.min(width - 1, Math.floor(((p.t - from) / (to - from)) * width));
    const k = columns.get(c);
    if (k === undefined) { columns.set(c, { first: p, last: p, min: p, max: p }); continue; }
    k.last = p;
    if (p.v < k.min.v) k.min = p;
    if (p.v > k.max.v) k.max = p;
  }
  const out: Point[] = [];
  for (const c of [...columns.keys()].sort((x, y) => x - y)) {
    const k = columns.get(c)!;
    const seen = new Set<Point>();
    for (const p of [k.first, k.min, k.max, k.last].sort((x, y) => x.t - y.t)) if (!seen.has(p)) { seen.add(p); out.push(p); }
  }
  return out;
}
