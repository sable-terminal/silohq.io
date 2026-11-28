// Time series (D311): windows aligned the same in every read, each window's measures (the time
// weighted average holding each value until the next), gaps as gaps, and downsampling that keeps a
// line's shape (LTTB) or every spike (M4).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cleanPoints, fixedWindow, instantOf, lttb, m4, MAX_WINDOWS, SeriesError, valuesOf, windowed, windowOf } from '../../src/utils/timeSeries.util.ts';

const T = Date.UTC(2026, 10, 28);
const min = 60_000;

describe('windows', () => {
  test('fixed widths from the epoch in UTC; weeks from Monday; months, quarters and years by the calendar', () => {
    assert.deepEqual(windowOf(T + 7 * min + 5_000, { every: 5, unit: 'minute' }), [T + 5 * min, T + 10 * min]);
    assert.deepEqual(windowOf(T + 13 * 3_600_000, { every: 1, unit: 'day' }), [T, T + 86_400_000]);
    assert.deepEqual(windowOf(Date.UTC(2026, 10, 28, 12), { every: 1, unit: 'week' }), [Date.UTC(2026, 10, 23), Date.UTC(2026, 10, 30)], '28 November 2026 is a Saturday; its week began Monday the 23rd');
    assert.deepEqual(windowOf(Date.UTC(2026, 10, 28), { every: 1, unit: 'quarter' }), [Date.UTC(2026, 9, 1), Date.UTC(2027, 0, 1)]);
    assert.deepEqual(windowOf(Date.UTC(2026, 1, 3), { every: 1, unit: 'month' }), [Date.UTC(2026, 1, 1), Date.UTC(2026, 2, 1)]);
    assert.throws(() => windowOf(T, { every: 0, unit: 'hour' }), SeriesError);
  });
});

describe('times', () => {
  test('ISO text with an offset, or without one as UTC, a date at its midnight UTC; milliseconds and Dates as they are; nothing guessed', () => {
    assert.equal(instantOf('2026-11-28T10:00:00+01:00'), Date.UTC(2026, 10, 28, 9));
    assert.equal(instantOf('2026-11-28 10:00:00'), Date.UTC(2026, 10, 28, 10), 'a timestamp without a zone is UTC, whatever zone this process runs in');
    assert.equal(instantOf('2026-11-28T10:00:00.250Z'), Date.UTC(2026, 10, 28, 10, 0, 0, 250));
    assert.equal(instantOf('2026-11-28'), Date.UTC(2026, 10, 28));
    assert.equal(instantOf(T), T);
    assert.equal(instantOf(new Date(T)), T);
    for (const bad of ['28/11/2026', 'soon', '', null, undefined, Number.NaN, {}]) assert.equal(instantOf(bad), undefined, String(bad));
  });

  test('a fixed window\'s width and origin, as a source computes it', () => {
    assert.deepEqual(fixedWindow(15, 'minute'), { width: 900_000, origin: 0 });
    assert.deepEqual(fixedWindow(2, 'week'), { width: 2 * 604_800_000, origin: 4 * 86_400_000 });
  });
});

describe('measures by window', () => {
  const points = cleanPoints([
    { t: T + 1 * min, v: 10 }, { t: T + 4 * min, v: 20 }, { t: T + 2 * min, v: 'bad' }, { t: T + 6 * min, v: 30 }, { t: T + 14 * min, v: Number.NaN },
  ]);

  test('average, extremes, sum, count, first and last per window; an empty window a gap, never a zero', () => {
    const b = windowed(points, { every: 5, unit: 'minute' }, T, T + 15 * min);
    assert.deepEqual(b.map((k) => [k.count, k.avg, k.min, k.max, k.first, k.last]), [[2, 15, 10, 20, 10, 20], [1, 30, 30, 30, 30, 30], [0, null, null, null, null, null]]);
    assert.deepEqual(valuesOf(b, 'count').map((x) => x.v), [2, 1, 0]);
    assert.deepEqual(valuesOf(b, 'sum').map((x) => x.v), [30, 30, null]);
  });

  test('the time weighted average holds each value until the next, carried in from before the range', () => {
    const b = windowed(points, { every: 5, unit: 'minute' }, T, T + 10 * min, { t: T - min, v: 0 });
    // First window: 0 for 1 min, 10 for 3 min, 20 for 1 min = 50 over 5 min. Second: 20 for 1 min, 30 for 4 min = 140 over 5.
    assert.deepEqual(b.map((k) => k.twa), [10, 28]);
    assert.equal(windowed(points, { every: 5, unit: 'minute' }, T, T + 5 * min)[0]!.twa, (10 * 3 + 20 * 1) / 4, 'without a value before, only the time covered counts');
  });

  test('a range is bounded in windows, and runs forward', () => {
    assert.throws(() => windowed([], { every: 1, unit: 'second' }, 0, (MAX_WINDOWS + 1) * 1000), /wider window/);
    assert.throws(() => windowed([], { every: 1, unit: 'second' }, T, T), SeriesError);
  });
});

describe('downsampling for charts', () => {
  const sine = Array.from({ length: 10_000 }, (_, i) => ({ t: i, v: Math.sin(i / 200) + (i === 5_000 ? 25 : 0) }));

  test('LTTB keeps the first and last and the line\'s shape in the points it is given', () => {
    const out = lttb(sine, 500);
    assert.equal(out.length, 500);
    assert.deepEqual([out[0], out.at(-1)], [sine[0], sine.at(-1)]);
    assert.ok(out.some((p) => p.v > 20), 'the spike is the largest triangle around it');
    assert.equal(lttb(sine.slice(0, 10), 500).length, 10, 'fewer points than asked: all of them');
  });

  test('M4 keeps every column\'s first, last, minimum and maximum, so a spike survives at any width', () => {
    const out = m4(sine, 0, 10_000, 100);
    assert.ok(out.length <= 400);
    assert.ok(out.some((p) => p.v > 20));
    for (let i = 1; i < out.length; i++) assert.ok(out[i]!.t >= out[i - 1]!.t, 'in time order');
  });
});
