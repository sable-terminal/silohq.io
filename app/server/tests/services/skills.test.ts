// Skills end to end (8 Dec 2026, docs/siloWorkProgramme.doc.md J2, J3), on a job unlike the engine test's: reconciling
// a customer's remittance sheet with the invoices in a connected system. A member writes the skill; someone else approves
// it (never its author); the member attaches the sheet to a run, which reads the invoices as them, works every value out
// with where it came from and flags what does not reconcile; their decisions settle it; and the reconciliation is produced
// into Files, its markings carried. A skill is exported as a folder from its approved version and imported as a new skill
// (ENG-565). Real processes: compile, planner, executor, files, workspace.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion } from '../../src/contracts/actions/actionType.contract.ts';
import { getMutation } from '../../src/contracts/actions/mutation.contract.ts';
import { decideApproval } from '../../src/contracts/approvals/approval.contract.ts';
import { downloadFile } from '../../src/contracts/files/file.contract.ts';
import { grantConnection, revokeConnectionGrant } from '../../src/contracts/policy/governance.contract.ts';
import {
  createSkill, decideSkillVersion, decideWorkRun, getSkill, getWorkRun, keepRunAsTest, listSkillTests, produceWorkRun, saveSkillDraft, startWorkRun,
  submitSkillVersion, publishWorkRun, addSkillFile, listSkillFiles, exportSkillPackage, importSkillPackage, getSkillVersion,
} from '../../src/contracts/workspace/work.contract.ts';
import type { SkillDefinitionInput } from '../../src/contracts/workspace/skill.contract.ts';
import { parseWorkbook } from '../../src/services/siloes-import/workbook.service.ts';
import { sleep } from '../../src/utils/time.util.ts';
import { zipContents, zipEntries } from '../../src/utils/zip.util.ts';
import { zipFiles } from '../../src/utils/zipWrite.util.ts';
import type { Signed } from './connect.helper.ts';
import { createFilesCell, INVOICES, invoiceType, type FilesCell } from './scheduler.helper.ts';

