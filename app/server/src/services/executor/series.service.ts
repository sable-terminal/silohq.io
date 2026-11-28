// The series read (D311; contracts/executor/series.contract.ts): one object's time series read
// where its points live, under the reader's access, as points, by window or as a chart.
//
// The object is found as the object view finds it, reading only the series' property; its value
// is the series' name. The points are read through connect-runtime from the property's points
// object, filtered by name and range, so a source that filters pushes them down. What the
// source reduces is asked first (the pushdown compiler explains the step without reading):
// - windows: avg, min, max, sum and count by the source where its manifest declares windowed
//   aggregates; a calendar window (months, quarters, years) from the source's days, which
//   compose exactly since every calendar window in UTC is a run of whole UTC days. Otherwise,
//   and for first, last and the time weighted average, Silo reduces the points it reads.
// - chart: the source counts the points first where it can. Few enough to read: all of them,
//   or M4's four a pixel column. Too many: each column's window from the source (lowest,
//   highest, average). A source that can neither count nor window is read within the row
//   bound, and beyond it refused, saying how to make it readable.
// A bound is a refusal, never part of an answer.

import type { z } from 'zod';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import type { PlanStepInput, StepFilter } from '../../contracts/connect/step.contract.ts';
import { SERIES_MAX_WINDOWS, type readSeries as contract, type SeriesRead, type SeriesView } from '../../contracts/executor/series.contract.ts';
import type { ObjectReference } from '../../contracts/executor/objectView.contract.ts';
import { PLAN_SCHEMA_VERSION, queryPlan } from '../../contracts/planner/plan.contract.ts';
import { explainPushdown } from '../../contracts/pushdown-compiler/pushdown.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import {
  cleanPoints, fixedWindow, instantOf, isFixed, m4, SeriesError, windowed, windowOf, type Bucket, type FixedUnit, type Point, type Window,
  type WindowFunction,
} from '../../utils/timeSeries.util.ts';
import { isRefusal, pointsOf } from '../planner/access.service.ts';
import { buildProgram } from '../planner/decompose.service.ts';
import { callOptions, type PlanCall } from '../planner/deps.service.ts';
import { activeVersion } from '../planner/manifests.service.ts';
import { recordQueryEvent } from './events.service.ts';
import { Refused, refusalOfRead, show, type ExecutorDeps } from './execute.service.ts';
import { rootOf } from './objectView.service.ts';

type Outcome = z.output<typeof contract.response>;
type Call = PlanCall & { signal: AbortSignal };
type Points = NonNullable<ReturnType<typeof pointsOf>>;
type Row = Record<string, unknown>;
interface Measures { count: number; sum: number | null; min: number | null; max: number | null }

export interface SeriesInput { objectTypeId: string; object: ObjectReference; propertyId: string; from: string; to: string; read: SeriesRead }

/** What a source may compute by window: avg from its sum and count. */
const SOURCE_FUNCTIONS: ReadonlySet<WindowFunction> = new Set(['avg', 'min', 'max', 'sum', 'count']);

/** A chart column's window: the first of these at least as wide as a pixel's share of the range. */
const CHART_WINDOWS: readonly { every: number; unit: FixedUnit }[] = ([
  [1, 'second'], [2, 'second'], [5, 'second'], [10, 'second'], [15, 'second'], [30, 'second'],
  [1, 'minute'], [2, 'minute'], [5, 'minute'], [10, 'minute'], [15, 'minute'], [30, 'minute'],
  [1, 'hour'], [2, 'hour'], [3, 'hour'], [6, 'hour'], [12, 'hour'],
  [1, 'day'], [2, 'day'], [1, 'week'], [2, 'week'], [4, 'week'], [13, 'week'], [26, 'week'], [52, 'week'],
] as const).map(([every, unit]) => ({ every, unit }));

export function chartWindow(span: number, width: number): { every: number; unit: FixedUnit } {
  const pixel = span / width;
  const found = CHART_WINDOWS.find((w) => fixedWindow(w.every, w.unit).width >= pixel);
  return found ?? { every: Math.min(100_000, Math.ceil(pixel / fixedWindow(1, 'week').width)), unit: 'week' };
}

const refuse = (code: string, reason: string, remedy?: string): never => {
  throw new Refused({ code, reason, ...(remedy === undefined ? {} : { remedy }) });
};

const TOO_MANY = 'read the range by window or as a chart, or read a shorter range';

/** The points of one series in [from, to), read from where they live. */
class Reader {
  readonly filters: StepFilter[];
  private readonly deps: ExecutorDeps;
  private readonly call: Call;
  readonly points: Points;
  readonly from: number;
  readonly to: number;

