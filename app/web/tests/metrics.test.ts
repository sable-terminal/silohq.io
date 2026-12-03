// A metric in words (D423): what it measures, its value in its unit, and where it stands against its target.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { metricSentence, metricValue, targetWords, type Metric } from '../src/views/ontology/metricWords.view.ts';

const names = {
  type: (_id: string, plural?: boolean) => (plural ? 'Inspections' : 'Inspection'),
  property: (id: string) => ({ p1: 'Result', p2: 'Site', p3: 'Days late' } as Record<string, string>)[id] ?? '?',
};
const base = {
  id: 'm', apiName: 'failure_rate', status: 'active', displayName: 'Failure rate', description: null, objectTypeId: 't',
  measure: 'share', propertyIdentityId: null, where: [], share: [{ propertyIdentityId: 'p1', op: 'eq', value: 'failed' }],
  unit: 'percent', better: 'lower', target: 5, timePropertyIdentityId: null,
} as unknown as Metric;

describe('a metric in words (D423)', () => {
  test('says what it measures', () => {
    assert.equal(metricSentence(base, names), 'The share of inspections where Result is failed.');
    assert.equal(metricSentence({ ...base, where: [{ propertyIdentityId: 'p2', op: 'eq', value: 'HMT' }] } as Metric, names),
      'The share of inspections where Result is failed, of those where Site is HMT.');
    assert.equal(metricSentence({ ...base, measure: 'avg', propertyIdentityId: 'p3', share: [] } as unknown as Metric, names), 'The average days late of inspections.');
    assert.equal(metricSentence({ ...base, measure: 'count', share: [] } as unknown as Metric, names), 'How many inspections there are.');
  });

  test('its value in its unit, and where it stands against its target, the better direction considered', () => {
    assert.equal(metricValue(18.44, 'percent'), '18.4%');
    assert.equal(metricValue(1250.4, 'number'), '1,250');
    assert.equal(metricValue(1, 'days'), '1 day');
    assert.equal(metricValue(null, 'percent'), 'None yet');
    assert.equal(targetWords(base, true), 'On target (at most 5%)');
    assert.equal(targetWords(base, false), 'Off target (at most 5%)');
    assert.equal(targetWords({ ...base, target: null }, null), undefined);
  });
});
