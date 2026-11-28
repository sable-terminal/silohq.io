// A time series' points (D311): one object's time-series property, read where its points live
// (a historian's table or recorded values, a series Silo) under the reader's access, over a
// range, as its points, by window, or drawn as a chart.
//
// The object is opened as the object view opens it (by a record's reference or its Silo id) and
// its value for the property is the series' name; a property the reader may not see, or whose
// points' connection or fields they may not read, is not found. A name the reader sees masked or
// redacted is refused: its points are not read for them either. The points are the records of
// the property's points object whose series field equals the name and whose time is in
// [from, to); a value that is not a number is a gap, never a zero.
//
// Reads:
//   points   every point in the range, in time order, at most the per-step row bound; more is
//            refused, never cut.
//   windows  each window of the range (fixed widths from the Unix epoch in UTC, weeks from
//            Monday; calendar months, quarters and years in UTC) with the measures asked for:
//            avg, min, max, sum, count, first, last and twa (time weighted, each value holding
//            until the next, carried in from the last point before the range). An empty window
//            is listed with count 0 and null measures. avg, min, max, sum and count are computed
//            by the source where its manifest declares windowed aggregates (months and the like
//            from its days); otherwise, and for first, last and twa, by Silo over the points.
//   chart    a line `width` pixels wide: every point where there are few; the first, last,
//            lowest and highest point of each pixel column where the points fit the row bound
//            (M4, so every spike is drawn); otherwise each column's window from the source, its
//            lowest, highest and average (an envelope), so a billion points draw as a line.
// Times are epoch milliseconds. Values are record values for the reader only: never logged,
// cached or stored.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { refusal } from '../planner/plan.contract.ts';
import { WINDOW_FUNCTIONS, WINDOW_UNITS } from '../../utils/timeSeries.util.ts';
import { objectReference } from './objectView.contract.ts';
import { EXECUTOR_CALLERS, RUN_TIMEOUT_MS } from './result.contract.ts';

/** Windows in one answer. */
export const SERIES_MAX_WINDOWS = 10_000;
/** The widest chart. */
export const CHART_MAX_WIDTH = 4_096;

const instant = z.iso.datetime({ offset: true });
const point = z.object({ t: z.number(), v: z.number() });

export const seriesRead = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('points') }),
  z.strictObject({
    kind: z.literal('windows'),
    every: z.int().min(1).max(100_000),
    unit: z.enum(WINDOW_UNITS),
    functions: z.array(z.enum(WINDOW_FUNCTIONS)).min(1).max(WINDOW_FUNCTIONS.length),
  }),
  z.strictObject({ kind: z.literal('chart'), width: z.int().min(16).max(CHART_MAX_WIDTH) }),
]);
export type SeriesRead = z.infer<typeof seriesRead>;

export const seriesView = z.object({
  objectId: z.uuid(),
  objectTypeId: z.uuid(),
  propertyId: z.uuid(),
  ontologyVersionId: z.uuid(),
  /** The series' name: the object's value for the property. */
  name: z.string(),
  unit: z.string().nullable(),
  from: z.number(),
  to: z.number(),
  /** Where the points were read: the connection and its object. */
  source: z.object({ connectionId: z.uuid(), sourceObject: z.string() }),
  /** Who reduced the points: the source (pushed down) or Silo over the points read. */
  computedBy: z.enum(['source', 'silo']),
  readAt: z.string(),
  /** points: the points; chart: as drawn (every point, or M4's). Otherwise null. */
  points: z.array(point).nullable(),
  /** windows: each window of the range, its measures by function. */
  windows: z.array(z.object({
    start: z.number(), end: z.number(), count: z.int(),
    values: z.record(z.string(), z.number().nullable()),
  })).nullable(),
  /** chart: how it was drawn, and for an envelope each column's window. */
  chart: z.object({
    width: z.int(),
    method: z.enum(['points', 'm4', 'envelope']),
    envelope: z.array(z.object({ t: z.number(), min: z.number(), max: z.number(), avg: z.number() })).nullable(),
  }).nullable(),
});
export type SeriesView = z.infer<typeof seriesView>;

export const readSeries = defineContract({
  service: 'executor', name: 'readSeries', method: 'POST', path: '/v1/series',
  callers: ['gateway', ...EXECUTOR_CALLERS],
  timeoutMs: RUN_TIMEOUT_MS,
  // A read changes nothing.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    objectTypeId: z.uuid(),
    object: objectReference,
    propertyId: z.uuid(),
    from: instant,
    to: instant,
    read: seriesRead,
    purposeSessionIds: z.array(z.uuid()).max(16).optional(),
  }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('series'), series: seriesView }),
    /** No such object or property, or none the reader may see: one answer, so existence is never disclosed. */
    z.object({ outcome: z.literal('not_found') }),
    z.object({ outcome: z.literal('refusal'), refusal }),
  ]),
  maxBodyBytes: 4096,
});
