// Placing widgets on an app page's grid as the editor drags them, without a browser: a place is
// kept within the grid, whatever a widget lands on is pushed down below it and nothing moves
// sideways, the page stays in reading order, and a pointer's travel is whole cells.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellAt, cellsMoved, clamp, nextRow, overlaps, place, type Rect } from '../src/views/studio/gridLayout.view.ts';

const w = (id: string, grid: Rect) => ({ id, grid });
const layout = (ws: readonly { id: string; grid: Rect }[]) => Object.fromEntries(ws.map((x) => [x.id, [...x.grid]]));

test('a place stays within the grid: a span never runs past the twelfth column', () => {
  assert.deepEqual(clamp([11, 1, 4, 2]), [9, 1, 4, 2]);
  assert.deepEqual(clamp([0, 0, 0, 0]), [1, 1, 1, 1]);
  assert.deepEqual(clamp([3, 250, 20, 80]), [1, 200, 12, 50]);
  assert.equal(overlaps([1, 1, 6, 2], [6, 2, 3, 3]), true);
  assert.equal(overlaps([1, 1, 6, 2], [7, 1, 6, 2]), false, 'side by side');
  assert.equal(overlaps([1, 1, 6, 2], [1, 3, 6, 2]), false, 'one below the other');
});

test('dropped onto others, a widget pushes them down below it, and they push what they land on', () => {
  const page = [w('table', [1, 1, 12, 6]), w('metric', [1, 7, 3, 2]), w('chart', [4, 7, 9, 6]), w('text', [1, 13, 12, 2])];
  // The metric dragged to the top: the table goes below it, and everything below the table follows.
  const next = place(page, w('metric', [1, 1, 3, 2]));
  assert.deepEqual(layout(next), { metric: [1, 1, 3, 2], table: [1, 3, 12, 6], chart: [4, 9, 9, 6], text: [1, 15, 12, 2] });
  assert.deepEqual(next.map((x) => x.id), ['metric', 'table', 'chart', 'text'], 'reading order');
  assert.ok(next.every((a, i) => next.every((b, j) => i === j || !overlaps(a.grid, b.grid))), 'nothing overlaps');

  // Beside another, nothing moves.
  const beside = place(page, w('metric', [1, 13, 3, 2]));
  assert.deepEqual(layout(beside)['text'], [1, 15, 12, 2], 'the text it landed on is pushed down');
  const free = place(page, w('metric', [1, 20, 3, 2]));
  assert.deepEqual(layout(free), { table: [1, 1, 12, 6], chart: [4, 7, 9, 6], text: [1, 13, 12, 2], metric: [1, 20, 3, 2] });
});

test('a new widget is placed the same way; added without a place it goes below the rest', () => {
  const page = [w('table', [1, 1, 12, 6]), w('metric', [1, 7, 3, 2])];
  assert.equal(nextRow(page), 9);
  assert.equal(nextRow([]), 1);
  const next = place(page, w('chart', [5, 4, 6, 4]));
  // The table goes below the chart and lands on the metric, which goes below it: what was below stays below.
  assert.deepEqual(layout(next), { chart: [5, 4, 6, 4], table: [1, 8, 12, 6], metric: [1, 14, 3, 2] });
  assert.deepEqual(next.map((x) => x.id), ['chart', 'table', 'metric']);
});

test('a pointer\'s travel is whole cells; the cell under it counts from one', () => {
  const m = { left: 100, top: 50, colStep: 60, rowStep: 60 };
  assert.deepEqual(cellsMoved(89, -31, m), [1, -1]);
  assert.deepEqual(cellsMoved(29, 29, m), [0, 0]);
  assert.deepEqual(cellAt(100, 50, m), [1, 1]);
  assert.deepEqual(cellAt(281, 171, m), [4, 3]);
});
