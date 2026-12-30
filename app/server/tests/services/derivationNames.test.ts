// A type's names as Silo makes them from a system's objects: one of them for the type, the many for its links ("has work
// orders"), irregular and uncountable words included (7 Dec 2026: "has peoples", "has equipments").

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namedForRoles, pluralOf, roleOf, singularOf } from '../../src/services/ontology/derivation.service.ts';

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

test('a key field\'s role, written out: its words less a trailing id or code (ENG-815)', () => {
  assert.deepEqual(['preferred_supplier_id', 'alt_supplier', 'BILL_TO_CUST_NO', 'supplierId', 'id'].map(roleOf),
    ['preferred supplier', 'alternative supplier', 'bill to customer', 'supplier', 'id']);
});

test('two links between the same two types are named for their fields; one alone, or one already made, keeps its name (ENG-815)', () => {
  const link = (field: string, from = 'supplier', to = 'part', forwardName = 'has parts') => ({
    id: field, kind: 'link_type' as const, apiName: `${from}_${to}_${field}`, confidence: 0.9, evidence: [], status: 'undecided' as const,
    definition: { forwardName, reverseName: `belongs to ${from}`, from, to, cardinality: 'one_to_many' as const, defaultRoute: 0,
      routes: [{ connectionId: '00000000-0000-0000-0000-000000000001', sourceObject: 'parts', foreignKeyField: field, referencedField: 'id', origin: 'declared_fk' as const }] },
  });
  const out = namedForRoles([link('preferred_supplier_id'), link('alt_supplier'), link('site_id', 'site', 'part', 'has parts')] as never, []) as unknown as ReturnType<typeof link>[];
  assert.deepEqual(out.map((d) => [d.definition.forwardName, d.definition.reverseName]), [
    ['has parts as preferred supplier', 'preferred supplier'], ['has parts as alternative supplier', 'alternative supplier'], ['has parts', 'belongs to site'],
  ]);
  // Beside a link already made between them, the new one is named for its field; the one already made is not in the decisions.
  const beside = namedForRoles([link('alt_supplier')] as never, [{ from: 'supplier', to: 'part', forwardName: 'has parts' }]) as unknown as ReturnType<typeof link>[];
  assert.equal(beside[0]!.definition.forwardName, 'has parts as alternative supplier');
  // A field named for the type it points at says nothing more: the name stands.
  const plain = namedForRoles([link('supplier_id'), link('supplier_code')] as never, []) as unknown as ReturnType<typeof link>[];
  assert.deepEqual(plain.map((d) => d.definition.forwardName), ['has parts', 'has parts']);
});
