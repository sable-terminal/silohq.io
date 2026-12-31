// Pipeline steps (D235): filter, compute, join, aggregate, sort, select, dedupe and limit; an error
// naming its step; CSV that cannot run as a spreadsheet formula. The general steps (D319): series,
// window, as-of join, traverse, unnest and union. Optimise (D322); code in the sandbox (D323); values read from text by
// Silo's AI (D383), the AI stood in for.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pipelineDocument } from '../../src/contracts/workspace/pipeline.contract.ts';
import { overlaid } from '../../src/services/workspace/pipelines.service.ts';
import { extractedCell, periodsBetween, periodStart, type ReadText, runSteps, runStepsWith, StepError, tableFrom, toCsv, type Compile, type RunCode, type Table } from '../../src/services/workspace/pipelineEngine.service.ts';
import { runSandboxed } from '../../src/utils/sandbox.util.ts';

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

test('code (D323): main(rows) in the sandbox between the closed steps; its rows become the table, columns in the order first seen', async () => {
  const out = await runStepsWith(new Map([['invoices', invoices]]), 'invoices', [
    { op: 'filter', cel: 'total > 6' },
    {
      op: 'code', language: 'python', seconds: 10, source: [
        'def main(rows):',
        '    by = {}',
        '    for r in rows:',
        '        by.setdefault(r["customer"], []).append(r["total"])',
        '    return [{"customer": c, "totals": t, "share": sum(t) / 90} for c, t in sorted(by.items())]',
      ].join('\n'),
    },
    { op: 'unnest', column: 'totals', as: 'total' },
    { op: 'compute', as: 'doubled', cel: 'total * 2' },
    { op: 'code', language: 'typescript', seconds: 5, source: 'function main(rows: { customer: string; doubled: number }[]) { return rows.filter((r) => r.doubled > 30) }' },
  ], compile, { code: runSandboxed });
  assert.deepEqual(out.columns, ['customer', 'totals', 'share', 'total', 'doubled']);
  assert.deepEqual(out.rows.map((r) => [r[0], r[3], r[4]]), [['c1', 50, 100], ['c2', 30, 60]]);
  assert.equal(out.rows[0]![1], '[10,50]', 'a list is kept as JSON, as unnest reads it');
});

test('code (D323): a fault fails its step with the line and what it printed; no sandbox, no code step', async () => {
  const inputs = new Map([['invoices', invoices]]);
  await assert.rejects(runStepsWith(inputs, 'invoices', [
    { op: 'dedupe', by: [] },
    { op: 'code', language: 'python', seconds: 5, source: 'def main(rows):\n    print("looking at", len(rows))\n    return rows[0]["missing"]\n' },
  ], compile, { code: runSandboxed }), (e: unknown) => e instanceof StepError && e.step === 2 && /at line 3: KeyError/.test(e.message) && /looking at 4/.test(e.message));
  await assert.rejects(runStepsWith(inputs, 'invoices', [{ op: 'code', language: 'typescript', seconds: 1, source: 'function main() { while (true) {} }' }], compile, { code: runSandboxed }),
    (e: unknown) => e instanceof StepError && e.message === 'the code ran past its 1 s limit');
  assert.throws(() => runSteps(inputs, 'invoices', [{ op: 'code', language: 'python', seconds: 5, source: 'def main(r): return r' }], compile), /sandbox is available/);
  await assert.rejects(runStepsWith(inputs, 'invoices', [{ op: 'code', language: 'python', seconds: 5, source: 'def main(r): return r' }], compile, {}), /sandbox is available/);
});

