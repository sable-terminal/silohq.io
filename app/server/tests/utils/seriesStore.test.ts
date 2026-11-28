// A series Silo's store (D311): files by series and day, roll-ups by hour and day, and a range
// read exactly from its whole days, whole hours and raw edges.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  combine, dayFile, decodePoints, decodeRollUp, encodePoints, encodeRollUp, hourFile, measuresOfPoints, measuresOfRows, mergePoints, rawFile, replaceWindows,
  rollUp, segments, seriesKey, startsIn, DAY_MS, EMPTY, HOUR_MS,
} from '../../src/utils/seriesStore.util.ts';

const T = Date.UTC(2026, 10, 26);
const MIN = 60_000;

describe('layout', () => {
  test('a series by a hash of its Silo and name; days, months and years in UTC', () => {
    const key = seriesKey('s1', 'P1.PRESSURE');
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.notEqual(key, seriesKey('s2', 'P1.PRESSURE'), 'the same name in another Silo is another series');
    assert.equal(rawFile('org/o/series/s/', key, T + 5 * HOUR_MS), `org/o/series/s/${key}/raw/2026-11-26.parquet`);
    assert.equal(hourFile('series/o/s/', key, T), `series/o/s/${key}/1h/2026-11.parquet`);
    assert.equal(dayFile('series/o/s/', key, T), `series/o/s/${key}/1d/2026.parquet`);
    assert.deepEqual(startsIn(Date.UTC(2026, 10, 30, 12), Date.UTC(2027, 0, 1, 1), 'month'), [Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 1), Date.UTC(2027, 0, 1)]);
    assert.equal(startsIn(T, T + 3 * DAY_MS, 'day').length, 3);
  });
});

describe('files and writing', () => {
  test('points and roll-ups through Parquet, as they were', async () => {
    const points = [{ t: T, v: 1.5 }, { t: T + MIN, v: -2 }];
    assert.deepEqual(await decodePoints(encodePoints(points)), points);
    const rows = [{ t: T, n: 2, sum: 3, min: 1, max: 2 }];
    assert.deepEqual(await decodeRollUp(encodeRollUp(rows)), rows);
  });

  test('merged by time, the newer value winning; rolled up by hour; a day written again replaces its own hours only', () => {
    const merged = mergePoints([{ t: T, v: 1 }, { t: T + MIN, v: 2 }], [{ t: T + MIN, v: 5 }, { t: T - MIN, v: 0 }]);
    assert.deepEqual(merged, [{ t: T - MIN, v: 0 }, { t: T, v: 1 }, { t: T + MIN, v: 5 }]);
    const hours = rollUp([{ t: T, v: 1 }, { t: T + 30 * MIN, v: 3 }, { t: T + HOUR_MS, v: 7 }], HOUR_MS);
    assert.deepEqual(hours, [{ t: T, n: 2, sum: 4, min: 1, max: 3 }, { t: T + HOUR_MS, n: 1, sum: 7, min: 7, max: 7 }]);
    const month = [{ t: T - DAY_MS, n: 1, sum: 1, min: 1, max: 1 }, ...hours];
    assert.deepEqual(replaceWindows(month, T, T + DAY_MS, [{ t: T, n: 1, sum: 9, min: 9, max: 9 }]).map((r) => r.sum), [1, 9]);
  });
});

describe('reading a range exactly', () => {
  test('whole days from the daily roll-up, whole hours from the hourly, the edges from raw points', () => {
    assert.deepEqual(segments(T + 10 * MIN, T + 50 * MIN), [{ kind: 'raw', from: T + 10 * MIN, to: T + 50 * MIN }]);
    assert.deepEqual(segments(T + 10 * MIN, T + 3 * HOUR_MS + 5 * MIN).map((s) => s.kind), ['raw', 'hour', 'raw']);
    const long = segments(T - 2 * HOUR_MS - 7 * MIN, T + 2 * DAY_MS + HOUR_MS + 3 * MIN);
    assert.deepEqual(long.map((s) => s.kind), ['raw', 'hour', 'day', 'hour', 'raw']);
    assert.deepEqual(long.map((s) => [s.from, s.to]).flat().filter((_, i, a) => i > 0 && i < a.length - 1).every((t, i, a) => i % 2 === 1 || t === a[i + 1]), true, 'contiguous');
    assert.deepEqual(segments(T, T + DAY_MS).map((s) => s.kind), ['day']);
  });

  test('measures compose: a count, a sum and the extremes, empty as nothing', () => {
    const points = Array.from({ length: 180 }, (_, i) => ({ t: T + i * MIN, v: i % 7 }));
    const whole = measuresOfPoints(points, T, T + 3 * HOUR_MS);
    const hours = rollUp(points, HOUR_MS);
    const composed = combine(combine(measuresOfPoints(points, T, T + 10 * MIN), measuresOfPoints(points, T + 10 * MIN, T + HOUR_MS)), measuresOfRows(hours, T + HOUR_MS, T + 3 * HOUR_MS));
    assert.deepEqual(composed, whole);
    assert.deepEqual(measuresOfRows([], T, T + 1), EMPTY);
  });
});
