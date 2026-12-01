// D390: AI functions (Foundry's AIP Logic functions backing a property): a function whose body is instructions, not CEL,
// reading one to five text properties of one type through the model gateway, and giving a typed value. A property
// computed by one is read like any other, for whatever asks: an answer, the object's own page. Read from the text the
// reader sees, never served from the cache, labelled as read by Silo's AI; an answer over more objects than the AI reads
// for one question reads the first ones and says the rest are unknown, never refused. The instructions say what to find,
// never a value; the output is one a value read from text can be.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { compilePlan, draftPlanTable } from '../../src/contracts/compile/compile.contract.ts';
import { readObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import type { QueryResult } from '../../src/contracts/executor/result.contract.ts';
import { putFunction, putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { createPipeline, previewPipeline, type PipelineDocument } from '../../src/contracts/workspace/pipeline.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { EVENTS, EXTRA_ROWS, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let manifest: OntologyManifest;

/** More events than the AI reads for one answer (100). */
const MORE_EVENTS = Array.from({ length: 30 }, (_, i) => ({ id: `x${i + 1}`, kind: 'tock' }));

before(async () => {
  EXTRA_ROWS['/v1/events'] = [...EVENTS, ...MORE_EVENTS];
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }, { definition: createWorkspaceService(), name: 'workspace' }],
    { bounds: { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: '500', EXECUTOR_MAX_RESULT_ROWS: '1000' } });
});

after(async () => {
  await r?.close();
});

/** The stand-in model, answering from the records it was sent: each record's labelled text, its first letter. */
function readsFirstLetters(label: string, as: string, times = 1): void {
  for (let i = 0; i < times; i++) {
    r.modelReplies.push((request: unknown) => {
      const content = (request as { messages: { content: unknown }[] }).messages[1]!.content as { type: string; text: string }[];
      const text = content.map((c) => c.text).join('\n');
      return { records: [...text.matchAll(new RegExp(`Record ([0-9a-f-]{36})\\n${label}: (\\S+)`, 'g'))].map(([, ref, value]) => ({ ref, values: { [as]: value!.slice(0, 1) } })) };
    });
  }
}

async function answer(plan: Omit<QueryPlanInput, 'schemaVersion' | 'ontologyVersionId'>, parameters: Record<string, string> = {}): Promise<{ planId: string; result: QueryResult }> {
  const out = await r.gateway.call(compilePlan, {
    body: { plan: { schemaVersion: '1', ontologyVersionId: manifest.version.id, ...plan } as QueryPlanInput, parameters },
  }, r.cell.as(r.root));
  assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
  return out as unknown as { planId: string; result: QueryResult };
}

const run = async (plan: Parameters<typeof answer>[0], parameters: Record<string, string> = {}) => (await answer(plan, parameters)).result;

const typeOf = (apiName: string) => manifest.objectTypes.find((t) => t.apiName === apiName)!;
const propOf = (type: string, apiName: string) => typeOf(type).properties.find((p) => p.apiName === apiName)!.identityId;

