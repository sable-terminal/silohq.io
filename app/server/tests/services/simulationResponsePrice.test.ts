// A possible response, priced (ENG-562): each metric worked out again with a branch's changes laid over the
// records they touch, from its value now and the touched records as they stand. Pure.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { meets, priceMetric, type PricedMetric, type RecordChange } from '../../src/services/simulation/responsePrice.service.ts';

const TYPE = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const open = { property: 'status', dataType: 'string' as const, op: 'eq' as const, value: 'open' };
const metric = (over: Partial<PricedMetric>): PricedMetric => ({
  id: 'm', objectTypeId: TYPE, measure: 'sum', property: { apiName: 'value', dataType: 'decimal' }, where: [open], share: [], better: 'lower', ...over,
});
const change = (before: Record<string, unknown> | null, after: Record<string, unknown> | null, over: Partial<RecordChange> = {}): RecordChange => ({
  objectTypeId: TYPE, before, after, unknown: false, ...over,
});
const now = (value: number | null, counted: number | null = null) => ({ value, counted, refused: null });

describe('pricing a response by a metric', () => {
  test('a sum moves by the touched values that meet its conditions, and the direction that is better says which way', () => {
    const p = priceMetric(metric({}), now(1_000, 10), [
      change({ status: 'open', value: 200 }, { status: 'open', value: 50 }),
      // Leaves the metric: its value no longer counts.
      change({ status: 'open', value: 100 }, { status: 'closed', value: 100 }),
      // Not in it before or after.
      change({ status: 'closed', value: 70 }, { status: 'closed', value: 700 }),
      // Of another type: not this metric's.
      change({ status: 'open', value: 1 }, { status: 'open', value: 999 }, { objectTypeId: OTHER }),
    ]);
    assert.deepEqual(p, { now: 1_000, withResponse: 750, change: -250, verdict: 'better', records: 3, unpriced: null });
    assert.equal(priceMetric(metric({ better: 'higher' }), now(1_000, 10), [change({ status: 'open', value: 200 }, { status: 'open', value: 50 })]).verdict, 'worse');
  });

  test('a count counts records entering and leaving it, a deleted record leaves, a created one enters', () => {
    const p = priceMetric(metric({ measure: 'count', property: null }), now(12), [
      change({ status: 'closed' }, { status: 'open' }),
      change({ status: 'open' }, null),
      change(null, { status: 'open' }),
      change(null, { status: 'closed' }),
    ]);
    assert.equal(p.withResponse, 13);
    assert.equal(p.change, 1);
    // A count of a property counts the records holding a value.
    assert.equal(priceMetric(metric({ measure: 'count' }), now(5, 5), [change({ status: 'open', value: null }, { status: 'open', value: 3 })]).withResponse, 6);
  });

  test('an average is worked from its total and how many values it averaged', () => {
    // 4 values averaging 100: total 400. One goes 100 -> 300; one new value 0 enters.
    const p = priceMetric(metric({ measure: 'avg' }), now(100, 4), [
      change({ status: 'open', value: 100 }, { status: 'open', value: 300 }),
      change(null, { status: 'open', value: 0 }),
    ]);
    assert.equal(p.withResponse, 120);
    assert.deepEqual(priceMetric(metric({ measure: 'avg' }), now(100, null), []), { now: 100, withResponse: 100, change: 0, verdict: 'unchanged', records: 0, unpriced: null }, 'nothing of its type changed');
    assert.match(priceMetric(metric({ measure: 'avg' }), now(100, null), [change({ status: 'open', value: 1 }, { status: 'open', value: 2 })]).unpriced!, /how many values/);
  });

  test('a share moves its part and its whole', () => {
    // 10 open orders, 3 of them late: 30%. One late open order is closed (leaves both); one on-time order becomes late.
    const late = { property: 'late', dataType: 'boolean' as const, op: 'eq' as const, value: true };
    const p = priceMetric(metric({ measure: 'share', property: null, share: [late], better: 'lower' }), now(30, 10), [
      change({ status: 'open', late: true }, { status: 'closed', late: true }),
      change({ status: 'open', late: false }, { status: 'open', late: true }),
    ]);
    assert.ok(Math.abs(p.withResponse! - (3 / 9) * 100) < 1e-9);
    assert.equal(p.verdict, 'worse');
  });

  test('a highest value: the touched values against it, unless a touched record held it and nothing after reaches it', () => {
    const max = metric({ measure: 'max', where: [] });
    assert.equal(priceMetric(max, now(500, 20), [change({ value: 10 }, { value: 900 })]).withResponse, 900);
    assert.equal(priceMetric(max, now(500, 20), [change({ value: 10 }, { value: 20 })]).withResponse, 500);
    assert.equal(priceMetric(max, now(500, 20), [change({ value: 500 }, { value: 600 })]).withResponse, 600);
    assert.match(priceMetric(max, now(500, 20), [change({ value: 500 }, { value: 100 })]).unpriced!, /holds the highest value now/);
    assert.match(priceMetric(metric({ measure: 'min', where: [] }), now(5, 20), [change({ value: 5 }, null)]).unpriced!, /holds the lowest value now/);
  });

  test('not priced where it cannot be known: a custom Action, a metric the reader may not work out, a total not added up now', () => {
    assert.match(priceMetric(metric({}), now(1, 1), [change({ status: 'open', value: 1 }, null, { unknown: true })]).unpriced!, /custom Action/);
    assert.equal(priceMetric(metric({}), { value: null, counted: null, refused: 'it reads something you may not see' }, [change(null, { status: 'open', value: 1 })]).unpriced,
      'it reads something you may not see');
    assert.match(priceMetric(metric({}), now(null, 4), [change(null, { status: 'open', value: 1 })]).unpriced!, /more than one currency/);
    // Nothing counted now: the total is what the response brings.
    assert.equal(priceMetric(metric({}), now(null, 0), [change(null, { status: 'open', value: 7 })]).withResponse, 7);
  });

  test('conditions compare as the engine does: numbers as numbers, dates as dates, an empty value meeting only is_null', () => {
    assert.equal(meets({ days: '30' }, { property: 'days', dataType: 'integer', op: 'gte', value: 9 }), true, '30 is not before 9');
    assert.equal(meets({ due: '2026-12-01T10:00:00Z' }, { property: 'due', dataType: 'date', op: 'eq', value: '2026-12-01' }), true);
    assert.equal(meets({ at: '2026-12-01T10:00:00+01:00' }, { property: 'at', dataType: 'timestamp', op: 'lt', value: '2026-12-01T09:30:00Z' }), true);
    assert.equal(meets({ status: null }, { property: 'status', dataType: 'string', op: 'ne', value: 'open' }), false);
    assert.equal(meets({}, { property: 'status', dataType: 'string', op: 'is_null' }), true);
    assert.equal(meets({ code: 'B' }, { property: 'code', dataType: 'enum', op: 'in', value: ['A', 'B'] }), true);
  });
});
