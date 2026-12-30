// Whether a record is finished, from its own status, for any system (ENG-817): the scenario walk passes finished records
// over. Words written out or abbreviated; anything partly done, not yet done or unclear is not finished.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isFinishedValue, statusPropertyOf } from '../../src/utils/finished.util.ts';

describe('a finished status (ENG-817)', () => {
  test('finished: written out, abbreviated, in any case, with words after it', () => {
    for (const v of ['Complete', 'completed', 'CLOSED', 'Closed - Won', 'shipped', 'Fully shipped', 'Delivered', 'cancelled', 'Canceled by customer',
      'CLSD', 'CMPL', 'TECO', 'Resolved', 'paid', 'Invoiced', 'received', 'Void']) {
      assert.equal(isFinishedValue(v), true, v);
    }
  });

  test('not finished: in part, not yet, begun again, on hold, or not a status at all', () => {
    for (const v of ['Partially shipped', 'Ready to ship', 'In progress', 'in production', 'on hold', 'open', 'Awaiting delivery', 'Not started',
      'Reopened', 'planned', 'Released', 'Shipped, invoice pending', 'Approved', '', 'C', 7, null, undefined, true]) {
      assert.equal(isFinishedValue(v), false, String(v));
    }
  });

  test('the type\'s own status: named outright, or prefixed with its own name or initials; never another\'s', () => {
    const prop = (apiName: string, dataType = 'string') => ({ identityId: apiName, apiName, dataType, status: 'active' });
    assert.equal(statusPropertyOf({ apiName: 'sales_orders', displayName: 'Sales order', properties: [prop('payment_status'), prop('status')] })?.apiName, 'status');
    assert.equal(statusPropertyOf({ apiName: 'sales_orders', displayName: 'Sales order', properties: [prop('payment_status'), prop('so_status')] })?.apiName, 'so_status');
    assert.equal(statusPropertyOf({ apiName: 'work_orders', displayName: 'Work order', properties: [prop('wo_stat')] })?.apiName, 'wo_stat');
    assert.equal(statusPropertyOf({ apiName: 'orders', displayName: 'Order', properties: [prop('order_status')] })?.apiName, 'order_status');
    assert.equal(statusPropertyOf({ apiName: 'orders', displayName: 'Order', properties: [prop('payment_status'), prop('delivery_state')] }), undefined);
    assert.equal(statusPropertyOf({ apiName: 'orders', displayName: 'Order', properties: [prop('status', 'integer')] }), undefined);
  });
});