let f: FilesCell;
let approver: Signed;
before(async () => {
  f = await createFilesCell({ writes: true });
  approver = await f.cell.member('approver2@acme.example', 'Super admin');
  // An approver reads every field in the diff (44.2).
  await f.gateway.call(grantConnection, { body: { connectionId: f.crm, grantee: { kind: 'membership', id: approver.membershipId }, access: 'read' } }, f.cell.as(f.root));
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

let settledRunId: string;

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
    settledRunId = started.id;
    assert.deepEqual(produced.deliverables.map((d) => d.name), ['Reconciliation']);
    const file = await f.gateway.call(downloadFile, { params: { fileId: produced.deliverables[0]!.fileId } }, f.cell.as(f.member));
    const book = parseWorkbook(Buffer.from(file.content, 'base64'));
    // The first sheet is the markings; the reconciliation follows it, the excluded line left out.
    assert.match(book.header[0]!, /^Markings: /);
    assert.ok(file.name === 'Reconciliation.xlsx');
  });

  const resultsOn = async (version: number) => {
    for (let i = 0; i < 150; i += 1) {
      const read = await f.gateway.call(listSkillTests, { params: { skillId, version } }, f.cell.as(f.member));
      if (read.tests.every((t) => t.result !== null && t.result.state !== 'running')) return read.tests;
      await sleep(200);
    }
    throw new Error(`the cases did not finish on version ${version}`);
  };

  test('kept as a case: a version that answers differently fails it and is not approved; one that answers the same passes', async () => {
    const kept = await f.gateway.call(keepRunAsTest, { params: { runId: settledRunId }, body: { name: 'Acme, part payment' } }, f.cell.as(f.member));
    assert.equal(kept.result, null);

    // Version 2 works the difference out the other way round: the line paid in full is the same, the part payment is not.
    const wrong = structuredClone(definition);
    wrong.fields = wrong.fields.map((x) => x.key === 'difference' ? { ...x, source: { kind: 'rule', cel: 'item.paid - item.total' } } : x);
    const v2 = await f.gateway.call(saveSkillDraft, { params: { skillId }, body: { procedure: '# Reconcile a remittance', definition: wrong as never, changeNote: 'Owed the other way' } }, f.cell.as(f.member));
    assert.equal(v2.version, 2);
    const submitted = await f.gateway.call(submitSkillVersion, { params: { skillId, version: 2 }, body: { lockVersion: v2.lockVersion } }, f.cell.as(f.member));
    const failed = await resultsOn(2);
    assert.equal(failed[0]!.result!.state, 'failed');
    assert.deepEqual(failed[0]!.result!.differences, [{ item: 1, field: 'difference', kind: 'value' }]);
    await assert.rejects(f.gateway.call(decideSkillVersion, { params: { skillId, version: 2 }, body: { decision: 'approve', lockVersion: submitted.lockVersion } }, f.cell.as(f.root)),
      { code: 'workspace.skill_tests_fail' });
    await f.gateway.call(decideSkillVersion, { params: { skillId, version: 2 }, body: { decision: 'return', lockVersion: submitted.lockVersion } }, f.cell.as(f.root));

    // Version 3 drops the check that flagged the part payment: a flag lost is a difference too.
    const unchecked = structuredClone(definition);
    unchecked.checks = [];
    const v3 = await f.gateway.call(saveSkillDraft, { params: { skillId }, body: { procedure: '# Reconcile a remittance', definition: unchecked as never } }, f.cell.as(f.member));
    const s3 = await f.gateway.call(submitSkillVersion, { params: { skillId, version: v3.version }, body: { lockVersion: v3.lockVersion } }, f.cell.as(f.member));
    assert.deepEqual((await resultsOn(v3.version))[0]!.result!.differences, [{ item: 1, field: null, kind: 'unflagged' }]);
    await f.gateway.call(decideSkillVersion, { params: { skillId, version: v3.version }, body: { decision: 'return', lockVersion: s3.lockVersion } }, f.cell.as(f.root));

    // Version 4 says it more clearly and answers the same: it passes, and is approved.
    const v4 = await f.gateway.call(saveSkillDraft, { params: { skillId }, body: { procedure: '# Reconcile a remittance\n\nEach line against its invoice; what is still owed.', definition: definition as never } }, f.cell.as(f.member));
    const s4 = await f.gateway.call(submitSkillVersion, { params: { skillId, version: v4.version }, body: { lockVersion: v4.lockVersion } }, f.cell.as(f.member));
    const passed = await resultsOn(v4.version);
    assert.deepEqual(passed.map((t) => [t.name, t.result!.state]), [['Acme, part payment', 'passed']]);
    const approved = await f.gateway.call(decideSkillVersion, { params: { skillId, version: v4.version }, body: { decision: 'approve', lockVersion: s4.lockVersion } }, f.cell.as(f.root));
    assert.equal(approved.state, 'approved');
  });
});

