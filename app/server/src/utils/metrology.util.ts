// Metrology (D315), pure: a scan's features fitted, the scan aligned to its part's datums, each
// feature compared with its nominal position and tolerances, and two mating parts compared at each
// fastener to give the gap there and the shim it needs.
//
// - Fitting is least squares, as coordinate measuring software fits: a plane by its points'
//   principal axes; a sphere and a hole (a circle in its plane) algebraically, then geometrically
//   by Gauss-Newton; a cylinder by Gauss-Newton over its axis and radius from the nominal axis.
//   Each fit drops points more than three of its own standard deviations off and fits again
//   (until none are, five times at most), so a stray point (a clamp, a reflection, the top of a
//   neighbouring wall) does not move the feature.
// - Points are taken for a feature from around its nominal: within its search window of the
//   nominal surface, within its extent. The scan must be roughly in place (aligned by its datums,
//   or a best fit on reference points) before features are taken.
// - Datums (ASME Y14.5 and ISO 5459, primary, secondary, tertiary): the primary (a plane or an axis)
//   fixes three degrees of freedom, the secondary two, the tertiary one. The same construction from
//   the nominal datums and from the measured ones gives two frames; the scan moves from one to the
//   other. A best fit (Horn's closed form, unit quaternions) on corresponding points is the other way.
// - Deviation: position (the feature's measured location against nominal, true position as the
//   diameter of the zone it needs: twice its offset across the axis), size (diameter against
//   nominal), form (flatness, roundness, cylindricity, sphericity: the spread of the points about
//   the fitted feature) and orientation (degrees between axes or normals), each against its
//   tolerance where given.
// Units are the part's (millimetres, usually); angles in degrees.

export type Vec = [number, number, number];
export type Mat = [Vec, Vec, Vec];

const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec): Vec => { const n = norm(a); return n === 0 ? [0, 0, 1] : scale(a, 1 / n); };
const mulMat = (m: Mat, v: Vec): Vec => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const transpose = (m: Mat): Mat => [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
const matMul = (a: Mat, b: Mat): Mat => {
  const bt = transpose(b);
  return [[dot(a[0], bt[0]), dot(a[0], bt[1]), dot(a[0], bt[2])], [dot(a[1], bt[0]), dot(a[1], bt[1]), dot(a[1], bt[2])], [dot(a[2], bt[0]), dot(a[2], bt[1]), dot(a[2], bt[2])]];
};
const angleDeg = (a: Vec, b: Vec, line = false): number => {
  const c = Math.min(1, Math.max(-1, dot(unit(a), unit(b))));
  return (Math.acos(line ? Math.abs(c) : c) * 180) / Math.PI;
};

/** A rigid motion: p -> r p + t. */
export interface Transform { r: Mat; t: Vec }
export const IDENTITY: Transform = { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
export const apply = (x: Transform, p: Vec): Vec => add(mulMat(x.r, p), x.t);
const applyDir = (x: Transform, d: Vec): Vec => mulMat(x.r, d);

/** A cloud moved by a transform (a new array). */
export function transformCloud(positions: Float64Array, x: Transform): Float64Array {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const p = apply(x, [positions[i]!, positions[i + 1]!, positions[i + 2]!]);
    out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2];
  }
  return out;
}

/** Eigenvalues and eigenvectors (columns) of a symmetric matrix, by Jacobi rotations; ascending. */
export function symmetricEigen(a: number[][]): { values: number[]; vectors: number[][] } {
  const n = a.length;
  const m = a.map((row) => [...row]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j): number => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += m[p]![q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(m[p]![q]!) < 1e-300) continue;
      const theta = (m[q]![q]! - m[p]![p]!) / (2 * m[p]![q]!);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < n; k++) {
        const mkp = m[k]![p]!; const mkq = m[k]![q]!;
        m[k]![p] = c * mkp - s * mkq; m[k]![q] = s * mkp + c * mkq;
      }
      for (let k = 0; k < n; k++) {
        const mpk = m[p]![k]!; const mqk = m[q]![k]!;
        m[p]![k] = c * mpk - s * mqk; m[q]![k] = s * mpk + c * mqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = v[k]![p]!; const vkq = v[k]![q]!;
        v[k]![p] = c * vkp - s * vkq; v[k]![q] = s * vkp + c * vkq;
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => m[i]![i]! - m[j]![j]!);
  return { values: order.map((i) => m[i]![i]!), vectors: Array.from({ length: n }, (_, r) => order.map((i) => v[r]![i]!)) };
}