  constructor(deps: ExecutorDeps, call: Call, points: Points, name: string, from: number, to: number) {
    this.deps = deps;
    this.call = call;
    this.points = points;
    this.from = from;
    this.to = to;
    this.filters = [
      { field: points.seriesField, op: 'eq', value: name },
      { field: points.timeField, op: 'gte', value: new Date(from).toISOString() },
      { field: points.timeField, op: 'lt', value: new Date(to).toISOString() },
    ];
  }

  get maxRows(): number { return this.deps.bounds.maxRowsPerSourceStep; }

  /** The pushdown compiler's split of a step, without reading. */
  async split(step: PlanStepInput) {
    const out = await this.deps.services.call(explainPushdown, { body: { connectionId: this.points.connectionId, step } }, callOptions(this.call));
    return out.split;
  }

  async read(step: PlanStepInput): Promise<Row[]> {
    try {
      const out = await this.deps.services.call(readObject, {
        body: { connectionId: this.points.connectionId, reason: 'query', step },
      }, { ...callOptions(this.call), signal: this.call.signal, timeoutMs: this.deps.bounds.wallTimeMs });
      return out.rows as Row[];
    } catch (error) {
      const refusal = refusalOfRead(error, this.points.connectionId);
      if (refusal === undefined) throw error;
      throw new Refused(refusal.code === 'query.bound_rows_per_source'
        ? { ...refusal, code: 'series.too_many_points', reason: `the range holds more than ${this.maxRows} points, more than one read may take; refused rather than drawn in part`, remedy: TOO_MANY }
        : refusal);
    }
  }

  /** Every point in the range, in time order. */
  async raw(): Promise<Point[]> {
    const { timeField, valueField, sourceObject } = this.points;
    const rows = await this.read({ object: sourceObject, fields: [timeField, valueField], filters: this.filters, sort: [{ field: timeField, direction: 'asc' }] });
    return cleanPoints(rows.map((r) => ({ t: instantOf(r[timeField]) ?? Number.NaN, v: typeof r[valueField] === 'string' ? Number(r[valueField]) : r[valueField] })));
  }

  /** The last point before the range, where the source can give just it (a native sort and limit); else none. */
  async before(): Promise<Point | undefined> {
    const { timeField, valueField, sourceObject } = this.points;
    const step: PlanStepInput = {
      object: sourceObject, fields: [timeField, valueField],
      filters: [this.filters[0]!, { field: timeField, op: 'lt', value: new Date(this.from).toISOString() }],
      sort: [{ field: timeField, direction: 'desc' }], limit: 1,
    };
    if ((await this.split(step)).native.limit === null) return undefined;
    return cleanPoints((await this.read(step)).map((r) => ({ t: instantOf(r[timeField]) ?? Number.NaN, v: r[valueField] })))[0];
  }

  /** count, sum, min and max by fixed window, where the source computes them; undefined where it cannot. */
  async byWindow(w: { every: number; unit: FixedUnit }): Promise<Map<number, Measures> | undefined> {
    const { timeField, valueField, sourceObject } = this.points;
    const step: PlanStepInput = {
      object: sourceObject, filters: this.filters,
      aggregate: {
        groupBy: [], window: { field: timeField, every: w.every, unit: w.unit, as: 'w' },
        measures: [{ fn: 'count', field: valueField, as: 'n' }, { fn: 'sum', field: valueField, as: 'total' },
          { fn: 'min', field: valueField, as: 'lowest' }, { fn: 'max', field: valueField, as: 'highest' }],
      },
    };
    if ((await this.split(step)).native.aggregate === null) return undefined;
    const out = new Map<number, Measures>();
    const num = (v: unknown) => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
    for (const r of await this.read(step)) {
      const start = num(r['w']);
      if (start === null) continue;
      out.set(start, { count: num(r['n']) ?? 0, sum: num(r['total']), min: num(r['lowest']), max: num(r['highest']) });
    }
    return out;
  }

  /** How many points the range holds, where the source counts; undefined where it cannot. */
  async count(): Promise<number | undefined> {
    const step: PlanStepInput = { object: this.points.sourceObject, filters: this.filters, aggregate: { groupBy: [], measures: [{ fn: 'count', as: 'n' }] } };
    if ((await this.split(step)).native.aggregate === null) return undefined;
    return Number((await this.read(step))[0]?.['n'] ?? 0);
  }
}

