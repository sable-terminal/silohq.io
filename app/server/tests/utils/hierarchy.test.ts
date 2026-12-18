// Hierarchies (C.H.A.O.S, ENG-641; the workspace pipeline's traverse): measured from their pairs, never walked forever.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { hierarchyOf, MAX_HIERARCHY_DEPTH } from '../../src/utils/hierarchy.util.ts';

describe('hierarchies', () => {
  test('the longest path, the records and no loops in a tree', () => {
    assert.deepEqual(hierarchyOf([['a', 'b'], ['b', 'c'], ['a', 'd']]), { levels: 2, deeper: false, cycles: 0, records: 4 });
  });

  test('a loop is counted, and the depth is measured without going round it', () => {
    const h = hierarchyOf([['a', 'b'], ['b', 'c'], ['c', 'a']]);
    assert.equal(h.cycles, 1);
    assert.equal(h.levels, 2);
    assert.equal(hierarchyOf([['a', 'a']]).cycles, 1, 'a record listed within itself');
  });

  test('deeper than the bound is said, not walked, and a long chain does not exhaust the stack', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => [String(i), String(i + 1)] as [string, string]);
    assert.deepEqual(hierarchyOf(long), { levels: MAX_HIERARCHY_DEPTH, deeper: true, cycles: 0, records: 20_001 });
  });
});
