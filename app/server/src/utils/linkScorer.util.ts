// The candidate scorer (C.H.A.O.S stage 7, ENG-643; v1.2 item 5, CH-33): how likely a candidate link is to be a true
// join, from what discovery saw, to decide what is tested first. Never whether a link is used: only a validated or
// confirmed link is fact, whatever its score.
//
// An explainable model first: logistic regression over a few named features, each weight readable. Its base is fitted
// offline on synthetic companies only (tests/benchmark/trainScorer.benchmark.ts), and its precision (the Hessian at that
// fit) is kept, so an organisation's own labels move it as further evidence would (a Laplace approximation), never
// replacing it outright. An organisation's labels are independent outcomes only: the engine's verdicts and people's
// decisions, one per link, weighted so links into one key count once between them. Never its own predictions.
//
// Pure: numbers in, numbers out.

/** The features, in order. Each is something discovery or the source's names say about a candidate. */
export const FEATURES = ['bias', 'share', 'values', 'named', 'names_key', 'role', 'same_system'] as const;
export type Feature = (typeof FEATURES)[number];

export interface Candidate {
  /** The distinct values tested, and how many were the target's keys (discovery's evidence, or the tests' after it). */
  tested: number;
  matched: number;
  /** The field is named for the key or the record it refers to (D408's affinity). */
  named: boolean;
  /** The field's name holds the key's own name as a word (stage 6). */
  namesKey: boolean;
  /** The field names something else: its meaning is not established by the names (stage 6). */
  role: boolean;
  /** Both ends in one system. */
  sameSystem: boolean;
}

/** A candidate's features (pure): the log-odds of its share of keys (smoothed), the log of how many values, and flags. */
export function featuresOf(c: Candidate): number[] {
  const share = Math.log((c.matched + 0.5) / (c.tested - c.matched + 0.5));
  return [1, share, Math.log1p(c.tested), c.named ? 1 : 0, c.namesKey ? 1 : 0, c.role ? 1 : 0, c.sameSystem ? 1 : 0];
}

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

/** The probability a candidate is a true join under these weights (pure). */
export function predict(weights: readonly number[], x: readonly number[]): number {
  return sigmoid(dot(weights, x));
}

/** Solves A x = b for a small symmetric positive definite A (pure; Gaussian elimination with partial pivoting). */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(m[r]![c]!) > Math.abs(m[pivot]![c]!)) pivot = r;
    [m[c], m[pivot]] = [m[pivot]!, m[c]!];
    const p = m[c]![c]!;
    if (Math.abs(p) < 1e-12) continue;
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = m[r]![c]! / p;
      for (let k = c; k <= n; k += 1) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => (Math.abs(row[i]!) < 1e-12 ? 0 : row[n]! / row[i]!));
}

export interface Fit { weights: number[]; precision: number[][]; iterations: number }

/**
 * Logistic regression by Newton's method (pure), with a Gaussian prior: mean `prior` and precision `priorPrecision` (the
 * base's Hessian, for an organisation's fit; a weak ridge for the base's own). Each example weighted by `w`.
 */
export function fit(xs: readonly (readonly number[])[], ys: readonly number[], w: readonly number[], prior: readonly number[], priorPrecision: readonly (readonly number[])[]): Fit {
  const n = prior.length;
  let beta = [...prior];
  let hessian: number[][] = priorPrecision.map((r) => [...r]);
  let iterations = 0;
  for (; iterations < 50; iterations += 1) {
    const gradient = beta.map((b, j) => -priorPrecision[j]!.reduce((s, p, k) => s + p * (beta[k]! - prior[k]!), 0));
    hessian = priorPrecision.map((r) => [...r]);
    for (const [i, x] of xs.entries()) {
      const p = predict(beta, x);
      for (let j = 0; j < n; j += 1) {
        gradient[j]! += w[i]! * (ys[i]! - p) * x[j]!;
        for (let k = 0; k < n; k += 1) hessian[j]![k]! += w[i]! * p * (1 - p) * x[j]! * x[k]!;
      }
    }
    const step = solve(hessian.map((r) => [...r]), gradient);
    beta = beta.map((b, j) => b + step[j]!);
    if (step.every((s) => Math.abs(s) < 1e-8)) break;
  }
  return { weights: beta, precision: hessian, iterations };
}

/** How well probabilities match outcomes (pure): Brier score, log loss, and outcomes by tenths of probability. */
export function calibration(ps: readonly number[], ys: readonly number[]): { examples: number; brier: number; logLoss: number; bins: { from: number; to: number; examples: number; meanPredicted: number; meanObserved: number }[] } {
  const clip = (p: number) => Math.min(1 - 1e-9, Math.max(1e-9, p));
  const brier = ps.reduce((s, p, i) => s + (p - ys[i]!) ** 2, 0) / Math.max(1, ps.length);
  const logLoss = -ps.reduce((s, p, i) => s + (ys[i]! === 1 ? Math.log(clip(p)) : Math.log(1 - clip(p))), 0) / Math.max(1, ps.length);
  const bins = Array.from({ length: 10 }, (_, b) => {
    const at = ps.map((p, i) => ({ p, y: ys[i]! })).filter(({ p }) => p >= b / 10 && (b === 9 ? p <= 1 : p < (b + 1) / 10));
    return {
      from: b / 10, to: (b + 1) / 10, examples: at.length,
      meanPredicted: at.length === 0 ? 0 : at.reduce((s, x) => s + x.p, 0) / at.length,
      meanObserved: at.length === 0 ? 0 : at.reduce((s, x) => s + x.y, 0) / at.length,
    };
  }).filter((b) => b.examples > 0);
  return { examples: ps.length, brier, logLoss, bins };
}

/** Weights that make links into one key count once between them (pure): 1/n for each of n labels on the same key. */
export function keyWeights(keys: readonly string[]): number[] {
  const counts = new Map<string, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return keys.map((k) => 1 / counts.get(k)!);
}
