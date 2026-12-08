// Skills end to end (8 Dec 2026, docs/siloWorkProgramme.doc.md J2, J3), on a job unlike the engine test's: reconciling
// a customer's remittance sheet with the invoices in a connected system. A member writes the skill; someone else approves
// it (never its author); the member attaches the sheet to a run, which reads the invoices as them, works every value out
// with where it came from and flags what does not reconcile; their decisions settle it; and the reconciliation is produced
// into Files, its markings carried. Real processes: compile, planner, executor, files, workspace.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { downloadFile } from '../../src/contracts/files/file.contract.ts';
import {
  createSkill, decideSkillVersion, decideWorkRun, getSkill, getWorkRun, produceWorkRun, startWorkRun, submitSkillVersion,
} from '../../src/contracts/workspace/work.contract.ts';
import type { SkillDefinitionInput } from '../../src/contracts/workspace/skill.contract.ts';
import { parseWorkbook } from '../../src/services/siloes-import/workbook.service.ts';
import { sleep } from '../../src/utils/time.util.ts';
import { createFilesCell, type FilesCell } from './scheduler.helper.ts';

let f: FilesCell;
before(async () => {
  f = await createFilesCell();
});
after(async () => {
  await f?.close();
});

const definition: SkillDefinitionInput = {
  schemaVersion: '1',
  inputs: [
    { kind: 'table', key: 'remittance', label: 'Remittance sheet', required: true, columns: [
      { key: 'invoice', header: 'Invoice', type: 'text', required: true }, { key: 'paid', header: 'Paid', type: 'number', required: true },
    ] },
    { kind: 'value', key: 'payer', label: 'Paid by', type: 'text', required: true },
  ],
  items: { from: 'remittance', label: 'invoice' },
  lookups: [{ key: 'inv', label: 'The invoice', objectType: 'invoice', match: [{ property: 'invoice_id', field: 'invoice' }] }],
  fields: [
    { key: 'invoice', label: 'Invoice', type: 'text', required: true, source: { kind: 'column', column: 'invoice' } },
    { key: 'paid', label: 'Paid', type: 'number', required: true, source: { kind: 'column', column: 'paid' }, rules: [{ cel: 'value > 0.0', message: 'a payment is more than nothing' }] },
    { key: 'customer', label: 'Customer', type: 'text', required: true, source: { kind: 'record', lookup: 'inv', property: 'customer' } },
    { key: 'total', label: 'Invoiced', type: 'number', required: true, source: { kind: 'record', lookup: 'inv', property: 'total' } },
    { key: 'difference', label: 'Still owed', type: 'number', required: true, source: { kind: 'rule', cel: 'item.total - item.paid' } },
  ],
  checks: [{ key: 'in_full', label: 'Paid in full', cel: 'item.difference == 0.0', message: 'the payment does not match the invoice', severity: 'review' }],
  deliverables: [{ key: 'reconciliation', name: 'Reconciliation', kind: 'spreadsheet', columns: ['invoice', 'customer', 'total', 'paid', 'difference'] }],
};

const waitFor = async (runId: string, state: string) => {
  for (let i = 0; i < 150; i += 1) {
    const read = await f.gateway.call(getWorkRun, { params: { runId } }, f.cell.as(f.member));
    if (read.run.state === state) return read;
    if (read.run.state === 'failed') throw new Error(read.run.failureMessage ?? 'failed');
    await sleep(200);
  }
  throw new Error(`the run did not reach ${state}`);
};

