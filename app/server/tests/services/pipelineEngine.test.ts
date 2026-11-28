// Pipeline steps (D235): filter, compute, join, aggregate, sort, select, dedupe and limit; an error
// naming its step; CSV that cannot run as a spreadsheet formula. The general steps (D319): series,
// window, as-of join, traverse, unnest and union.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pipelineDocument } from '../../src/contracts/workspace/pipeline.contract.ts';
import { overlaid } from '../../src/services/workspace/pipelines.service.ts';
import { periodsBetween, periodStart, runSteps, StepError, toCsv, type Compile, type Table } from '../../src/services/workspace/pipelineEngine.service.ts';

// A tiny stand-in for CEL: column names and number literals with > and *, enough to test the steps.
const compile: Compile = (expression, columns) => {
  const m = /^(\w+)\s*(>|\*)\s*(\w+)$/.exec(expression);
  if (m === null) throw new Error('unsupported');
  const val = (t: string, row: Record<string, unknown>) => (columns.includes(t) ? row[t] : Number(t));
  return (row) => (m[2] === '>' ? (val(m[1]!, row) as number) > (val(m[3]!, row) as number) : (val(m[1]!, row) as number) * (val(m[3]!, row) as number));
};
const invoices: Table = { columns: ['id', 'customer', 'total'], rows: [['i1', 'c1', 10], ['i2', 'c2', 30], ['i3', 'c1', 50], ['i4', 'c3', 5], ['i4', 'c3', 5]] };
const customers: Table = { columns: ['code', 'name'], rows: [['c1', 'Acme'], ['c2', 'Globex']] };

test('filter, compute, join, aggregate, sort: invoices over 6 by customer name, with a doubled total', () => {
  const out = runSteps(new Map([['invoices', invoices], ['customers', customers]]), 'invoices', [
    { op: 'dedupe', by: [] },
    { op: 'filter', cel: 'total > 6' },
    { op: 'compute', as: 'doubled', cel: 'total * 2' },
    { op: 'join', input: 'customers', on: [['customer', 'code']], kind: 'left' },
    { op: 'aggregate', by: ['customers_name'], measures: [{ as: 'invoices', fn: 'count' }, { as: 'sum_doubled', fn: 'sum', column: 'doubled' }] },
    { op: 'sort', by: [{ column: 'sum_doubled', direction: 'desc' }] },
  ], compile);
  assert.deepEqual(out, { columns: ['customers_name', 'invoices', 'sum_doubled'], rows: [['Acme', 2, 120], ['Globex', 1, 60]] });
});

test('select renames and drops; a left join keeps rows without a match; an inner join does not', () => {
  const left = runSteps(new Map([['i', invoices], ['c', customers]]), 'i', [{ op: 'join', input: 'c', on: [['customer', 'code']], kind: 'left' }, { op: 'select', columns: [{ from: 'id' }, { from: 'c_name', as: 'name' }] }], compile);
  assert.deepEqual(left.rows.map((r) => r[1]), ['Acme', 'Globex', 'Acme', null, null]);
  const inner = runSteps(new Map([['i', invoices], ['c', customers]]), 'i', [{ op: 'join', input: 'c', on: [['customer', 'code']], kind: 'inner' }], compile);
  assert.equal(inner.rows.length, 3);
});

test('an error names its step; a row an expression fails on is left out of a filter and blank in a computed column', () => {
  assert.throws(() => runSteps(new Map([['i', invoices]]), 'i', [{ op: 'select', columns: [{ from: 'nope' }] }], compile), (e) => e instanceof StepError && e.step === 1);
  assert.throws(() => runSteps(new Map([['i', invoices]]), 'i', [{ op: 'limit', rows: 2 }, { op: 'compute', as: 'x', cel: 'not supported here' }], compile), (e) => e instanceof StepError && e.step === 2);
});

