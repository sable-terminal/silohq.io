// Data pipelines (D235): object sets read as the person running it, transformed by the closed steps,
// previewed with nothing kept (a failing step named), and run into an Import Silo source as a CSV
// file, from where it is data like any other. A run never declassifies: it is refused until the
// output Silo carries every marking of what the inputs read. Writing needs silo.import, as the
// person. Real processes: the files cell with Import Siloes.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { saveObjectSet } from '../../src/contracts/ontology/objectSet.contract.ts';
import { applyMarking, createMarking, grantClearance } from '../../src/contracts/policy/governance.contract.ts';
import { createImportSilo, createSource, listFiles } from '../../src/contracts/siloes/import.contract.ts';
import {
  createPipeline, getPipeline, getPipelineRun, getPipelineVersion, listPipelineRuns, listPipelineVersions, previewPipeline, restorePipelineVersion, runPipeline, savePipeline,
  type PipelineDocument,
} from '../../src/contracts/workspace/pipeline.contract.ts';
import { inTx } from '../db/harness.helper.ts';
import { createFilesCell, invoiceType, type FilesCell } from './scheduler.helper.ts';

let f: FilesCell;
let setId: string;
let siloId: string;
let sourceId: string;
let pipelineId: string;

before(async () => {
  f = await createFilesCell({ siloes: true });
  await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [f.cell.org]));
  siloId = (await f.gateway.call(createImportSilo, { body: { name: 'Derived', purpose: 'Pipeline outputs', retentionDays: 365 } }, f.keyed(f.root))).id;
  sourceId = (await f.gateway.call(createSource, { params: { siloId }, body: { kind: 'upload' } }, f.cell.as(f.root))).id;
  setId = (await f.gateway.call(saveObjectSet, {
    body: { name: 'Invoices', definition: { kind: 'filter', base: { objectTypeId: invoiceType(f.manifest) }, predicate: { cel: 'true', properties: [] } } },
  }, f.keyed(f.root))).id;
});

after(async () => {
  await f?.close();
});

const doc = (): PipelineDocument => ({
  schemaVersion: '1',
  inputs: [{ id: 'invoices', objectSetId: setId, propertyIds: [f.prop('invoice_id'), f.prop('customer'), f.prop('total')], limit: 1000 }],
  steps: [
    { op: 'filter', cel: 'total > 100' },
    { op: 'compute', as: 'doubled', cel: 'total * 2' },
    { op: 'select', columns: [{ from: 'invoice_id', as: 'invoice' }, { from: 'customer' }, { from: 'doubled' }] },
    { op: 'sort', by: [{ column: 'doubled', direction: 'desc' }] },
  ],
  output: { siloId, sourceId, filename: 'large-invoices.csv' },
});