test('code (D323): what main returns as a table: row objects, or { columns, rows } that names its columns even with no rows', async () => {
  assert.deepEqual(tableFrom([{ a: 1 }, { b: { x: 1 }, a: 2 }], 1), { columns: ['a', 'b'], rows: [[1, null], [2, '{"x":1}']] });
  assert.deepEqual(tableFrom({ columns: ['a', 'b'], rows: [] }, 1), { columns: ['a', 'b'], rows: [] });
  assert.deepEqual(tableFrom({ columns: ['a', 'b'], rows: [[1, 2], { b: 3 }] }, 1), { columns: ['a', 'b'], rows: [[1, 2], [null, 3]] });
  assert.throws(() => tableFrom(3, 4), (e: unknown) => e instanceof StepError && e.step === 4 && /list of rows/.test(e.message));
  // ENG-844: as code commonly returns them: rows under one name, columns of values, one row; else what came back, by kind.
  assert.deepEqual(tableFrom({ data: [{ a: 1 }, { a: 2 }] }, 1), { columns: ['a'], rows: [[1], [2]] });
  assert.deepEqual(tableFrom({ blockers: [{ a: 1 }] }, 1), { columns: ['a'], rows: [[1]] }, 'rows under any one name');
  assert.throws(() => tableFrom({ blockers: [{ a: 1 }], owners: [{ b: 2 }] }, 2), (e: unknown) => e instanceof StepError && e.columns?.join() === 'blockers,owners');
  assert.deepEqual(tableFrom({ a: [1, 2], b: ['x', 'y'] }, 1), { columns: ['a', 'b'], rows: [[1, 'x'], [2, 'y']] });
  assert.deepEqual(tableFrom({ a: 1, b: 'x' }, 1), { columns: ['a', 'b'], rows: [[1, 'x']] });
  // ENG-845: a pandas DataFrame as its runner's to_dict() gives it: columns keyed by row.
  assert.deepEqual(tableFrom({ order_no: { 0: 'SO-1', 1: 'SO-2' }, issue: { 0: 'late', 1: null } }, 1), { columns: ['order_no', 'issue'], rows: [['SO-1', 'late'], ['SO-2', null]] });
  assert.deepEqual(tableFrom({ order_no: {}, issue: {} }, 1), { columns: ['order_no', 'issue'], rows: [] }, 'an empty table keeps its columns');
  assert.deepEqual(tableFrom({ columns: ['order_no'], rows: [{ order_no: 'SO-1' }] }, 1), { columns: ['order_no'], rows: [['SO-1']] }, 'as the runner now sends one');
  assert.throws(() => tableFrom(null, 2), (e: unknown) => e instanceof StepError && /it returned nothing \(main returned None/.test(e.message));
  assert.throws(() => tableFrom({ a: [1, 2], b: [1] }, 2), (e: unknown) => e instanceof StepError && /it returned an object that is neither/.test(e.message));
  assert.throws(() => tableFrom('secret value', 2), (e: unknown) => e instanceof StepError && /it returned text$/.test(e.message) && !e.message.includes('secret'));
  assert.throws(() => tableFrom([{ a: 1 }, 2], 1), /row 2/);
  assert.throws(() => tableFrom({ columns: ['a'], rows: [{ z: 1 }] }, 1), /did not name/);
  assert.throws(() => tableFrom({ columns: ['a'], rows: [[1, 2]] }, 1), /2 values for 1 columns/);
  assert.throws(() => tableFrom({ columns: ['a', 'a'], rows: [] }, 1), /twice/);
  const stub: RunCode = async () => ({ ok: true, value: [{ n: 1 }], log: '' });
  assert.deepEqual(await runStepsWith(new Map([['i', invoices]]), 'i', [{ op: 'code', language: 'typescript', seconds: 5, source: 'x' }], compile, { code: stub }), { columns: ['n'], rows: [[1]] });
});

test('code (D323): the document accepts a code step, its limit 1 to 60 seconds', () => {
  const doc = (step: Record<string, unknown>) => pipelineDocument.safeParse({ schemaVersion: '1', inputs: [{ id: 'a', objectSetId: '00000000-0000-4000-8000-000000000001', propertyIds: ['00000000-0000-4000-8000-000000000002'] }], steps: [step] });
  const parsed = doc({ op: 'code', language: 'python', source: 'def main(r): return r' });
  assert.ok(parsed.success);
  assert.deepEqual(parsed.data.steps[0], { op: 'code', language: 'python', source: 'def main(r): return r', seconds: 10 });
  assert.equal(doc({ op: 'code', language: 'python', source: 'x', seconds: 61 }).success, false);
  assert.equal(doc({ op: 'code', language: 'ruby', source: 'x' }).success, false);
  assert.equal(doc({ op: 'code', language: 'python', source: '   ' }).success, false);
});

const mail: Table = {
  columns: ['subject', 'body', 'id'],
  rows: [
    ['Your order', 'Order RM-1 total £120.50 placed 2026-03-02', 'm1'],
    ['Dispatched', Buffer.from('<p>Order RM-1 has shipped &amp; total &pound;120.50</p>', 'utf8').toString('base64'), 'm2'],
    [null, null, 'm3'],
  ],
};
const extracting = (fields: { as: string; type: 'string' | 'integer' | 'decimal' | 'date' | 'boolean'; find: string }[]) =>
  [{ op: 'extract' as const, from: ['subject', 'body'], fields }];

test('extract (D383): each row\'s text, labelled by column and as people read it, given to the AI; its values typed into new columns', async () => {
  const seen: (string | null)[][] = [];
  const read: ReadText = async (_fields, texts) => {
    seen.push([...texts]);
    return texts.map((t) => (t === null ? {} : { order: /RM-\d+/.exec(t)?.[0] ?? null, total: '120.50', placed: t.includes('placed') ? '2026-03-02' : 'last week' }));
  };
  const out = await runStepsWith(new Map([['mail', mail]]), 'mail', extracting([
    { as: 'order', type: 'string', find: 'the order number' }, { as: 'total', type: 'decimal', find: 'the total in pounds' }, { as: 'placed', type: 'date', find: 'when it was placed' },
  ]), compile, { extract: read });
  assert.deepEqual(out.columns, ['subject', 'body', 'id', 'order', 'total', 'placed']);
  assert.deepEqual(out.rows.map((r) => r.slice(3)), [['RM-1', 120.5, '2026-03-02'], ['RM-1', 120.5, null], [null, null, null]], 'a date not given as a date is empty');
  assert.equal(seen[0]![0], 'subject: Your order\nbody: Order RM-1 total £120.50 placed 2026-03-02');
  assert.equal(seen[0]![1], 'subject: Dispatched\nbody: Order RM-1 has shipped & total £120.50', 'base64 decoded, markup reduced');
  assert.equal(seen[0]![2], null, 'no text: nothing to read');
});

test('extract (D383): whole or not at all: no AI, a failed read, a row unanswered, a column taken', async () => {
  const inputs = new Map([['mail', mail]]);
  const steps = extracting([{ as: 'order', type: 'string', find: 'the order number' }]);
  await assert.rejects(runStepsWith(inputs, 'mail', steps, compile, {}), (e: unknown) => e instanceof StepError && e.step === 1 && /only where a pipeline runs/.test(e.message));
  assert.throws(() => runSteps(inputs, 'mail', steps, compile), /only where a pipeline runs/);
  await assert.rejects(runStepsWith(inputs, 'mail', steps, compile, { extract: async () => { throw new Error('its super admin switched it off'); } }),
    (e: unknown) => e instanceof StepError && /switched it off/.test(e.message));
  await assert.rejects(runStepsWith(inputs, 'mail', steps, compile, { extract: async () => [{}] }), /did not answer every row/);
  await assert.rejects(runStepsWith(inputs, 'mail', extracting([{ as: 'id', type: 'string', find: 'x' }]), compile, { extract: async (_f, t) => t.map(() => ({})) }), /already a column id/);
  await assert.rejects(runStepsWith(inputs, 'mail', [{ op: 'extract', from: ['nope'], fields: [{ as: 'x', type: 'string', find: 'x' }] }], compile, { extract: async (_f, t) => t.map(() => ({})) }), /no column nope/);
});

test('extract (D383): a value the AI gives that is not of its type is empty, never coerced into a wrong one', () => {
  assert.equal(extractedCell('12', 'integer'), 12);
  assert.equal(extractedCell('12.5', 'integer'), null);
  assert.equal(extractedCell('1,234.50', 'decimal'), 1234.5);
  assert.equal(extractedCell('£12', 'decimal'), null);
  assert.equal(extractedCell('2026-02-30', 'date'), null);
  assert.equal(extractedCell('2026-02-28', 'date'), '2026-02-28');
  assert.equal(extractedCell('yes', 'boolean'), null);
  assert.equal(extractedCell(true, 'boolean'), true);
  assert.equal(extractedCell('  ', 'string'), null);
  assert.equal(extractedCell(42, 'string'), '42');
});

test('extract (D383): the document takes one to five columns and values, each value its own column', () => {
  const doc = (step: Record<string, unknown>) => pipelineDocument.safeParse({ schemaVersion: '1', inputs: [{ id: 'a', objectSetId: '00000000-0000-4000-8000-000000000001', propertyIds: ['00000000-0000-4000-8000-000000000002'] }], steps: [step] });
  const field = { as: 'total', type: 'decimal', find: 'the total' };
  assert.ok(doc({ op: 'extract', from: ['body'], fields: [field] }).success);
  assert.equal(doc({ op: 'extract', from: [], fields: [field] }).success, false);
  assert.equal(doc({ op: 'extract', from: ['body'], fields: [field, field] }).success, false);
  assert.equal(doc({ op: 'extract', from: ['body'], fields: [{ ...field, find: ' ' }] }).success, false);
  assert.equal(doc({ op: 'extract', from: ['body'], fields: [{ ...field, type: 'money' }] }).success, false);
});

test('dedupe (D385): rows whose columns are all empty kept, each, where asked', () => {
  const orders: Table = { columns: ['order', 'total'], rows: [['A', 1], ['A', 1], [null, 2], [null, 3]] };
  const inputs = new Map([['o', orders]]);
  assert.deepEqual(runSteps(inputs, 'o', [{ op: 'dedupe', by: ['order'] }], compile).rows, [['A', 1], [null, 2]]);
  assert.deepEqual(runSteps(inputs, 'o', [{ op: 'dedupe', by: ['order'], keepEmpty: true }], compile).rows, [['A', 1], [null, 2], [null, 3]]);
});
