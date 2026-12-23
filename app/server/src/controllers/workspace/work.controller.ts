// Skills and their runs (8 Dec 2026): contracts to the services, nothing more.

import type {
  addSkillFile, listSkillFiles, createSkill, exportSkillPackage, importSkillPackage, draftSkill, decideSkillVersion, decideWorkRun, getSkill, getSkillVersion, getWorkRun, listSkills, listWorkRuns, produceWorkRun, saveSkillDraft,
  startWorkRun, submitSkillVersion, keepRunAsTest, listSkillTests, runSkillTests, askToChangeSkill, publishWorkRun,
} from '../../contracts/workspace/work.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { WorkspaceDeps } from '../../services/workspace/deps.service.ts';
import * as skills from '../../services/workspace/skills.service.ts';
import { askToChangeSkill as askToChange, draftSkill as draft } from '../../services/workspace/skillDrafting.service.ts';
import * as packages from '../../services/workspace/skillPackage.service.ts';
import { getExport } from '../../contracts/files/file.contract.ts';

export function workController(deps: WorkspaceDeps) {
  return {
    listSkills: { handle: async (input, ctx) => ({ skills: await skills.listSkills(deps, ctx, input.query.limit) }) } satisfies RouteHandlers<typeof listSkills>,
    getSkill: { handle: (input, ctx) => skills.getSkill(deps, ctx, input.params.skillId) } satisfies RouteHandlers<typeof getSkill>,
    getSkillVersion: { handle: (input, ctx) => skills.getSkillVersion(deps, ctx, input.params.skillId, input.params.version) } satisfies RouteHandlers<typeof getSkillVersion>,
    createSkill: {
      handle: (input, ctx) => skills.createSkill(deps, ctx, input.body),
      resultRef: (out) => out.skill.id,
      replay: async (ref, ctx) => {
        const read = await skills.getSkill(deps, ctx, ref!);
        return { skill: read.skill, version: await skills.getSkillVersion(deps, ctx, ref!, 1) };
      },
    } satisfies RouteHandlers<typeof createSkill>,
    saveSkillDraft: { handle: (input, ctx) => skills.saveSkillDraft(deps, ctx, input.params.skillId, input.body) } satisfies RouteHandlers<typeof saveSkillDraft>,
    submitSkillVersion: {
      handle: (input, ctx) => skills.submitSkillVersion(deps, ctx, input.params.skillId, input.params.version, input.body.lockVersion),
    } satisfies RouteHandlers<typeof submitSkillVersion>,
    decideSkillVersion: {
      handle: (input, ctx) => skills.decideSkillVersion(deps, ctx, input.params.skillId, input.params.version, input.body.decision, input.body.lockVersion),
    } satisfies RouteHandlers<typeof decideSkillVersion>,
    draftSkill: { handle: (input, ctx) => draft(deps, ctx, input.body) } satisfies RouteHandlers<typeof draftSkill>,
    addSkillFile: { handle: (input, ctx) => skills.addSkillFile(deps, ctx, input.params.skillId, input.body) } satisfies RouteHandlers<typeof addSkillFile>,
    listSkillFiles: { handle: async (input, ctx) => ({ files: await skills.listSkillFiles(deps, ctx, input.params.skillId) }) } satisfies RouteHandlers<typeof listSkillFiles>,
    // A skill as a folder (ENG-565).
    exportSkillPackage: {
      handle: (input, ctx) => packages.exportSkillPackage(deps, ctx, input.params.skillId, input.body),
      resultRef: (out) => `${out.file.id}.${out.version}.${out.templates}`,
      // A retry: the file the first request made, as its maker sees it now.
      async replay(ref, ctx) {
        const [fileId, version, templates] = (ref ?? '').split('.');
        const file = await deps.services.call(getExport, { params: { fileId: fileId! } }, { request: ctx.request, correlationId: ctx.correlationId });
        return { file, version: Number(version), templates: Number(templates) };
      },
    } satisfies RouteHandlers<typeof exportSkillPackage>,
    importSkillPackage: {
      handle: (input, ctx) => packages.importSkillPackage(deps, ctx, input.body),
      resultRef: (out) => `${out.skill.id}.${out.templates}`,
      // A retry: the skill the first made.
      async replay(ref, ctx) {
        const [skillId, templates] = (ref ?? '').split('.');
        const read = await skills.getSkill(deps, ctx, skillId!);
        return { skill: read.skill, version: await skills.getSkillVersion(deps, ctx, skillId!, 1), templates: Number(templates) };
      },
    } satisfies RouteHandlers<typeof importSkillPackage>,
    startWorkRun: {
      handle: (input, ctx) => skills.startWorkRun(deps, ctx, input.body),
      resultRef: (out) => out.id,
      replay: async (ref, ctx) => (await skills.getWorkRun(deps, ctx, ref!)).run,
    } satisfies RouteHandlers<typeof startWorkRun>,
    listWorkRuns: { handle: async (input, ctx) => ({ runs: await skills.listWorkRuns(deps, ctx, input.query.limit) }) } satisfies RouteHandlers<typeof listWorkRuns>,
    getWorkRun: { handle: (input, ctx) => skills.getWorkRun(deps, ctx, input.params.runId) as never } satisfies RouteHandlers<typeof getWorkRun>,
    decideWorkRun: { handle: (input, ctx) => skills.decideWorkRun(deps, ctx, input.params.runId, input.body) } satisfies RouteHandlers<typeof decideWorkRun>,
    produceWorkRun: { handle: (input, ctx) => skills.produceWorkRun(deps, ctx, input.params.runId, input.body) } satisfies RouteHandlers<typeof produceWorkRun>,
    keepRunAsTest: { handle: (input, ctx) => skills.keepRunAsTest(deps, ctx, input.params.runId, input.body.name) } satisfies RouteHandlers<typeof keepRunAsTest>,
    listSkillTests: { handle: async (input, ctx) => ({ tests: await skills.listSkillTests(deps, ctx, input.params.skillId, input.params.version) }) } satisfies RouteHandlers<typeof listSkillTests>,
    publishWorkRun: { handle: (input, ctx) => skills.publishWorkRun(deps, ctx, input.params.runId, input.body) } satisfies RouteHandlers<typeof publishWorkRun>,
    askToChangeSkill: { handle: (input, ctx) => askToChange(deps, ctx, input.params.skillId, input.body) } satisfies RouteHandlers<typeof askToChangeSkill>,
    runSkillTests: { handle: async (input, ctx) => ({ started: await skills.runSkillTests(deps, ctx, input.params.skillId, input.params.version) }) } satisfies RouteHandlers<typeof runSkillTests>,
  };
}
