// D401: money as typeParams declare it, and a currency as records write it.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { currencyCode, moneyIssue, moneyOf } from '../../src/utils/money.util.ts';

describe('money (D401)', () => {
  test('a property is money in one currency, or in the one each object holds; otherwise it is a number', () => {
    assert.deepEqual(moneyOf({ currency: 'GBP' }), { code: 'GBP' });
    assert.deepEqual(moneyOf({ currencyProperty: 'currency' }), { property: 'currency' });
    assert.equal(moneyOf({}), undefined);
    assert.equal(moneyOf(undefined), undefined);
    assert.equal(moneyOf({ currency: 'pounds' }), undefined, 'never a guess at a code');
  });

  test('a currency as written is read as its code: symbols, any case, spaces; nothing else', () => {
    assert.deepEqual(['GBP', 'gbp', ' £ ', '€', '$', 'US$', 'EUR'].map(currencyCode), ['GBP', 'GBP', 'GBP', 'EUR', 'USD', 'USD', 'EUR']);
    assert.deepEqual(['pounds', '', 'GB', 42, null].map(currencyCode), [null, null, null, null, null]);
  });

  test('a currency named wrongly is said, so the type is refused as it is saved', () => {
    assert.equal(moneyIssue({ currency: 'GBP' }), undefined);
    assert.match(moneyIssue({ currency: 'pounds' })!, /three-letter code/);
    assert.match(moneyIssue({ currencyProperty: 7 })!, /API name/);
  });
});
