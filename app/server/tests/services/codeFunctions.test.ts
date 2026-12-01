// D392: code functions (Foundry's TypeScript and Python functions on objects): a function of kind code, written in
// TypeScript or Python, run in the cell's sandbox over a batch of objects (main(items), each item { object, params },
// one value back for each). Checked to run before it is kept, with the sandbox's own words and line. A property
// computed by one is read as any computed property is: in answers (filtered on, after the objects are read), apps and
// the object's own page; an object missing an input is not given, and code that fails leaves its values unchecked.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { compilePlan } from '../../src/contracts/compile/compile.contract.ts';
import { readObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import type { QueryResult } from '../../src/contracts/executor/result.contract.ts';
import { putFunction, putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let manifest: OntologyManifest;

before(async () => {
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }]);
});

after(async () => {
  await r?.close();
});

async function run(plan: Omit<QueryPlanInput, 'schemaVersion' | 'ontologyVersionId'>, parameters: Record<string, unknown> = {}): Promise<QueryResult> {
  const out = await r.gateway.call(compilePlan, {
    body: { plan: { schemaVersion: '1', ontologyVersionId: manifest.version.id, ...plan } as QueryPlanInput, parameters: parameters as never },
  }, r.cell.as(r.root));
  assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
  return (out as unknown as { result: QueryResult }).result;
}

const typeOf = (apiName: string) => manifest.objectTypes.find((t) => t.apiName === apiName)!;
const propOf = (type: string, apiName: string) => typeOf(type).properties.find((p) => p.apiName === apiName)!.identityId;

const BAND = `
function main(items: { object: { rating: number } }[]): string[] {
  return items.map((i) => (i.object.rating >= 11 ? 'high' : 'low'));
}`;
const DOUBLED = `
def main(items):
    return [item["object"]["units"] * 2 for item in items]
`;

