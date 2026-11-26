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