test('CSV: quoted where it must be, a leading formula character neutralised', () => {
  assert.equal(toCsv({ columns: ['a', 'b'], rows: [['=SUM(1)', 'x, "y"'], [null, 3]] }), `a,b\r\n'=SUM(1),"x, ""y"""\r\n,3\r\n`);
});

// ----------------------------------------------------------------------------- the general steps (D319)

const run = (tables: Record<string, Table>, first: string, steps: Parameters<typeof runSteps>[2]) => runSteps(new Map(Object.entries(tables)), first, steps, compile);

test('series: a maintenance window becomes the weeks it touches, from Monday; months and quarters likewise', () => {
  const windows: Table = { columns: ['vehicle', 'starts', 'ends'], rows: [['V1', '2026-11-04', '2026-11-18'], ['V2', '2026-11-30T08:00:00Z', '2026-12-01'], ['V3', null, '2026-12-01']] };
  const out = run({ windows }, 'windows', [{ op: 'series', from: 'starts', to: 'ends', period: 'week', as: 'week' }]);
  assert.deepEqual(out.rows.map((r) => [r[0], r[3]]), [['V1', '2026-11-02'], ['V1', '2026-11-09'], ['V1', '2026-11-16'], ['V2', '2026-11-30']]);
  assert.deepEqual(periodsBetween(Date.UTC(2026, 10, 15), Date.UTC(2027, 1, 2), 'month'), ['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01']);
  assert.deepEqual(periodsBetween(Date.UTC(2026, 10, 15), Date.UTC(2027, 1, 2), 'quarter'), ['2026-10-01', '2027-01-01']);
  assert.equal(new Date(periodStart(Date.UTC(2026, 10, 29), 'week')).toISOString().slice(0, 10), '2026-11-23', 'a Sunday is in the week from the Monday before');
  assert.throws(() => run({ windows: { columns: ['a', 'b'], rows: [['2000-01-01', '2030-01-01']] } }, 'windows', [{ op: 'series', from: 'a', to: 'b', period: 'day', as: 'd' }]),
    (e) => e instanceof StepError && /more than 5000 days/.test(e.message));
});

test('readiness by week, from building blocks alone: each week, the vehicles out, against the fleet', () => {
  const windows: Table = { columns: ['vehicle', 'starts', 'ends'], rows: [['V1', '2026-11-02', '2026-11-15'], ['V2', '2026-11-09', '2026-11-20'], ['V3', '2026-11-09', '2026-11-10']] };
  const out = run({ windows }, 'windows', [
    { op: 'series', from: 'starts', to: 'ends', period: 'week', as: 'week' },
    { op: 'aggregate', by: ['week'], measures: [{ as: 'out', fn: 'count_distinct', column: 'vehicle' }] },
    { op: 'sort', by: [{ column: 'week', direction: 'asc' }] },
  ]);
  assert.deepEqual(out.rows, [['2026-11-02', 1], ['2026-11-09', 3], ['2026-11-16', 1]]);
});

test('window: ranks with ties, lag and lead, running and moving sums, per partition in order', () => {
  const usage: Table = { columns: ['part', 'month', 'used'], rows: [['P1', '2026-01', 4], ['P1', '2026-02', 6], ['P1', '2026-03', 6], ['P2', '2026-01', 1], ['P1', '2026-04', 2]] };
  const out = run({ usage }, 'usage', [{
    op: 'window', partition: ['part'], order: [{ column: 'month', direction: 'asc' }], functions: [
      { as: 'n', fn: 'row_number' }, { as: 'before', fn: 'lag', column: 'used', offset: 1 }, { as: 'after', fn: 'lead', column: 'used', offset: 1 },
      { as: 'to_date', fn: 'running_sum', column: 'used' }, { as: 'avg3', fn: 'moving_avg', column: 'used', rows: 3 }, { as: 'latest', fn: 'last', column: 'used' },
    ],
  }]);
  const p1 = out.rows.filter((r) => r[0] === 'P1').map((r) => r.slice(3));
  assert.deepEqual(p1, [[1, null, 6, 4, 4, 2], [2, 4, 6, 10, 5, 2], [3, 6, 2, 16, 16 / 3, 2], [4, 6, null, 18, 14 / 3, 2]]);
  const ranked = run({ usage }, 'usage', [{ op: 'window', partition: [], order: [{ column: 'used', direction: 'desc' }], functions: [{ as: 'r', fn: 'rank' }, { as: 'd', fn: 'dense_rank' }] }]);
  assert.deepEqual(ranked.rows.map((r) => [r[2], r[3], r[4]]), [[4, 3, 2], [6, 1, 1], [6, 1, 1], [1, 5, 4], [2, 4, 3]]);
});