describe('a skill written, approved by someone else, run and produced', () => {
  let skillId: string;

  test('written by a member; its author cannot approve it, someone else does', async () => {
    const made = await f.gateway.call(createSkill, { body: { name: 'Remittance reconciliation', procedure: '# Reconcile a remittance\n\nEach line against its invoice.', definition: definition as never } }, f.keyed(f.member));
    skillId = made.skill.id;
    assert.deepEqual([made.version.state, made.version.findings], ['draft', []], JSON.stringify(made.version.findings));
    const submitted = await f.gateway.call(submitSkillVersion, { params: { skillId, version: 1 }, body: { lockVersion: made.version.lockVersion } }, f.cell.as(f.member));
    await assert.rejects(f.gateway.call(decideSkillVersion, { params: { skillId, version: 1 }, body: { decision: 'approve', lockVersion: submitted.lockVersion } }, f.cell.as(f.member)),
      (e: { code?: string }) => e.code === 'workspace.skill_own_version' || e.code === 'gateway.not_permitted' || e.code === 'policy.denied' || /forbidden|not_permitted/.test(String(e.code)));
    const approved = await f.gateway.call(decideSkillVersion, { params: { skillId, version: 1 }, body: { decision: 'approve', lockVersion: submitted.lockVersion } }, f.cell.as(f.root));
    assert.equal(approved.state, 'approved');
    assert.equal((await f.gateway.call(getSkill, { params: { skillId } }, f.cell.as(f.member))).skill.approvedVersion, 1);
  });

  test('run on a sheet attached to it: every value from where the skill says, what does not reconcile flagged; settled, then produced', async () => {
    const sheet = 'Invoice,Paid\ni1,120\ni3,250\ni9,10\n';
    const started = await f.gateway.call(startWorkRun, {
      body: { skillId, inputs: { remittance: { upload: { name: 'remittance.csv', contentBase64: Buffer.from(sheet).toString('base64') } }, payer: { value: 'Acme Ltd' } } },
    }, f.keyed(f.member));
    const first = await waitFor(started.id, 'review');
    const evidence = first.evidence as { evidence: { items: { label: string; values: Record<string, { value: unknown; source: { kind: string; records?: unknown[] }; flags: { code: string }[] }>; flags: { code: string; message: string }[] }[]; counts: unknown } };
    const items = evidence.evidence.items;
    assert.deepEqual(items.map((i) => i.label), ['i1', 'i3', 'i9']);
    assert.deepEqual([items[0]!.values['customer']!.value, items[0]!.values['total']!.value, items[0]!.values['difference']!.value], ['Acme Ltd', 120, 0]);
    assert.equal(items[0]!.values['customer']!.source.kind, 'record');
    assert.ok((items[0]!.values['customer']!.source.records ?? []).length > 0, 'the invoice\'s own record in the system');
    assert.deepEqual(items[1]!.flags.map((x) => x.message), ['Paid in full: the payment does not match the invoice']);
    assert.equal(items[1]!.values['difference']!.value, 50);
    assert.deepEqual(items[2]!.values['customer']!.flags.map((x) => x.code), ['not_found']);
    assert.deepEqual(evidence.evidence.counts, { items: 3, ok: 1, flagged: 2, open: 2 });
    // Not produced while anything is open.
    await assert.rejects(f.gateway.call(produceWorkRun, { params: { runId: started.id }, body: { lockVersion: first.run.lockVersion } }, f.cell.as(f.member)), { code: 'workspace.work_run_open' });

    const decided = await f.gateway.call(decideWorkRun, { params: { runId: started.id }, body: {
      decisions: [{ item: 1, field: null, decision: 'confirm', note: 'Part payment agreed' }, { item: 2, field: null, decision: 'exclude', note: 'Not our invoice' }],
      lockVersion: first.run.lockVersion,
    } }, f.cell.as(f.member));
    const settled = await waitFor(decided.id, 'review');
    assert.deepEqual((settled.evidence as { evidence: { counts: unknown } }).evidence.counts, { items: 3, ok: 1, flagged: 2, open: 0 });
    assert.equal(settled.decisions.length, 2);

    const produced = await f.gateway.call(produceWorkRun, { params: { runId: started.id }, body: { lockVersion: settled.run.lockVersion } }, f.cell.as(f.member));
    assert.equal(produced.state, 'produced');
    assert.deepEqual(produced.deliverables.map((d) => d.name), ['Reconciliation']);
    const file = await f.gateway.call(downloadFile, { params: { fileId: produced.deliverables[0]!.fileId } }, f.cell.as(f.member));
    const book = parseWorkbook(Buffer.from(file.content, 'base64'));
    // The first sheet is the markings; the reconciliation follows it, the excluded line left out.
    assert.match(book.header[0]!, /^Markings: /);
    assert.ok(file.name === 'Reconciliation.xlsx');
  });
});
