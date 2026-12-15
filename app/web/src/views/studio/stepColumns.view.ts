// The columns at each step of a pipeline or a notebook transform (D235, D239), as the steps engine
// makes them (server pipelineEngine.service.ts), so a column is chosen from a list rather than
// typed: a filter, removing duplicates, sorting and keeping the first rows leave the columns as
// they are; adding a column puts it last; choosing columns makes them exactly those, renamed; a
// join adds the other input's columns, each prefixed with the input's name, but not the ones it
// joined on; grouping makes the groups' columns and then the measures. The general steps (D319):
// a series adds its period column, a window its results, an as-of join as a join does, a traversal
// the input's root, node, depth and quantity, an unnest its item column (or none, replacing the
// list), a union the other input's columns this table lacks. An optimisation adds its decision and
// the plan's standing; code (D323) and a registry block (ENG-622) make whatever they return, known only once they run. Where what comes in is not
// known yet (a question not yet asked, a table not yet run) nothing is guessed: undefined, and the
// editor lets the name be typed.

import type { Step } from './steps.view.tsx';

export type Columns = readonly string[] | undefined;

/** What a step makes of the columns it is given. */
export function columnsAfter(step: Step, columns: Columns, inputColumns: (input: string) => Columns): Columns {
  switch (step.op) {
    case 'filter': case 'dedupe': case 'sort': case 'limit': return columns;
    case 'compute': return columns === undefined ? undefined : columns.includes(step.as) ? columns : [...columns, step.as];
    case 'select': return step.columns.filter((c) => c.from !== '').map((c) => c.as ?? c.from);
    case 'join': {
      const other = inputColumns(step.input);
      if (columns === undefined || other === undefined) return undefined;
      const joined = new Set(step.on.map(([, r]) => r));
      return [...columns, ...other.filter((c) => !joined.has(c)).map((c) => `${step.input}_${c}`)];
    }
    case 'aggregate': return [...step.by, ...step.measures.map((m) => m.as)];
    case 'series': return columns === undefined ? undefined : [...columns, step.as];
    case 'window': return columns === undefined ? undefined : [...columns, ...step.functions.map((f) => f.as)];
    case 'as_of_join': {
      const other = inputColumns(step.input);
      if (columns === undefined || other === undefined) return undefined;
      const joined = new Set(step.on.map(([, r]) => r));
      return [...columns, ...other.filter((c) => !joined.has(c)).map((c) => `${step.input}_${c}`)];
    }
    case 'traverse': return columns === undefined ? undefined : [...columns, ...['root', 'node', 'depth', 'quantity'].map((c) => `${step.input}_${c}`)];
    case 'unnest': return columns === undefined ? undefined : step.as === undefined || step.as === step.column ? columns : [...columns, step.as];
    case 'union': {
      const other = inputColumns(step.input);
      if (columns === undefined || other === undefined) return undefined;
      return [...columns, ...other.filter((c) => !columns.includes(c))];
    }
    case 'optimise': return columns === undefined ? undefined : [...columns, step.as, `${step.as}_plan`];
    case 'code': return undefined;
    case 'extract': return columns === undefined ? undefined : [...columns, ...step.fields.map((f) => f.as)];
    // ENG-622: a block gives what its code or its steps make, known once it runs.
    case 'block': return undefined;
  }
}

/** The columns going into each step, and last what comes out of them all. */
export function columnsThrough(start: Columns, steps: readonly Step[], inputColumns: (input: string) => Columns): Columns[] {
  const at: Columns[] = [start];
  for (const step of steps) at.push(columnsAfter(step, at.at(-1), inputColumns));
  return at;
}
