// D381: values read from records' text by Silo's AI for a question (connect "how much have I spent at the Royal Mint"
// to Gmail's receipts): a plan's extracted values, read through the model gateway from the text the asker sees in full,
// used like properties, said with the answer, recorded as record_extraction, and never read where a super admin has
// switched it off for the system. The demo cell's suppliers stand in for emails: their email address is the text.
// D383: the same reading as a pipeline's AI step (Foundry's "Use LLM"): each row's text, by column, through the gateway as
// the workspace; a preview reads the first rows and says so; a system switched off fails the step whole.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { getConnection, setConnectionAiText } from '../../src/contracts/connect-registry/connection.contract.ts';
import { compilePlan } from '../../src/contracts/compile/compile.contract.ts';
import { createPipeline, previewPipeline, type PipelineDocument } from '../../src/contracts/workspace/pipeline.contract.ts';
import type { QueryResult } from '../../src/contracts/executor/result.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { forgetAiReads, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;

// D399: each test reads text afresh, with its own replies: none left from one before.
beforeEach(async () => {
  if (r === undefined) return;
  r.modelReplies.length = 0;
  await forgetAiReads(r.cell.org);
});

before(async () => {
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }, { definition: createWorkspaceService(), name: 'workspace' }]);
});

after(async () => {
  await r?.close();
});

const FIRST = uuidv7();
/** The north suppliers' email addresses, each first letter read as a value (none for Kilo, which has no address). */
function plan(filters: QueryPlanInput['nodes'][number]['filters'] = []): QueryPlanInput {
  return {
    schemaVersion: '1', ontologyVersionId: r.manifest.version.id,
    nodes: [{ objectTypeId: r.type('supplier').id, filters: [{ property: r.prop('supplier', 'region'), op: 'eq', value: { param: 'p1' } }, ...filters] }],
    select: [{ node: 0, property: r.prop('supplier', 'email') }, { node: 0, property: FIRST }],
    extract: [{ id: FIRST, apiName: 'first_letter', displayName: 'First letter', dataType: 'string', from: [r.prop('supplier', 'email')], find: 'the first letter of the address' }],
  } as QueryPlanInput;
}

/** The stand-in model, answering from the records it was sent: each record's first letter of its email. */
function readsFirstLetters(): void {
  r.modelReplies.push((request: unknown) => {
    const content = (request as { messages: { content: unknown }[] }).messages[1]!.content as { type: string; text: string }[];
    const text = content.map((c) => c.text).join('\n');
    const records = [...text.matchAll(/Record ([0-9a-f-]{36})\nEmail: (\S+)/g)].map(([, ref, email]) => ({ ref, values: { first_letter: email!.slice(0, 1) } }));
    return { records };
  });
}

/** The stand-in model for a pipeline's rows: each row's text is its columns by name. */
function readsColumns(): void {
  r.modelReplies.push((request: unknown) => {
    const content = (request as { messages: { content: unknown }[] }).messages[1]!.content as { type: string; text: string }[];
    const text = content.map((c) => c.text).join('\n');
    return { records: [...text.matchAll(/Record ([0-9a-f-]{36})\nemail: (\S+)/g)].map(([, ref, email]) => ({ ref, values: { first_letter: email!.slice(0, 1) } })) };
  });
}

/** Suppliers (and, given, the same suppliers again: more rows than a preview reads), each email's first letter read. */
function pipeline(again: boolean, steps: PipelineDocument['steps'] = []): PipelineDocument {
  const input = (id: string) => ({ id, objectTypeId: r.type('supplier').id, propertyIds: [r.prop('supplier', 'name'), r.prop('supplier', 'email'), r.prop('supplier', 'region')], limit: 1000 });
  return {
    schemaVersion: '1', inputs: again ? [input('suppliers'), input('again')] : [input('suppliers')],
    steps: [
      ...steps, ...(again ? [{ op: 'union' as const, input: 'again' }] : []),
      { op: 'extract', from: ['email'], fields: [{ as: 'first_letter', type: 'string', find: 'the first letter of the address' }] },
      { op: 'sort', by: [{ column: 'email', direction: 'asc' }] },
    ],
  };
}

async function preview(document: PipelineDocument) {
  const p = await r.gateway.call(createPipeline, { body: { name: `Letters ${Math.random()}`, document } }, r.keyed(r.root));
  return r.gateway.call(previewPipeline, { params: { pipelineId: p.id }, body: {} }, r.cell.as(r.root));
}

async function run(parameters: Record<string, unknown>, p = plan()): Promise<QueryResult> {
  const out = await r.gateway.call(compilePlan, { body: { plan: p, parameters: parameters as never } }, r.cell.as(r.root));
  assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
  return (out as unknown as { result: QueryResult }).result;
}

