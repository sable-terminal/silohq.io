// A pipeline's AI step kept current (D384): what Silo's AI read for a saved pipeline is kept with it, sealed, by the step
// and a hash of the text (never the text), so a later preview or run sends only text it has not read; the same text in
// two rows is read once; a run reads at most so many new texts and says to run it again for the rest; a completed run
// keeps only what its rows still need, and archiving the pipeline lets it all go. The demo cell's suppliers stand in for
// emails, their address the text; the full Import Silo stack takes the runs' output.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createImportSilo, createSource } from '../../src/contracts/siloes/import.contract.ts';
import { setSiloesEnabled } from '../../src/contracts/siloes/siloes.contract.ts';
import {
  archivePipeline, createPipeline, getPipeline, getPipelineRun, makePipelineTable, previewPipeline, runPipeline, savePipeline, type PipelineDocument,
} from '../../src/contracts/workspace/pipeline.contract.ts';
import { importTableOf } from '../../src/contracts/import-loader/load.contract.ts';
import { listFiles } from '../../src/contracts/siloes/import.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { declineTextFinding, findTextTables, listTextFindings, startKeepTextFinding, startTextFindings } from '../../src/contracts/workspace/textFinding.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { inTx } from '../db/harness.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { forgetAiReads, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { freePort } from './writeback.helper.ts';

let r: RecognitionCell;
let bq: ReturnType<typeof createFakeBigQuery>;
let gateway: RecognitionCell['gateway'];
let siloId: string;
let sourceId: string;
const store = createMemoryStore();
const sql = (text: string, values: unknown[] = []) => inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(text, values));

// D399: each test reads text afresh, with its own replies: none left from one before.
beforeEach(async () => {
  if (r === undefined) return;
  r.modelReplies.length = 0;
  await forgetAiReads(r.cell.org);
});

