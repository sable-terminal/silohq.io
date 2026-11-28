// The series engine (D311): a series Silo's points, read by the cell from Silo's own files (see
// utils/seriesStore.util.ts). A read names its series (eq, or in) and its range (gte or gt, lt or
// lte: without a start, the day before its end; without an end, now); times are whole
// milliseconds, so gt and lte are exact. Points are read from each day's file.
//
// Aggregates are computed here, natively: count, sum, min, max and avg of the value, grouped by
// series and by time window or over the whole range, each window composed from the daily roll-up
// for its whole days, the hourly for its whole hours and the raw points at its edges, so the
// answer is exact and a year reads a handful of files. An aggregate of another shape is computed
// over the points read, within the row bound. As in SQL, a group with no points is not a row.

import type { ManifestField, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit, StepAggregate, StepFilter } from '../../../../contracts/connect/step.contract.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import {
  combine, dayFile, decodePoints, decodeRollUp, EMPTY, hourFile, rawFile, segments, seriesKey, seriesPrefix, startsIn, type Measures, type RollUpRow,
} from '../../../../utils/seriesStore.util.ts';
import { fixedWindow, instantOf, type Point } from '../../../../utils/timeSeries.util.ts';
import { aggregateRows, rowsBound, type ProtocolEngine, type ReadContext, type Row } from '../../engine.service.ts';

const DAY = 86_400_000;
/** Series one read names. */
const MAX_SERIES = 1_000;

