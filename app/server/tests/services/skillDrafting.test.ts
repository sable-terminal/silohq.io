// Silo writing and changing skills (8 Dec 2026, docs/siloWorkProgramme.doc.md J4, J5), against the stand-in model: a skill
// drafted from a description and a sample's headers; then a change asked for in words, made by Silo as a new draft from
// the skill as it is, with the request as its change note, never in a job's subject. Real processes: compile,
// model-gateway, metering, ontology, workspace.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { listMyBackgroundJobs } from '../../src/contracts/workspace/backgroundJob.contract.ts';
import { skillDefinition } from '../../src/contracts/workspace/skill.contract.ts';
import { askToChangeSkill, decideSkillVersion, draftSkill, getSkill, getSkillVersion, submitSkillVersion } from '../../src/contracts/workspace/work.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { sleep } from '../../src/utils/time.util.ts';
import { startRecognitionCell, SUPPLIERS, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
before(async () => {
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }, { definition: createWorkspaceService({}), name: 'workspace' }],
    { standInRoles: ['compile', 'compile_advanced'] });
});
after(async () => {
  await r?.close();
});

/** As a model answers it: every field the output schema lists, defaults written out. */
const definition = (fields: { key: string; label: string; property: string }[]) => skillDefinition.parse({
  schemaVersion: '1',
  inputs: [{ kind: 'table', key: 'list', label: 'Supplier list', required: true, columns: [{ key: 'supplier', header: 'Supplier', type: 'text', required: true }] }],
  items: { from: 'list', label: 'supplier' },
  lookups: [{ key: 'sup', label: 'The supplier', objectType: 'supplier', match: [{ property: 'name', field: 'supplier' }] }],
  fields: [
    { key: 'supplier', label: 'Supplier', type: 'text', required: true, source: { kind: 'column', column: 'supplier' } },
    ...fields.map((f) => ({ key: f.key, label: f.label, type: f.property === 'rating' ? 'number' : 'text', required: true, source: { kind: 'record', lookup: 'sup', property: f.property } })),
  ],
  checks: [], deliverables: [{ key: 'sheet', name: 'Supplier sheet', kind: 'spreadsheet', columns: ['supplier', ...fields.map((f) => f.key)] }],
}) as unknown as { fields: { key: string }[] };

async function settled(skillId: string): Promise<void> {
  for (let i = 0; i < 150; i += 1) {
    const jobs = (await r.gateway.call(listMyBackgroundJobs, {}, r.cell.as(r.root))).jobs.filter((j) => j.kind === 'skill_draft' && j.subject['skillId'] === skillId);
    if (jobs.length > 0 && jobs.every((j) => j.status !== 'queued' && j.status !== 'running')) {
      const failed = jobs.find((j) => j.status === 'failed');
      if (failed !== undefined) throw new Error(`${failed.failureCode}: ${failed.failureMessage}`);
      return;
    }
    await sleep(200);
  }
  throw new Error('Silo did not finish');
}

