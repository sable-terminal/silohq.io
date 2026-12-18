// What a link means (C.H.A.O.S stage 6, ENG-642; v1.2 item 1): structural truth told apart from business meaning.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { containment, meaningOf, meaningPhrase, replacementOf, roleOf, valueNotKey } from '../../src/utils/linkMeaning.util.ts';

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
