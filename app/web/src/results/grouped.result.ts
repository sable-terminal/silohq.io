// A Studio chart's answer as a result (spec 35.5, 31.4). The chart reads its object set whole
// under the viewer's access and the app's filter controls narrow it in the browser, so its groups
// and measure are computed here over every member it has, then drawn as any result is: by
// structure, with its author's archetype where the shape fits it. The grouped result keeps the
// run's identity, lineage and flags. A member whose grouping value systems disagree on, or that the
// viewer may not see, is left out of every group and said to be (the Disagreement and Incomplete
// flags), never given a group of its own; a measured value the systems disagree on is left out of
// its group's measure the same way, as the engine leaves it out (27.7).

import type { Result } from './structure.result.ts';

export type Aggregate = 'count' | 'sum' | 'avg' | 'min' | 'max';
type Member = Result['page']['objects'][number];
type Json = Result['page']['groups'][number]['key'][string];

export interface Grouping {
  /** The property identity the members are grouped by; none: one group of them all. */
  groupBy?: string | undefined;
  aggregate: Aggregate;
  /** The measured property identity; none for a count. */
  property?: string | undefined;
}

/** A grouped result, or which of its properties the viewer may not see, so nothing is drawn from it. */
export type Grouped = { result: Result } | { withheld: 'group' | 'measure'; property: string };

const TIME = new Set(['date', 'timestamp']);
const hidden = (o: Member, apiName: string) => o.masked.includes(apiName) || o.redacted.includes(apiName);

export function groupedResult(run: Result, members: readonly Member[], g: Grouping): Grouped {
  const key = g.groupBy === undefined ? undefined : run.columns.find((c) => c.property === g.groupBy);
  if (g.groupBy !== undefined && (key === undefined || key.effect !== 'allow')) return { withheld: 'group', property: g.groupBy };
  const measured = g.aggregate === 'count' ? undefined : run.columns.find((c) => c.property === g.property);
  if (g.aggregate !== 'count' && (g.property === undefined || measured === undefined || measured.effect !== 'allow')) {
    return { withheld: 'measure', property: g.property ?? '' };
  }

  // The members by their grouping value; those it cannot be read for are counted, not grouped.
  let disputedKeys = 0;
  let hiddenKeys = 0;
  const buckets = new Map<string, { key: Record<string, Json>; members: Member[] }>();
  for (const o of members) {
    if (key !== undefined && o.disputed.includes(key.apiName)) {
      disputedKeys += 1;
      continue;
    }
    if (key !== undefined && hidden(o, key.apiName)) {
      hiddenKeys += 1;
      continue;
    }
    const value = key === undefined ? undefined : ((o.values[key.apiName] ?? null) as Json);
    const id = JSON.stringify(value ?? null);
    const bucket = buckets.get(id) ?? { key: key === undefined ? {} : { [key.apiName]: value ?? null }, members: [] };
    bucket.members.push(o);
    buckets.set(id, bucket);
  }

  const as = measured === undefined ? 'count' : `${g.aggregate}_${measured.apiName}`;
  let disputedMeasures = 0;
  const groups: Result['page']['groups'] = [...buckets.values()].map((b) => {
    if (measured === undefined) return { key: b.key, measures: { [as]: b.members.length }, objects: b.members.length, excluded: { [as]: 0 } };
    const numbers: number[] = [];
    for (const o of b.members) {
      if (o.disputed.includes(measured.apiName)) {
        disputedMeasures += 1;
        continue;
      }
      if (hidden(o, measured.apiName)) continue;
      const n = o.values[measured.apiName];
      if (typeof n === 'number' && Number.isFinite(n)) numbers.push(n);
      else if (typeof n === 'string' && n.trim() !== '' && Number.isFinite(Number(n))) numbers.push(Number(n));
    }
    const value = numbers.length === 0 ? null
      : g.aggregate === 'sum' ? numbers.reduce((a, b) => a + b, 0)
        : g.aggregate === 'avg' ? numbers.reduce((a, b) => a + b, 0) / numbers.length
          : g.aggregate === 'min' ? Math.min(...numbers) : Math.max(...numbers);
    return { key: b.key, measures: { [as]: value }, objects: b.members.length, excluded: { [as]: b.members.length - numbers.length } };
  });

  // A time key in time order (a series reads it so); any other highest first, nothing measured last.
  const timed = key !== undefined && TIME.has(key.dataType);
  const at = (group: Result['page']['groups'][number]) => {
    const t = Date.parse(String(group.key[key!.apiName] ?? ''));
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
  };
  groups.sort((a, b) => {
    if (timed) return at(a) - at(b);
    const x = a.measures[as] ?? null;
    const y = b.measures[as] ?? null;
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    return y - x;
  });

  const columns = [key, measured].filter((c): c is NonNullable<typeof c> => c !== undefined);
  const disputed: Record<string, number> = {};
  if (key !== undefined && disputedKeys > 0) disputed[key.apiName] = disputedKeys;
  if (measured !== undefined && disputedMeasures > 0) disputed[measured.apiName] = (disputed[measured.apiName] ?? 0) + disputedMeasures;
  const only = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([api]) => columns.some((c) => c.apiName === api)));
  const result: Result = {
    ...run,
    kind: 'groups',
    // The grouping column alone: the measure is the group's, named by its alias.
    columns: key === undefined ? [] : [key],
    measures: [{ as, fn: g.aggregate, node: 0, ...(measured === undefined ? {} : { property: measured.property }) }],
    population: members.length,
    total: groups.length,
    page: { index: 0, count: 1, objects: [], groups },
    coverage: {
      objects: members.length,
      unmatched: run.coverage.unmatched,
      disputed,
      empty: only(run.coverage.empty),
      unchecked: only(run.coverage.unchecked),
      excludedByDispute: run.coverage.excludedByDispute + disputedKeys,
    },
    lineage: run.lineage.filter((l) => l.node === 0 && columns.some((c) => c.property === l.propertyIdentityId)),
    reduced: run.reduced || hiddenKeys > 0,
    aggregateForm: 'merged',
  };
  delete result.history;
  return { result };
}