describe('skills composed, and results published to a system', () => {
  test('one piece of work given as another skill\'s table: its kept items, by its fields\' labels, with where they came from', async () => {
    const summary: SkillDefinitionInput = {
      schemaVersion: '1',
      inputs: [{ kind: 'table', key: 'lines', label: 'Reconciled lines', required: true, columns: [
        { key: 'invoice', header: 'Invoice', type: 'text', required: true }, { key: 'owed', header: 'Still owed', type: 'number', required: true },
      ] }],
      items: { from: 'lines', label: 'invoice' },
      fields: [
        { key: 'invoice', label: 'Invoice', type: 'text', required: true, source: { kind: 'column', column: 'invoice' } },
        { key: 'owed', label: 'Owed', type: 'number', required: true, source: { kind: 'column', column: 'owed' } },
      ],
      deliverables: [{ key: 'chase', name: 'Chase list', kind: 'spreadsheet', columns: ['invoice', 'owed'] }],
    };
    const made = await f.gateway.call(createSkill, { body: { name: 'Chase list', procedure: '# Chase list', definition: summary as never } }, f.keyed(f.member));
    const v = await f.gateway.call(submitSkillVersion, { params: { skillId: made.skill.id, version: 1 }, body: { lockVersion: made.version.lockVersion } }, f.cell.as(f.member));
    await f.gateway.call(decideSkillVersion, { params: { skillId: made.skill.id, version: 1 }, body: { decision: 'approve', lockVersion: v.lockVersion } }, f.cell.as(f.root));
    // Work not yet produced is refused; the remittance produced above is taken.
    const started = await f.gateway.call(startWorkRun, { body: { skillId: made.skill.id, inputs: { lines: { fromRun: settledRunId } } } }, f.keyed(f.member));
    assert.equal(started.inputs['lines'] !== undefined && 'fromRun' in started.inputs['lines'] ? started.inputs['lines'].fromRun : null, settledRunId);
    const read = await waitFor(started.id, 'review');
    const items = (read.evidence as { evidence: { items: { label: string; values: Record<string, { value: unknown; source: { kind: string } }> }[] } }).evidence.items;
    // The line left out of the remittance is not carried; what was owed comes from it, column by column.
    assert.deepEqual(items.map((i) => [i.label, i.values['owed']!.value]), [['i1', 0], ['i3', 50]]);
    assert.equal(items[0]!.values['owed']!.source.kind, 'column');
  });

  test('published through an Action type once produced with an approved version: proposed as the person, approved by someone else, written', async () => {
    const type = invoiceType(f.manifest);
    const created = await f.gateway.call(proposeActionType, { body: { apiName: 'mark_invoice', displayName: 'Mark invoice', owningScopeId: f.cell.scopes['engineering']! } }, f.keyed(f.root));
    await f.gateway.call(publishActionTypeVersion, { params: { actionTypeId: created.id }, body: {
      ontologyVersionId: f.manifest.version.id, objectTypeId: type, properties: ['status'], parameters: [{ name: 'to', type: 'string', required: true }],
      rules: [{ kind: 'set_property', property: 'status', value: { parameter: 'to' } }], permittedConnections: [f.crm],
    } }, f.keyed(f.root));
    // The member who publishes may write through the connection; their read grant alone is refused at the policy gate.
    await f.gateway.call(revokeConnectionGrant, { params: { grantId: f.memberGrantId } }, f.cell.as(f.root));
    f.memberGrantId = (await f.gateway.call(grantConnection, { body: { connectionId: f.crm, grantee: { kind: 'membership', id: f.member.membershipId }, access: 'write' } }, f.cell.as(f.root))).id;
    const publishing = structuredClone(definition);
    publishing.publish = [{ key: 'mark', label: 'Mark as reconciled', actionType: 'mark_invoice', target: 'inv', parameters: { to: { kind: 'constant', value: 'reconciled' } } }];
    // A parameter the type does not have is found before it is ever run.
    const wrong = structuredClone(publishing);
    wrong.publish![0]!.parameters = { colour: { kind: 'constant', value: 'red' } };
    const refused = await f.gateway.call(createSkill, { body: { name: 'Wrong', procedure: '# Wrong', definition: wrong as never } }, f.keyed(f.member));
    assert.deepEqual(refused.version.findings.map((x) => x.message).sort(), ['mark_invoice has no parameter called colour', 'mark_invoice needs to']);

    const made = await f.gateway.call(createSkill, { body: { name: 'Remittance, marked', procedure: '# Reconcile and mark', definition: publishing as never } }, f.keyed(f.member));
    assert.deepEqual(made.version.findings, []);
    const sent = await f.gateway.call(submitSkillVersion, { params: { skillId: made.skill.id, version: 1 }, body: { lockVersion: made.version.lockVersion } }, f.cell.as(f.member));
    await f.gateway.call(decideSkillVersion, { params: { skillId: made.skill.id, version: 1 }, body: { decision: 'approve', lockVersion: sent.lockVersion } }, f.cell.as(f.root));
    const started = await f.gateway.call(startWorkRun, {
      body: { skillId: made.skill.id, inputs: { remittance: { upload: { name: 'remittance.csv', contentBase64: Buffer.from('Invoice,Paid\ni1,120\n').toString('base64') } }, payer: { value: 'Acme Ltd' } } },
    }, f.keyed(f.member));
    const ready = await waitFor(started.id, 'review');
    // Not before it is produced.
    await assert.rejects(f.gateway.call(publishWorkRun, { params: { runId: started.id }, body: { lockVersion: ready.run.lockVersion } }, f.cell.as(f.member)), { code: 'workspace.publish_not_produced' });
    const produced = await f.gateway.call(produceWorkRun, { params: { runId: started.id }, body: { lockVersion: ready.run.lockVersion } }, f.cell.as(f.member));
    const published = await f.gateway.call(publishWorkRun, { params: { runId: started.id }, body: { lockVersion: produced.lockVersion } }, f.cell.as(f.member));
    assert.equal(published.published.length, 1);
    const p = published.published[0]!;
    assert.deepEqual([p.step, p.item, p.reason], ['mark', 0, null], JSON.stringify(p));
    assert.equal(INVOICES.find((i) => i.id === 'i1')!.status, 'open', 'nothing written before it is approved');
    // Once only.
    await assert.rejects(f.gateway.call(publishWorkRun, { params: { runId: started.id }, body: { lockVersion: published.lockVersion } }, f.cell.as(f.member)), { code: 'workspace.published_already' });
    let m = await f.gateway.call(getMutation, { params: { mutationId: p.mutationId! } }, f.cell.as(f.member));
    for (let i = 0; i < 100 && m.chain === null && m.status !== 'awaiting_approval'; i += 1) {
      await sleep(100);
      m = await f.gateway.call(getMutation, { params: { mutationId: p.mutationId! } }, f.cell.as(f.member));
    }
    assert.equal(m.status, 'awaiting_approval', JSON.stringify([m.status, m.refusalReason]));
    await f.gateway.call(decideApproval, { params: { chainId: m.chain!.id }, body: { decision: 'approved', diffHash: m.diffHash! } }, f.cell.as(approver));
    for (let i = 0; i < 150 && INVOICES.find((x) => x.id === 'i1')!.status !== 'reconciled'; i += 1) await sleep(100);
    assert.equal(INVOICES.find((x) => x.id === 'i1')!.status, 'reconciled');
    // The run reads its proposal's state again.
    for (let i = 0; i < 100; i += 1) {
      const again = await f.gateway.call(getWorkRun, { params: { runId: started.id } }, f.cell.as(f.member));
      if (again.run.published[0]!.status === 'completed') break;
      await sleep(100);
      if (i === 99) assert.fail(`still ${again.run.published[0]!.status}`);
    }
  });

  test('a deliverable published by what it is: the file produced, by its name, into the Action (8 Dec 2026)', async () => {
    const type = invoiceType(f.manifest);
    const created = await f.gateway.call(proposeActionType, { body: { apiName: 'file_note', displayName: 'File a note', owningScopeId: f.cell.scopes['engineering']! } }, f.keyed(f.root));
    await f.gateway.call(publishActionTypeVersion, { params: { actionTypeId: created.id }, body: {
      ontologyVersionId: f.manifest.version.id, objectTypeId: type, properties: ['status'], parameters: [{ name: 'note', type: 'string', required: true }],
      rules: [{ kind: 'set_property', property: 'status', value: { parameter: 'note' } }], permittedConnections: [f.crm],
    } }, f.keyed(f.root));
    const filing = structuredClone(definition);
    filing.publish = [{ key: 'file', label: 'File the reconciliation', actionType: 'file_note', target: 'inv', parameters: { note: { kind: 'deliverable', deliverable: 'reconciliation', part: 'name' } } }];
    const made = await f.gateway.call(createSkill, { body: { name: 'Remittance, filed', procedure: '# Reconcile and file', definition: filing as never } }, f.keyed(f.member));
    assert.deepEqual(made.version.findings, []);
    const sent = await f.gateway.call(submitSkillVersion, { params: { skillId: made.skill.id, version: 1 }, body: { lockVersion: made.version.lockVersion } }, f.cell.as(f.member));
    await f.gateway.call(decideSkillVersion, { params: { skillId: made.skill.id, version: 1 }, body: { decision: 'approve', lockVersion: sent.lockVersion } }, f.cell.as(f.root));
    const started = await f.gateway.call(startWorkRun, {
      body: { skillId: made.skill.id, inputs: { remittance: { upload: { name: 'remittance.csv', contentBase64: Buffer.from('Invoice,Paid\ni1,120\n').toString('base64') } }, payer: { value: 'Acme Ltd' } } },
    }, f.keyed(f.member));
    const ready = await waitFor(started.id, 'review');
    const produced = await f.gateway.call(produceWorkRun, { params: { runId: started.id }, body: { lockVersion: ready.run.lockVersion } }, f.cell.as(f.member));
    const published = await f.gateway.call(publishWorkRun, { params: { runId: started.id }, body: { lockVersion: produced.lockVersion } }, f.cell.as(f.member));
    const p = published.published[0]!;
    assert.equal(p.reason, null, JSON.stringify(p));
    let m = await f.gateway.call(getMutation, { params: { mutationId: p.mutationId! } }, f.cell.as(f.member));
    for (let i = 0; i < 100 && m.preview === null; i += 1) {
      await sleep(100);
      m = await f.gateway.call(getMutation, { params: { mutationId: p.mutationId! } }, f.cell.as(f.member));
    }
    // What it proposes to write is the deliverable as produced, by its name in Files.
    const name = produced.deliverables.find((d) => d.key === 'reconciliation')!.name;
    assert.deepEqual(m.preview!.rows.filter((r) => r.field !== null).map((r) => r.proposed), [name]);
  });
});

