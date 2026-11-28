// Parts for the metrology tests (D315), made in code with a seeded generator so every run is the
// same: a plate with two holes and a boss, made with known errors, and plain plates for mating.

import type { NominalFeature, Transform, Vec } from '../../src/utils/metrology.util.ts';

/** A seeded generator (mulberry32) and normal noise (Box-Muller). */
export function random(seed: number) {
  let a = seed;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, noise: (sd: number) => sd * Math.sqrt(-2 * Math.log(next() || 1e-12)) * Math.cos(2 * Math.PI * next()) };
}

/** Rotation about an axis by degrees. */
export function rotation(axis: Vec, deg: number): Transform['r'] {
  const n = Math.hypot(...axis); const [x, y, z] = axis.map((v) => v / n) as Vec;
  const t = (deg * Math.PI) / 180; const c = Math.cos(t); const s = Math.sin(t); const C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}

/**
 * A plate 100 × 60, its top at z = 10 (datum A), its sides x = 0 (B) and y = 0 (C); a hole Ø10 at
 * (30, 20), a hole Ø8 at (70, 40), a boss Ø12 at (80, 15). As made: hole 2 is 0.1 and -0.05 off,
 * the boss 0.04 large.
 */
export const PART_FEATURES: NominalFeature[] = [
  { key: 'a', kind: 'plane', position: [50, 30, 10], direction: [0, 0, 1], extent: 70, window: 1, tolerances: { form: 0.05 } },
  { key: 'b', kind: 'plane', position: [0, 30, 5], direction: [-1, 0, 0], extent: 40, window: 1 },
  { key: 'c', kind: 'plane', position: [50, 0, 5], direction: [0, -1, 0], extent: 60, window: 1 },
  { key: 'hole_1', kind: 'hole', position: [30, 20, 10], direction: [0, 0, 1], diameter: 10, extent: 5, window: 0.5, tolerances: { position: 0.1, size: { minus: 0.05, plus: 0.05 } } },
  { key: 'hole_2', kind: 'hole', position: [70, 40, 10], direction: [0, 0, 1], diameter: 8, extent: 5, window: 0.5, tolerances: { position: 0.1, size: { minus: 0.05, plus: 0.05 } } },
  { key: 'boss', kind: 'cylinder', position: [80, 15, 17.5], direction: [0, 0, 1], diameter: 12, extent: 7, window: 0.5, tolerances: { size: { minus: 0.02, plus: 0.02 }, orientation: 0.5 } },
];

export function scanPart(seed: number): Vec[] {
  const r = random(seed);
  const ps: Vec[] = [];
  const holes = [{ c: [30, 20], d: 10 }, { c: [70.1, 39.95], d: 8 }];
  const inHole = (x: number, y: number) => holes.some((h) => Math.hypot(x - h.c[0]!, y - h.c[1]!) < h.d / 2 + 0.6) || Math.hypot(x - 80, y - 15) < 6.6;
  for (let n = 0; n < 6000; n++) { const x = r.next() * 100; const y = r.next() * 60; if (!inHole(x, y)) ps.push([x, y, 10 + r.noise(0.003)]); }
  for (let n = 0; n < 1500; n++) ps.push([r.noise(0.003), r.next() * 60, r.next() * 10]);
  for (let n = 0; n < 2000; n++) ps.push([r.next() * 100, r.noise(0.003), r.next() * 10]);
  for (const h of holes) for (let n = 0; n < 400; n++) { const t = r.next() * 2 * Math.PI; const z = 10 - r.next() * 4; const rad = h.d / 2 + r.noise(0.002); ps.push([h.c[0]! + rad * Math.cos(t), h.c[1]! + rad * Math.sin(t), z]); }
  for (let n = 0; n < 800; n++) { const t = r.next() * 2 * Math.PI; const z = 10.5 + r.next() * 14; const rad = 6.02 + r.noise(0.002); ps.push([80 + rad * Math.cos(t), 15 + rad * Math.sin(t), z]); }
  return ps;
}

/** A plate 120 × 40 × 10 for mating: its bottom (z = -10, datum A), sides x = 0 (B) and y = 0 (C), its top (the mating face) as given. */
export const PLATE_FEATURES: NominalFeature[] = [
  { key: 'a', kind: 'plane', position: [60, 20, -10], direction: [0, 0, -1], extent: 70, window: 1 },
  { key: 'b', kind: 'plane', position: [0, 20, -5], direction: [-1, 0, 0], extent: 30, window: 1 },
  { key: 'c', kind: 'plane', position: [60, 0, -5], direction: [0, -1, 0], extent: 70, window: 1 },
];

export function scanPlate(seed: number, top: (x: number, y: number) => number): Vec[] {
  const r = random(seed);
  const ps: Vec[] = [];
  for (let n = 0; n < 5000; n++) { const x = r.next() * 120; const y = r.next() * 40; ps.push([x, y, top(x, y) + r.noise(0.002)]); }
  for (let n = 0; n < 5000; n++) ps.push([r.next() * 120, r.next() * 40, -10 + r.noise(0.002)]);
  for (let n = 0; n < 1000; n++) ps.push([r.noise(0.002), r.next() * 40, -10 + r.next() * 10]);
  for (let n = 0; n < 2000; n++) ps.push([r.next() * 120, r.noise(0.002), -10 + r.next() * 10]);
  return ps;
}

/** Points as a binary little-endian PLY (double coordinates). */
export function plyOf(points: readonly Vec[]): Buffer {
  const header = Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex ${points.length}\nproperty double x\nproperty double y\nproperty double z\nend_header\n`);
  const body = Buffer.alloc(points.length * 24);
  points.forEach((p, i) => { body.writeDoubleLE(p[0], i * 24); body.writeDoubleLE(p[1], i * 24 + 8); body.writeDoubleLE(p[2], i * 24 + 16); });
  return Buffer.concat([header, body]);
}

/** A rigid motion applied to points. */
export const moved = (points: readonly Vec[], x: Transform): Vec[] => points.map((p) => [
  x.r[0][0] * p[0] + x.r[0][1] * p[1] + x.r[0][2] * p[2] + x.t[0], x.r[1][0] * p[0] + x.r[1][1] * p[1] + x.r[1][2] * p[2] + x.t[1], x.r[2][0] * p[0] + x.r[2][1] * p[1] + x.r[2][2] * p[2] + x.t[2],
]);
