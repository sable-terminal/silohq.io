// Records in effect over time (C.H.A.O.S stage 6, ENG-642; v1.2 item 2): resolved at the date asked about, never the latest.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { disjoint, EFFECTIVE_FROM, EFFECTIVE_TO, inEffect, instantOf, periodsOf, RECORDED, usualDateOf } from '../../src/utils/effective.util.ts';

const revisions = [
  { part: 'PN-1', rev: 'A', from: '2026-01-01', to: '2026-03-31' },
  { part: 'PN-1', rev: 'B', from: '2026-04-01', to: null },
  { part: 'PN-2', rev: 'A', from: '2026-02-01', to: '2026-02-28' },
  { part: 'PN-2', rev: 'C', from: '2026-05-01', to: null },
];
const keyOf = (r: Record<string, unknown>) => String(r['part']);

describe('records in effect over time', () => {
  test('a date resolves to the one period holding it: an inclusive end date, an open last period', () => {
    const periods = periodsOf(revisions, keyOf, 'from', 'to');
    const rev = (part: string, at: string) => inEffect(periods.get(part)!, instantOf(at)!).map((p) => revisions[p.row]!.rev);
    assert.deepEqual(rev('PN-1', '2026-03-31'), ['A'], 'the end date is the last day in effect');
    assert.deepEqual(rev('PN-1', '2026-04-01'), ['B']);
    assert.deepEqual(rev('PN-1', '2026-12-01'), ['B'], 'the latest only where the date is in its period');
    assert.deepEqual(rev('PN-1', '2026-02-10'), ['A'], 'never the latest by default');
  });

  test('a date before every period, or between two, is unknown: nothing, never a guess', () => {
    const periods = periodsOf(revisions, keyOf, 'from', 'to');
    assert.deepEqual(inEffect(periods.get('PN-1')!, instantOf('2025-12-31')!), []);
    assert.deepEqual(inEffect(periods.get('PN-2')!, instantOf('2026-03-15')!), [], 'between an ended period and the next');
  });

  test('without end dates each period runs to the next start; an end on the next start hands that day over', () => {
    const open = periodsOf([{ k: 'X', f: '2026-01-01' }, { k: 'X', f: '2026-06-01' }], (r) => String(r['k']), 'f');
    assert.equal(inEffect(open.get('X')!, instantOf('2026-05-31T23:00:00Z')!).length, 1);
    assert.equal(inEffect(open.get('X')!, instantOf('2026-06-01')!)[0]!.from, instantOf('2026-06-01'));
    const handed = periodsOf([{ k: 'X', f: '2026-01-01', t: '2026-06-01' }, { k: 'X', f: '2026-06-01', t: null }], (r) => String(r['k']), 'f', 't');
    assert.equal(inEffect(handed.get('X')!, instantOf('2026-06-01')!).length, 1, 'exclusive: one record on the handover day');
    assert.ok(disjoint(handed.get('X')!));
  });

  test('overlapping periods are not one record at a date', () => {
    const overlapping = periodsOf([{ k: 'X', f: '2026-01-01', t: '2026-06-30' }, { k: 'X', f: '2026-03-01', t: null }], (r) => String(r['k']), 'f', 't');
    assert.equal(disjoint(overlapping.get('X')!), false);
    assert.equal(inEffect(overlapping.get('X')!, instantOf('2026-04-01')!).length, 2);
  });

  test('dates as sources write them, and the names that say what a date is', () => {
    assert.equal(instantOf('20260315'), instantOf('2026-03-15'));
    assert.equal(instantOf('not a date'), null);
    assert.equal(instantOf(null), null);
    assert.ok(EFFECTIVE_FROM.test('effective_from') && EFFECTIVE_FROM.test('valid_from') && EFFECTIVE_FROM.test('effective_date'));
    assert.ok(!EFFECTIVE_FROM.test('start_date') && !EFFECTIVE_FROM.test('made_on'), 'a work order\'s start is not a period of a key');
    assert.ok(EFFECTIVE_TO.test('effective_to') && EFFECTIVE_TO.test('valid_until') && EFFECTIVE_TO.test('expiry_date'));
    assert.ok(RECORDED.test('updated_at') && RECORDED.test('last_modified') && !RECORDED.test('created_at'));
    assert.equal(usualDateOf(['due_on', 'ordered_on']), 'ordered_on');
    assert.equal(usualDateOf(['made_on']), 'made_on');
    assert.equal(usualDateOf(['due_on', 'made_on']), undefined, 'two dates, neither named for when it happened');
  });
});
