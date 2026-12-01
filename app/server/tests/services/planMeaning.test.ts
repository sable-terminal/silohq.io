// D396, checks of Ask: plans compared by what they mean. A value read from text is known by its name, its type and the
// text it reads; the model's wording of what to find (which names its id) may change between compiles, and a rewording
// alone is not a change. Pure: no cell.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byMeaning } from '../../src/services/compile/compile.service.ts';

const BODY = '0190b1a0-0000-7000-8000-000000000001';
const SUBJECT = '0190b1a0-0000-7000-8000-000000000002';
const TYPE = '0190b1a0-0000-7000-8000-000000000003';

const plan = (id: string, find: string, type = 'decimal', from = [BODY, SUBJECT]) => ({
  nodes: [{ objectTypeId: TYPE, filters: [{ property: id, op: 'is_not_null' }] }],
  extract: [{ id, apiName: 'order_reference', displayName: 'Order reference', dataType: type, from, find }],
  distinct: [id],
  aggregate: { groupBy: [], measures: [{ fn: 'count', node: 0, as: 'orders' }] },
});

test('a value read from text reworded is the same; one of another type or reading other text is not', () => {
  const kept = byMeaning(plan('0190b1a0-0000-5000-8000-00000000000a', 'the order or invoice reference number'));
  const reworded = byMeaning(plan('0190b1a0-0000-5000-8000-00000000000b', 'the order or invoice reference of the purchase', 'decimal', [SUBJECT, BODY]));
  assert.deepEqual(reworded, kept, 'every use of it follows its name');
  assert.notDeepEqual(byMeaning(plan('0190b1a0-0000-5000-8000-00000000000c', 'the order reference', 'string')), kept, 'read as text, not a number');
  assert.notDeepEqual(byMeaning(plan('0190b1a0-0000-5000-8000-00000000000d', 'the order reference', 'decimal', [BODY])), kept, 'from the body only');
  assert.equal(JSON.stringify(kept).includes('0190b1a0-0000-5000'), false, 'no id of a value read is left to differ');
});
