// What a link means (C.H.A.O.S stage 6, ENG-642; v1.2 item 1): structural truth told apart from business meaning.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { abbreviates, containment, meaningOf, meaningPhrase, replacementOf, roleOf, valueNotKey } from '../../src/utils/linkMeaning.util.ts';

const ends = (holderObject: string, holderField: string, targetObject: string, targetField: string, same = false) => ({
  holder: { connectionId: 'a', object: holderObject, field: holderField },
  target: { connectionId: same ? 'a' : 'b', object: targetObject, field: targetField },
});

describe('a link\'s meaning', () => {
  test('a field named for the record it refers to says what it means: the source\'s names are its authority', () => {
    const m = meaningOf(ends('batches', 'part_no', 'parts', 'part_number'), 'value_overlap', false);
    assert.deepEqual([m.says, m.authority, m.established, m.role], ['target', 'names', true, 'part']);
    // Two links between the same records keep their own roles, so neither is taken for the other.
    const ordered = meaningOf(ends('batches', 'ordered_part_no', 'parts', 'part_number'), 'value_overlap', false);
    const installed = meaningOf(ends('batches', 'installed_part_no', 'parts', 'part_number'), 'value_overlap', false);
    assert.deepEqual([ordered.role, installed.role, ordered.established, installed.established], ['ordered part', 'installed part', true, true]);
    assert.equal(meaningPhrase(installed, 'batch', 'part', 'installed_part_no'), 'each batch names its installed part in installed_part_no, a part');
    // A field naming the key it holds says what it means, whatever the records holding that key are called.
    assert.equal(meaningOf(ends('batches', 'installed_part', 'revisions', 'part_number'), 'value_overlap', false).established, true);
    assert.equal(meaningOf(ends('orders', 'charged_cost_centre', 'centres', 'cost_centre_code'), 'value_overlap', false).established, true);
    assert.equal(meaningPhrase(meaningOf(ends('batches', 'part_no', 'parts', 'part_number'), 'value_overlap', false), 'batch', 'part', 'part_no'),
      'each batch names its part in part_no');
  });

  test('a field named for something else holding the codes: the values cannot tell a role from a coincidence, so a person decides', () => {
    const station = meaningOf(ends('batches', 'station', 'stores', 'store_code'), 'value_overlap', false);
    assert.deepEqual([station.says, station.authority, station.established, station.role], ['role', 'none', false, 'station']);
    const manufacturer = meaningOf(ends('assets', 'manufacturer_code', 'suppliers', 'supplier_code'), 'earlier_inference', false);
    assert.deepEqual([manufacturer.role, manufacturer.established], ['manufacturer', false]);
    // A person's confirmation establishes it, in their own words where they gave them.
    const confirmed = meaningOf(ends('batches', 'station', 'stores', 'store_code'), 'value_overlap', true, 'the store the batch is kept in');
    assert.deepEqual([confirmed.authority, confirmed.established, confirmed.role, confirmed.words], ['person', true, 'the store the batch is kept in', 'the store the batch is kept in']);
    // A declared key is the source's own.
    assert.equal(meaningOf(ends('lines', 'vendor', 'suppliers', 'supplier_id'), 'declared_key', false).authority, 'declared');
  });

  test('a legacy abbreviation of the record or key it refers to says what it means, from the source\'s own names (stage 12)', () => {
    // Each piece in order is one of the target's words: its first letter, then some of its letters in order.
    const said: [string, string, string][] = [
      ['PRJ_CD', 'projects', 'project_code'], ['PROJ_NO', 'projects', 'project_code'], ['PRTNO', 'parts', 'part_no'],
      ['EMPNO', 'employees', 'employee_id'], ['EMP_ID', 'employees', 'employee_id'], ['CUSTNO', 'customers', 'customer_no'],
      ['CUST_ID', 'customers', 'customer_no'], ['SUPNO', 'suppliers', 'supplier_code'], ['CC_CD', 'cost_centres', 'cost_centre'],
      ['COSTC', 'cost_centres', 'cost_centre'], ['CCTR', 'cost_centres', 'cost_centre'], ['WRK_ORD_NO', 'work_orders', 'work_order_no'],
    ];
    for (const [field, object, key] of said) assert.equal(abbreviates(field, object, key), true, field);
    // Not an abbreviation: a synonym, a coincidence, part of the key's name, too short to say, or words out of order.
    const unsaid: [string, string, string][] = [
      ['VEND_CD', 'suppliers', 'supplier_code'], ['ACCT', 'customers', 'customer_no'], ['bay', 'sites', 'site_code'],
      ['badge_no', 'employees', 'employee_id'], ['pallet_tag', 'assets', 'asset_tag'], ['TAG', 'assets', 'asset_tag'],
      ['sheet_ref', 'parts', 'part_no'], ['lane', 'cost_centres', 'cost_centre'], ['ticket_ref', 'customers', 'customer_no'],
      ['PT', 'parts', 'part_no'], ['CT', 'cost_centres', 'cost_centre'], ['ORD_PRT_NO', 'parts', 'part_no'], ['station', 'stores', 'store_code'],
    ];
    for (const [field, object, key] of unsaid) assert.equal(abbreviates(field, object, key), false, field);
    const m = meaningOf(ends('scrap', 'PRJ_CD', 'projects', 'project_code'), 'value_overlap', false);
    assert.deepEqual([m.says, m.authority, m.established, m.role], ['target', 'names', true, 'project']);
    assert.equal(meaningPhrase(m, 'scrap record', 'project', 'PRJ_CD'), 'each scrap record names its project in PRJ_CD');
    // A synonym still waits for a person or documentation.
    assert.deepEqual([meaningOf(ends('orders', 'VNDR', 'suppliers', 'supplier_code'), 'value_overlap', false).authority], ['none']);
  });

  test('one record replacing another of its kind is a succession, read from the names', () => {
    assert.equal(replacementOf('superseded_by'), 'replaced_by');
    assert.equal(replacementOf('replaced_by_part'), 'replaced_by');
    assert.equal(replacementOf('supersedes'), 'replaces');
    assert.equal(replacementOf('parent_part'), undefined);
    const m = meaningOf(ends('parts', 'superseded_by', 'parts', 'part_number', true), 'value_overlap', false);
    assert.deepEqual([m.says, m.replacement, m.established], ['replacement', 'replaced_by', true]);
    assert.equal(meaningPhrase(m, 'part', 'part', 'superseded_by'), 'each part names the part that replaced it, in superseded_by');
    // Across two kinds of record the same words are not a succession.
    assert.notEqual(meaningOf(ends('orders', 'superseded_by', 'parts', 'part_number'), 'value_overlap', false).says, 'replacement');
  });

  test('two references to one kind are records within each other only where the names say so', () => {
    assert.equal(containment('parent_part', 'child_part'), true);
    assert.equal(containment('assembly_no', 'component_no'), true);
    assert.equal(containment('part_no', 'fitted_part'), false, 'a batch\'s planned part and its fitted part');
  });

  test('a role is the field\'s name less the word saying it holds a key', () => {
    assert.equal(roleOf('ManufacturerCode', 'suppliers'), 'manufacturer');
    assert.equal(roleOf('id', 'suppliers'), 'supplier');
  });

  test('a date, amount or flag is a value, not a key, unless the source declares it one', () => {
    assert.match(valueNotKey({ object: 'vendor', field: 'appr_dt', declaredKey: false, dataType: 'date', money: false })!, /a date, not a key/);
    assert.match(valueNotKey({ object: 'items', field: 'price', declaredKey: false, dataType: 'decimal', money: true })!, /money/);
    assert.equal(valueNotKey({ object: 'calendar', field: 'day', declaredKey: true, dataType: 'date', money: false }), undefined, 'a calendar keyed by its day');
    assert.equal(valueNotKey({ object: 'parts', field: 'part_number', declaredKey: false, dataType: 'string', money: false }), undefined);
    assert.equal(valueNotKey({ object: 'parts', field: 'drawing', declaredKey: false, dataType: undefined, money: false }), undefined, 'untyped: left to the values');
  });
});