/** Solves a small linear system by Gaussian elimination with partial pivoting; undefined where singular. */
function solve(a: number[][], b: number[]): number[] | undefined {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-14) return undefined;
    [m[c], m[p]] = [m[p]!, m[c]!];
    for (let r = c + 1; r < n; r++) {
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r]![n]!;
    for (let k = r + 1; k < n; k++) s -= m[r]![k]! * x[k]!;
    x[r] = s / m[r]![r]!;
  }
  return x;
}

type Points = Vec[];
const pointsOf = (positions: Float64Array, indices: readonly number[]): Points => indices.map((i) => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!]);
const centroidOf = (ps: Points): Vec => scale(ps.reduce((s, p) => add(s, p), [0, 0, 0] as Vec), 1 / ps.length);

// ----------------------------------------------------------------------------- fits

export interface PlaneFit { kind: 'plane'; point: Vec; normal: Vec; rms: number; form: number; count: number }
export interface SphereFit { kind: 'sphere'; center: Vec; radius: number; rms: number; form: number; count: number }
export interface CircleFit { kind: 'circle'; center: Vec; normal: Vec; radius: number; rms: number; form: number; count: number }
export interface CylinderFit { kind: 'cylinder'; point: Vec; axis: Vec; radius: number; rms: number; form: number; count: number }
export type Fit = PlaneFit | SphereFit | CircleFit | CylinderFit;

/** Residuals' root mean square and their spread (largest minus smallest): the form error. */
const spread = (r: number[]) => ({ rms: Math.sqrt(r.reduce((s, x) => s + x * x, 0) / r.length), form: Math.max(...r) - Math.min(...r) });

export function fitPlane(ps: Points, towards?: Vec): PlaneFit {
  const c = centroidOf(ps);
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of ps) { const d = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i]![j]! += d[i]! * d[j]!; }
  const e = symmetricEigen(cov);
  let normal = unit([e.vectors[0]![0]!, e.vectors[1]![0]!, e.vectors[2]![0]!]);
  // Pointing the nominal's way, so a measured and a nominal plane compare.
  if (towards !== undefined && dot(normal, towards) < 0) normal = scale(normal, -1);
  return { kind: 'plane', point: c, normal, ...spread(ps.map((p) => dot(sub(p, c), normal))), count: ps.length };
}

export function fitSphere(ps: Points): SphereFit {
  // Algebraic: x² + y² + z² = 2ax + 2by + 2cz + d, then geometric by Gauss-Newton.
  const ata = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  const atb = [0, 0, 0, 0];
  for (const p of ps) {
    const row = [2 * p[0], 2 * p[1], 2 * p[2], 1];
    const rhs = dot(p, p);
    for (let i = 0; i < 4; i++) { atb[i]! += row[i]! * rhs; for (let j = 0; j < 4; j++) ata[i]![j]! += row[i]! * row[j]!; }
  }
  const s = solve(ata, atb) ?? [...centroidOf(ps), 0];
  let center: Vec = [s[0]!, s[1]!, s[2]!];
  let radius = Math.sqrt(Math.max(0, s[3]! + dot(center, center)));
  for (let it = 0; it < 20; it++) {
    const jtj = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    const jtr = [0, 0, 0, 0];
    for (const p of ps) {
      const d = sub(p, center);
      const dist = norm(d) || 1e-12;
      const r = dist - radius;
      const j = [-d[0] / dist, -d[1] / dist, -d[2] / dist, -1];
      for (let a = 0; a < 4; a++) { jtr[a]! += j[a]! * r; for (let b = 0; b < 4; b++) jtj[a]![b]! += j[a]! * j[b]!; }
    }
    const step = solve(jtj, jtr.map((x) => -x));
    if (step === undefined) break;
    center = add(center, [step[0]!, step[1]!, step[2]!]);
    radius += step[3]!;
    if (Math.hypot(...step) < 1e-12) break;
  }
  return { kind: 'sphere', center, radius, ...spread(ps.map((p) => norm(sub(p, center)) - radius)), count: ps.length };
}