test('as of: each job joined to the reading as it stood then, on the same machine; forward finds the next', () => {
  const jobs: Table = { columns: ['job', 'machine', 'at'], rows: [['J1', 'M1', '2026-11-27T10:30:00Z'], ['J2', 'M1', '2026-11-27T08:00:00Z'], ['J3', 'M2', '2026-11-27T12:00:00Z']] };
  const readings: Table = { columns: ['machine', 'at', 'temp'], rows: [['M1', '2026-11-27T09:00:00Z', 60], ['M1', '2026-11-27T10:00:00Z', 75], ['M1', '2026-11-27T11:00:00Z', 90], ['M2', '2026-11-27T13:00:00Z', 50]] };
  const back = run({ jobs, readings }, 'jobs', [{ op: 'as_of_join', input: 'readings', on: [['machine', 'machine']], time: ['at', 'at'], direction: 'backward' }]);
  assert.deepEqual(back.columns, ['job', 'machine', 'at', 'readings_at', 'readings_temp']);
  assert.deepEqual(back.rows.map((r) => [r[0], r[4]]), [['J1', 75], ['J2', null], ['J3', null]]);
  const ahead = run({ jobs, readings }, 'jobs', [{ op: 'as_of_join', input: 'readings', on: [['machine', 'machine']], time: ['at', 'at'], direction: 'forward' }]);
  assert.deepEqual(ahead.rows.map((r) => [r[0], r[4]]), [['J1', 90], ['J2', 60], ['J3', 50]]);
});

test('traverse: a bill of materials exploded to every level with quantities multiplied; up finds where a part is used; a cycle ends its path', () => {
  const bom: Table = { columns: ['parent', 'child', 'qty'], rows: [['A', 'B', 2], ['B', 'C', 3], ['A', 'D', 1], ['D', 'C', 4], ['C', 'A', 1]] };
  const roots: Table = { columns: ['assembly'], rows: [['A']] };
  const down = run({ roots, bom }, 'roots', [{ op: 'traverse', input: 'bom', node: 'assembly', parent: 'parent', child: 'child', quantity: 'qty', direction: 'down', maxDepth: 10 }]);
  assert.deepEqual(down.columns, ['assembly', 'bom_root', 'bom_node', 'bom_depth', 'bom_quantity']);
  assert.deepEqual(down.rows.map((r) => [r[2], r[3], r[4]]), [['B', 1, 2], ['C', 2, 6], ['D', 1, 1], ['C', 2, 4]]);
  // Total demand for C per A: 6 + 4.
  const total = run({ roots, bom }, 'roots', [
    { op: 'traverse', input: 'bom', node: 'assembly', parent: 'parent', child: 'child', quantity: 'qty', direction: 'down', maxDepth: 10 },
    { op: 'aggregate', by: ['bom_node'], measures: [{ as: 'per_assembly', fn: 'sum', column: 'bom_quantity' }] },
  ]);
  assert.deepEqual(total.rows.find((r) => r[0] === 'C'), ['C', 10]);
  const parts: Table = { columns: ['part'], rows: [['C']] };
  const up = run({ parts, bom }, 'parts', [{ op: 'traverse', input: 'bom', node: 'part', parent: 'parent', child: 'child', direction: 'up', maxDepth: 10 }]);
  assert.deepEqual([...new Set(up.rows.map((r) => r[2]))].sort(), ['A', 'B', 'D'], 'where C is used, at every level');
  const shallow = run({ roots, bom }, 'roots', [{ op: 'traverse', input: 'bom', node: 'assembly', parent: 'parent', child: 'child', direction: 'down', maxDepth: 1 }]);
  assert.deepEqual(shallow.rows.map((r) => r[2]), ['B', 'D']);
});