describe('a meaning read by Silo\'s AI (ENG-788, ENG-794)', () => {
  const ai = { role: 'approver', reasons: 'An approver of an order is a person on the staff.' };
  const checked = { verdict: 'insufficient' as const, words: 'records fell within the approver\'s employment more often than chance', checked: true };
  test('settles a field named for a role only where its records could have contradicted it and did not, and says so', () => {
    const m = meaningOf(ends('orders', 'approved_by', 'people', 'employee_id'), 'value_overlap', false, null, [], null, ai, checked);
    assert.deepEqual([m.authority, m.role, m.established, m.reasons], ['ai', 'approver', true, ai.reasons]);
  });
  test('ENG-794: never on its word alone: where nothing could check it, or the records contradict it, it waits for a person', () => {
    const link = ends('orders', 'approved_by', 'people', 'employee_id');
    assert.equal(meaningOf(link, 'value_overlap', false, null, [], null, ai).established, false, 'no records read');
    assert.equal(meaningOf(link, 'value_overlap', false, null, [], null, ai, { verdict: 'insufficient', words: 'no dates', checked: false }).established, false, 'records that could not check it');
    assert.equal(meaningOf(link, 'value_overlap', false, null, [], null, ai, { verdict: 'insufficient', words: 'no dates' }).established, false, 'read before checking was recorded');
    assert.equal(meaningOf(link, 'value_overlap', false, null, [], null, ai, { verdict: 'contradicts', words: 'as chance', checked: true }).established, false, 'contradicted');
  });
  test('never stands above a person, documentation, a declaration, the field\'s own name or its records', () => {
    assert.equal(meaningOf(ends('orders', 'approved_by', 'people', 'employee_id'), 'value_overlap', true, 'signs it off', [], null, ai, checked).authority, 'person');
    assert.equal(meaningOf(ends('orders', 'approved_by', 'people', 'employee_id'), 'value_overlap', false, null, [], 'The approving employee', ai, checked).authority, 'documented');
    assert.equal(meaningOf(ends('orders', 'approved_by', 'people', 'employee_id'), 'declared_key', false, null, [], null, ai, checked).authority, 'declared');
    assert.equal(meaningOf(ends('batches', 'part_no', 'parts', 'part_number'), 'value_overlap', false, null, [], null, ai, checked).authority, 'names');
    assert.equal(meaningOf(ends('orders', 'approved_by', 'people', 'employee_id'), 'value_overlap', false, null, [], null, ai, { verdict: 'supports', words: 'within', checked: true }).authority, 'behaviour');
  });
  test('without it, a field named for a role still waits for a person', () => {
    assert.equal(meaningOf(ends('orders', 'approved_by', 'people', 'employee_id'), 'value_overlap', false).established, false);
  });
});

describe('a name is a reading too (ENG-796)', () => {
  test('a field named for what it refers to settles it, unless its records contradict it; then it waits for a person', () => {
    const named = ends('bookings', 'route_no', 'routes', 'route_code');
    assert.equal(meaningOf(named, 'value_overlap', false).authority, 'names');
    assert.equal(meaningOf(named, 'value_overlap', false, null, [], null, null, { verdict: 'insufficient', words: 'no dates', checked: false }).authority, 'names', 'nothing could check it: the name stands, listed for a person to look at');
    const contradicted = meaningOf(named, 'value_overlap', false, null, [], null, null, { verdict: 'contradicts', words: 'within the routes\' lives no more than chance', checked: true });
    assert.deepEqual([contradicted.authority, contradicted.established], ['none', false]);
    assert.equal(meaningOf(named, 'value_overlap', true, null, [], null, null, { verdict: 'contradicts', words: 'as chance', checked: true }).authority, 'person', 'a person\'s word stands over the records');
    assert.equal(meaningOf(named, 'value_overlap', false, null, [], 'The council\'s route', null, { verdict: 'contradicts', words: 'as chance', checked: true }).authority, 'documented', 'so does documentation');
  });
});