/** Two unit vectors at right angles to n, and n: a frame for the plane through a point. */
function basisOf(n: Vec): [Vec, Vec, Vec] {
  const w = unit(n);
  const a: Vec = Math.abs(w[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(w, a));
  return [u, cross(w, u), w];
}

/** A hole's rim: the points' circle in the plane they lie in (or the plane normal given), algebraic then geometric. */
export function fitCircle(ps: Points, normalHint?: Vec): CircleFit {
  const plane = fitPlane(ps, normalHint);
  const normal = normalHint !== undefined && plane.form > 0 && angleDeg(plane.normal, normalHint, true) > 45 ? unit(normalHint) : plane.normal;
  const [u, v] = basisOf(normal);
  const q = ps.map((p) => { const d = sub(p, plane.point); return [dot(d, u), dot(d, v)] as [number, number]; });
  // Kåsa: x² + y² = 2ax + 2by + c.
  const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const atb = [0, 0, 0];
  for (const [x, y] of q) { const row = [2 * x, 2 * y, 1]; const rhs = x * x + y * y; for (let i = 0; i < 3; i++) { atb[i]! += row[i]! * rhs; for (let j = 0; j < 3; j++) ata[i]![j]! += row[i]! * row[j]!; } }
  const s = solve(ata, atb) ?? [0, 0, 0];
  let [a, b] = [s[0]!, s[1]!];
  let r = Math.sqrt(Math.max(0, s[2]! + a * a + b * b));
  for (let it = 0; it < 20; it++) {
    const jtj = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const jtr = [0, 0, 0];
    for (const [x, y] of q) {
      const dist = Math.hypot(x - a, y - b) || 1e-12;
      const res = dist - r;
      const j = [-(x - a) / dist, -(y - b) / dist, -1];
      for (let i = 0; i < 3; i++) { jtr[i]! += j[i]! * res; for (let k = 0; k < 3; k++) jtj[i]![k]! += j[i]! * j[k]!; }
    }
    const step = solve(jtj, jtr.map((x) => -x));
    if (step === undefined) break;
    a += step[0]!; b += step[1]!; r += step[2]!;
    if (Math.hypot(...step) < 1e-12) break;
  }
  const center = add(plane.point, add(scale(u, a), scale(v, b)));
  return { kind: 'circle', center, normal, radius: r, ...spread(q.map(([x, y]) => Math.hypot(x - a, y - b) - r)), count: ps.length };
}

/** A cylinder by Gauss-Newton over its axis (two tilts and two offsets from the start axis) and radius. */
export function fitCylinder(ps: Points, start: { point: Vec; axis: Vec; radius: number }): CylinderFit {
  let axis = unit(start.axis);
  // The axis point kept in the plane through the points' centroid, at right angles to the axis.
  const c = centroidOf(ps);
  let point = add(start.point, scale(axis, dot(sub(c, start.point), axis)));
  let radius = start.radius;
  const residual = (p: Vec, pt: Vec, ax: Vec, r: number) => norm(cross(sub(p, pt), ax)) - r;
  for (let it = 0; it < 30; it++) {
    const [u, v] = basisOf(axis);
    // Parameters: tilt about u and v, shift along u and v, radius; numerical Jacobian at small steps.
    const at = (k: number[]) => {
      const ax = unit(add(axis, add(scale(u, k[0]!), scale(v, k[1]!))));
      const pt = add(point, add(scale(u, k[2]!), scale(v, k[3]!)));
      return { ax, pt, r: radius + k[4]! };
    };
    const h = 1e-6;
    const base = ps.map((p) => residual(p, point, axis, radius));
    const jtj = Array.from({ length: 5 }, () => new Array<number>(5).fill(0));
    const jtr = new Array<number>(5).fill(0);
    const cols = Array.from({ length: 5 }, (_, k) => {
      const d = [0, 0, 0, 0, 0]; d[k] = h;
      const m = at(d);
      return ps.map((p, i) => (residual(p, m.pt, m.ax, m.r) - base[i]!) / h);
    });
    for (let i = 0; i < ps.length; i++) for (let a = 0; a < 5; a++) {
      jtr[a]! += cols[a]![i]! * base[i]!;
      for (let b = 0; b < 5; b++) jtj[a]![b]! += cols[a]![i]! * cols[b]![i]!;
    }
    for (let a = 0; a < 5; a++) jtj[a]![a]! *= 1 + 1e-9;
    const step = solve(jtj, jtr.map((x) => -x));
    if (step === undefined) break;
    const next = at(step);
    axis = next.ax; point = next.pt; radius = next.r;
    if (Math.hypot(...step) < 1e-12) break;
  }
  point = add(point, scale(axis, dot(sub(c, point), axis)));
  if (dot(axis, start.axis) < 0) axis = scale(axis, -1);
  return { kind: 'cylinder', point, axis, radius, ...spread(ps.map((p) => residual(p, point, axis, radius))), count: ps.length };
}

/** A fit again without the points more than three of its standard deviations off, until none are (five times at most). */
function robust<F extends Fit>(ps: Points, fit: (ps: Points) => F, residual: (f: F, p: Vec) => number): F {
  let current = ps;
  let f = fit(current);
  for (let pass = 0; pass < 5; pass++) {
    const limit = 3 * f.rms;
    if (limit === 0) break;
    const kept = current.filter((p) => Math.abs(residual(f, p)) <= limit);
    if (kept.length === current.length || kept.length < 6) break;
    current = kept;
    f = fit(current);
  }
  return f;
}

// ----------------------------------------------------------------------------- nominal features

export const FEATURE_KINDS = ['plane', 'hole', 'cylinder', 'sphere'] as const;
export type FeatureKind = (typeof FEATURE_KINDS)[number];

export interface NominalFeature {
  key: string;
  kind: FeatureKind;
  /** A point on the plane, the hole's centre at its surface, a point on the cylinder's axis, the sphere's centre. */
  position: Vec;
  /** The plane's outward normal, the hole's or cylinder's axis; unused for a sphere. */
  direction: Vec;
  /** Holes, cylinders and spheres. */
  diameter?: number | undefined;
  /** How far round the nominal points are taken: the plane's radius, the hole's depth below its surface, the cylinder's half length. */
  extent: number;
  /** How far off the nominal surface a point may be and still be taken for the feature. */
  window: number;
  tolerances?: {
    /** True position: the diameter of the zone the feature's location must fall in (a plane's: the width of its zone). */
    position?: number | undefined;
    /** Size, as a diameter: the least and most below and above nominal. */
    size?: { minus: number; plus: number } | undefined;
    /** Form: flatness, roundness, cylindricity or sphericity, as a zone width. */
    form?: number | undefined;
    /** Orientation, degrees from nominal. */
    orientation?: number | undefined;
  } | undefined;
}

/** The points taken for a feature: near its nominal surface, within its extent. */
export function pointsNear(positions: Float64Array, f: NominalFeature): number[] {
  const out: number[] = [];
  const d = unit(f.direction);
  const r = (f.diameter ?? 0) / 2;
  for (let i = 0; i < positions.length / 3; i++) {
    const p: Vec = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const rel = sub(p, f.position);
    const along = dot(rel, d);
    const across = norm(sub(rel, scale(d, along)));
    let off: number;
    let inside: boolean;
    switch (f.kind) {
      case 'plane': off = along; inside = across <= f.extent; break;
      // A hole's bore: within the window of its radius, below the surface (its axis points out of the material) by more than the
      // window and by its extent at most, so the flat surface round a hole, or where none was made, is never taken for its wall.
      case 'hole': off = across - r; inside = along <= -f.window && along >= -f.extent; break;
      case 'cylinder': off = across - r; inside = Math.abs(along) <= f.extent; break;
      case 'sphere': off = norm(rel) - r; inside = true; break;
    }
    if (inside && Math.abs(off) <= f.window) out.push(i);
  }
  return out;
}

/** Points a fit needs at least. */
export const MIN_POINTS: Record<FeatureKind, number> = { plane: 3, hole: 5, cylinder: 8, sphere: 6 };

export function fitFeature(positions: Float64Array, f: NominalFeature): Fit | undefined {
  const idx = pointsNear(positions, f);
  if (idx.length < MIN_POINTS[f.kind]) return undefined;
  const ps = pointsOf(positions, idx);
  const d = unit(f.direction);
  switch (f.kind) {
    case 'plane': return robust(ps, (q) => fitPlane(q, d), (g, p) => dot(sub(p, g.point), g.normal));
    case 'hole': return robust(ps, (q) => fitCircle(q, d), (g, p) => norm(cross(sub(p, g.center), g.normal)) - g.radius);
    case 'cylinder': return robust(ps, (q) => fitCylinder(q, { point: f.position, axis: d, radius: (f.diameter ?? 0) / 2 }), (g, p) => norm(cross(sub(p, g.point), g.axis)) - g.radius);
    case 'sphere': return robust(ps, fitSphere, (g, p) => norm(sub(p, g.center)) - g.radius);
  }
}

// ----------------------------------------------------------------------------- alignment

/** A datum as fitted: a plane (point, normal), an axis (point, direction) or a point. */
export type Datum = { kind: 'plane'; point: Vec; normal: Vec } | { kind: 'axis'; point: Vec; direction: Vec } | { kind: 'point'; point: Vec };

export const datumOf = (f: Fit): Datum => (f.kind === 'plane' ? { kind: 'plane', point: f.point, normal: f.normal }
  : f.kind === 'cylinder' ? { kind: 'axis', point: f.point, direction: f.axis }
    : f.kind === 'circle' ? { kind: 'axis', point: f.center, direction: f.normal } : { kind: 'point', point: f.center });

export const nominalDatum = (f: NominalFeature): Datum => (f.kind === 'plane' ? { kind: 'plane', point: f.position, normal: unit(f.direction) }
  : f.kind === 'sphere' ? { kind: 'point', point: f.position } : { kind: 'axis', point: f.position, direction: unit(f.direction) });

export class AlignmentError extends Error {}

/**
 * The frame three datums make (3-2-1): z from the primary (a plane's normal or an axis), x from the
 * secondary (a plane's normal or the way to an axis or point, at right angles to z), the origin where
 * they meet, the tertiary placing what is left (the third offset, or the rotation where the secondary
 * placed only the origin).
 */
export function datumFrame(primary: Datum, secondary: Datum, tertiary?: Datum): { origin: Vec; axes: Mat } {
  if (primary.kind === 'point') throw new AlignmentError('a primary datum is a plane or an axis');
  const z = unit(primary.kind === 'plane' ? primary.normal : primary.direction);
  const flat = (v: Vec) => sub(v, scale(z, dot(v, z)));
  // Where a point projects onto the primary: onto its plane, or onto the plane through its axis point at right angles to it.
  const onPrimary = (p: Vec) => sub(p, scale(z, dot(sub(p, primary.point), z)));
  let origin = onPrimary(primary.point);
  let x: Vec | undefined;
  const fixXFrom = (d: Datum) => {
    if (d.kind === 'plane' && norm(flat(d.normal)) > 1e-6) return unit(flat(d.normal));
    if (d.kind === 'axis' && norm(flat(d.direction)) > 1e-6) return unit(flat(d.direction));
    return undefined;
  };
  // The secondary: a plane or a tilted axis gives the direction of x; an axis along z or a point gives the origin.
  const sx = fixXFrom(secondary);
  if (sx !== undefined) {
    x = sx;
    if (secondary.kind === 'plane') origin = add(origin, scale(x, dot(sub(onPrimary(secondary.point), origin), x)));
  } else {
    origin = onPrimary(secondary.point);
  }
  if (x === undefined) {
    if (tertiary === undefined) throw new AlignmentError('with a secondary datum that fixes no direction, a tertiary is needed');
    const tx = fixXFrom(tertiary);
    // From the secondary's point to the tertiary's sets the direction of x (a hole then a slot).
    x = tx ?? unit(flat(sub(tertiary.point, origin)));
    if (norm(x) < 1e-9) throw new AlignmentError('the tertiary datum gives no direction from the secondary');
  } else if (tertiary !== undefined) {
    const y = cross(z, x);
    const ty = tertiary.kind === 'plane' && Math.abs(dot(unit(tertiary.normal), y)) > 0.5 ? unit(tertiary.normal) : y;
    origin = add(origin, scale(y, dot(sub(onPrimary(tertiary.point), origin), ty) / (dot(ty, y) || 1)));
  }
  const y = cross(z, x);
  return { origin, axes: [x, y, z] };
}

/** The motion carrying the measured datums' frame onto the nominal one's: the scan aligned to its part. */
export function alignByDatums(nominal: Datum[], measured: Datum[]): Transform {
  if (nominal.length < 2 || nominal.length !== measured.length) throw new AlignmentError('datums come in a primary, a secondary and, where needed, a tertiary');
  const n = datumFrame(nominal[0]!, nominal[1]!, nominal[2]);
  const m = datumFrame(measured[0]!, measured[1]!, measured[2]);
  // p_nominal = Nᵀ (M (p - m.origin)) + n.origin, the frames' axes as rows.
  const r = matMul(transpose(n.axes), m.axes);
  return { r, t: sub(n.origin, mulMat(r, m.origin)) };
}

/** The best fit carrying measured points onto their nominal ones (Horn, 1987): rotation by unit quaternion, then translation. */
export function bestFit(pairs: { measured: Vec; nominal: Vec }[]): Transform {
  if (pairs.length < 3) throw new AlignmentError('a best fit needs three points at least');
  const cm = centroidOf(pairs.map((p) => p.measured));
  const cn = centroidOf(pairs.map((p) => p.nominal));
  const s = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pairs) {
    const a = sub(p.measured, cm);
    const b = sub(p.nominal, cn);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) s[i]![j]! += a[i]! * b[j]!;
  }
  const [[sxx, sxy, sxz], [syx, syy, syz], [szx, szy, szz]] = s as [[number, number, number], [number, number, number], [number, number, number]];
  const k = [
    [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
    [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
    [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
    [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
  ];
  const e = symmetricEigen(k);
  const [w, x, y, z] = [e.vectors[0]![3]!, e.vectors[1]![3]!, e.vectors[2]![3]!, e.vectors[3]![3]!];
  const r: Mat = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
  return { r, t: sub(cn, mulMat(r, cm)) };
}

// ----------------------------------------------------------------------------- deviation

export interface Measurement {
  key: string;
  kind: FeatureKind;
  status: 'measured' | 'not_enough_points';
  points: number;
  fit: Fit | null;
  /** Measured location minus nominal. */
  offset: Vec | null;
  /** The zone diameter the location needs (a plane's: twice its offset along its normal). */
  truePosition: number | null;
  /** Measured diameter minus nominal. */
  size: number | null;
  form: number | null;
  orientation: number | null;
  /** Each tolerance given, met or not. */
  checks: { tolerance: 'position' | 'size' | 'form' | 'orientation'; value: number; limit: string; ok: boolean }[];
  /** Every tolerance given was met. */
  ok: boolean | null;
}

const round = (v: number, places = 6) => Math.round(v * 10 ** places) / 10 ** places;

/** A feature measured in an aligned scan, against its nominal and tolerances. */
export function measure(positions: Float64Array, f: NominalFeature): Measurement {
  const fit = fitFeature(positions, f);
  const points = pointsNear(positions, f).length;
  if (fit === undefined) {
    return { key: f.key, kind: f.kind, status: 'not_enough_points', points, fit: null, offset: null, truePosition: null, size: null, form: null, orientation: null, checks: [], ok: null };
  }
  const d = unit(f.direction);
  let offset: Vec;
  let truePosition: number;
  let size: number | null = null;
  let orientation: number | null = null;
  switch (fit.kind) {
    case 'plane': {
      const along = dot(sub(fit.point, f.position), d);
      offset = scale(d, along);
      truePosition = 2 * Math.abs(along);
      orientation = angleDeg(fit.normal, d);
      break;
    }
    case 'circle': case 'cylinder': {
      const at = fit.kind === 'circle' ? fit.center : fit.point;
      const axis = fit.kind === 'circle' ? fit.normal : fit.axis;
      // Location across the axis, at the nominal's station along it.
      const rel = sub(at, f.position);
      const across = sub(rel, scale(d, dot(rel, d)));
      offset = across;
      truePosition = 2 * norm(across);
      size = 2 * fit.radius - (f.diameter ?? 0);
      orientation = angleDeg(axis, d, true);
      break;
    }
    case 'sphere':
      offset = sub(fit.center, f.position);
      truePosition = 2 * norm(offset);
      size = 2 * fit.radius - (f.diameter ?? 0);
      break;
  }
  const t = f.tolerances ?? {};
  const checks: Measurement['checks'] = [];
  if (t.position !== undefined) checks.push({ tolerance: 'position', value: round(truePosition), limit: `≤ ${t.position}`, ok: truePosition <= t.position });
  if (t.size !== undefined && size !== null) checks.push({ tolerance: 'size', value: round(size), limit: `-${t.size.minus} / +${t.size.plus}`, ok: size >= -t.size.minus && size <= t.size.plus });
  if (t.form !== undefined) checks.push({ tolerance: 'form', value: round(fit.form), limit: `≤ ${t.form}`, ok: fit.form <= t.form });
  if (t.orientation !== undefined && orientation !== null) checks.push({ tolerance: 'orientation', value: round(orientation, 4), limit: `≤ ${t.orientation}°`, ok: orientation <= t.orientation });
  return {
    key: f.key, kind: f.kind, status: 'measured', points, fit, offset: offset.map((v) => round(v)) as Vec, truePosition: round(truePosition), size: size === null ? null : round(size),
    form: round(fit.form), orientation: orientation === null ? null : round(orientation, 4), checks, ok: checks.length === 0 ? null : checks.every((c) => c.ok),
  };
}

/** Each point's signed distance from the nominal surface of the feature it was taken for (NaN for points no feature took): the colours of a deviation map. */
export function deviations(positions: Float64Array, features: readonly NominalFeature[]): Float32Array {
  const out = new Float32Array(positions.length / 3).fill(Number.NaN);
  for (const f of features) {
    const d = unit(f.direction);
    const r = (f.diameter ?? 0) / 2;
    for (const i of pointsNear(positions, f)) {
      const rel = sub([positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!], f.position);
      const along = dot(rel, d);
      out[i] = f.kind === 'plane' ? along : f.kind === 'sphere' ? norm(rel) - r : norm(sub(rel, scale(d, along))) - r;
    }
  }
  return out;
}

// ----------------------------------------------------------------------------- mating parts

export interface Fastener {
  key: string;
  /** Where its axis crosses the nominal interface between the parts. */
  position: Vec;
  /** Its axis, from the first part towards the second. */
  axis: Vec;
}

export interface FastenerGap {
  key: string;
  status: 'measured' | 'not_enough_points';
  /** From the first part's face to the second's along the axis: positive is a gap, negative an interference. */
  gap: number | null;
  /** The shim the gap needs past the nominal gap, rounded up to the stock step; 0 where none. */
  shim: number | null;
  points: [number, number];
}

/**
 * Two parts, each aligned into the assembly's frame, compared at each fastener: a plane fitted to
 * each part's face points around the fastener (within radius of its axis, within depth of the
 * interface), and the distance between the two along the axis at the fastener.
 */
export function gapsAtFasteners(first: Float64Array, second: Float64Array, fasteners: readonly Fastener[],
  options: { radius: number; depth: number; nominalGap?: number; shimStep?: number }): FastenerGap[] {
  const nominalGap = options.nominalGap ?? 0;
  const step = options.shimStep ?? 0.1;
  const near = (positions: Float64Array, f: Fastener) => {
    const ax = unit(f.axis);
    const idx: number[] = [];
    for (let i = 0; i < positions.length / 3; i++) {
      const rel = sub([positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!], f.position);
      const along = dot(rel, ax);
      if (Math.abs(along) <= options.depth && norm(sub(rel, scale(ax, along))) <= options.radius) idx.push(i);
    }
    return idx;
  };
  return fasteners.map((f) => {
    const ax = unit(f.axis);
    const a = near(first, f);
    const b = near(second, f);
    if (a.length < 3 || b.length < 3) return { key: f.key, status: 'not_enough_points' as const, gap: null, shim: null, points: [a.length, b.length] as [number, number] };
    const pa = robust(pointsOf(first, a), (q) => fitPlane(q, ax), (g, p) => dot(sub(p, g.point), g.normal));
    const pb = robust(pointsOf(second, b), (q) => fitPlane(q, ax), (g, p) => dot(sub(p, g.point), g.normal));
    // Where the axis meets each face: t along the axis from the fastener's position.
    const meet = (pl: PlaneFit) => dot(sub(pl.point, f.position), pl.normal) / (dot(ax, pl.normal) || 1e-12);
    const gap = meet(pb) - meet(pa);
    const need = gap - nominalGap;
    const shim = need <= 1e-9 ? 0 : Math.ceil(round(need / step, 9)) * step;
    return { key: f.key, status: 'measured' as const, gap: round(gap), shim: round(shim), points: [a.length, b.length] as [number, number] };
  });
}

/** Directions moved by a transform (for nominal features expressed in another frame). */
export const moveFeature = (x: Transform, f: NominalFeature): NominalFeature => ({ ...f, position: apply(x, f.position), direction: applyDir(x, f.direction) });

const compose = (a: Transform, b: Transform): Transform => ({ r: matMul(a.r, b.r), t: add(mulMat(a.r, b.t), a.t) });

/**
 * A scan aligned to its part's datums: each datum fitted near its nominal in the scan as it stands,
 * the frames matched, and again from where that leaves it (each pass takes the datums' points
 * afresh), until it moves less than a micrometre or after five passes. The scan must start within
 * the datums' windows: as scanned on a fixture, or after a best fit on reference points (initial).
 */
export function alignScan(positions: Float64Array, datums: readonly NominalFeature[], initial: Transform = IDENTITY)
  : { transform: Transform; positions: Float64Array; datums: (Fit | undefined)[]; passes: number } {
  let total = initial;
  let moved = initial === IDENTITY ? positions : transformCloud(positions, initial);
  let fits: (Fit | undefined)[] = [];
  let passes = 0;
  for (; passes < 5; passes++) {
    // Each pass takes the datums' points nearer their nominal (a quarter of the window each time, to 0.02 at least), as the scan settles.
    const narrowed = datums.map((d) => (passes === 0 ? d : { ...d, window: Math.max(0.02, Math.min(d.window, d.window * 0.25 ** passes)) }));
    fits = narrowed.map((d) => fitFeature(moved, d));
    const missing = fits.findIndex((f) => f === undefined);
    if (missing >= 0) throw new AlignmentError(`datum ${datums[missing]!.key} has too few points near its nominal`);
    const step = alignByDatums(datums.map(nominalDatum), fits.map((f) => datumOf(f!)));
    total = compose(step, total);
    moved = transformCloud(positions, total);
    const shift = norm(step.t) + Math.abs(3 - (step.r[0][0] + step.r[1][1] + step.r[2][2]));
    if (shift < 1e-6 && passes > 0) { passes += 1; break; }
  }
  return { transform: total, positions: moved, datums: fits, passes };
}
