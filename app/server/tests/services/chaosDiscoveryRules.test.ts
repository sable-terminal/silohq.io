// C.H.A.O.S stage 7 (ENG-643): the pure rules of discovering from everything.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fingerprintNumber, indexedFields, mergeFindings } from '../../src/services/ontology/fingerprintIndex.service.ts';
import type { AcrossFinding } from '../../src/services/ontology/linksAcross.service.ts';
import { packLinksHeld } from '../../src/services/ontology/schemaPacks.service.ts';
import { describes, holderOf, resolveColumn } from '../../src/services/ontology/writtenJoins.service.ts';
import type { SourceSchema } from '../../src/services/ontology/sourceSchema.service.ts';

const schemas: SourceSchema[] = [
  {
    connectionId: 'erp', connectionName: 'ERP', connectorVersion: '1', objects: [
      { name: 'orders', label: undefined, identifier: ['order_no'], fields: [{ name: 'order_no', type: 'string', nullable: false }, { name: 'cust', type: 'string', nullable: true, column: 'CUST_REF' }], relationships: [], table: { schema: 'sales', table: 'ORDERS' } },
      { name: 'customers', label: undefined, identifier: ['customer_code'], fields: [{ name: 'customer_code', type: 'string', nullable: false }], relationships: [] },
    ],
  },
  {
    connectionId: 'crm', connectionName: 'CRM', connectorVersion: '1', objects: [
      { name: 'customers', label: undefined, identifier: ['customer_code'], fields: [{ name: 'customer_code', type: 'string', nullable: false }], relationships: [] },
    ],
  },
];

const finding = (holder: string, target: string, kind: AcrossFinding['target']['kind']): AcrossFinding => ({
  holder: { connectionId: 'a', object: holder.split('.')[0]!, field: holder.split('.')[1]!, system: 'A' },
  target: { connectionId: 'b', object: target.split('.')[0]!, field: target.split('.')[1]!, system: 'B', kind },
  contained: 10, distinct: 10, confidence: 0.9, affinity: true, oneToOne: false, observed: [],
});

describe('joins written down: resolution and direction', () => {
  test('a written column is found by its table and column, the schema too where written; two candidates are never guessed between', () => {
    assert.deepEqual(resolveColumn(schemas, { schema: 'sales', table: 'orders', column: 'cust_ref' }), { connectionId: 'erp', object: 'orders', field: 'cust' });
    assert.equal(resolveColumn(schemas, { schema: 'finance', table: 'orders', column: 'cust_ref' }), undefined, 'another schema\'s table');
    assert.equal(resolveColumn(schemas, { table: 'customers', column: 'customer_code' }), undefined, 'two systems hold one: not guessed');
    assert.deepEqual(resolveColumn(schemas, { table: 'customers', column: 'customer_code', connectionId: 'crm' }), { connectionId: 'crm', object: 'customers', field: 'customer_code' });
  });

  test('the side holding the key is the one whose field is not a key; neither a key, no link', () => {
    const a = { connectionId: 'x', object: 'orders', field: 'cust' };
    const b = { connectionId: 'x', object: 'customers', field: 'customer_code' };
    const keys = new Set(['x/customers/customer_code']);
    const isKey = (p: typeof a) => keys.has(`${p.connectionId}/${p.object}/${p.field}`);
    assert.deepEqual(holderOf(b, a, isKey, () => false), { holder: a, target: b }, 'whichever way round it was written');
    assert.equal(holderOf(a, { ...a, object: 'lines' }, isKey, () => false), undefined);
    assert.equal(describes('The customer who placed the order', b), true);
    assert.equal(describes('Free text', b), false);
  });

  test('a pack link proposes only where the systems hold both ends, matched whatever their case', () => {
    const held = packLinksHeld([
      { from: { object: 'ORDERS', field: 'CUST' }, to: { object: 'CUSTOMERS', field: 'CUSTOMER_CODE' }, meaning: 'the customer' },
      { from: { object: 'INVOICES', field: 'CUST' }, to: { object: 'CUSTOMERS', field: 'CUSTOMER_CODE' }, meaning: 'the customer billed' },
    ], [schemas[0]!], 'erp');
    assert.deepEqual(held.map((h) => `${h.holder.object}.${h.holder.field}>${h.target.object}`), ['orders.cust>customers']);
  });
});

describe('the fingerprint index: what it keeps and what it adds', () => {
  test('a fingerprint as the signed integer the index keeps', () => {
    assert.equal(fingerprintNumber('0000000000000001'), '1');
    assert.equal(fingerprintNumber('ffffffffffffffff'), '-1');
  });

  test('keys and the fields that may hold another\'s, never an identifier or a declared reference as a holder', () => {
    const o = { name: 'lines', label: undefined, identifier: ['line_id'], fields: [{ name: 'line_id', type: 'string' as const, nullable: false }, { name: 'order_no', type: 'string' as const, nullable: false }, { name: 'qty', type: 'number' as const, nullable: false }, { name: 'part', type: 'string' as const, nullable: false }],
      relationships: [{ field: 'order_no', targetObject: 'orders', targetField: 'order_no', kind: 'foreign_key' as const }] };
    assert.deepEqual(indexedFields(o, undefined), [{ field: 'line_id', isKey: true }, { field: 'part', isKey: false }]);
  });

  test('the index adds only pairs discovery did not reach, never removes one, and keeps a declared key over a field merely seen unique', () => {
    const d408 = [finding('lines.part', 'parts.part_no', 'identifier')];
    const indexed = [finding('lines.part', 'parts.part_no', 'identifier'), finding('lines.part', 'catalogue.code', 'distinct'), finding('jobs.part', 'parts.part_no', 'identifier')];
    const merged = mergeFindings(d408, indexed).map((f) => `${f.holder.object}.${f.holder.field}>${f.target.object}`);
    assert.deepEqual(merged, ['lines.part>parts', 'jobs.part>parts']);
  });
});
