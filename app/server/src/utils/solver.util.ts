// The optimisation solver (D322): HiGHS, the open-source linear and integer programming solver,
// compiled to WebAssembly (highs 1.15.4). Loaded once per process; each solve is a fresh native
// solver, synchronous, bounded by its time limit, on one thread, printing nothing.

import { createRequire } from 'node:module';
import type { Highs } from 'highs';

/** A solver for a programme in CPLEX LP form: its standing and each variable's value. */
export type Solve = (lp: string, seconds: number) => { status: string; values: Record<string, number> };

// A CommonJS package: its export is the loader itself.
const highsLoader = createRequire(import.meta.url)('highs') as () => Promise<Highs>;
let loading: Promise<Highs> | undefined;

/** The solver, loaded the first time it is asked for. */
export async function loadSolver(): Promise<Solve> {
  const highs = await (loading ??= highsLoader());
  return (lp, seconds) => {
    const out = highs.solve(lp, { time_limit: seconds, output_flag: false, threads: 1 } as never);
    const values: Record<string, number> = {};
    for (const [name, column] of Object.entries(out.Columns ?? {})) {
      const primal = (column as { Primal?: number }).Primal;
      if (typeof primal === 'number') values[name] = primal;
    }
    return { status: String(out.Status), values };
  };
}

/** The solver where the steps optimise, so a pipeline without an optimise step never loads it. */
export async function solverFor(steps: readonly { op: string }[]): Promise<Solve | undefined> {
  return steps.some((s) => s.op === 'optimise') ? loadSolver() : undefined;
}
