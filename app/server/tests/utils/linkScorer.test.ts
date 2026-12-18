// The candidate scorer (C.H.A.O.S stage 7, ENG-643): logistic regression with a prior, calibration, correlated labels.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { calibration, featuresOf, FEATURES, fit, keyWeights, predict } from '../../src/utils/linkScorer.util.ts';

describe('the candidate scorer', () => {
  test('features are named and in order; a named field with every value a key scores above one named for a role', () => {
    assert.equal(featuresOf({ tested: 10, matched: 10, named: true, namesKey: false, role: false, sameSystem: false }).length, FEATURES.length);
    const w = [0, 1, 0, 2, 0, -2, 0];
    const named = predict(w, featuresOf({ tested: 50, matched: 50, named: true, namesKey: false, role: false, sameSystem: false }));
    const role = predict(w, featuresOf({ tested: 50, matched: 50, named: false, namesKey: false, role: true, sameSystem: false }));
    assert.ok(named > role);
  });

  test('fitted by Newton\'s method, the weights recover the direction of a feature that decides the outcome', () => {
    const xs: number[][] = [];
    const ys: number[] = [];
    for (let i = 0; i < 200; i += 1) {
      const named = i % 2 === 0;
      xs.push(featuresOf({ tested: 20 + (i % 7), matched: 18 + (i % 3), named, namesKey: false, role: !named, sameSystem: i % 3 === 0 }));
      ys.push(named ? (i % 10 === 0 ? 0 : 1) : (i % 10 === 1 ? 1 : 0));
    }
    const ridge = FEATURES.map((_, i) => FEATURES.map((__, j) => (i === j ? 0.01 : 0)));
    const out = fit(xs, ys, xs.map(() => 1), FEATURES.map(() => 0), ridge);
    assert.ok(out.weights[FEATURES.indexOf('named')]! - out.weights[FEATURES.indexOf('role')]! > 2, JSON.stringify(out.weights));
    // A strong prior holds the weights where it is.
    const firm = fit(xs, ys, xs.map(() => 1), out.weights.map(() => 0), FEATURES.map((_, i) => FEATURES.map((__, j) => (i === j ? 1e6 : 0))));
    assert.ok(firm.weights.every((w) => Math.abs(w) < 0.01));
  });

  test('calibration: Brier score, log loss and outcomes by tenths', () => {
    const c = calibration([0.9, 0.9, 0.1, 0.1], [1, 1, 0, 0]);
    assert.ok(Math.abs(c.brier - 0.01) < 1e-9);
    assert.deepEqual(c.bins.map((b) => [b.examples, b.meanObserved]), [[2, 0], [2, 1]]);
  });

  test('labels into one key count once between them', () => {
    assert.deepEqual(keyWeights(['a', 'a', 'b']), [0.5, 0.5, 1]);
  });
});
