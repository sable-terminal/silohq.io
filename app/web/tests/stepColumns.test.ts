// The columns at each step of a pipeline or notebook transform, as the steps engine makes them,
// without a browser: so the editor offers the columns a step really has, and says nothing where
// what comes in is not known yet.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { columnsThrough } from '../src/views/studio/stepColumns.view.ts';
import type { Step } from '../src/views/studio/steps.view.tsx';

const inputs: Record<string, string[]> = { orders: ['order_id', 'supplier', 'amount'] };
const of = (id: string) => inputs[id];

test('each step makes the columns the engine makes', () => {
  const steps: Step[] = [
    { op: 'filter', cel: 'rating > 0' },
    { op: 'compute', as: 'score', cel: 'rating * 2' },
    { op: 'join', input: 'orders', on: [['name', 'supplier']], kind: 'left' },
    { op: 'select', columns: [{ from: 'region' }, { from: 'score', as: 'points' }, { from: 'orders_amount' }] },
    { op: 'aggregate', by: ['region'], measures: [{ as: 'suppliers', fn: 'count' }, { as: 'spend', fn: 'sum', column: 'orders_amount' }] },
    { op: 'sort', by: [{ column: 'spend', direction: 'desc' }] },
    { op: 'limit', rows: 5 },
  ];
  assert.deepEqual(columnsThrough(['name', 'region', 'rating'], steps, of), [
    ['name', 'region', 'rating'],
    ['name', 'region', 'rating'],
    ['name', 'region', 'rating', 'score'],
    // The join adds the other's columns by its name, but not the one it joined on.
    ['name', 'region', 'rating', 'score', 'orders_order_id', 'orders_amount'],
    ['region', 'points', 'orders_amount'],
    ['region', 'suppliers', 'spend'],
    ['region', 'suppliers', 'spend'],
    ['region', 'suppliers', 'spend'],
  ]);
});

test('what is not known is not guessed, until a step makes its columns itself', () => {
  const steps: Step[] = [
    { op: 'filter', cel: 'true' },
    { op: 'join', input: 'unknown', on: [['a', 'b']], kind: 'inner' },
    { op: 'aggregate', by: [], measures: [{ as: 'count', fn: 'count' }] },
  ];
  assert.deepEqual(columnsThrough(undefined, steps, of), [undefined, undefined, undefined, ['count']]);
  assert.deepEqual(columnsThrough(['a'], steps, of).slice(1, 3), [['a'], undefined], 'joined with an input whose columns are not known');
});

test('the general steps (D319): periods, window results, as-of and traversal columns, items and unions', () => {
  const inputs: Record<string, string[]> = { readings: ['machine', 'at', 'temp'], bom: ['parent', 'child', 'qty'], more: ['vehicle', 'depot'] };
  const known = (name: string) => inputs[name];
  const steps: Step[] = [
    { op: 'series', from: 'starts', to: 'ends', period: 'week', as: 'week' },
    { op: 'window', partition: ['vehicle'], order: [{ column: 'week', direction: 'asc' }], functions: [{ as: 'n', fn: 'row_number' }] },
    { op: 'as_of_join', input: 'readings', on: [['vehicle', 'machine']], time: ['week', 'at'], direction: 'backward' },
    { op: 'traverse', input: 'bom', node: 'vehicle', parent: 'parent', child: 'child', direction: 'down', maxDepth: 5 },
    { op: 'unnest', column: 'tags', as: 'tag' },
    { op: 'union', input: 'more' },
  ];
  const at = columnsThrough(['vehicle', 'starts', 'ends', 'tags'], steps, known);
  assert.deepEqual(at.at(-1), [
    'vehicle', 'starts', 'ends', 'tags', 'week', 'n', 'readings_at', 'readings_temp', 'bom_root', 'bom_node', 'bom_depth', 'bom_quantity', 'tag', 'depot',
  ]);
  assert.deepEqual(columnsThrough(['tags'], [{ op: 'unnest', column: 'tags' }], known).at(-1), ['tags'], 'an item replacing its list adds no column');
});

test('optimise (D322) adds its decision and the plan\'s standing', () => {
  const steps: Step[] = [{ op: 'optimise', as: 'chosen', key: ['vehicle'], type: 'binary', objective: { sense: 'minimise', coefficient: 'start' }, constraints: [], seconds: 10 }];
  assert.deepEqual(columnsThrough(['vehicle', 'start'], steps, () => undefined).at(-1), ['vehicle', 'start', 'chosen', 'chosen_plan']);
});

test('code (D323) makes whatever its main returns: not known until it runs, and a later step that names its columns knows them again', () => {
  const steps: Step[] = [
    { op: 'code', language: 'python', source: 'def main(rows):\n    return rows\n', seconds: 10 },
    { op: 'filter', cel: 'true' },
    { op: 'select', columns: [{ from: 'supplier' }] },
  ];
  assert.deepEqual(columnsThrough(['order_id', 'supplier'], steps, of), [['order_id', 'supplier'], undefined, undefined, ['supplier']]);
});

test('an AI step (D383) adds a column for each value it reads', () => {
  const steps: Step[] = [{ op: 'extract', from: ['body'], fields: [{ as: 'order', type: 'string', find: 'the order number' }, { as: 'total', type: 'decimal', find: 'the total' }] }];
  assert.deepEqual(columnsThrough(['subject', 'body'], steps, of).at(-1), ['subject', 'body', 'order', 'total']);
});