/** The first index whose time is at or after t, in a list sorted by time. */
function lowerBound(sorted: readonly { t: number }[], t: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function measuresIn(sorted: readonly ({ t: number } & ({ v: number } | Measures))[], from: number, to: number): Measures {
  let m: Measures = EMPTY;
  for (let i = lowerBound(sorted, from); i < sorted.length && sorted[i]!.t < to; i++) {
    const r = sorted[i]!;
    m = combine(m, 'v' in r ? { n: 1, sum: r.v, min: r.v, max: r.v } : r);
  }
  return m;
}

/** One read's files, each read once. */
class Files {
  private readonly cache = new Map<string, Promise<unknown[]>>();
  private readonly ctx: ReadContext;
  private readonly prefix: string;
  private readonly siloId: string;

  constructor(ctx: ReadContext, prefix: string, siloId: string) {
    this.ctx = ctx;
    this.prefix = prefix;
    this.siloId = siloId;
  }

  private load<T>(key: string, decode: (bytes: Buffer) => Promise<T[]>): Promise<T[]> {
    let found = this.cache.get(key) as Promise<T[]> | undefined;
    if (found === undefined) {
      found = this.ctx.seriesStore.read(key).then(async (bytes) => {
        this.ctx.stats.pages += 1;
        return bytes === undefined ? [] : decode(bytes);
      });
      this.cache.set(key, found);
    }
    return found;
  }

  /** The series' points in [from, to), in time order. */
  async points(name: string, from: number, to: number): Promise<Point[]> {
    const key = seriesKey(this.siloId, name);
    const out: Point[] = [];
    for (const day of startsIn(from, to, 'day')) {
      const points = await this.load(rawFile(this.prefix, key, day), decodePoints);
      for (let i = lowerBound(points, from); i < points.length && points[i]!.t < to; i++) out.push(points[i]!);
    }
    return out;
  }

  private async rows(name: string, from: number, to: number, unit: 'hour' | 'day'): Promise<RollUpRow[]> {
    const key = seriesKey(this.siloId, name);
    const out: RollUpRow[] = [];
    for (const start of startsIn(from, to, unit === 'hour' ? 'month' : 'year')) {
      out.push(...await this.load(unit === 'hour' ? hourFile(this.prefix, key, start) : dayFile(this.prefix, key, start), decodeRollUp));
    }
    return out;
  }

  /** The series' measures over [from, to): whole days and hours from the roll-ups, the edges from points. */
  async measures(name: string, from: number, to: number): Promise<Measures> {
    let m: Measures = EMPTY;
    for (const s of segments(from, to)) {
      const part = s.kind === 'raw' ? measuresIn(await this.points(name, s.from, s.to), s.from, s.to)
        : measuresIn(await this.rows(name, s.from, s.to, s.kind), s.from, s.to);
      m = combine(m, part);
    }
    return m;
  }
}

function rangeOf(filters: readonly StepFilter[], field: string): { from: number; to: number } {
  let to = Date.now();
  let from: number | undefined;
  for (const f of filters.filter((x) => x.field === field)) {
    const t = instantOf(f.value);
    if (t === undefined) throw new AppError('validation', 'a series range is bounded by instants', { code: 'series.range' });
    // Times are whole milliseconds: after t is from t + 1, through t is to t + 1.
    if (f.op === 'gte') from = Math.max(from ?? Number.NEGATIVE_INFINITY, t);
    if (f.op === 'gt') from = Math.max(from ?? Number.NEGATIVE_INFINITY, t + 1);
    if (f.op === 'lt') to = Math.min(to, t);
    if (f.op === 'lte') to = Math.min(to, t + 1);
  }
  return { from: from ?? to - DAY, to };
}

/** An aggregate the roll-ups answer: by series and time window or the whole range, over the value. */
function composable(a: StepAggregate, series: string, time: string, value: string): boolean {
  return a.groupBy.every((g) => g === series) && (a.window === undefined || a.window.field === time)
    && a.measures.every((m) => m.field === undefined || m.field === value);
}

function valueOf(m: Measures, fn: StepAggregate['measures'][number]['fn']): number | null {
  switch (fn) {
    case 'count': return m.n;
    case 'sum': return m.n > 0 ? m.sum : null;
    case 'avg': return m.n > 0 ? m.sum / m.n : null;
    case 'min': return m.min;
    case 'max': return m.max;
  }
}

export const seriesEngine: ProtocolEngine = {
  async read(ctx, object: ManifestObject, native: PushdownSplit['native'], fields: readonly ManifestField[]): Promise<Row[]> {
    const store = ctx.manifest.transport.store;
    if (store === undefined || object.source.kind !== 'series') throw new AppError('integrity', 'a series object is held in a Silo\'s store', { code: 'manifest.source_kind' });
    const at = (path: string) => object.fields.find((f) => (f.path ?? f.name) === path)!;
    const [seriesField, timeField, valueField] = [at('$series'), at('$time'), at('$value')];
    const named = native.filters.filter((f) => f.field === seriesField.name);
    if (named.length !== 1) throw new AppError('validation', 'a series read names its series: equal to one, or in a list', { code: 'series.needs_series' });
    const names = [...new Set((named[0]!.op === 'in' ? named[0]!.value as unknown[] : [named[0]!.value]).map(String))];
    if (names.length > MAX_SERIES) throw new AppError('validation', `a series read names at most ${MAX_SERIES} series`, { code: 'series.too_many_series' });
    const { from, to } = rangeOf(native.filters, timeField.name);
    const files = new Files(ctx, seriesPrefix(ctx.connection.organisationId, store.siloId), store.siloId);
    if (!(to > from)) return [];

    const rowOf = (name: string, p: Point): Row => {
      const row: Row = {};
      for (const f of fields) row[f.name] = f.name === seriesField.name ? name : f.name === timeField.name ? new Date(p.t).toISOString() : f.name === valueField.name ? p.v : null;
      return row;
    };
    const pointRows = async (): Promise<Row[]> => {
      const rows: Row[] = [];
      for (const name of names) {
        for (const p of await files.points(name, from, to)) {
          rows.push(rowOf(name, p));
          if (rows.length > ctx.maxRows) throw rowsBound(ctx);
        }
      }
      ctx.stats.sourceRows += rows.length;
      return rows;
    };

    const aggregate = native.aggregate;
    if (aggregate === null) return pointRows();
    if (!composable(aggregate, seriesField.name, timeField.name, valueField.name)) {
      const all = object.fields.map((f) => ({ ...f }));
      const rows = (await pointRows()).map((r) => Object.fromEntries(all.map((f) => [f.name, r[f.name] ?? null])));
      return aggregateRows(rows, aggregate);
    }
    const bySeries = aggregate.groupBy.length > 0;
    const out: Row[] = [];
    const emit = (name: string | undefined, windowStart: number | undefined, m: Measures) => {
      const row: Row = {};
      if (aggregate.window !== undefined) row[aggregate.window.as] = windowStart!;
      if (bySeries) row[seriesField.name] = name!;
      for (const measure of aggregate.measures) row[measure.as] = valueOf(m, measure.fn);
      out.push(row);
      if (out.length > ctx.maxRows) throw rowsBound(ctx);
    };
    const window = aggregate.window;
    if (window === undefined) {
      const totals = await Promise.all(names.map((name) => files.measures(name, from, to)));
      if (bySeries) names.forEach((name, i) => { if (totals[i]!.n > 0) emit(name, undefined, totals[i]!); });
      else emit(undefined, undefined, totals.reduce(combine, EMPTY));
      return out;
    }
    const { width, origin } = fixedWindow(window.every, window.unit);
    const starts: number[] = [];
    for (let s = Math.floor((from - origin) / width) * width + origin; s < to; s += width) {
      starts.push(s);
      if (starts.length * (bySeries ? names.length : 1) > ctx.maxRows) throw rowsBound(ctx);
    }
    const perSeries = new Map<string, Measures[]>();
    for (const name of names) {
      perSeries.set(name, await Promise.all(starts.map((s) => files.measures(name, Math.max(s, from), Math.min(s + width, to)))));
    }
    starts.forEach((s, i) => {
      if (bySeries) for (const name of names) { const m = perSeries.get(name)![i]!; if (m.n > 0) emit(name, s, m); }
      else { const m = names.map((n) => perSeries.get(n)![i]!).reduce(combine, EMPTY); if (m.n > 0) emit(undefined, s, m); }
    });
    return out;
  },
};
