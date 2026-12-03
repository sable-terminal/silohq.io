// The organisation's map of what Silo understands (D411): each system's types and how many of their columns Silo
// knows from the system, its values or a person; each link, which system holds the key and which it names, and how
// Silo knows it; and the types linked to nothing.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { mapOf } from '../src/views/ontology/twinMap.view.ts';

const ERP = 'c-erp';
const CRM = 'c-crm';
const property = (identityId: string, apiName: string, connectionId: string, sourceObject: string, fieldPath: string, extra: Record<string, unknown> = {}) => ({
  identityId, apiName, displayName: apiName.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), dataType: 'string', status: 'active', typeParams: null,
  mappings: [{ connectionId, sourceObject, fieldPath, valueMap: null }], ...extra,
});
const manifest = {
  objectTypes: [
    { id: 't-order', status: 'active', displayName: 'Order', pluralName: 'Orders', primaryKeyPropertyIdentityId: 'p-po', titlePropertyIdentityId: 'p-po',
      contributingObjects: [{ connectionId: ERP, sourceObject: 'PO' }],
      properties: [
        property('p-po', 'po_no', ERP, 'PO', 'PO_NO'),
        property('p-sup', 'supplier', ERP, 'PO', 'VEND'),
        property('p-stat', 'stat', ERP, 'PO', 'STAT', { dataType: 'enum', mappings: [{ connectionId: ERP, sourceObject: 'PO', fieldPath: 'STAT', valueMap: { O: 'open', C: 'closed' } }] }),
        property('p-note', 'note', ERP, 'PO', 'NOTE', { displayName: 'Note' }),
      ] },
    { id: 't-sup', status: 'active', displayName: 'Supplier', pluralName: 'Suppliers', primaryKeyPropertyIdentityId: 'p-sid', titlePropertyIdentityId: 'p-sname',
      contributingObjects: [{ connectionId: CRM, sourceObject: 'accounts' }],
      properties: [property('p-sid', 'account_no', CRM, 'accounts', 'id'), property('p-sname', 'name', CRM, 'accounts', 'name')] },
    { id: 't-memo', status: 'active', displayName: 'Memo', pluralName: 'Memos', primaryKeyPropertyIdentityId: 'p-mid', titlePropertyIdentityId: 'p-mid',
      contributingObjects: [{ connectionId: ERP, sourceObject: 'MEMO' }], properties: [property('p-mid', 'memo_id', ERP, 'MEMO', 'ID')] },
  ],
  linkTypes: [{
    id: 'l-1', status: 'active', fromTypeId: 't-sup', toTypeId: 't-order',
    routes: [{ id: 'r-1', connectionId: ERP, sourceObject: 'PO', foreignKeyField: 'VEND', referencedField: 'id', referencedConnectionId: CRM, referencedObject: 'accounts', origin: 'inferred', junctionObject: null }],
  }],
};

describe('what Silo understands, across the organisation (D411)', () => {
  test('each system\'s types and columns understood; each link by the system that holds the key; the types linked to nothing', () => {
    const map = mapOf(manifest as never);
    assert.deepEqual(map.systems.map((s) => [s.connectionId, s.types.map((t) => t.pluralName), s.known, s.columns, s.linksOut]), [
      // ERP: the order's and the memo's keys (the system), the supplier link (the values), the status codes (a person); the note, NOTE, from its name.
      [ERP, ['Orders', 'Memos'], 4, 5, 1],
      [CRM, ['Suppliers'], 1, 2, 0],
    ]);
    assert.deepEqual(map.links.map((l) => [l.from.pluralName, l.fromSystem, l.fromField, l.to.pluralName, l.toSystem, l.toField, l.how, l.across]),
      [['Orders', ERP, 'PO.VEND', 'Suppliers', CRM, 'accounts.id', 'values', true]], 'the orders hold the supplier\'s key, found from the values');
    assert.deepEqual(map.islands.map((t) => t.pluralName), ['Memos']);
  });
});