describe('AI functions (D390)', () => {
  test('made on a branch: instructions over one type\'s text, typed as a value read from text; never a value, never over links', async () => {
    const branch = await r.gateway.call(openBranch, { body: { name: 'initials' } }, r.keyed(r.editor));
    const fn = (apiName: string, body: object) => r.gateway.call(putFunction, { params: { branchId: branch.id, apiName }, body: body as never }, r.keyed(r.editor));
    const reads = (type: string, ...properties: string[]) => ({ properties: properties.map((property) => ({ objectType: type, property })) });
    await assert.rejects(fn('bad_type', { kind: 'ai', expression: 'the first letter of the address', inputs: reads('supplier', 'email'), outputType: { dataType: 'money' } }),
      { code: 'ontology.function_output_type' });
    await assert.rejects(fn('bad_value', { kind: 'ai', expression: 'whether the address is a@x.test', inputs: reads('supplier', 'email'), outputType: { dataType: 'boolean' } }),
      { code: 'ontology.value_in_definition' }, 'instructions say what to find, never a value');
    await assert.rejects(fn('bad_inputs', { kind: 'ai', expression: 'the first letter', inputs: { ...reads('supplier', 'email'), linkTypes: ['supplier_orders'] }, outputType: { dataType: 'string' } }),
      { code: 'ontology.function_invalid' });
    await assert.rejects(fn('no_text', { kind: 'ai', expression: 'the first letter', inputs: {}, outputType: { dataType: 'string' } }), { code: 'ontology.function_invalid' });
    const initial = await fn('email_initial', { kind: 'ai', expression: 'the first letter of the address', inputs: reads('supplier', 'email'), outputType: { dataType: 'string' } });
    const eventInitial = await fn('kind_initial', { kind: 'ai', expression: 'the first letter of the kind', inputs: reads('event', 'kind'), outputType: { dataType: 'string' } });
    assert.equal(initial.element.kind, 'ai');

    // Properties computed by them.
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
        { apiName: 'initial', displayName: 'Initial', dataType: 'string', computedFunctionVersionId: initial.element.version.id },
      ],
      title: 'name', matchKeys: [{ property: 'registration', normalisation: 'value.trim()' }],
    } as never }, r.keyed(r.editor));
    await r.gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'event' }, body: {
      displayName: 'Event', pluralName: 'Events', contributingObjects: [{ connectionId: r.crm, sourceObject: 'events', identifierFieldPath: 'id' }],
      properties: [{ apiName: 'event_id', displayName: 'Id', dataType: 'string', mappings: [m(r.crm, 'events', 'id')] },
        { apiName: 'kind', displayName: 'Kind', dataType: 'string', mappings: [m(r.crm, 'events', 'kind')] },
        { apiName: 'kind_initial', displayName: 'Kind initial', dataType: 'string', computedFunctionVersionId: eventInitial.element.version.id }],
      primaryKey: 'event_id', title: 'event_id',
    } as never }, r.keyed(r.editor));
    const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Initials' } }, r.keyed(r.editor));
    await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
    await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));
    manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    assert.equal(manifest.functions.find((f) => f.apiName === 'email_initial')?.kind, 'ai');
  });

  test('read for an answer like any property, from the text the asker sees; said with the answer; never served from the cache', async () => {
    const plan = {
      nodes: [{ objectTypeId: typeOf('supplier').id, filters: [{ property: propOf('supplier', 'region'), op: 'eq' as const, value: { param: 'p1' } }] }],
      select: [{ node: 0, property: propOf('supplier', 'email') }, { node: 0, property: propOf('supplier', 'initial') }],
    };
    readsFirstLetters('Email', 'initial');
    const sent = r.modelRequests.length;
    const result = await run(plan, { p1: 'north' });
    const byEmail = Object.fromEntries(result.page.objects.map((o) => [o.values['email'], o.values['initial']]));
    assert.deepEqual(byEmail, { 'a@x.test': 'a', 'c@x.test': 'c', 'f@x.test': 'f', null: null });
    assert.deepEqual(result.extracted, [{ apiName: 'initial', displayName: 'Initial', read: 3, found: 3, unread: 1, reason: null }]);
    assert.equal(r.modelRequests.length, sent + 1, 'one call for the batch');
    const text = JSON.stringify(r.modelRequests.at(-1)!.body);
    assert.ok(text.includes('the first letter of the address') && text.includes('Email: a@x.test'), 'the instructions, and the text labelled by its property');
    assert.ok(!text.includes('north'), 'only the properties it reads');
    readsFirstLetters('Email', 'initial');
    await run(plan, { p1: 'north' });
    assert.equal(r.modelRequests.length, sent + 2, 'read again: an answer reading text is never served from the cache');
  });

  test('the object\'s own page reads it for that object, labelled as read by Silo\'s AI', async () => {
    const list = await run({
      nodes: [{ objectTypeId: typeOf('supplier').id, filters: [{ property: propOf('supplier', 'email'), op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: propOf('supplier', 'email') }],
    }, { p1: 'c@x.test' });
    const id = list.page.objects[0]!.id;
    readsFirstLetters('Email', 'initial');
    const out = await r.gateway.call(readObjectView, { body: { objectTypeId: typeOf('supplier').id, object: { objectId: id } } }, r.cell.as(r.root));
    assert.equal(out.outcome, 'object', JSON.stringify(out).slice(0, 300));
    const initial = out.outcome === 'object' ? out.view.properties.find((p) => p.apiName === 'initial') : undefined;
    assert.deepEqual([initial?.value, initial?.computed, initial?.readByAi], ['c', true, true]);
  });

  test('more objects than the AI reads for one answer: the first ones read, the rest unknown and said so, never refused', async () => {
    readsFirstLetters('Kind', 'kind_initial', 10);
    const sent = r.modelRequests.length;
    const result = await run({ nodes: [{ objectTypeId: typeOf('event').id }], select: [{ node: 0, property: propOf('event', 'event_id') }, { node: 0, property: propOf('event', 'kind_initial') }], limit: 200 });
    assert.equal(result.population, EVENTS.length + MORE_EVENTS.length);
    assert.deepEqual(result.extracted, [{ apiName: 'kind_initial', displayName: 'Kind initial', read: 100, found: 100, unread: 10, reason: 'too_many' }]);
    assert.equal(r.modelRequests.length, sent + 10, 'ten batches of ten');
    assert.equal(result.page.objects.filter((o) => o.values['kind_initial'] !== null).length, 100);
  });

  test('a pipeline\'s AI step uses the function, every row read; an input naming the property is refused with the way to read it', async () => {
    const input = (propertyIds: string[]) => ({ id: 'suppliers', objectTypeId: typeOf('supplier').id, propertyIds, limit: 1000 });
    const document = (propertyIds: string[]): PipelineDocument => ({
      schemaVersion: '1', inputs: [input(propertyIds)],
      steps: [
        { op: 'extract', from: ['email'], fields: [{ as: 'initial_read', type: 'decimal', find: 'anything', function: { apiName: 'email_initial' } }] },
        { op: 'sort', by: [{ column: 'email', direction: 'asc' }] },
      ],
    });
    await assert.rejects(r.gateway.call(createPipeline, { body: { name: 'Initials refused', document: document([propOf('supplier', 'email'), propOf('supplier', 'initial')]) } }, r.keyed(r.root)),
      (e: { code?: string; message?: string }) => e.code === 'workspace.pipeline_ai_property' && /AI step using the function email_initial/.test(e.message ?? ''));
    const saved = await r.gateway.call(createPipeline, { body: { name: 'Initials', document: document([propOf('supplier', 'name'), propOf('supplier', 'email')]) } }, r.keyed(r.root));
    const field = (saved.document.steps[0] as Extract<PipelineDocument['steps'][number], { op: 'extract' }>).fields[0]!;
    const fn = manifest.functions.find((f) => f.apiName === 'email_initial')!;
    assert.deepEqual(field, { as: 'initial_read', type: 'string', find: 'the first letter of the address', function: { apiName: 'email_initial', versionId: fn.version.id } },
      'the function\'s instructions and type, and its version, whatever the step said');
    readsFirstLetters('email', 'initial_read');
    const out = await r.gateway.call(previewPipeline, { params: { pipelineId: saved.id }, body: {} }, r.cell.as(r.root));
    assert.equal(out.failedStep, null, JSON.stringify(out.failedStep));
    const at = out.columns.indexOf('initial_read');
    const byEmail = Object.fromEntries(out.rows.map((row) => [row[out.columns.indexOf('email')], row[at]]));
    assert.equal(byEmail['a@x.test'], 'a');
    await assert.rejects(r.gateway.call(createPipeline, { body: { name: 'Unknown', document: {
      ...document([propOf('supplier', 'email')]), steps: [{ op: 'extract', from: ['email'], fields: [{ as: 'x', type: 'string', find: 'x', function: { apiName: 'no_such' } }] }],
    } } }, r.keyed(r.root)), { code: 'workspace.pipeline_function_unknown' });
  });

  test('an answer that read it, kept as a table: its text read and an AI step using the function', async () => {
    readsFirstLetters('Email', 'initial');
    const { planId } = await answer({
      nodes: [{ objectTypeId: typeOf('supplier').id }],
      select: [{ node: 0, property: propOf('supplier', 'name') }, { node: 0, property: propOf('supplier', 'initial') }],
    });
    const draft = await r.cell.client('ask').call(draftPlanTable, { params: { planId }, body: {} }, r.cell.as(r.root));
    const fn = manifest.functions.find((f) => f.apiName === 'email_initial')!;
    assert.ok(draft.document.inputs[0]!.propertyIds.includes(propOf('supplier', 'email')), 'the text it reads');
    assert.ok(!draft.document.inputs[0]!.propertyIds.includes(propOf('supplier', 'initial')), 'never the property itself');
    assert.deepEqual(draft.document.steps, [{ op: 'extract', from: ['email'], fields: [
      { as: 'initial', type: 'string', find: 'the first letter of the address', function: { apiName: 'email_initial', versionId: fn.version.id } },
    ] }]);
  });
});