/** Windows that would be listed: refused past the answer's bound before anything is read. */
function checkWindows(w: Window, from: number, to: number): void {
  const first = windowOf(from, w)[0];
  const estimate = isFixed(w.unit) ? Math.ceil((to - first) / fixedWindow(w.every, w.unit).width)
    : Math.ceil((to - first) / (28 * 86_400_000 * (w.unit === 'month' ? 1 : w.unit === 'quarter' ? 3 : 12) * w.every));
  if (estimate > SERIES_MAX_WINDOWS * 1.2 || windowed([], w, from, to).length > SERIES_MAX_WINDOWS) {
    refuse('series.too_many_windows', `the range holds more than ${SERIES_MAX_WINDOWS} windows of that width`, 'choose a wider window or a shorter range');
  }
}

function valuesOfBucket(b: Bucket, functions: readonly WindowFunction[]): Record<string, number | null> {
  return Object.fromEntries(functions.map((fn) => [fn, fn === 'count' ? b.count : fn === 'sum' ? (b.count > 0 ? b.sum : null) : b[fn]]));
}

async function windowsOf(reader: Reader, read: Extract<SeriesRead, { kind: 'windows' }>)
  : Promise<{ windows: NonNullable<SeriesView['windows']>; computedBy: SeriesView['computedBy'] }> {
  const w: Window = { every: read.every, unit: read.unit };
  checkWindows(w, reader.from, reader.to);
  const empty = windowed([], w, reader.from, reader.to);
  if (read.functions.every((fn) => SOURCE_FUNCTIONS.has(fn))) {
    // A calendar window from the source's days: each UTC day lies wholly in one month.
    const base = isFixed(w.unit) ? { every: w.every, unit: w.unit } : { every: 1, unit: 'day' as const };
    const rows = await reader.byWindow(base);
    if (rows !== undefined) {
      const byStart = new Map(empty.map((b) => [b.start, b]));
      for (const [start, m] of rows) {
        const b = byStart.get(windowOf(start, w)[0]);
        if (b === undefined || m.count === 0) continue;
        b.count += m.count;
        b.sum += m.sum ?? 0;
        if (m.min !== null) b.min = b.min === null ? m.min : Math.min(b.min, m.min);
        if (m.max !== null) b.max = b.max === null ? m.max : Math.max(b.max, m.max);
      }
      for (const b of empty) if (b.count > 0) b.avg = b.sum / b.count;
      return { computedBy: 'source', windows: empty.map((b) => ({ start: b.start, end: b.end, count: b.count, values: valuesOfBucket(b, read.functions) })) };
    }
  }
  const points = await reader.raw();
  const before = read.functions.includes('twa') ? await reader.before() : undefined;
  const buckets = windowed(points, w, reader.from, reader.to, before);
  return { computedBy: 'silo', windows: buckets.map((b) => ({ start: b.start, end: b.end, count: b.count, values: valuesOfBucket(b, read.functions) })) };
}

async function chartOf(reader: Reader, width: number)
  : Promise<{ points: Point[] | null; chart: NonNullable<SeriesView['chart']>; computedBy: SeriesView['computedBy'] }> {
  const count = await reader.count();
  if (count === undefined || count <= reader.maxRows) {
    const points = await reader.raw();
    if (points.length <= 4 * width) return { points, chart: { width, method: 'points', envelope: null }, computedBy: 'silo' };
    return { points: m4(points, reader.from, reader.to, width), chart: { width, method: 'm4', envelope: null }, computedBy: 'silo' };
  }
  const column = chartWindow(reader.to - reader.from, width);
  const rows = await reader.byWindow(column);
  if (rows === undefined) {
    return refuse('series.too_many_points', `the range holds ${count} points, more than one read may take, and its source cannot reduce them by window`,
      'declare windowed aggregates on the source, hold the series in a series Silo, or read a shorter range');
  }
  const envelope = [...rows].filter(([, m]) => m.count > 0 && m.min !== null && m.max !== null && m.sum !== null)
    .sort(([a], [b]) => a - b).map(([t, m]) => ({ t, min: m.min!, max: m.max!, avg: m.sum! / m.count }));
  return { points: null, chart: { width, method: 'envelope', envelope }, computedBy: 'source' };
}

export async function readSeries(deps: ExecutorDeps, given: Call, input: SeriesInput): Promise<Outcome> {
  const call: Call = { ...given, signal: AbortSignal.any([given.signal, AbortSignal.timeout(deps.bounds.wallTimeMs)]) };
  try {
    return await seriesOf(deps, call, input);
  } catch (error) {
    if (error instanceof Refused) return { outcome: 'refusal', refusal: error.refusal };
    if (error instanceof SeriesError) return { outcome: 'refusal', refusal: { code: 'series.range', reason: error.message } };
    if (call.signal.aborted && !given.signal.aborted) {
      return {
        outcome: 'refusal',
        refusal: { code: 'query.bound_wall_time', reason: 'the series took longer than the time bound to read; refused rather than shown in part', bound: { name: 'wall_time', limit: deps.bounds.wallTimeMs } },
      };
    }
    throw error;
  }
}