describe('a skill as a folder (ENG-565)', () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const letter = zipFiles([
    ['[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types/>')],
    ['word/document.xml', Buffer.from(`<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:t>Paid by {{payer}}</w:t></w:r></w:p>`
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{items.invoice}}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>{{items.difference}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')],
  ]);
  const unzip = async (bytes: Buffer) => {
    const source = { size: bytes.length, read: async (a: number, b: number) => bytes.subarray(a, b) };
    const out = new Map<string, Buffer>();
    for await (const { entry, body } of zipContents(source, await zipEntries(source))) out.set(entry.name, body);
    return out;
  };

  test('exported from its approved version into Files, its template by its path; imported as a new draft of the importer\'s, the template kept and pointed at', async () => {
    const made = await f.gateway.call(createSkill, { body: { name: 'Remittance letters', description: 'A letter for each remittance', procedure: '# Write the letter\n\nOne line for each invoice paid.', definition: definition as never } }, f.keyed(f.member));
    const skillId = made.skill.id;
    // Only reviewed content leaves: a draft is not exported.
    await assert.rejects(f.gateway.call(exportSkillPackage, { params: { skillId }, body: {} }, f.keyed(f.member)), { code: 'workspace.skill_package_needs_approved' });
    const template = await f.gateway.call(addSkillFile, { params: { skillId }, body: { name: 'Remittance letter.docx', contentBase64: letter.toString('base64') } }, f.cell.as(f.member));
    const withLetter = { ...definition, deliverables: [...definition.deliverables, { key: 'letter', name: 'Letter', kind: 'document', template: template.id, values: [{ key: 'payer', from: { kind: 'value', input: 'payer' } }] }] };
    const saved = await f.gateway.call(saveSkillDraft, { params: { skillId }, body: { procedure: made.version.procedure, definition: withLetter as never, changeNote: 'With the letter', lockVersion: made.version.lockVersion } }, f.cell.as(f.member));
    assert.deepEqual(saved.findings, []);
    const submitted = await f.gateway.call(submitSkillVersion, { params: { skillId, version: 1 }, body: { lockVersion: saved.lockVersion } }, f.cell.as(f.member));
    await f.gateway.call(decideSkillVersion, { params: { skillId, version: 1 }, body: { decision: 'approve', lockVersion: submitted.lockVersion } }, f.cell.as(f.root));

    // Exported into Files as the member's own export, from the version people run.
    const exported = await f.gateway.call(exportSkillPackage, { params: { skillId }, body: {} }, f.keyed(f.member));
    assert.deepEqual([exported.file.name, exported.file.contentType, exported.version, exported.templates, exported.file.provenance?.sourceKind],
      ['Remittance letters.silo-skill.zip', 'application/zip', 1, 1, 'skill_package']);
    const zip = Buffer.from((await f.gateway.call(downloadFile, { params: { fileId: exported.file.id } }, f.cell.as(f.member))).content, 'base64');
    const parts = await unzip(zip);
    assert.deepEqual([...parts.keys()], ['remittance-letters/SKILL.md', 'remittance-letters/skill.json', 'remittance-letters/templates/Remittance letter.docx']);
    assert.equal(parts.get('remittance-letters/SKILL.md')!.toString(), '---\nname: "Remittance letters"\ndescription: "A letter for each remittance"\n---\n\n# Write the letter\n\nOne line for each invoice paid.\n');
    const json = parts.get('remittance-letters/skill.json')!.toString();
    const pkg = JSON.parse(json) as { format: string; version: number; changeNote: string; definition: { deliverables: { template?: string }[] }; templates: { path: string }[] };
    assert.deepEqual([pkg.format, pkg.version, pkg.changeNote, pkg.definition.deliverables[1]!.template, pkg.templates.map((t) => t.path)],
      ['silo-skill', 1, 'With the letter', 'templates/Remittance letter.docx', ['templates/Remittance letter.docx']]);
    assert.equal(json.includes(template.id), false, 'no file id of this organisation');
    assert.deepEqual(parts.get('remittance-letters/templates/Remittance letter.docx'), letter);

    // Imported by someone else: a new skill of theirs, a draft for another person to approve, its template its own.
    const imported = await f.gateway.call(importSkillPackage, { body: { contentBase64: zip.toString('base64'), name: 'Remittance letters (imported)' } }, f.keyed(f.root));
    assert.deepEqual([imported.skill.name, imported.skill.origin, imported.skill.ownerMembershipId, imported.skill.approvedVersion, imported.templates],
      ['Remittance letters (imported)', 'import', f.root.membershipId, null, 1]);
    assert.deepEqual([imported.version.state, imported.version.origin, imported.version.findings, imported.version.procedure, imported.version.changeNote],
      ['draft', 'import', [], '# Write the letter\n\nOne line for each invoice paid.', 'Imported from version 1 of Remittance letters: With the letter']);
    const files = await f.gateway.call(listSkillFiles, { params: { skillId: imported.skill.id } }, f.cell.as(f.root));
    assert.deepEqual(files.files.map((x) => [x.name, x.fields?.values]), [['Remittance letter.docx', ['payer']]]);
    const version = await f.gateway.call(getSkillVersion, { params: { skillId: imported.skill.id, version: 1 } }, f.cell.as(f.root));
    const pointed = (version.definition as { deliverables: { template?: string }[] }).deliverables[1]!.template;
    assert.equal(pointed, files.files[0]!.id);
    assert.notEqual(pointed, template.id);

    // A folder that is not whole, or not a folder at all, is refused, and nothing is made.
    const broken = zipFiles([['skill.json', Buffer.from(json.replace('"templates": [', '"templates": [{ "path": "templates/Gone.docx", "sha256": "' + '0'.repeat(64) + '" },'))]]);
    await assert.rejects(f.gateway.call(importSkillPackage, { body: { contentBase64: broken.toString('base64') } }, f.keyed(f.root)), { code: 'workspace.skill_package_invalid' });
    await assert.rejects(f.gateway.call(importSkillPackage, { body: { contentBase64: Buffer.from('not a zip').toString('base64') } }, f.keyed(f.root)), { code: 'workspace.skill_package_invalid' });
    const events = await f.cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' like 'skill_package_%' order by seq`, [f.cell.org]);
    assert.deepEqual(events.rows.map((e) => e.event), ['skill_package_exported', 'skill_package_imported']);
  });
});
