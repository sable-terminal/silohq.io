// A replay of an answer over time (D422): how long it runs, what each moment shows, and the scale it is drawn on.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { durationOf, frameAt, scaleOf } from '../src/views/ask/replayFrames.view.ts';

const months = [{ label: 'Aug', value: 4 }, { label: 'Sep', value: 7 }, { label: 'Oct', value: 3 }, { label: 'Nov', value: 9 }];

describe('a replay of an answer over time (D422)', () => {
  test('runs about two thirds of a second a period, between six and thirty seconds', () => {
    assert.equal(durationOf(4), 6_000);
    assert.equal(durationOf(20), 13_000);
    assert.equal(durationOf(200), 30_000);
  });

  test('draws its periods one by one, the next growing, then holds the whole picture', () => {
    assert.deepEqual(frameAt(months, 0), { drawn: 0, growing: 0, at: months[0] });
    const mid = frameAt(months, 0.3);
    assert.equal(mid.drawn, 1);
    assert.ok(mid.growing > 0.4 && mid.growing < 0.6);
    assert.equal(mid.at, months[1], 'it is at the period growing');
    assert.deepEqual(frameAt(months, 0.8), { drawn: 4, growing: 0, at: months[3] });
    assert.deepEqual(frameAt(months, 1), { drawn: 4, growing: 0, at: months[3] });
    assert.deepEqual(frameAt([], 0.5), { drawn: 0, growing: 0, at: undefined });
  });

  test('is drawn from zero to a round top, or from below zero where a figure is', () => {
    assert.deepEqual(scaleOf(months), { low: 0, high: 9 });
    assert.deepEqual(scaleOf([{ label: 'a', value: 1_234 }]), { low: 0, high: 2_000 });
    assert.deepEqual(scaleOf([{ label: 'a', value: -5 }, { label: 'b', value: 12 }]), { low: -5, high: 20 });
  });
});
