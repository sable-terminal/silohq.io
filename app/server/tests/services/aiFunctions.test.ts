// D390: AI functions (Foundry's AIP Logic functions backing a property): a function whose body is instructions, not CEL,
// reading one to five text properties of one type through the model gateway, and giving a typed value. A property
// computed by one is read like any other, for whatever asks: an answer, the object's own page. Read from the text the
// reader sees, never served from the cache, labelled as read by Silo's AI; an answer over more objects than the AI reads
// for one question reads the first ones and says the rest are unknown, never refused. The instructions say what to find,
// never a value; the output is one a value read from text can be.
// D391: evaluations of AI functions (Foundry's AIP Evals): cases from objects (their text as the person sees it, sealed,
// and the value it should give), run against main's version or a branch's, scored and kept; a case right before and
// wrong now with the same version is drift; never read where a super admin switched the system's AI reading off.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { compilePlan, draftPlanTable } from '../../src/contracts/compile/compile.contract.ts';
import { readObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import type { QueryResult } from '../../src/contracts/executor/result.contract.ts';
import { putFunction, putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { createPipeline, previewPipeline, type PipelineDocument } from '../../src/contracts/workspace/pipeline.contract.ts';
import { getConnection, setConnectionAiText } from '../../src/contracts/connect-registry/connection.contract.ts';
import {
  addFunctionEvalCase, createFunctionEval, getFunctionEval, getFunctionEvalRun, listFunctionEvals, runFunctionEval, startFunctionEvalRun } from '../../src/contracts/workspace/functionEval.contract.ts';
import { inTx } from '../db/harness.helper.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { EVENTS, EXTRA_ROWS, forgetAiReads, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let manifest: OntologyManifest;

/** More events than the AI reads for one answer (100). */
const MORE_EVENTS = Array.from({ length: 30 }, (_, i) => ({ id: `x${i + 1}`, kind: 'tock' }));

// D399: each test reads text afresh, with its own replies: none left from one before.
beforeEach(async () => {
  if (r === undefined) return;
  r.modelReplies.length = 0;
  await forgetAiReads(r.cell.org);
});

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

  test('read for an answer like any property, from the text the asker sees; said with the answer; a text read once not sent again while results are kept', async () => {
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
    // D399: the answer is worked out again (never served from the result cache), but each text was read: none is sent again.
    const again = await run(plan, { p1: 'north' });
    assert.equal(r.modelRequests.length, sent + 1, 'the same texts, with the same instructions and model, are not sent again');
    assert.deepEqual(again.extracted, result.extracted);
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
    readsFirstLetters('Kind', 'kind_initial', 25);
    const sent = r.modelRequests.length;
    const result = await run({ nodes: [{ objectTypeId: typeOf('event').id }], select: [{ node: 0, property: propOf('event', 'event_id') }, { node: 0, property: propOf('event', 'kind_initial') }], limit: 200 });
    assert.equal(result.population, EVENTS.length + MORE_EVENTS.length);
    assert.deepEqual(result.extracted, [{ apiName: 'kind_initial', displayName: 'Kind initial', read: 100, found: 100, unread: 10, reason: 'too_many' }]);
    // D399: batches of four, six at a time; a text already read (every event says tick or tock) is not sent again.
    const calls = r.modelRequests.length - sent;
    assert.ok(calls >= 1 && calls <= 25, String(calls));
    r.modelReplies.length = 0;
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
    // Eleven addresses, five a call (D399).
    readsFirstLetters('email', 'initial_read', 3);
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

describe('evaluations of AI functions (D391)', () => {
  let evalId: string;
  const ids: Record<string, string> = {};

  test('cases from objects: the text as the person sees it, sealed; a value of the function\'s type; one case a text', async () => {
    const made = await r.gateway.call(createFunctionEval, { body: { name: 'Initials', functionApiName: 'email_initial' } }, r.keyed(r.root));
    evalId = made.id;
    assert.deepEqual([made.functionApiName, made.cases, made.latest], ['email_initial', 0, null]);
    await assert.rejects(r.gateway.call(createFunctionEval, { body: { name: 'x', functionApiName: 'no_such' } }, r.keyed(r.root)), { code: 'workspace.eval_function_unknown' });
    const suppliers = await run({ nodes: [{ objectTypeId: typeOf('supplier').id }], select: [{ node: 0, property: propOf('supplier', 'email') }] });
    for (const o of suppliers.page.objects) ids[String(o.values['email'])] = o.id;
    const sent = r.modelRequests.length;
    const add = (email: string, expected: string | null) => r.gateway.call(addFunctionEvalCase, { params: { evalId }, body: { objectId: ids[email]!, expected } }, r.cell.as(r.root));
    await add('a@x.test', 'A');
    await add('c@x.test', 'c');
    await add('f@x.test', 'x');
    assert.equal(r.modelRequests.length, sent, 'adding a case reads the text, never has the AI read it');
    await assert.rejects(add('a@x.test', 'a'), { code: 'workspace.eval_case_exists' });
    await assert.rejects(add('null', 'k'), { code: 'workspace.eval_no_text' }, 'Kilo has no address');
    const { rows } = await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(
      `select encode(text, 'escape') as text, encode(expected, 'escape') as expected from workspace.function_eval_cases where eval_id = $1`, [evalId]));
    assert.equal(rows.length, 3);
    assert.ok(rows.every((x) => !String(x.text).includes('x.test') && !String(x.expected).includes('"c"')), 'sealed');
  });

  test('run against main\'s version: each case\'s text with the instructions, compared; scored and kept', async () => {
    readsFirstLetters('Email', 'email_initial');
    const sent = r.modelRequests.length;
    const ran = await r.gateway.call(runFunctionEval, { params: { evalId }, body: {} }, r.cell.as(r.root));
    assert.equal(r.modelRequests.length, sent + 1, 'the cases from one system in one call');
    const body = JSON.stringify(r.modelRequests.at(-1)!.body);
    assert.ok(body.includes('the first letter of the address') && body.includes('Email: c@x.test'), 'the instructions, and the text as the executor labels it');
    const fn = manifest.functions.find((f) => f.apiName === 'email_initial')!;
    assert.deepEqual([ran.status, ran.total, ran.passed, ran.functionVersionId, ran.functionVersion, ran.branchId, ran.drift], ['completed', 3, 2, fn.version.id, 1, null, false]);
    const byObject = Object.fromEntries(ran.cases.map((c) => [c.objectId, [c.outcome, c.expected, c.got]]));
    assert.deepEqual(byObject[ids['a@x.test']!], ['pass', 'A', 'a'], 'text regardless of case');
    assert.deepEqual(byObject[ids['f@x.test']!], ['fail', 'x', 'f']);
    const { rows } = await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(
      `select results::text as results from workspace.function_eval_runs where id = $1`, [ran.id]));
    assert.ok(!String(rows[0]!.results).includes('"f"'), 'outcomes kept by id, never a value');
  });

  test('the same version reading a case differently is drift; a branch\'s version is run before it is proposed', async () => {
    // The model now reads a's address wrong.
    r.modelReplies.push((request: unknown) => {
      const content = (request as { messages: { content: unknown }[] }).messages[1]!.content as { type: string; text: string }[];
      const text = content.map((c) => c.text).join('\n');
      return { records: [...text.matchAll(/Record ([0-9a-f-]{36})\nEmail: (\S+)/g)].map(([, ref, v]) => ({ ref, values: { email_initial: v!.startsWith('a') ? 'z' : v!.slice(0, 1) } })) };
    });
    const drifted = await r.gateway.call(runFunctionEval, { params: { evalId }, body: {} }, r.cell.as(r.root));
    assert.deepEqual([drifted.passed, drifted.drift], [1, true]);

    const branch = await r.gateway.call(openBranch, { body: { name: 'last letters' } }, r.keyed(r.root));
    await r.gateway.call(putFunction, { params: { branchId: branch.id, apiName: 'email_initial' }, body: {
      kind: 'ai', expression: 'the last letter of the address', inputs: { properties: [{ objectType: 'supplier', property: 'email' }] }, outputType: { dataType: 'string' },
    } as never }, r.keyed(r.root));
    readsFirstLetters('Email', 'email_initial');
    const onBranch = await r.gateway.call(runFunctionEval, { params: { evalId }, body: { branchId: branch.id } }, r.cell.as(r.root));
    assert.deepEqual([onBranch.functionVersion, onBranch.branchId, onBranch.drift], [2, branch.id, false], 'a version of its own, no drift');
    assert.ok(JSON.stringify(r.modelRequests.at(-1)!.body).includes('the last letter of the address'), 'the branch\'s instructions');

    const read = await r.gateway.call(getFunctionEval, { params: { evalId } }, r.cell.as(r.root));
    assert.deepEqual(read.caseList.map((c) => c.expected).sort(), ['A', 'c', 'x']);
    assert.ok(read.caseList.some((c) => typeof c.title === 'string' && c.title !== ''), 'each case with its object\'s title, as its adder saw it');
    assert.deepEqual(read.runs.map((x) => [x.functionVersion, x.passed, x.drift]), [[2, 2, false], [1, 1, true], [1, 2, false]]);
    const first = await r.gateway.call(getFunctionEvalRun, { params: { evalId, runId: read.runs[2]!.id } }, r.cell.as(r.root));
    assert.equal(first.cases.find((c) => c.objectId === ids['f@x.test'])?.got, 'f', 'what was read, kept sealed with the run');
    const listed = await r.gateway.call(listFunctionEvals, { query: { functionId: manifest.functions.find((f) => f.apiName === 'email_initial')!.id } }, r.cell.as(r.root));
    assert.deepEqual(listed.evals.map((e) => [e.id, e.cases, e.latest?.functionVersion]), [[evalId, 3, 2]]);
    await assert.rejects(r.gateway.call(getFunctionEval, { params: { evalId } }, r.cell.as(r.viewer)), { code: 'workspace.eval_not_found' }, 'the owner\'s alone');
  });

  test('background work (4 Dec 2026): asked for from a page, the run is a job of its asker, kept as any run is', async () => {
    readsFirstLetters('Email', 'email_initial');
    const { job } = await r.gateway.call(startFunctionEvalRun, { params: { evalId }, body: {} }, r.cell.as(r.root));
    assert.equal(job.kind, 'function_eval_run');
    let row: { status: string; result: Record<string, unknown> | null; requested_by: string } | undefined;
    for (let i = 0; i < 600; i++) {
      row = (await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query('select status, result, requested_by from platform.background_jobs where id = $1', [job.id]))).rows[0];
      if (row!.status === 'succeeded' || row!.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(row?.status, 'succeeded', JSON.stringify(row));
    assert.equal(row!.requested_by, r.root.membershipId);
    const ran = await r.gateway.call(getFunctionEvalRun, { params: { evalId, runId: String(row!.result!['runId']) } }, r.cell.as(r.root));
    assert.deepEqual([ran.status, ran.total, ran.passed], ['completed', 3, 2]);
  });

  test('a system whose super admin switched Silo\'s AI reading off: nothing sent, the run failed and saying why', async () => {
    const crm = await r.gateway.call(getConnection, { params: { connectionId: r.crm } }, r.cell.as(r.editor));
    await r.gateway.call(setConnectionAiText, { params: { connectionId: r.crm }, body: { aiReadsText: false, version: crm.version } }, r.cell.as(r.editor));
    const sent = r.modelRequests.length;
    const ran = await r.gateway.call(runFunctionEval, { params: { evalId }, body: {} }, r.cell.as(r.root));
    assert.equal(r.modelRequests.length, sent, 'nothing sent');
    assert.deepEqual([ran.status, ran.passed], ['failed', 0]);
    assert.match(ran.failure!, /super admin switched it off/);
  });
});