test('unnest and union', () => {
  const tagged: Table = { columns: ['id', 'tags'], rows: [['a', '["x","y"]'], ['b', 'z'], ['c', '[]']] };
  assert.deepEqual(run({ tagged }, 'tagged', [{ op: 'unnest', column: 'tags' }]).rows, [['a', 'x'], ['a', 'y'], ['b', 'z']]);
  assert.deepEqual(run({ tagged }, 'tagged', [{ op: 'unnest', column: 'tags', as: 'tag' }]).columns, ['id', 'tags', 'tag']);
  const more: Table = { columns: ['id', 'extra'], rows: [['d', 1]] };
  assert.deepEqual(run({ tagged, more }, 'tagged', [{ op: 'union', input: 'more' }]), {
    columns: ['id', 'tags', 'extra'], rows: [['a', '["x","y"]', null], ['b', 'z', null], ['c', '[]', null], ['d', null, 1]],
  });
});

test('the document takes the new steps, and refuses a malformed one', () => {
  const doc = (step: unknown) => pipelineDocument.safeParse({ schemaVersion: '1', inputs: [{ id: 'a', objectSetId: '01a1e000-0000-7000-8000-000000000001', propertyIds: ['01a1e000-0000-7000-8000-000000000002'] }], steps: [step] });
  assert.ok(doc({ op: 'series', from: 'starts', to: 'ends', period: 'week', as: 'week' }).success);
  assert.ok(doc({ op: 'window', partition: [], order: [], functions: [{ as: 'p', fn: 'lag', column: 'x' }] }).success, 'lag defaults to one row');
  assert.ok(doc({ op: 'traverse', input: 'a', node: 'n', parent: 'p', child: 'c', direction: 'down' }).success);
  assert.ok(!doc({ op: 'series', from: 'a', to: 'b', period: 'fortnight', as: 'x' }).success);
  assert.ok(!doc({ op: 'window', partition: [], order: [], functions: [{ as: 'p', fn: 'moving_avg', column: 'x' }] }).success, 'a moving average names its rows');
});

test('what-if (D321): a branch laid over the inputs, a removed object dropped, a staged value in its column; the same steps over both', () => {
  const windows: Table = { columns: ['vehicle', 'starts', 'ends'], rows: [['V1', '2026-11-02', '2026-11-15'], ['V2', '2026-11-09', '2026-11-20'], ['V3', '2026-11-09', '2026-11-10']] };
  const ids = new Map([['windows', ['o1', 'o2', 'o3']]]);
  // The branch moves V2's window a fortnight later and takes V3's away.
  const laid = overlaid(new Map([['windows', windows]]), ids, [
    { objectId: 'o2', removed: false, values: { starts: '2026-11-23', ends: '2026-12-04', other: 'ignored' } },
    { objectId: 'o3', removed: true, values: {} },
  ]);
  assert.deepEqual([laid.changed, laid.removed], [1, 1]);
  const steps: Parameters<typeof runSteps>[2] = [
    { op: 'series', from: 'starts', to: 'ends', period: 'week', as: 'week' },
    { op: 'aggregate', by: ['week'], measures: [{ as: 'out', fn: 'count_distinct', column: 'vehicle' }] },
    { op: 'sort', by: [{ column: 'week', direction: 'asc' }] },
  ];
  assert.deepEqual(runSteps(new Map([['windows', windows]]), 'windows', steps, compile).rows, [['2026-11-02', 1], ['2026-11-09', 3], ['2026-11-16', 1]]);
  assert.deepEqual(runSteps(laid.tables, 'windows', steps, compile).rows, [['2026-11-02', 1], ['2026-11-09', 1], ['2026-11-23', 1], ['2026-11-30', 1]],
    'staggered: never more than one vehicle out in a week');
});