before(async () => {
  bq = createFakeBigQuery();
  r = await startRecognitionCell([], { siloStore: createSiloStore(bq, 'silo-test-proj') });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
    SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_TEXT_SECONDS: '1',
    SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
    OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await r.cell.start(approvalsService, 'approvals', 'test_app');
  await r.cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  const filesPort = await freePort();
  await r.cell.start(createSiloesCaptureService({ store }), 'siloes-capture', 'test_app', { ...env, SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` });
  const big = { HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024) };
  await r.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', { ...env, ...big });
  await r.cell.start(createFilesService({ store, mediaSyncs: false }), 'files', 'test_app', { ...env, ...big, HTTP_PORT: String(filesPort) });
  // After the Siloes, so it can write into one; four new texts a run.
  await r.cell.start(createWorkspaceService({ sweep: false, extractRowsPerRun: 4 }), 'workspace', 'test_app');
  // A client made now knows the services just started.
  gateway = r.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, r.cell.as(r.root));
  await sql('update iam.organisations set storage_enabled = true where id = $1', [r.cell.org]);
  siloId = (await gateway.call(createImportSilo, { body: { name: 'Derived', purpose: 'Pipeline outputs', retentionDays: 365 } }, r.keyed(r.root))).id;
  sourceId = (await gateway.call(createSource, { params: { siloId }, body: { kind: 'upload' } }, r.cell.as(r.root))).id;
});

after(async () => {
  await r?.close();
});

/** The stand-in model: each email's first letter, for every record it is sent; it counts what it was sent. */
let textsSent = 0;
function readsLetters(calls: number): void {
  for (let i = 0; i < calls; i++) {
    r.modelReplies.push((request: unknown) => {
      const content = (request as { messages: { content: unknown }[] }).messages[1]!.content as { type: string; text: string }[];
      const text = content.map((c) => c.text).join('\n');
      const records = [...text.matchAll(/Record ([0-9a-f-]{36})\nemail: (\S+)/g)].map(([, ref, email]) => ({ ref, values: { letter: email!.slice(0, 1) } }));
      textsSent += records.length;
      return { records };
    });
  }
}

const doc = (region?: string): PipelineDocument => ({
  schemaVersion: '1',
  inputs: [{ id: 'suppliers', objectTypeId: r.type('supplier').id, propertyIds: [r.prop('supplier', 'email'), r.prop('supplier', 'region')], limit: 1000 }],
  steps: [
    ...(region === undefined ? [] : [{ op: 'filter' as const, cel: `region == "${region}"` }]),
    { op: 'extract', from: ['email'], fields: [{ as: 'letter', type: 'string', find: 'the first letter of the address' }] },
    { op: 'sort', by: [{ column: 'email', direction: 'asc' }] },
  ],
  output: { siloId, sourceId, filename: 'letters.csv' },
});

async function ran(pipelineId: string) {
  const started = await gateway.call(runPipeline, { params: { pipelineId } }, r.keyed(r.root));
  let run = started;
  for (let i = 0; i < 200 && run.status === 'running'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    run = await gateway.call(getPipelineRun, { params: { runId: started.id } }, r.cell.as(r.root));
  }
  return run;
}

const kept = async (pipelineId: string) => (await sql('select text_hash, "values", model from workspace.pipeline_text_reads where pipeline_id = $1', [pipelineId])).rows;

describe('a pipeline\'s input searched (D385)', () => {
  test('an input of a type reads only the objects its search finds; a saved set has its own definition', async () => {
    const document = doc();
    document.inputs[0] = { ...document.inputs[0]!, search: { propertyId: r.prop('supplier', 'email'), words: 'shared' } };
    document.steps = [];
    const p = (await gateway.call(createPipeline, { body: { name: 'Searched', document } }, r.keyed(r.root))).id;
    const out = await gateway.call(previewPipeline, { params: { pipelineId: p }, body: {} }, r.cell.as(r.root));
    assert.equal(out.inputs[0]!.refused, null);
    assert.deepEqual(out.rows.map((row) => row[0]), ['shared@x.test', 'shared@x.test'], 'India and Juliet only');
    await assert.rejects(gateway.call(createPipeline, {
      body: { name: 'Bad', document: { ...document, inputs: [{ ...document.inputs[0]!, objectTypeId: undefined, objectSetId: r.type('supplier').id }] } },
    }, r.keyed(r.root)), /does not match its contract/, 'a search is of every object of a type');
  });
});

describe('a pipeline\'s AI step kept current (D384)', () => {
  let id: string;

  test('a preview keeps what it read: previewed again, nothing is sent', async () => {
    id = (await gateway.call(createPipeline, { body: { name: 'Letters', document: doc('north') } }, r.keyed(r.root))).id;
    readsLetters(1);
    textsSent = 0;
    const first = await gateway.call(previewPipeline, { params: { pipelineId: id }, body: {} }, r.cell.as(r.root));
    assert.equal(first.failedStep, null, JSON.stringify(first.failedStep));
    assert.deepEqual(first.rows.map((row) => row[2]), [null, 'a', 'c', 'f']);
    assert.equal(textsSent, 3);
    const sent = r.modelRequests.length;
    const again = await gateway.call(previewPipeline, { params: { pipelineId: id }, body: {} }, r.cell.as(r.root));
    assert.deepEqual(again.rows, first.rows, 'the same values');
    assert.equal(r.modelRequests.length, sent, 'nothing sent');
    // Kept sealed, by hashes: never the text, never a value in the clear.
    const rows = await kept(id);
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.match(row.text_hash, /^[0-9a-f]{64}$/);
      assert.ok(!(row.values as Buffer).toString('latin1').includes('"letter"'), 'sealed');
      assert.equal(row.model.length > 0, true);
    }
  });

  test('a run reads at most so many new texts: it keeps them and says to run it again; the next reads the rest, and the one after sends nothing', async () => {
    const p = (await gateway.call(createPipeline, { body: { name: 'All letters', document: doc() } }, r.keyed(r.root))).id;
    readsLetters(3);
    textsSent = 0;
    // Eleven addresses, two the same: ten texts; four a run.
    const first = await ran(p);
    assert.equal(first.status, 'failed');
    assert.match(first.failure!, /^step 1: Silo's AI read 4 of the 10 texts it had not read before, the most it reads in one run\. It keeps what it read: run it again/);
    assert.equal(textsSent, 4);
    assert.equal((await kept(p)).length, 4);
    readsLetters(3);
    const second = await ran(p);
    assert.equal(second.status, 'failed');
    assert.match(second.failure!, /read 4 of the 6 texts/);
    readsLetters(1);
    const third = await ran(p);
    assert.equal(third.status, 'completed', third.failure ?? '');
    assert.equal(third.rows, 12);
    assert.equal(textsSent, 10, 'each text read once, the shared address once for its two rows');
    const sent = r.modelRequests.length;
    const fourth = await ran(p);
    assert.equal(fourth.status, 'completed');
    assert.equal(r.modelRequests.length, sent, 'nothing sent');
  });

  test('a completed run keeps only what its rows still need; a changed step reads again; archived, it all goes', async () => {
    readsLetters(1);
    const run = await ran(id);
    assert.equal(run.status, 'completed', run.failure ?? '');
    assert.equal((await kept(id)).length, 3);
    // Fewer rows: what they no longer need goes.
    const current = (await gateway.call(savePipeline, { params: { pipelineId: id }, body: { document: doc('west'), lockVersion: 1 } }, r.keyed(r.root)));
    readsLetters(1);
    textsSent = 0;
    assert.equal((await ran(id)).status, 'completed');
    assert.equal(textsSent, 2, 'Golf and Hotel, new to this pipeline');
    assert.equal((await kept(id)).length, 2);
    // What it reads changed: read again.
    const changed = doc('west');
    changed.steps[1] = { op: 'extract', from: ['email'], fields: [{ as: 'letter', type: 'string', find: 'the first letter, in capitals' }] };
    await gateway.call(savePipeline, { params: { pipelineId: id }, body: { document: changed, lockVersion: current.lockVersion } }, r.keyed(r.root));
    readsLetters(1);
    textsSent = 0;
    assert.equal((await ran(id)).status, 'completed');
    assert.equal(textsSent, 2);
    assert.equal((await kept(id)).length, 2, 'the earlier step\'s reads let go');
    await gateway.call(archivePipeline, { params: { pipelineId: id } }, r.keyed(r.root));
    assert.equal((await kept(id)).length, 0);
  });
});

describe('a table kept by Silo (D385)', () => {
  test('made from a pipeline\'s steps: its own Silo keeping only the newest run, typed columns, an object type applied; run now, then each day', async () => {
    readsLetters(2);
    const document = doc();
    delete document.output;
    document.steps = [
      { op: 'filter', cel: 'region == "north"' },
      { op: 'dedupe', by: ['email'] },
      { op: 'extract', from: ['email'], fields: [{ as: 'letter', type: 'string', find: 'the first letter of the address' }] },
    ];
    const pipelineId = (await gateway.call(createPipeline, { body: { name: 'North letters', document } }, r.keyed(r.root))).id;
    const made = await gateway.call(makePipelineTable, { params: { pipelineId }, body: { name: 'Letters', identifier: 'email' } }, r.keyed(r.root));
    assert.equal(made.pipeline.id, pipelineId);
    assert.deepEqual(made.pipeline.document.output, { siloId: made.siloId, sourceId: made.sourceId, filename: 'Letters.csv' });
    assert.deepEqual(made.columns, [{ name: 'email', type: 'string' }, { name: 'region', type: 'string' }, { name: 'letter', type: 'string' }]);
    assert.equal(made.objectType.outcome, 'applied', JSON.stringify(made.objectType));
    assert.equal(made.pipeline.schedule?.schedule, '0 6 * * *');
    assert.equal(made.run.status, 'running', 'its first run goes on');
    const until = async <T>(what: string, check: () => Promise<T | undefined>): Promise<T> => {
      for (let i = 0; i < 300; i++) {
        const found = await check();
        if (found !== undefined) return found;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`timed out waiting for ${what}`);
    };
    const run = await until('the run', async () => {
      const x = await gateway.call(getPipelineRun, { params: { runId: made.run.id } }, r.cell.as(r.root));
      return x.status === 'running' ? undefined : x;
    });
    assert.equal(run.status, 'completed', run.failure ?? '');
    const processed = (fileId: string) => until('the file', async () => {
      const f = (await gateway.call(listFiles, { params: { siloId: made.siloId } }, r.cell.as(r.root))).files.find((x) => x.id === fileId);
      return f === undefined || f.status === 'received' ? undefined : f;
    });
    assert.equal((await processed(run.siloFileId!)).status, 'processed');
    const rows = () => bq.table(importTableOf('Letters'))!.appended;
    assert.equal(rows().length, 4, 'three addresses and the one without');
    assert.deepEqual(rows().find((x) => x['email'] === 'a@x.test')?.['letter'], 'a');
    // The object type, read like any other.
    const manifest = await gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const type = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === 'letters'));
    assert.ok(type !== undefined, manifest.objectTypes.map((t) => t.apiName).join(', '));
    assert.deepEqual(type.properties.map((p) => p.apiName).filter((n) => ['email', 'region', 'letter'].includes(n)).sort(), ['email', 'letter', 'region']);
    // Run again: the newest file replaces the first's rows, never doubling them; no text read again.
    const sent = r.modelRequests.length;
    const again = await ran(made.pipeline.id);
    assert.equal(again.status, 'completed', again.failure ?? '');
    assert.equal((await processed(again.siloFileId!)).status, 'processed');
    await until('the first file replaced', async () => {
      const f = (await gateway.call(listFiles, { params: { siloId: made.siloId } }, r.cell.as(r.root))).files.find((x) => x.id === run.siloFileId);
      return f?.status === 'superseded' ? f : undefined;
    });
    assert.equal(rows().length, 4);
    assert.equal(r.modelRequests.length, sent);
    // Made once: it writes into its table now.
    await assert.rejects(gateway.call(makePipelineTable, { params: { pipelineId }, body: { name: 'Again' } }, r.keyed(r.root)), /writes into a Silo already/);
  });
});

describe('Silo builds the table itself (D400)', () => {
  test('what a system\'s text holds is found from a sample and, in a commercial cell with Siloes on, kept as a table without anyone asking', async () => {
    // The stand-in calls every record a purchase, its registration the reference.
    for (let i = 0; i < 10; i++) {
      r.modelReplies.push((request: unknown) => {
        const messages = (request as { messages: { content: unknown }[] }).messages;
        const content = messages[1]!.content as { type: string; text: string }[];
        const text = content.map((c) => c.text).join('\n');
        // Only what it was asked for, as the gateway holds it to.
        const asked = [...String(messages[0]!.content).matchAll(/^- ([a-z_]+) \(/gm)].map((m) => m[1]!);
        return {
          records: [...text.matchAll(/Record ([0-9a-f-]{36})\n([\s\S]*?)(?=\n\n---\n\nRecord |$)/g)].map(([, ref, body]) => {
            const all: Record<string, unknown> = { kind: 'purchase', paid_to: /name: (.+)/.exec(body!)?.[1] ?? null, amount: 10, currency: 'GBP', reference: /registration: (\S+)/.exec(body!)?.[1] ?? null, paid_on: null };
            return { ref, values: Object.fromEntries(asked.map((name) => [name, all[name] ?? null])) };
          }),
        };
      });
    }
    const out = await gateway.call(findTextTables, { params: { connectionId: r.erp } }, r.keyed(r.root));
    r.modelReplies.length = 0;
    assert.equal(out.findings.length, 1, 'the one type the ERP feeds');
    const finding = out.findings[0]!;
    assert.equal(finding.objectTypeId, r.type('supplier').id);
    assert.deepEqual([finding.state, finding.keptKind, finding.kinds[0]?.kind, finding.kinds[0]?.name], ['kept', 'purchase', 'purchase', 'Purchases'], JSON.stringify(finding));
    assert.ok(finding.sampled >= 10 && finding.kinds[0]!.count === finding.sampled, 'every supplier read, and called a purchase');
    // Its pipeline: every record's text read the same way, the kind kept, each reference once, written daily.
    const pipeline = await gateway.call(getPipeline, { params: { pipelineId: finding.pipelineId! } }, r.cell.as(r.root));
    assert.deepEqual(pipeline.document.steps.map((s) => s.op), ['extract', 'filter', 'extract', 'dedupe', 'select']);
    assert.deepEqual(pipeline.document.steps[3], { op: 'dedupe', by: ['reference'], keepEmpty: true });
    assert.equal(pipeline.schedule?.schedule, '0 6 * * *');
    const manifest = await gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const purchases = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === 'purchases'));
    assert.ok(purchases !== undefined, 'made an object type');
    // D401: its amount is money in the currency each purchase names, so a total says £ and never adds pounds to euros.
    assert.deepEqual(purchases.properties.find((p) => p.apiName === 'amount')?.typeParams, { currencyProperty: 'currency' });
    // D401: each purchase keeps the supplier record it was read from, opened from its page.
    assert.equal(pipeline.document.inputs[0]!.idColumn, 'read_from');
    const readFrom = purchases.properties.find((p) => p.apiName === 'read_from');
    assert.deepEqual([readFrom?.displayName, readFrom?.typeParams], ['Read from', { readFrom: r.type('supplier').id }]);
    // Looked at again: it stands, nothing read again.
    const sent = r.modelRequests.length;
    const again = await gateway.call(findTextTables, { params: { connectionId: r.erp } }, r.keyed(r.root));
    assert.deepEqual(again.findings.map((f) => [f.id, f.state]), [[finding.id, 'kept']]);
    assert.equal(r.modelRequests.length, sent);
    await assert.rejects(gateway.call(declineTextFinding, { params: { findingId: finding.id } }, r.cell.as(r.root)), { code: 'workspace.finding_kept' });
    const listed = await gateway.call(listTextFindings, { params: { connectionId: r.erp } }, r.cell.as(r.root));
    assert.deepEqual(listed.findings.map((f) => f.id), [finding.id]);
    const { rows } = await sql(`select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' like 'text_table%'`, [r.cell.org]);
    assert.deepEqual([...new Set(rows.map((x) => x.event))].sort(), ['text_table_kept', 'text_tables_found']);

    // Background work (4 Dec 2026): asked for from the page, it is a job run as its asker; what it finds is listed as before.
    const { job } = await gateway.call(startTextFindings, { params: { connectionId: r.erp } }, r.cell.as(r.root));
    assert.equal(job.kind, 'text_findings');
    let done: { status: string; result: Record<string, unknown> | null; requested_by: string } | undefined;
    for (let i = 0; i < 200 && done === undefined; i++) {
      const [row] = (await sql('select status, result, requested_by from platform.background_jobs where id = $1', [job.id])).rows;
      if (row.status === 'succeeded' || row.status === 'failed') done = row;
      else await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(done?.status, 'succeeded', JSON.stringify(done));
    assert.deepEqual(done!.result, { connectionId: r.erp, found: 0 }, 'it stands: kept already, nothing new found');
    assert.equal(done!.requested_by, r.root.membershipId);
    assert.equal(r.modelRequests.length, sent, 'nothing read again');
    await assert.rejects(gateway.call(startKeepTextFinding, { params: { findingId: finding.id }, body: { kind: 'purchase' } }, r.cell.as(r.root)),
      { code: 'workspace.finding_kept' }, 'refused before any job is started');
  });
});
