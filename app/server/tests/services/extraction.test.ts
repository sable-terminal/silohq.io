// D381: values read from records' text by Silo's AI for a question (connect "how much have I spent at the Royal Mint"
// to Gmail's receipts): a plan's extracted values, read through the model gateway from the text the asker sees in full,
// used like properties, said with the answer, recorded as record_extraction, and never read where a super admin has
// switched it off for the system. The demo cell's suppliers stand in for emails: their email address is the text.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getConnection, setConnectionAiText } from '../../src/contracts/connect-registry/connection.contract.ts';
import { compilePlan } from '../../src/contracts/compile/compile.contract.ts';
import type { QueryResult } from '../../src/contracts/executor/result.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;

before(async () => {
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }]);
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

  test('filtered on what was read', async () => {
    readsFirstLetters();
    const result = await run({ p1: 'north', p2: 'c' }, plan([{ property: FIRST, op: 'eq', value: { param: 'p2' } }]));
    assert.deepEqual(result.page.objects.map((o) => o.values['email']), ['c@x.test']);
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
  });
});
