// Metrology (D315): fits recovering known geometry from noisy points, alignment recovering a known
// motion, a synthetic part's deviations measured as they were put in, and mating parts' gaps and
// shims at their fasteners. Points are made here with a seeded generator, so every run is the same.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  alignScan, bestFit, deviations, fitCircle, fitCylinder, fitPlane, fitSphere, gapsAtFasteners, measure, transformCloud, apply,
  type Transform, type Vec,
} from '../../src/utils/metrology.util.ts';
import { PART_FEATURES, random, rotation, scanPart } from '../fixtures/parts.fixture.ts';

const close = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b} (±${tol})`);
const closeVec = (a: Vec, b: Vec, tol: number, what: string) => a.forEach((v, i) => close(v, b[i]!, tol, `${what}[${i}]`));
const flat = (ps: Vec[]) => Float64Array.from(ps.flat());

describe('fits', () => {
  const r = random(1);
  test('a plane: its normal and offset from noisy points; flatness the spread of the points about it', () => {
    const ps: Vec[] = Array.from({ length: 400 }, () => { const x = r.next() * 100; const y = r.next() * 60; return [x, y, 10 + 0.001 * x + r.noise(0.002)]; });
    const f = fitPlane(ps, [0, 0, 1]);
    closeVec(f.normal, [-0.001, 0, 1], 1e-4, 'normal');
    close(f.point[2] - 0.001 * f.point[0], 10, 1e-3, 'offset');
    assert.ok(f.form > 0.005 && f.form < 0.03, `flatness ${f.form}`);
  });

  test('a sphere (a tooling ball) and a hole\'s rim in a tilted plane, to their centre and size', () => {
    const ball: Vec[] = Array.from({ length: 300 }, () => {
      const u = r.next() * 2 - 1; const t = r.next() * 2 * Math.PI; const s = Math.sqrt(1 - u * u); const rad = 6.35 + r.noise(0.001);
      return [50 + rad * s * Math.cos(t), 50 + rad * s * Math.sin(t), 30 + rad * u];
    });
    const f = fitSphere(ball);
    closeVec(f.center, [50, 50, 30], 1e-3, 'centre');
    close(f.radius, 6.35, 1e-3, 'radius');
    const tilt = rotation([1, 0, 0], 20);
    const rim: Vec[] = Array.from({ length: 120 }, (_, i) => {
      const t = (i / 120) * 2 * Math.PI; const rad = 5 + r.noise(0.001);
      const local: Vec = [rad * Math.cos(t), rad * Math.sin(t), r.noise(0.001)];
      return apply({ r: tilt, t: [30, 20, 10] }, local);
    });
    const c = fitCircle(rim, apply({ r: tilt, t: [0, 0, 0] }, [0, 0, 1]));
    closeVec(c.center, [30, 20, 10], 2e-3, 'hole centre');
    close(c.radius, 5, 1e-3, 'hole radius');
  });

  test('a cylinder whose axis leans 2° from where it starts: axis and radius recovered', () => {
    const lean = rotation([0, 1, 0], 2);
    const ps: Vec[] = Array.from({ length: 600 }, () => {
      const t = r.next() * 2 * Math.PI; const h = r.next() * 15; const rad = 6 + r.noise(0.001);
      return apply({ r: lean, t: [80, 15, 10] }, [rad * Math.cos(t), rad * Math.sin(t), h]);
    });
    const f = fitCylinder(ps, { point: [80, 15, 10], axis: [0, 0, 1], radius: 6 });
    closeVec(f.axis, apply({ r: lean, t: [0, 0, 0] }, [0, 0, 1]), 1e-4, 'axis');
    close(f.radius, 6, 1e-3, 'radius');
    assert.ok(f.form < 0.01, `cylindricity ${f.form}`);
  });
});

describe('alignment', () => {
  test('a best fit recovers a known motion exactly', () => {
    const motion: Transform = { r: rotation([1, 2, 3], 17), t: [5, -3, 2] };
    const nominal: Vec[] = [[0, 0, 0], [100, 0, 0], [0, 60, 0], [50, 50, 30], [10, 70, -5]];
    const inverse = { r: [[motion.r[0][0], motion.r[1][0], motion.r[2][0]], [motion.r[0][1], motion.r[1][1], motion.r[2][1]], [motion.r[0][2], motion.r[1][2], motion.r[2][2]]] as Transform['r'], t: [0, 0, 0] as Vec };
    const measured = nominal.map((p) => apply(inverse, [p[0] - 5, p[1] + 3, p[2] - 2]));
    const fit = bestFit(nominal.map((p, i) => ({ measured: measured[i]!, nominal: p })));
    nominal.forEach((p, i) => closeVec(apply(fit, measured[i]!), p, 1e-9, `point ${i}`));
  });
});

describe('a part against its nominal', () => {
  // As scanned: a little turned and shifted on the fixture (within the datums' windows).
  const motion: Transform = { r: rotation([0.3, -0.2, 1], 0.4), t: [0.35, -0.2, 0.15] };
  const scan = transformCloud(flat(scanPart(7)), motion);
  const aligned = alignScan(scan, PART_FEATURES.slice(0, 3));

  test('aligned by its datums A, B and C, in a few passes, to the micrometre', () => {
    assert.ok(aligned.passes <= 5);
    const corner = apply(aligned.transform, apply(motion, [0, 0, 10]));
    closeVec(corner, [0, 0, 10], 2e-3, 'the datum corner');
  });

  test('each feature measured: a hole made off position fails true position, a boss made large fails size, the rest pass', () => {
    const m = new Map(PART_FEATURES.slice(3).map((f) => [f.key, measure(aligned.positions, f)]));
    const h1 = m.get('hole_1')!;
    assert.equal(h1.status, 'measured');
    assert.ok(h1.truePosition! < 0.02 && h1.ok === true, JSON.stringify(h1.checks));
    const h2 = m.get('hole_2')!;
    close(h2.truePosition!, 2 * Math.hypot(0.1, 0.05), 0.01, 'hole 2 true position');
    assert.deepEqual(h2.checks.map((c) => [c.tolerance, c.ok]), [['position', false], ['size', true]]);
    const boss = m.get('boss')!;
    close(boss.size!, 0.04, 0.005, 'boss size');
    assert.deepEqual(boss.checks.map((c) => [c.tolerance, c.ok]), [['size', false], ['orientation', true]]);
    const top = measure(aligned.positions, PART_FEATURES[0]!);
    assert.ok(top.form! < 0.05 && top.ok === true, `flatness ${top.form}`);
  });

  test('a feature with nothing near its nominal says so; each point\'s deviation from its feature\'s nominal surface, for the map', () => {
    const missing = measure(aligned.positions, { ...PART_FEATURES[3]!, key: 'hole_3', position: [10, 50, 10] });
    assert.deepEqual([missing.status, missing.ok], ['not_enough_points', null]);
    const dev = deviations(aligned.positions, [PART_FEATURES[5]!]);
    const taken = [...dev].filter((v) => !Number.isNaN(v));
    close(taken.reduce((s, v) => s + v, 0) / taken.length, 0.02, 0.003, 'the boss\'s points stand 0.02 proud on average');
  });
});

describe('mating parts', () => {
  test('the gap at each fastener along its axis, and the shim past the nominal gap in steps; an interference needs none', () => {
    const r = random(3);
    // The first part's face at z = 0; the second's leaning so the gap runs from -0.05 at x = 0 to 0.55 at x = 120.
    const first: Vec[] = [];
    const second: Vec[] = [];
    for (let n = 0; n < 8000; n++) {
      const x = r.next() * 120; const y = r.next() * 40;
      first.push([x, y, r.noise(0.002)]);
      second.push([x, y, -0.05 + 0.005 * x + r.noise(0.002)]);
    }
    const fasteners = [0, 40, 80, 120].map((x, i) => ({ key: `f${i + 1}`, position: [x, 20, 0] as Vec, axis: [0, 0, 1] as Vec }));
    const gaps = gapsAtFasteners(flat(first), flat(second), fasteners, { radius: 6, depth: 2, nominalGap: 0.1, shimStep: 0.1 });
    const expected = [-0.05, 0.15, 0.35, 0.55];
    gaps.forEach((g, i) => close(g.gap!, expected[i]!, 0.01, `${g.key} gap`));
    assert.deepEqual(gaps.map((g) => g.shim), [0, 0.1, 0.3, 0.5]);
    const none = gapsAtFasteners(flat(first), flat(second), [{ key: 'off', position: [500, 500, 0], axis: [0, 0, 1] }], { radius: 6, depth: 2 });
    assert.deepEqual([none[0]!.status, none[0]!.shim], ['not_enough_points', null]);
  });
});