describe('Silo writes a skill, then changes it as asked', () => {
  let skillId: string;

  test('written from a description and a sample\'s headers, in names, no row sent', async () => {
    r.modelReplies.push({
      name: 'Supplier sheet', description: 'Each supplier on the list with its region.', procedure: '# Supplier sheet\n\nLook each supplier up and give its region.',
      definition: definition([{ key: 'region', label: 'Region', property: 'region' }]), questions: [], assumptions: ['Suppliers are matched on their name.'],
    });
    const sample = `Supplier\n${SUPPLIERS[0]!.name}\n${SUPPLIERS[1]!.name}\n`;
    const before = r.modelRequests.length;
    const made = await r.gateway.call(draftSkill, { body: {
      description: 'For each supplier on the list I look up where they are and write the sheet.',
      files: [{ name: 'list.csv', role: 'sample', contentBase64: Buffer.from(sample).toString('base64') }],
    } }, r.cell.as(r.root));
    skillId = made.skill.id;
    await settled(skillId);
    const asked = r.modelRequests.slice(before);
    assert.equal(asked.length, 1);
    const user = String(asked[0]!.body.messages[1].content);
    // The seed (in the documentation, as JSON text): the sample's header, never its rows.
    assert.ok(user.includes('\\"header\\":\\"Supplier\\"'), 'the sample\'s header');
    for (const s of SUPPLIERS.slice(0, 2)) assert.equal(user.includes(s.name), false, 'no row of the sample reaches the model');
    const read = await r.gateway.call(getSkill, { params: { skillId } }, r.cell.as(r.root));
    assert.deepEqual([read.skill.name, read.skill.origin, read.skill.open?.findings], ['Supplier sheet', 'silo', 0]);
    assert.deepEqual(read.usage, { runs: 0, decisions: [] });
    const v1 = await r.gateway.call(getSkillVersion, { params: { skillId, version: 1 } }, r.cell.as(r.root));
    assert.match(v1.procedure, /## What Silo assumed\n\n- Suppliers are matched on their name\./);
  });

  test('a change asked for in words: a new draft from the version in use, the request its change note, rewritten by Silo', async () => {
    const v1 = await r.gateway.call(getSkillVersion, { params: { skillId, version: 1 } }, r.cell.as(r.root));
    const sent = await r.gateway.call(submitSkillVersion, { params: { skillId, version: 1 }, body: { lockVersion: v1.lockVersion } }, r.cell.as(r.root));
    // In review: changed only once it is approved or returned.
    await assert.rejects(r.gateway.call(askToChangeSkill, { params: { skillId }, body: { request: 'Add the rating too.' } }, r.cell.as(r.root)), { code: 'workspace.skill_in_review' });
    await r.gateway.call(decideSkillVersion, { params: { skillId, version: 1 }, body: { decision: 'approve', lockVersion: sent.lockVersion } }, r.cell.as(r.editor));

    r.modelReplies.push({
      name: 'ignored', description: 'ignored', procedure: '# Supplier sheet\n\nLook each supplier up and give its region and rating.',
      definition: definition([{ key: 'region', label: 'Region', property: 'region' }, { key: 'rating', label: 'Rating', property: 'rating' }]), questions: [], assumptions: [],
    });
    const before = r.modelRequests.length;
    const asked = await r.gateway.call(askToChangeSkill, { params: { skillId }, body: { request: 'Add each supplier\'s rating as a column.' } }, r.cell.as(r.root));
    assert.deepEqual([asked.version.version, asked.version.state, asked.version.origin, asked.version.basedOn, asked.version.changeNote], [2, 'draft', 'improvement', 1, 'Add each supplier\'s rating as a column.']);
    // The job names the skill and the version; the words are kept with the version.
    const job = (await r.gateway.call(listMyBackgroundJobs, {}, r.cell.as(r.root))).jobs.find((j) => j.id === asked.jobId)!;
    assert.deepEqual(Object.keys(job.subject).sort(), ['change', 'effort', 'named', 'skillId']);
    await settled(skillId);

    const request = r.modelRequests.slice(before);
    assert.equal(request.length, 1);
    assert.match(String(request[0]!.body.messages[0].content), /This skill exists and people rely on it/);
    const user = String(request[0]!.body.messages[1].content);
    assert.match(user, /Add each supplier's rating as a column\./);
    assert.match(user, /The skill as it is: definition/);
    const v2 = await r.gateway.call(getSkillVersion, { params: { skillId, version: 2 } }, r.cell.as(r.root));
    assert.deepEqual([v2.state, v2.findings, v2.changeNote], ['draft', [], 'Add each supplier\'s rating as a column. (changed by Silo)']);
    assert.deepEqual((v2.definition as { fields: { key: string }[] }).fields.map((f) => f.key), ['supplier', 'region', 'rating']);
    // The name stays the owner's; version 1 stays in use until version 2 is approved.
    const read = await r.gateway.call(getSkill, { params: { skillId } }, r.cell.as(r.root));
    assert.deepEqual([read.skill.name, read.skill.approvedVersion, read.skill.open?.version], ['Supplier sheet', 1, 2]);
  });
});