describe('values read from text (D381)', () => {
  test('read from the text the asker sees, used like a property, said with the answer and recorded', async () => {
    readsFirstLetters();
    const sent = r.modelRequests.length;
    const result = await run({ p1: 'north' });
    const byEmail = Object.fromEntries(result.page.objects.map((o) => [o.values['email'], o.values['first_letter']]));
    assert.deepEqual(byEmail, { 'a@x.test': 'a', 'c@x.test': 'c', 'f@x.test': 'f', null: null });
    assert.deepEqual(result.extracted, [{ apiName: 'first_letter', displayName: 'First letter', read: 3, found: 3, unread: 1, reason: null }],
      'three read, one had no text to read');
    assert.equal(r.modelRequests.length, sent + 1, 'one call for the batch');
    const text = JSON.stringify(r.modelRequests.at(-1)!.body);
    assert.ok(text.includes('Email: a@x.test'), 'the text, labelled by its property');
    assert.ok(!text.includes('north'), 'only the properties it reads');
    const { rows } = await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(
      `select caller_service, request_type from platform.model_calls where organisation_id = $1 and request_type = 'record_extraction'`, [r.cell.org]));
    assert.deepEqual(rows.at(-1), { caller_service: 'executor', request_type: 'record_extraction' });
    const lineage = result.lineage.find((l) => l.propertyApiName === 'first_letter');
    assert.ok(lineage?.sources.some((s) => s.fieldPath === 'email'), 'where it came from: the text it was read from');
  });

  test('filtered on what was read; a text read for the last answer is not sent again (D399)', async () => {
    readsFirstLetters();
    await run({ p1: 'north' });
    const sent = r.modelRequests.length;
    const result = await run({ p1: 'north', p2: 'c' }, plan([{ property: FIRST, op: 'eq', value: { param: 'p2' } }]));
    assert.deepEqual(result.page.objects.map((o) => o.values['email']), ['c@x.test']);
    assert.equal(r.modelRequests.length, sent, 'the same texts, instructions and model: read already');
  });

  test('a pipeline\'s AI step (D383): each row\'s text read into a typed column, as the workspace, recorded', async () => {
    readsColumns();
    const sent = r.modelRequests.length;
    const out = await preview(pipeline(false, [{ op: 'filter', cel: 'region == "north"' }]));
    assert.equal(out.failedStep, null, JSON.stringify(out.failedStep));
    assert.deepEqual(out.columns, ['name', 'email', 'region', 'first_letter']);
    assert.deepEqual(out.rows.map((row) => [row[1], row[3]]), [[null, null], ['a@x.test', 'a'], ['c@x.test', 'c'], ['f@x.test', 'f']], 'Kilo has no text to read');
    assert.deepEqual(out.sampled, [], 'every row read');
    assert.equal(r.modelRequests.length, sent + 1, 'one call for the three rows with text');
    const body = JSON.stringify(r.modelRequests.at(-1)!.body);
    assert.ok(body.includes('email: a@x.test') && !body.includes('north'), 'only the columns it reads, by name');
    const { rows } = await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(
      `select caller_service from platform.model_calls where organisation_id = $1 and request_type = 'record_extraction' order by occurred_at desc limit 1`, [r.cell.org]));
    assert.deepEqual(rows[0], { caller_service: 'workspace' });
  });

  test('a preview reads the first rows\' text only, and says so; the same text in two rows is read once', async () => {
    for (let i = 0; i < 6; i++) readsColumns();
    const sent = r.modelRequests.length;
    // Every supplier twice: the same text twice is read once (ten texts; five a call, D399).
    const twice = await preview(pipeline(true));
    assert.deepEqual([twice.total, twice.sampled], [24, []]);
    assert.equal(r.modelRequests.length, sent + 2);
    // Each row numbered into its text: twenty-four texts, twenty read.
    const numbered = pipeline(true);
    numbered.steps.splice(1, 0, { op: 'window', partition: [], order: [{ column: 'email', direction: 'asc' }], functions: [{ as: 'n', fn: 'row_number' }] });
    numbered.steps[2] = { op: 'extract', from: ['email', 'n'], fields: [{ as: 'first_letter', type: 'string', find: 'the first letter of the address' }] };
    const out = await preview(numbered);
    assert.equal(out.failedStep, null, JSON.stringify(out.failedStep));
    assert.deepEqual(out.sampled, [{ step: 3, read: 20, of: 24 }]);
    assert.equal(r.modelRequests.length, sent + 6, 'four calls of five');
    const letters = out.rows.filter((row) => row[out.columns.indexOf('first_letter')] !== null).length;
    assert.ok(letters >= 18 && letters <= 20, `${letters}: at most the twenty read, less any without an address`);
  });

  test('a system whose super admin switched it off is never read: the values are unknown, and the answer says why', async () => {
    const crm = await r.gateway.call(getConnection, { params: { connectionId: r.crm } }, r.cell.as(r.editor));
    await r.gateway.call(setConnectionAiText, { params: { connectionId: r.crm }, body: { aiReadsText: false, version: crm.version } }, r.cell.as(r.editor));
    const sent = r.modelRequests.length;
    const result = await run({ p1: 'north' });
    assert.equal(r.modelRequests.length, sent, 'nothing sent');
    assert.ok(result.page.objects.every((o) => o.values['first_letter'] === null));
    assert.equal(result.extracted![0]!.reason, 'ai_text_off');
    const { rows } = await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'connection_ai_text_changed'`, [r.cell.org]));
    assert.deepEqual(rows.at(-1)!.detail, { from: 'ai_reads_text', to: 'never' });
    // D383: a pipeline reading it fails its AI step whole, nothing sent.
    const out = await preview(pipeline(false));
    assert.equal(r.modelRequests.length, sent, 'nothing sent');
    assert.equal(out.failedStep?.step, 1);
    assert.match(out.failedStep!.message, /super admin switched it off/);
  });
});