describe('code functions (D392)', () => {
  test('made on a branch, checked to run first: code that does not run is refused with the sandbox\'s words', async () => {
    const branch = await r.gateway.call(openBranch, { body: { name: 'code' } }, r.keyed(r.editor));
    const fn = (apiName: string, body: object) => r.gateway.call(putFunction, { params: { branchId: branch.id, apiName }, body: body as never }, r.keyed(r.editor));
    const reads = (type: string, ...properties: string[]) => ({ properties: properties.map((property) => ({ objectType: type, property })) });
    await assert.rejects(fn('broken', { kind: 'code', language: 'typescript', expression: 'function main(items) { return items.map(( }', inputs: reads('supplier', 'rating'), outputType: { dataType: 'string' } }),
      (e: { code?: string; message?: string }) => e.code === 'ontology.function_invalid' && /does not run/.test(e.message ?? ''));
    await assert.rejects(fn('no_main', { kind: 'code', language: 'python', expression: 'def other(items):\n    return []\n', inputs: reads('supplier', 'rating'), outputType: { dataType: 'string' } }),
      (e: { code?: string; message?: string }) => e.code === 'ontology.function_invalid' && /main/.test(e.message ?? ''));
    await assert.rejects(fn('not_a_list', { kind: 'code', language: 'typescript', expression: 'function main(items) { return 1 }', inputs: reads('supplier', 'rating'), outputType: { dataType: 'string' } }),
      { code: 'ontology.function_invalid' });
    await assert.rejects(fn('no_language', { kind: 'code', expression: BAND, inputs: reads('supplier', 'rating'), outputType: { dataType: 'string' } }), { code: 'ontology.function_invalid' });
    const band = await fn('rating_band', { kind: 'code', language: 'typescript', expression: BAND, inputs: reads('supplier', 'rating'), outputType: { dataType: 'string' } });
    const doubled = await fn('doubled_units', { kind: 'code', language: 'python', expression: DOUBLED, inputs: reads('order', 'units'), outputType: { dataType: 'integer' } });
    assert.deepEqual([band.element.kind, band.element.version.language, doubled.element.version.language], ['code', 'typescript', 'python']);

    const m = (connectionId: string, sourceObject: string, fieldPath: string) => ({ connectionId, sourceObject, fieldPath });
    await r.gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'supplier' }, body: {
      displayName: 'Supplier', pluralName: 'Suppliers',
      contributingObjects: [{ connectionId: r.crm, sourceObject: 'suppliers', identifierFieldPath: 'id' }, { connectionId: r.erp, sourceObject: 'vendors', identifierFieldPath: 'code' }],
      properties: [
        { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m(r.crm, 'suppliers', 'name'), m(r.erp, 'vendors', 'vendor_name')] },
        { apiName: 'registration', displayName: 'Registration', dataType: 'string', mappings: [m(r.crm, 'suppliers', 'reg_no'), m(r.erp, 'vendors', 'registration')] },
        { apiName: 'rating', displayName: 'Rating', dataType: 'integer', mappings: [m(r.crm, 'suppliers', 'rating')] },
        { apiName: 'email', displayName: 'Email', dataType: 'string', mappings: [m(r.crm, 'suppliers', 'email')] },
        { apiName: 'region', displayName: 'Region', dataType: 'string', mappings: [m(r.crm, 'suppliers', 'region')] },
        { apiName: 'band', displayName: 'Band', dataType: 'string', computedFunctionVersionId: band.element.version.id },
      ],
      title: 'name', matchKeys: [{ property: 'registration', normalisation: 'value.trim()' }],
    } as never }, r.keyed(r.editor));
    await r.gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'order' }, body: {
      displayName: 'Order', pluralName: 'Orders', contributingObjects: [{ connectionId: r.crm, sourceObject: 'orders', identifierFieldPath: 'id' }],
      properties: [
        { apiName: 'order_id', displayName: 'Reference', dataType: 'string', mappings: [m(r.crm, 'orders', 'id')] },
        { apiName: 'supplier_id', displayName: 'Supplier', dataType: 'string', mappings: [m(r.crm, 'orders', 'supplier_id')] },
        { apiName: 'units', displayName: 'Units', dataType: 'integer', mappings: [m(r.crm, 'orders', 'units')] },
        { apiName: 'doubled', displayName: 'Doubled', dataType: 'integer', computedFunctionVersionId: doubled.element.version.id },
      ],
      primaryKey: 'order_id', title: 'order_id',
    } as never }, r.keyed(r.editor));
    const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Code' } }, r.keyed(r.editor));
    await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
    await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));
    manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
  });

  test('read in an answer: every object at once, in TypeScript and Python; filtered on after the objects are read', async () => {
    const suppliers = await run({ nodes: [{ objectTypeId: typeOf('supplier').id }], select: [{ node: 0, property: propOf('supplier', 'rating') }, { node: 0, property: propOf('supplier', 'band') }] });
    assert.ok(suppliers.page.objects.length > 2);
    for (const o of suppliers.page.objects) {
      const rating = o.values['rating'];
      assert.equal(o.values['band'], typeof rating === 'number' ? (rating >= 11 ? 'high' : 'low') : null, JSON.stringify(o.values));
    }
    const orders = await run({ nodes: [{ objectTypeId: typeOf('order').id }], select: [{ node: 0, property: propOf('order', 'units') }, { node: 0, property: propOf('order', 'doubled') }] });
    for (const o of orders.page.objects) assert.equal(o.values['doubled'], typeof o.values['units'] === 'number' ? o.values['units'] * 2 : null);
    const high = await run({
      nodes: [{ objectTypeId: typeOf('supplier').id, filters: [{ property: propOf('supplier', 'band'), op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: propOf('supplier', 'rating') }],
    }, { p1: 'high' });
    assert.ok(high.page.objects.length > 0 && high.page.objects.every((o) => (o.values['rating'] as number) >= 11));
  });

  test('on the object\'s own page, computed for that object', async () => {
    const list = await run({ nodes: [{ objectTypeId: typeOf('order').id }], select: [{ node: 0, property: propOf('order', 'units') }] });
    const order = list.page.objects.find((o) => typeof o.values['units'] === 'number')!;
    const out = await r.gateway.call(readObjectView, { body: { objectTypeId: typeOf('order').id, object: { objectId: order.id } } }, r.cell.as(r.root));
    assert.equal(out.outcome, 'object');
    const doubled = out.outcome === 'object' ? out.view.properties.find((p) => p.apiName === 'doubled') : undefined;
    assert.deepEqual([doubled?.value, doubled?.computed], [(order.values['units'] as number) * 2, true]);
  });
});