async function seriesOf(deps: ExecutorDeps, call: Call, input: SeriesInput): Promise<Outcome> {
  const from = Date.parse(input.from);
  const to = Date.parse(input.to);
  if (!(to > from)) throw new AppError('validation', 'a range ends after it starts', { code: 'series.range' });
  const version = await activeVersion(deps, call);
  const plan = (body: object) => queryPlan.parse({ schemaVersion: PLAN_SCHEMA_VERSION, ontologyVersionId: version.id, ...body });

  // The property as the reader may see it: unknown, withheld or unreadable points are not found.
  const probe = await buildProgram(deps, call, plan({ nodes: [{ objectTypeId: input.objectTypeId }] }), {}, { index: false });
  if (isRefusal(probe)) return probe.code === 'plan.object_type_unavailable' ? { outcome: 'not_found' } : { outcome: 'refusal', refusal: probe };
  const access = probe.nodes[0]!.access.properties.get(input.propertyId);
  if (access === undefined) return { outcome: 'not_found' };
  const points = pointsOf(access.property);
  if (points === undefined) throw new AppError('validation', 'the property is not a time series', { code: 'series.not_a_series' });
  if (access.effect !== 'allow') {
    return { outcome: 'refusal', refusal: { code: 'series.name_hidden', reason: 'the series\' name is masked or redacted for you, so its points are not read', element: { kind: 'property', id: input.propertyId } } };
  }

  const program = await buildProgram(deps, call, plan({ nodes: [{ objectTypeId: input.objectTypeId }], select: [{ node: 0, property: input.propertyId }] }), {}, { index: false });
  if (isRefusal(program)) return { outcome: 'refusal', refusal: program };
  const root = await rootOf(deps, call, program, input.object);
  if (root.outcome === 'not_found') return { outcome: 'not_found' };
  if (root.outcome === 'refused') return { outcome: 'refusal', refusal: root.refusal };
  const property = program.nodes[0]!.access.properties.get(input.propertyId) ?? access;
  const down = root.failed.find((f) => property.property.mappings.some((m) => m.connectionId === f.step.source.connectionId && m.sourceObject === f.step.source.sourceObject));
  if (down !== undefined) {
    return { outcome: 'refusal', refusal: { code: 'query.source_unavailable', reason: 'a system holding the series\' name is not answering, so its points are not read', element: { kind: 'connection', id: down.step.source.connectionId } } };
  }
  const decided = root.object.values.get(input.propertyId);
  if (decided?.state === 'disputed') {
    return { outcome: 'refusal', refusal: { code: 'series.name_disputed', reason: 'the systems holding this object disagree on its series\' name, so no points are read', element: { kind: 'property', id: input.propertyId } } };
  }
  const shown = show(root.object, property).value;
  if (typeof shown !== 'string' && typeof shown !== 'number') {
    return { outcome: 'refusal', refusal: { code: 'series.unnamed', reason: 'this object names no series', element: { kind: 'property', id: input.propertyId } } };
  }
  const name = String(shown);

  const reader = new Reader(deps, call, points, name, from, to);
  let out: Pick<SeriesView, 'points' | 'windows' | 'chart' | 'computedBy'>;
  if (input.read.kind === 'points') {
    out = { points: await reader.raw(), windows: null, chart: null, computedBy: 'silo' };
  } else if (input.read.kind === 'windows') {
    const w = await windowsOf(reader, input.read);
    out = { points: null, windows: w.windows, chart: null, computedBy: w.computedBy };
  } else {
    const c = await chartOf(reader, input.read.width);
    out = { points: c.points, windows: null, chart: c.chart, computedBy: c.computedBy };
  }
  await recordQueryEvent(deps.databases, call.request, call.correlationId, 'series_read', {
    object_type_id: input.objectTypeId, object_id: root.object.id, property_id: input.propertyId, read: input.read.kind, computed_by: out.computedBy,
  });
  const params = access.property.typeParams as { unit?: unknown };
  return {
    outcome: 'series',
    series: {
      objectId: root.object.id, objectTypeId: input.objectTypeId, propertyId: input.propertyId, ontologyVersionId: version.id, name,
      unit: typeof params.unit === 'string' ? params.unit : null, from, to,
      source: { connectionId: points.connectionId, sourceObject: points.sourceObject },
      readAt: new Date().toISOString(), ...out,
    },
  };
}
