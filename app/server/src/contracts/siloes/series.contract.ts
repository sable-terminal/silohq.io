// Series Siloes (D311; catalogue: siloes-import): copies of series a customer keeps in Silo,
// where their historian is slow, far, or not kept long enough. Each point is a time and a value
// of a named series; Silo holds them as Parquet files by series and day, with hourly and daily
// roll-ups (utils/seriesStore.util.ts), and the Silo answers as a source at once (66.5): a
// connection whose one object, points, a time-series property names as where its points are.
//
// - Creating one (silo.create): its purpose and retention, as any Silo.
// - Appending (silo.import): points by series; a point at a time the series already holds
//   replaces it. Times are ISO 8601 (an instant with an offset, or UTC without one) or epoch
//   milliseconds; values finite numbers. A point older than the Silo keeps, or in the future by
//   more than a day, is refused with the rest of the request, never dropped quietly.
// Names and values are record values: never logged, never in an error, never in a path (a series
// is filed by a hash of its Silo and name).

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { siloView } from './siloes.contract.ts';
import { keptInChoice } from './import.contract.ts';

/** Points one append carries. */
export const SERIES_APPEND_MAX_POINTS = 100_000;

const point = z.strictObject({ t: z.union([z.string().min(10).max(40), z.number()]), v: z.number().finite() });

export const createSeriesSilo = defineContract({
  service: 'siloes-import', name: 'createSeriesSilo', method: 'POST', path: '/v1/series-siloes',
  callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    name: z.string().trim().min(1).max(200), purpose: z.string().trim().min(1).max(2000), retentionDays: z.int().min(1).max(36_500),
    /** D326: the series' files kept in a folder of one of the organisation's own bucket or SFTP connections; silo.enable. */
    keptIn: z.strictObject({ files: keptInChoice.shape.files.unwrap() }).optional(),
    /** D326: the store disclosure accepted by the person choosing the store. */
    storeAcknowledged: z.literal(true).optional(),
  }).refine((b) => b.keptIn === undefined || b.storeAcknowledged === true, { message: 'keeping a Silo in your own store needs its disclosure accepted', path: ['storeAcknowledged'] }),
  response: siloView, status: 201,
});

export const appendSeriesPoints = defineContract({
  service: 'siloes-import', name: 'appendSeriesPoints', method: 'POST', path: '/v1/series-siloes/:siloId/points',
  callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  params: z.strictObject({ siloId: z.uuid() }),
  body: z.strictObject({
    series: recordValue(z.array(z.strictObject({ name: z.string().min(1).max(4_096), points: z.array(point).min(1) })).min(1).max(1_000)),
  }).refine((b) => b.series.reduce((n, s) => n + s.points.length, 0) <= SERIES_APPEND_MAX_POINTS, `at most ${SERIES_APPEND_MAX_POINTS} points an append`),
  response: z.object({ series: z.int(), points: z.int(), days: z.int() }),
  maxBodyBytes: 16 * 1024 * 1024,
});

/** What a series Silo holds: counts, never a name. */
export const readSeriesSiloTotals = defineContract({
  service: 'siloes-import', name: 'readSeriesSiloTotals', method: 'GET', path: '/v1/series-siloes/:siloId/totals',
  callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ siloId: z.uuid() }),
  response: z.object({ series: z.int(), points: z.int(), connectionId: z.uuid().nullable() }),
});
