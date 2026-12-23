// Skills and their runs in the product (8 Dec 2026; docs/siloWorkProgramme.doc.md). Writing, trying and running skills
// needs skill.save; approving a version, skill.approve (never one's own: workspace decides). A run is its owner's own
// record: workspace scopes each read and change to the member the gateway puts in the context.

import * as wk from '../workspace/work.contract.ts';
import { definePublicRoute, type PublicRoute } from './publicRoute.contract.ts';

const save = { permission: 'skill.save' };

export const listSkills = definePublicRoute({
  name: 'listSkills', method: 'GET', path: '/skills', session: 'complete', permission: save,
  query: wk.listSkills.query, response: wk.listSkills.response, forwards: wk.listSkills, call: (input) => ({ query: input.query }), reply: (output) => output,
});
export const getSkill = definePublicRoute({
  name: 'getSkill', method: 'GET', path: '/skills/:skillId', session: 'complete', permission: save,
  params: wk.getSkill.params, response: wk.getSkill.response, forwards: wk.getSkill, call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const getSkillVersion = definePublicRoute({
  name: 'getSkillVersion', method: 'GET', path: '/skills/:skillId/versions/:version', session: 'complete', permission: save,
  params: wk.getSkillVersion.params, response: wk.getSkillVersion.response, forwards: wk.getSkillVersion, call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const createSkill = definePublicRoute({
  name: 'createSkill', method: 'POST', path: '/skills', session: 'complete', permission: save,
  body: wk.createSkill.body, response: wk.createSkill.response, status: 201, forwards: wk.createSkill, call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const saveSkillDraft = definePublicRoute({
  name: 'saveSkillDraft', method: 'PUT', path: '/skills/:skillId/draft', session: 'complete', permission: save,
  params: wk.saveSkillDraft.params, body: wk.saveSkillDraft.body, response: wk.saveSkillDraft.response, forwards: wk.saveSkillDraft,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const submitSkillVersion = definePublicRoute({
  name: 'submitSkillVersion', method: 'POST', path: '/skills/:skillId/versions/:version/submission', session: 'complete', permission: save,
  params: wk.submitSkillVersion.params, body: wk.submitSkillVersion.body, response: wk.submitSkillVersion.response, forwards: wk.submitSkillVersion,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const decideSkillVersion = definePublicRoute({
  name: 'decideSkillVersion', method: 'POST', path: '/skills/:skillId/versions/:version/decision', session: 'complete', permission: { permission: 'skill.approve' },
  params: wk.decideSkillVersion.params, body: wk.decideSkillVersion.body, response: wk.decideSkillVersion.response, forwards: wk.decideSkillVersion,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const draftSkill = definePublicRoute({
  name: 'draftSkill', method: 'POST', path: '/skill-drafts', session: 'complete', permission: save,
  body: wk.draftSkill.body, response: wk.draftSkill.response, status: 201, forwards: wk.draftSkill, maxBodyBytes: 40 * 1024 * 1024,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const addSkillFile = definePublicRoute({
  name: 'addSkillFile', method: 'POST', path: '/skills/:skillId/files', session: 'complete', permission: save,
  params: wk.addSkillFile.params, body: wk.addSkillFile.body, response: wk.addSkillFile.response, status: 201, forwards: wk.addSkillFile,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const listSkillFiles = definePublicRoute({
  name: 'listSkillFiles', method: 'GET', path: '/skills/:skillId/files', session: 'complete', permission: save,
  params: wk.listSkillFiles.params, response: wk.listSkillFiles.response, forwards: wk.listSkillFiles, call: (input) => ({ params: input.params }), reply: (output) => output,
});
// A skill as a folder (ENG-565): exported from an approved version into Files (Files checks file.export); imported as a
// new skill of the importer's.
export const exportSkillPackage = definePublicRoute({
  name: 'exportSkillPackage', method: 'POST', path: '/skills/:skillId/packages', session: 'complete', permission: save,
  params: wk.exportSkillPackage.params, body: wk.exportSkillPackage.body, response: wk.exportSkillPackage.response, status: 201,
  forwards: wk.exportSkillPackage, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const importSkillPackage = definePublicRoute({
  name: 'importSkillPackage', method: 'POST', path: '/skill-packages', session: 'complete', permission: save,
  body: wk.importSkillPackage.body, response: wk.importSkillPackage.response, status: 201, forwards: wk.importSkillPackage,
  maxBodyBytes: 40 * 1024 * 1024, call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const startWorkRun = definePublicRoute({
  name: 'startWorkRun', method: 'POST', path: '/work-runs', session: 'complete', permission: save,
  body: wk.startWorkRun.body, response: wk.startWorkRun.response, status: 201, forwards: wk.startWorkRun, call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const listWorkRuns = definePublicRoute({
  name: 'listWorkRuns', method: 'GET', path: '/work-runs', session: 'complete', ownRecords: true,
  query: wk.listWorkRuns.query, response: wk.listWorkRuns.response, forwards: wk.listWorkRuns, call: (input) => ({ query: input.query }), reply: (output) => output,
});
export const getWorkRun = definePublicRoute({
  name: 'getWorkRun', method: 'GET', path: '/work-runs/:runId', session: 'complete', ownRecords: true,
  params: wk.getWorkRun.params, response: wk.getWorkRun.response, forwards: wk.getWorkRun, call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const decideWorkRun = definePublicRoute({
  name: 'decideWorkRun', method: 'POST', path: '/work-runs/:runId/decisions', session: 'complete', permission: save,
  params: wk.decideWorkRun.params, body: wk.decideWorkRun.body, response: wk.decideWorkRun.response, forwards: wk.decideWorkRun,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const produceWorkRun = definePublicRoute({
  name: 'produceWorkRun', method: 'POST', path: '/work-runs/:runId/production', session: 'complete', permission: save,
  params: wk.produceWorkRun.params, body: wk.produceWorkRun.body, response: wk.produceWorkRun.response, forwards: wk.produceWorkRun,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const keepRunAsTest = definePublicRoute({
  name: 'keepRunAsTest', method: 'POST', path: '/work-runs/:runId/test-case', session: 'complete', permission: save,
  params: wk.keepRunAsTest.params, body: wk.keepRunAsTest.body, response: wk.keepRunAsTest.response, status: 201, forwards: wk.keepRunAsTest,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const listSkillTests = definePublicRoute({
  name: 'listSkillTests', method: 'GET', path: '/skills/:skillId/versions/:version/tests', session: 'complete', permission: save,
  params: wk.listSkillTests.params, response: wk.listSkillTests.response, forwards: wk.listSkillTests, call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const runSkillTests = definePublicRoute({
  name: 'runSkillTests', method: 'POST', path: '/skills/:skillId/versions/:version/test-runs', session: 'complete', permission: save,
  params: wk.runSkillTests.params, body: wk.runSkillTests.body, response: wk.runSkillTests.response, forwards: wk.runSkillTests,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const askToChangeSkill = definePublicRoute({
  name: 'askToChangeSkill', method: 'POST', path: '/skills/:skillId/change-requests', session: 'complete', permission: save,
  params: wk.askToChangeSkill.params, body: wk.askToChangeSkill.body, response: wk.askToChangeSkill.response, status: 201, forwards: wk.askToChangeSkill,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const publishWorkRun = definePublicRoute({
  name: 'publishWorkRun', method: 'POST', path: '/work-runs/:runId/publication', session: 'complete', permission: save,
  params: wk.publishWorkRun.params, body: wk.publishWorkRun.body, response: wk.publishWorkRun.response, forwards: wk.publishWorkRun,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const WORK_ROUTES: readonly PublicRoute[] = [
  listSkills, getSkill, getSkillVersion, createSkill, saveSkillDraft, submitSkillVersion, decideSkillVersion, draftSkill, addSkillFile, listSkillFiles,
  exportSkillPackage, importSkillPackage,
  startWorkRun, listWorkRuns, getWorkRun, decideWorkRun, produceWorkRun, keepRunAsTest, listSkillTests, runSkillTests, askToChangeSkill, publishWorkRun,
];
