// A type's names as Silo makes them from a system's objects: one of them for the type, the many for its links ("has work
// orders"), irregular and uncountable words included (7 Dec 2026: "has peoples", "has equipments").

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pluralOf, singularOf } from '../../src/services/ontology/derivation.service.ts';

test('the many of a name: -s, -es and -ies as people write them, irregular words, and the same word where it has no plural', () => {
  assert.deepEqual(['Work order', 'Box', 'Company', 'Email', 'Person', 'Equipment', 'Staff', 'Child', 'Spare part', 'Aircraft', 'Order 2'].map(pluralOf),
    ['Work orders', 'Boxes', 'Companies', 'Emails', 'People', 'Equipment', 'Staff', 'Children', 'Spare parts', 'Aircraft', 'Order 2s']);
});

test('one of a system\'s objects, named for the many: People is a Person; Equipment stays Equipment', () => {
  assert.deepEqual(['Work Orders', 'Companies', 'Addresses', 'People', 'people', 'Equipment', 'Personnel', 'Status', 'Analyses'].map(singularOf),
    ['Work Order', 'Company', 'Address', 'Person', 'person', 'Equipment', 'Personnel', 'Status', 'Analysis']);
});

test('ENG-806: an acronym for the many is one of them for the type, and its plural takes a lower-case s', () => {
  assert.deepEqual(['Agreed Kpis', 'Po Approvals', 'IDs', 'Bom Lines', 'Status'].map(singularOf), ['Agreed Kpi', 'Po Approval', 'ID', 'Bom Line', 'Status']);
  assert.deepEqual(['Agreed KPI', 'PO approval'].map(pluralOf), ['Agreed KPIs', 'PO approvals']);
});