describe('data pipelines (D235)', () => {
  test('previewed as the person, nothing kept: the steps\' table, and a failing step named', async () => {
    pipelineId = (await f.gateway.call(createPipeline, { body: { name: 'Large invoices', document: doc() } }, f.keyed(f.root))).id;
    const preview = await f.gateway.call(previewPipeline, { params: { pipelineId }, body: {} }, f.cell.as(f.root));
    assert.deepEqual([preview.columns, preview.rows, preview.failedStep], [['invoice', 'customer', 'doubled'], [['i3', 'Brill, plc', 600], ['i1', 'Acme Ltd', 240]], null]);
    const broken = await f.gateway.call(previewPipeline, { params: { pipelineId }, body: { document: { ...doc(), steps: [{ op: 'select', columns: [{ from: 'nope' }] }] } } }, f.cell.as(f.root));
    assert.deepEqual(broken.failedStep, { step: 1, message: 'there is no column nope at this step' });
  });

  test('the general steps through a real preview (D319): a horizon as CEL spread into weeks, ranked; a step naming no input refused', async () => {
    const preview = await f.gateway.call(previewPipeline, { params: { pipelineId }, body: { document: { ...doc(), steps: [
      { op: 'filter', cel: 'total > 100' },
      { op: 'series', from: "'2026-11-04'", to: "'2026-11-17'", period: 'week', as: 'week' },
      { op: 'window', partition: ['week'], order: [{ column: 'total', direction: 'desc' }], functions: [{ as: 'place', fn: 'rank' }] },
      { op: 'select', columns: [{ from: 'week' }, { from: 'invoice_id' }, { from: 'place' }] },
      { op: 'sort', by: [{ column: 'week', direction: 'asc' }, { column: 'place', direction: 'asc' }] },
    ] } } }, f.cell.as(f.root));
    assert.equal(preview.failedStep, null, JSON.stringify(preview.failedStep));
    assert.deepEqual(preview.rows, [['2026-11-02', 'i3', 1], ['2026-11-02', 'i1', 2], ['2026-11-09', 'i3', 1], ['2026-11-09', 'i1', 2], ['2026-11-16', 'i3', 1], ['2026-11-16', 'i1', 2]]);
    await assert.rejects(f.gateway.call(createPipeline, { body: { name: 'Exploded', document: { ...doc(), steps: [
      { op: 'traverse', input: 'bom', node: 'invoice_id', parent: 'p', child: 'c', direction: 'down', maxDepth: 5 },
    ] } } }, f.keyed(f.root)), { code: 'workspace.pipeline_input_unknown' });
  });

  test('code through a real preview (D323): Python then TypeScript in the sandbox, between closed steps; a fault named at its step', async () => {
    const preview = await f.gateway.call(previewPipeline, { params: { pipelineId }, body: { document: { ...doc(), steps: [
      { op: 'filter', cel: 'total > 100' },
      { op: 'code', language: 'python', seconds: 10, source: 'def main(rows):\n    return [{"invoice": r["invoice_id"], "band": "high" if r["total"] > 200 else "mid"} for r in rows]\n' },
      { op: 'code', language: 'typescript', seconds: 10, source: 'function main(rows: { invoice: string; band: string }[]) {\n  return rows.map((r) => ({ ...r, label: `${r.invoice}:${r.band}` }));\n}' },
      { op: 'sort', by: [{ column: 'invoice', direction: 'asc' }] },
    ] } } }, f.cell.as(f.root));
    assert.equal(preview.failedStep, null, JSON.stringify(preview.failedStep));
    assert.deepEqual([preview.columns, preview.rows], [['invoice', 'band', 'label'], [['i1', 'mid', 'i1:mid'], ['i3', 'high', 'i3:high']]]);
    const broken = await f.gateway.call(previewPipeline, { params: { pipelineId }, body: { document: { ...doc(), steps: [
      { op: 'code', language: 'python', seconds: 10, source: 'def main(rows):\n    return 1 / 0\n' },
    ] } } }, f.cell.as(f.root));
    assert.deepEqual(broken.failedStep, { step: 1, message: 'the code failed at line 2: ZeroDivisionError: division by zero' });
  });

  test('run into an Import Silo source as CSV, recorded with its rows and file', async () => {
    const run = await f.gateway.call(runPipeline, { params: { pipelineId } }, f.keyed(f.root));
    assert.deepEqual([run.status, run.rows, run.failure], ['completed', 2, null]);
    const files = (await f.gateway.call(listFiles, { params: { siloId } }, f.cell.as(f.root))).files;
    assert.ok(files.some((x) => x.id === run.siloFileId && x.filename === 'large-invoices.csv'));
    assert.deepEqual((await f.cell.migrate.query(`select payload->>'event' as e from platform.outbox where payload->>'event' like 'pipeline_run_%' order by seq`)).rows.map((r) => r.e),
      ['pipeline_run_started', 'pipeline_run_completed']);
  });

  test('writing needs silo.import, as the person: a member without it is refused, and the run says so', async () => {
    const theirSet = (await f.gateway.call(saveObjectSet, {
      body: { name: 'My invoices', definition: { kind: 'filter', base: { objectTypeId: invoiceType(f.manifest) }, predicate: { cel: 'true', properties: [] } } },
    }, f.keyed(f.member))).id;
    const mine = await f.gateway.call(createPipeline, {
      body: { name: 'Mine', document: { ...doc(), inputs: [{ id: 'invoices', objectSetId: theirSet, propertyIds: [f.prop('invoice_id'), f.prop('total')], limit: 100 }], steps: [] } },
    }, f.keyed(f.member));
    await assert.rejects(f.gateway.call(runPipeline, { params: { pipelineId: mine.id } }, f.keyed(f.member)));
    const [run] = (await f.gateway.call(listPipelineRuns, { params: { pipelineId: mine.id } }, f.cell.as(f.member))).runs;
    assert.equal(run!.status, 'failed');
    // Read by its id, as a failed run's notification opens it (D268): its owner only.
    const one = await f.gateway.call(getPipelineRun, { params: { runId: run!.id } }, f.cell.as(f.member));
    assert.deepEqual([one.pipelineId, one.status, one.failure], [mine.id, 'failed', run!.failure]);
    await assert.rejects(f.gateway.call(getPipelineRun, { params: { runId: run!.id } }, f.cell.as(f.root)), { code: 'workspace.pipeline_run_not_found' });
  });

  test('never a declassification: refused until the Silo carries the inputs\' marking', async () => {
    const marking = await f.gateway.call(createMarking, { body: { name: 'Billing', kind: 'classification', rank: 1 } }, f.cell.as(f.root));
    await f.gateway.call(grantClearance, { body: { markingId: marking.id, holder: { kind: 'membership', id: f.root.membershipId } } }, f.cell.as(f.root));
    await f.gateway.call(applyMarking, { body: { markingId: marking.id, resource: { type: 'object_type', id: invoiceType(f.manifest) } } }, f.cell.as(f.root));
    const refused = await f.gateway.call(runPipeline, { params: { pipelineId } }, f.keyed(f.root));
    assert.deepEqual([refused.status, refused.failure], ['failed', 'the output Silo does not carry Billing, which its inputs do']);
    await f.gateway.call(applyMarking, { body: { markingId: marking.id, resource: { type: 'silo', id: siloId } } }, f.cell.as(f.root));
    const done = await f.gateway.call(runPipeline, { params: { pipelineId } }, f.keyed(f.root));
    assert.equal(done.status, 'completed');
    assert.deepEqual((await f.gateway.call(listPipelineRuns, { params: { pipelineId } }, f.cell.as(f.root))).runs.map((r) => r.status), ['completed', 'failed', 'completed']);
  });

  test('a run with an AI step (D383) is answered running and goes on; how it ends is on its run, and a run a restart stopped is said so', async () => {
    const document = doc();
    document.steps.splice(1, 0, { op: 'extract', from: ['customer'], fields: [{ as: 'letter', type: 'string', find: 'the first letter' }] });
    const id = (await f.gateway.call(createPipeline, { body: { name: 'Letters', document } }, f.keyed(f.root))).id;
    // A run left running two hours ago, as a restart leaves one.
    const stale = '00000000-0000-7000-8000-00000000d383';
    await f.cell.migrate.query(`insert into workspace.pipeline_runs (id, organisation_id, pipeline_id, status, started_by, started_at) values ($1, $2, $3, 'running', $4, now() - interval '2 hours')`,
      [stale, f.cell.org, id, f.root.membershipId]);
    const shown = (await f.gateway.call(listPipelineRuns, { params: { pipelineId: id } }, f.cell.as(f.root))).runs[0]!;
    assert.deepEqual([shown.status, shown.failure], ['failed', 'the run stopped: Silo restarted while it ran; run it again']);
    const started = await f.gateway.call(runPipeline, { params: { pipelineId: id } }, f.keyed(f.root));
    assert.deepEqual([started.status, started.failure], ['running', null]);
    let run = started;
    for (let i = 0; i < 100 && run.status === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      run = await f.gateway.call(getPipelineRun, { params: { runId: started.id } }, f.cell.as(f.root));
    }
    // This cell has no model gateway: the step fails whole, and nothing is written.
    assert.equal(run.status, 'failed');
    assert.match(run.failure!, /^step 2: Silo's AI could not read the rows/);
    assert.equal(run.siloFileId, null);
    const { rows } = await f.cell.migrate.query(`select status from workspace.pipeline_runs where id = $1`, [stale]);
    assert.deepEqual(rows[0], { status: 'failed' }, 'recorded as stopped when the next run started');
  });
});

describe('a pipeline\'s versions (ENG-623)', () => {
  test('every save an immutable version; each run names the version it ran; an earlier version restored as a new one', async () => {
    const made = await f.gateway.call(createPipeline, { body: { name: 'Versioned', document: doc() } }, f.keyed(f.root));
    assert.equal(made.version, 1);
    const first = await f.gateway.call(runPipeline, { params: { pipelineId: made.id } }, f.keyed(f.root));
    assert.equal(first.pipelineVersion, 1);

    const narrower = { ...doc(), steps: [{ op: 'filter' as const, cel: 'total > 1000' }, ...doc().steps.slice(1)] };
    const second = await f.gateway.call(savePipeline, { params: { pipelineId: made.id }, body: { document: narrower, lockVersion: made.lockVersion } }, f.cell.as(f.root));
    const third = await f.gateway.call(savePipeline, { params: { pipelineId: made.id }, body: { name: 'Versioned, renamed', document: narrower, lockVersion: second.lockVersion } }, f.cell.as(f.root));
    assert.deepEqual([second.version, third.version, third.name], [2, 3, 'Versioned, renamed']);
    const ran = await f.gateway.call(runPipeline, { params: { pipelineId: made.id } }, f.keyed(f.root));
    assert.equal(ran.pipelineVersion, 3);
    assert.notEqual(ran.rows, first.rows, 'the narrower filter ran');

    const listed = (await f.gateway.call(listPipelineVersions, { params: { pipelineId: made.id } }, f.cell.as(f.root))).versions;
    assert.deepEqual(listed.map((v) => [v.version, v.current, v.savedBy === f.root.membershipId]), [[3, true, true], [2, false, true], [1, false, true]]);
    const one = await f.gateway.call(getPipelineVersion, { params: { pipelineId: made.id, version: 1 } }, f.cell.as(f.root));
    assert.deepEqual([one.name, one.document.steps[0]], ['Versioned', { op: 'filter', cel: 'total > 100' }], 'as it was saved, untouched by later saves');

    const restored = await f.gateway.call(restorePipelineVersion, { params: { pipelineId: made.id, version: 1 }, body: { lockVersion: third.lockVersion } }, f.cell.as(f.root));
    assert.deepEqual([restored.version, restored.name, restored.document.steps[0]], [4, 'Versioned', { op: 'filter', cel: 'total > 100' }]);
    const fourth = (await f.gateway.call(listPipelineVersions, { params: { pipelineId: made.id } }, f.cell.as(f.root))).versions[0]!;
    assert.deepEqual([fourth.version, fourth.restoredFrom], [4, 1]);
    const again = await f.gateway.call(runPipeline, { params: { pipelineId: made.id } }, f.keyed(f.root));
    assert.deepEqual([again.pipelineVersion, again.rows], [4, first.rows], 'version 1 again, as a new version');

    await assert.rejects(f.gateway.call(restorePipelineVersion, { params: { pipelineId: made.id, version: 4 }, body: { lockVersion: restored.lockVersion } }, f.cell.as(f.root)),
      { code: 'workspace.pipeline_version_current' });
    await assert.rejects(f.gateway.call(getPipelineVersion, { params: { pipelineId: made.id, version: 9 } }, f.cell.as(f.root)), { code: 'workspace.pipeline_version_not_found' });
    await assert.rejects(inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query(`update workspace.pipeline_versions set name = 'changed' where pipeline_id = $1`, [made.id])),
      /permission denied/, 'a version is never changed by Silo');
  });

  test('a pipeline made before versions were kept: its document becomes version 1 when first touched', async () => {
    const made = await f.gateway.call(createPipeline, { body: { name: 'From before', document: doc() } }, f.keyed(f.root));
    // As the carry-over leaves one: the pipeline row, and no version rows.
    await f.cell.migrate.query(`delete from workspace.pipeline_versions where pipeline_id = $1`, [made.id]);
    const listed = (await f.gateway.call(listPipelineVersions, { params: { pipelineId: made.id } }, f.cell.as(f.root))).versions;
    assert.deepEqual(listed.map((v) => [v.version, v.name, v.current]), [[1, 'From before', true]]);
    const current = await f.gateway.call(getPipeline, { params: { pipelineId: made.id } }, f.cell.as(f.root));
    const saved = await f.gateway.call(savePipeline, { params: { pipelineId: made.id }, body: { document: doc(), lockVersion: current.lockVersion } }, f.cell.as(f.root));
    assert.equal(saved.version, 2);
    assert.deepEqual((await f.gateway.call(listPipelineVersions, { params: { pipelineId: made.id } }, f.cell.as(f.root))).versions.map((v) => v.version), [2, 1]);
  });
});
