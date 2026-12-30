// What an answer's values point at, by name (D388): a property holding another object's key (an order's supplier) carries
// the titles of the objects it points at, read as the asker, so the answer says "Acme Ltd", never "s01". Found by the key
// property where one holds it, else by the records' identifiers; where the systems disagree on a title, both are said.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { compilePlan, getVocabulary } from '../../src/contracts/compile/compile.contract.ts';
import { readObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import { runObjectSet, type QueryResult } from '../../src/contracts/executor/result.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { tellApart } from '../../src/services/executor/references.service.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;

before(async () => {
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }]);
});

after(async () => {
  await r?.close();
});

async function run(plan: Omit<QueryPlanInput, 'schemaVersion' | 'ontologyVersionId'>): Promise<QueryResult> {
  const out = await r.gateway.call(compilePlan, {
    body: { plan: { schemaVersion: '1', ontologyVersionId: r.manifest.version.id, ...plan } as QueryPlanInput, parameters: {} },
  }, r.cell.as(r.root));
  assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 500));
  return (out as unknown as { result: QueryResult }).result;
}

describe('answers name what they point at (D388)', () => {
  test('orders counted by supplier: each supplier by its name, both where the systems disagree; the identifiers stay the keys', async () => {
    const result = await run({
      nodes: [{ objectTypeId: r.type('order').id }],
      aggregate: { groupBy: [{ node: 0, property: r.prop('order', 'supplier_id') }], measures: [{ fn: 'count', node: 0, as: 'orders' }] },
    });
    const column = result.columns.find((c) => c.apiName === 'supplier_id')!;
    assert.equal(column.references?.objectTypeId, r.type('supplier').id);
    assert.deepEqual(column.references?.titles, { s01: 'Acme Ltd / Acme Ltd (erp)', s02: 'Brill plc / Brill plc (erp)', s03: 'Cobalt / Cobalt (erp)' });
    assert.deepEqual(result.page.groups.map((g) => g.key['supplier_id']).sort(), ['s01', 's02', 's03'], 'the values stay the identifiers');
  });

  test('a list of orders: its supplier column named; a column pointing nowhere is left as it is', async () => {
    const result = await run({
      nodes: [{ objectTypeId: r.type('order').id }],
      select: [{ node: 0, property: r.prop('order', 'order_id') }, { node: 0, property: r.prop('order', 'supplier_id') }],
    });
    assert.equal(result.columns.find((c) => c.apiName === 'supplier_id')?.references?.titles['s01'], 'Acme Ltd / Acme Ltd (erp)');
    assert.equal(result.columns.find((c) => c.apiName === 'order_id')?.references, undefined);
  });

  test('an order\'s own page: its supplier by name, opening the supplier; the answer\'s named values open theirs too', async () => {
    const list = await run({
      nodes: [{ objectTypeId: r.type('order').id }],
      select: [{ node: 0, property: r.prop('order', 'order_id') }, { node: 0, property: r.prop('order', 'supplier_id') }],
    });
    const named = list.columns.find((c) => c.apiName === 'supplier_id')!.references!;
    const order = list.page.objects.find((o) => o.values['supplier_id'] === 's01')!;
    const out = await r.gateway.call(readObjectView, { body: { objectTypeId: r.type('order').id, object: { objectId: order.id } } }, r.cell.as(r.root));
    assert.equal(out.outcome, 'object', JSON.stringify(out).slice(0, 300));
    const supplier = out.outcome === 'object' ? out.view.properties.find((p) => p.apiName === 'supplier_id') : undefined;
    assert.deepEqual(supplier?.reference, { objectTypeId: r.type('supplier').id, objectId: named.objects!['s01'], title: 'Acme Ltd / Acme Ltd (erp)' });
  });

  test('a table\'s linked columns (ENG-567): each order\'s supplier\'s region, read through its supplier column as the asker', async () => {
    const out = await r.gateway.call(runObjectSet, {
      body: {
        definition: { kind: 'filter', base: { objectTypeId: r.type('order').id }, predicate: { cel: 'true', properties: [] } },
        select: [r.prop('order', 'supplier_id')], through: [{ via: r.prop('order', 'supplier_id'), property: r.prop('supplier', 'region') }],
        trigger: 'app_widget', useCache: true,
      },
    }, r.cell.as(r.root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 400));
    const result = (out as unknown as { result: QueryResult }).result;
    const column = result.columns.find((c) => c.apiName === 'supplier_id')!;
    const region = column.linked?.find((l) => l.property === r.prop('supplier', 'region'));
    assert.ok(region !== undefined, JSON.stringify(column).slice(0, 400));
    assert.equal(region.values['s01'], 'north');
    assert.equal(region.values['s02'], 'south');
    // Asked for without the linked column, the same set is not answered from the cache with it, nor the other way round.
    const plain = await r.gateway.call(runObjectSet, {
      body: { definition: { kind: 'filter', base: { objectTypeId: r.type('order').id }, predicate: { cel: 'true', properties: [] } }, select: [r.prop('order', 'supplier_id')], trigger: 'app_widget', useCache: true },
    }, r.cell.as(r.root));
    const plainColumn = (plain as unknown as { result: QueryResult }).result.columns.find((c) => c.apiName === 'supplier_id')!;
    assert.equal(plainColumn.linked, undefined);
  });

  test('the vocabulary says which properties name another type\'s records (ENG-567)', async () => {
    const v = await r.gateway.call(getVocabulary, { query: {} }, r.cell.as(r.root));
    const order = v.objectTypes.find((t) => t.id === r.type('order').id)!;
    assert.equal(order.properties.find((p) => p.identityId === r.prop('order', 'supplier_id'))?.pointsAt, r.type('supplier').id);
    assert.equal(order.properties.find((p) => p.apiName === 'id')?.pointsAt, undefined, 'its own key names itself, not another');
  });
});

describe('titles told apart where they repeat (ENG-816)', () => {
  test('three presses each called "press 1" are named with the key each is pointed at by; one object under two keys keeps its title', () => {
    const named = tellApart(
      { 'AST-1': 'press 1', 'AST-2': 'press 1', 'AST-3': 'press 2', 'AST-4': 'press 1', 'erp-9': 'Acme Ltd', 'crm-9': 'Acme Ltd' },
      { 'AST-1': 'a', 'AST-2': 'b', 'AST-3': 'c', 'AST-4': 'd', 'erp-9': 'x', 'crm-9': 'x' },
    );
    assert.deepEqual(named, {
      'AST-1': 'press 1 (AST-1)', 'AST-2': 'press 1 (AST-2)', 'AST-3': 'press 2', 'AST-4': 'press 1 (AST-4)', 'erp-9': 'Acme Ltd', 'crm-9': 'Acme Ltd',
    });
  });
});
