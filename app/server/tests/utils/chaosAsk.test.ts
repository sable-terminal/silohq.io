// ENG-800: the few questions Silo asks first, and what a lesson does to a link's meaning (pure).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { askFirst, unsureOf, type AskCandidate } from '../../src/utils/chaosAsk.util.ts';
import { meaningOf } from '../../src/utils/linkMeaning.util.ts';

const c = (over: Partial<AskCandidate>): AskCandidate => ({ target: 'crm|customers|customer_no', name: 'field', links: 1, holders: ['s1'], waiting: true, ...over });

describe('the questions Silo asks first', () => {
  test('how unsure: nothing to learn where the records settled or checked it; most where nothing could check what is used', () => {
    assert.equal(unsureOf(c({ waiting: false, basis: 'behaviour' })), 0);
    assert.equal(unsureOf(c({ waiting: false, basis: 'names', checked: true })), 0);
    assert.equal(unsureOf(c({ waiting: false, basis: 'names', checked: false })), 4, 'used, and nothing could check it: asked about first');
    assert.equal(unsureOf(c({ waiting: true })), 3, 'waiting, with no reading either way');
    assert.equal(unsureOf(c({ waiting: true, ai: { names: true, sure: false } })), 3);
    assert.equal(unsureOf(c({ waiting: true, ai: { names: false, sure: false } })), 2, 'a reading to confirm');
    assert.equal(unsureOf(c({ waiting: true, contradicted: true })), 1, 'the records already say why it waits');
  });

  test('in turn to catch a mistake and to learn a name, the most decided first, one per name and two per kind of record, at most five', () => {
    const candidates = [
      c({ name: 'approved_by', target: 'hr|staff|staff_no', links: 6 }),
      c({ name: 'raised_by', target: 'hr|staff|staff_no', links: 2 }),
      c({ name: 'owner', target: 'hr|staff|staff_no', links: 4 }),
      c({ name: 'stop_ref', target: 'net|stops|stop_code', waiting: false, basis: 'names', checked: false, holders: ['ads'] }),
      c({ name: 'site', target: 'net|stops|stop_code', waiting: false, basis: 'behaviour' }),
      c({ name: 'acct', target: 'crm|customers|customer_no', links: 3 }),
      c({ name: 'payee', target: 'buy|suppliers|code', links: 1 }),
      c({ name: 'cc', target: 'fin|cc|code', links: 1 }),
      c({ name: 'approved_by', target: 'ops|staff|staff_no', links: 1 }),
    ];
    const ranks = askFirst(candidates);
    assert.equal(ranks.size, 5);
    assert.equal(ranks.get(3), 1, 'first, a name used with nothing to check it (to catch a mistake)');
    assert.equal(ranks.get(0), 2, 'then the waiting name deciding the most (to learn it)');
    assert.equal(ranks.has(4), false, 'what the records settled is never asked');
    assert.equal(ranks.has(8), false, 'one question per name');
    const staff = [0, 1, 2].filter((i) => ranks.has(i));
    assert.ok(staff.length <= 2, 'at most two about one kind of record');
    assert.ok(ranks.has(3), 'a name used with nothing to check it is asked');
  });
});

describe('a lesson on a link\'s meaning', () => {
  const ends = (holder: string, field: string, target: string, key: string) => ({
    holder: { connectionId: 'a', object: holder, field }, target: { connectionId: 'b', object: target, field: key },
  });
  test('yes: a field named for a role is learned, with the role; its records contradicting it, it waits', () => {
    const m = meaningOf(ends('tickets', 'approved_by', 'staff', 'staff_no'), 'value_overlap', false, null, [], null, null, null, { answer: 'yes', role: 'approver', words: 'a person said so' });
    assert.deepEqual([m.authority, m.role, m.established, m.reasons], ['learned', 'approver', true, 'a person said so']);
    assert.equal(meaningOf(ends('tickets', 'approved_by', 'staff', 'staff_no'), 'value_overlap', false, null, [], null, null,
      { verdict: 'contradicts', words: 'as chance', checked: true }, { answer: 'yes' }).established, false);
  });

  test('no: even a field named for what it refers to waits; a person\'s own decision on the link stands over it', () => {
    const named = ends('panels', 'stop_ref', 'stops', 'stop_code');
    assert.equal(meaningOf(named, 'value_overlap', false).authority, 'names');
    assert.equal(meaningOf(named, 'value_overlap', false, null, [], null, null, null, { answer: 'no' }).established, false);
    assert.equal(meaningOf(named, 'value_overlap', true, null, [], null, null, null, { answer: 'no' }).authority, 'person');
  });

  test('a system holding others\' look-alike codes: its names stand only where the records could check them', () => {
    const named = ends('panels', 'stop_code', 'stops', 'stop_code');
    assert.equal(meaningOf(named, 'value_overlap', false, null, [], null, null, null, { system: true }).established, false, 'nothing checked it: waits');
    assert.equal(meaningOf(named, 'value_overlap', false, null, [], null, null, { verdict: 'insufficient', words: 'within', checked: true }, { system: true }).authority, 'names');
    assert.equal(meaningOf(named, 'value_overlap', false, null, [], null, null, { verdict: 'supports', words: 'within', checked: true }, { system: true }).authority, 'names');
  });
});