test('optimise (D322): a staggered maintenance plan, every vehicle once, never more than one out a week, as early as it can be', async () => {
  const { loadSolver } = await import('../../src/utils/solver.util.ts');
  const solve = await loadSolver();
  // Each vehicle's possible starts (weeks 1 to 6) and the weeks a fortnight's maintenance from each covers.
  const rows: Table['rows'] = [];
  for (const vehicle of ['V1', 'V2', 'V3']) for (let start = 1; start <= 6; start++) for (const covered of [start, start + 1]) rows.push([vehicle, start, covered]);
  const options: Table = { columns: ['vehicle', 'start', 'covered'], rows };
  // CEL stand-in: a column's value, or a number.
  const numbers: Compile = (expression, columns) => (row) => (columns.includes(expression) ? row[expression] : Number(expression));
  const out = runSteps(new Map([['options', options]]), 'options', [{
    op: 'optimise', as: 'chosen', key: ['vehicle', 'start'], type: 'binary', objective: { sense: 'minimise', coefficient: 'start' },
    constraints: [
      { name: 'each_once', group: ['vehicle'], op: '=', rhs: '1' },
      { name: 'one_out_a_week', group: ['covered'], op: '<=', rhs: '1' },
    ],
    seconds: 10,
  }, { op: 'filter', cel: 'chosen' }, { op: 'dedupe', by: ['vehicle', 'start'] }], (expression, columns) => (expression === 'chosen'
    ? (row) => row['chosen'] === 1 : numbers(expression, columns)), solve);
  const plan = out.rows.map((r) => [r[0], r[1], r[4]]);
  assert.equal(plan.length, 3, 'each vehicle once');
  const starts = plan.map((p) => p[1] as number).sort((a, b) => a - b);
  assert.deepEqual(starts, [1, 3, 5], 'back to back, never overlapping, as early as can be');
  assert.ok(plan.every((p) => p[2] === 'optimal'));
});

test('optimise (D322): a plan no assignment meets says so; coefficients must be numbers', async () => {
  const { loadSolver } = await import('../../src/utils/solver.util.ts');
  const solve = await loadSolver();
  const items: Table = { columns: ['item', 'weight'], rows: [['a', 5], ['b', 6]] };
  const numbers: Compile = (expression, columns) => (row) => (columns.includes(expression) ? row[expression] : Number(expression));
  const pick = (rhs: string, coefficient = 'weight') => runSteps(new Map([['items', items]]), 'items', [{
    op: 'optimise', as: 'take', key: ['item'], type: 'binary', objective: { sense: 'maximise', coefficient: 'weight' },
    constraints: [{ name: 'capacity', group: [], coefficient, op: '<=', rhs }, { name: 'at_least', group: [], op: '>=', rhs: '1' }], seconds: 5,
  }], numbers, solve);
  assert.deepEqual(pick('6').rows.map((r) => r[2]), [0, 1], 'the heavier fits alone');
  assert.throws(() => pick('4'), (e) => e instanceof StepError && /no plan meets every constraint/.test(e.message));
  assert.throws(() => pick('6', 'item'), (e) => e instanceof StepError && /not a number/.test(e.message));
  assert.throws(() => runSteps(new Map([['items', items]]), 'items', [{
    op: 'optimise', as: 'take', key: [], type: 'binary', objective: { sense: 'maximise', coefficient: 'weight' }, constraints: [], seconds: 5,
  }], numbers), (e) => e instanceof StepError && /no solver/.test(e.message));
});
