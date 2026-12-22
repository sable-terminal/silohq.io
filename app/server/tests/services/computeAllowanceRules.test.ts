// The Data Silo compute allowance's rules on their own (ENG-692; Tommy, 22 December 2026, D-16): the period an
// allowance is counted over, the thresholds told, and how a length of time is said.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  durationWords, percentOf, periodOf, STARTING_PERIOD_START, thresholdsReached,
} from '../../src/services/billing/computeAllowance.service.ts';

const allowance = (period: 'month' | 'year', effectiveFrom: string, allowanceSeconds = '3600') =>
  ({ id: '0193f0a0-0000-7000-8000-000000000001', allowanceSeconds, period, effectiveFrom });

describe('the Data Silo compute allowance (ENG-692)', () => {
  test('with none recorded, the starting allowance: from the beginning, never renewed', () => {
    assert.deepEqual(periodOf(undefined, 10_800, new Date('2027-03-15T10:00:00Z')),
      { allowanceId: null, allowanceSeconds: 10_800, kind: 'starting', start: STARTING_PERIOD_START, end: null });
  });

  test('a monthly allowance counts the calendar month, in UTC, whenever in it the allowance took effect', () => {
    const p = periodOf(allowance('month', '2027-03-20'), 0, new Date('2027-03-31T23:59:59Z'));
    assert.deepEqual([p.kind, p.start, p.end, p.allowanceSeconds], ['month', '2027-03-01T00:00:00.000Z', '2027-04-01T00:00:00.000Z', 3600]);
    const december = periodOf(allowance('month', '2026-01-01'), 0, new Date('2026-12-22T09:00:00Z'));
    assert.deepEqual([december.start, december.end], ['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
  });

  test('a yearly allowance counts each year from the day it took effect', () => {
    const before = periodOf(allowance('year', '2026-06-10'), 0, new Date('2027-06-09T23:00:00Z'));
    assert.deepEqual([before.start, before.end], ['2026-06-10T00:00:00.000Z', '2027-06-10T00:00:00.000Z']);
    const on = periodOf(allowance('year', '2026-06-10'), 0, new Date('2027-06-10T00:00:00Z'));
    assert.deepEqual([on.start, on.end], ['2027-06-10T00:00:00.000Z', '2028-06-10T00:00:00.000Z']);
    const first = periodOf(allowance('year', '2026-06-10'), 0, new Date('2026-06-10T08:00:00Z'));
    assert.deepEqual([first.start, first.end], ['2026-06-10T00:00:00.000Z', '2027-06-10T00:00:00.000Z']);
  });

  test('80% and 100% are told; the share is rounded down', () => {
    assert.deepEqual(thresholdsReached(2_879_999, 3600), []);
    assert.deepEqual(thresholdsReached(2_880_000, 3600), [80]);
    assert.deepEqual(thresholdsReached(3_600_000, 3600), [80, 100]);
    assert.deepEqual([percentOf(3_599_999, 3600), percentOf(3_600_000, 3600), percentOf(7_200_000, 3600)], [99, 100, 200]);
  });

  test('a length of time in words: seconds, then minutes, then hours', () => {
    assert.deepEqual([1, 105, 120, 3_600, 7_199, 7_200, 10_800, 36_000, 360_000].map(durationWords),
      ['1 second', '105 seconds', '2 minutes', '60 minutes', '120 minutes', '2 hours', '3 hours', '10 hours', '100 hours']);
  });
});
