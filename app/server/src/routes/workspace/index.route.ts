// workspace (spec 33, 37): the person's shell (preferences, Home marker, favourites), the
// organisation's terminology skins, and saved views: private by default, shared within the
// sharing policy, re-run under the opener's own access, favourited onto a dashboard, and
// transferred to the admin above a removed member.

import * as wk from '../../contracts/workspace/work.contract.ts';
import { workController } from '../../controllers/workspace/work.controller.ts';
import { workRunJob } from '../../services/workspace/skills.service.ts';
import { skillDraftJob } from '../../services/workspace/skillDrafting.service.ts';
import { pipelineUpdatesJob } from '../../services/workspace/pipelineUpdates.service.ts';
import { cancelBackgroundJob, listMyBackgroundJobs, readBackgroundJob } from '../../contracts/workspace/backgroundJob.contract.ts';
import { recordWorkspaceInteraction } from '../../contracts/workspace/interaction.contract.ts';
import {
  addFavourite, followResource, getPreferences, listFollows, readBriefing, readRail, unfollowResource, listFavourites, listTerminologySkins, markHomeSeen, removeFavourite, setTerminologySkin,
  supersedeTerminologySkin, updatePreferences, listShortcuts, addShortcut, updateShortcut, removeShortcut,
} from '../../contracts/workspace/shell.contract.ts';
import {
  getSharingPolicy, listShares, revokeShare, setOrganisationSharingPolicy, setScopeSharingPolicy, shareView,
} from '../../contracts/workspace/sharing.contract.ts';
import { listInheritedViews, reviewInheritedView, transferViews } from '../../contracts/workspace/transfer.contract.ts';
import {
  archiveView, copyView, exportDashboard, favouriteView, getDashboard, listViews, moveTile, openView, renameView, runView, saveView, unfavouriteView,
} from '../../contracts/workspace/view.contract.ts';
import * as wb from '../../contracts/workspace/workbook.contract.ts';
import * as rp from '../../contracts/workspace/report.contract.ts';
import * as pr from '../../contracts/workspace/process.contract.ts';
import * as pl from '../../contracts/workspace/pipeline.contract.ts';
import * as rg from '../../contracts/workspace/registry.contract.ts';
import { computeDocument } from '../../contracts/workspace/compute.contract.ts';
import * as mc from '../../contracts/workspace/metrology.contract.ts';
import { metrologyController } from '../../controllers/workspace/metrology.controller.ts';
import * as ag from '../../contracts/workspace/aiAgent.contract.ts';
import * as nbc from '../../contracts/workspace/notebook.contract.ts';
import * as anc from '../../contracts/workspace/analysis.contract.ts';
import * as mlc from '../../contracts/workspace/mlModel.contract.ts';
import * as fe from '../../contracts/workspace/functionEval.contract.ts';
import * as tf from '../../contracts/workspace/textFinding.contract.ts';
import * as ps from '../../contracts/workspace/personalSource.contract.ts';
import { workspaceController } from '../../controllers/workspace/workspace.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { jobWorker } from '../../services/jobs/jobs.service.ts';
import { textFindingJobs } from '../../services/workspace/textFindings.service.ts';
import { ownDocumentJobs } from '../../services/workspace/personalSources.service.ts';
import { trainingJob } from '../../services/workspace/mlModels.service.ts';
import { evalRunJob } from '../../services/workspace/functionEvals.service.ts';
import { exportJob } from '../../services/workspace/exports.service.ts';
import { startExport } from '../../contracts/workspace/exportJob.contract.ts';
import type { WorkspaceDeps } from '../../services/workspace/deps.service.ts';
import { pipelineDueWorker } from '../../workers/workspace/pipelineDue.worker.ts';
import { createContractEngine } from '../../services/workspace/contractEngine.service.ts';
import type { QueryEngine } from '../../services/workspace/queryEngine.service.ts';

export interface WorkspaceOptions {
  engine?: QueryEngine;
  /** The pipeline schedules' due sweep (D241); on by default. */
  sweep?: boolean;
  /** How often the sweep looks; default 15 seconds. */
  sweepTickMs?: number;
  now?: () => number;
  /** D384: rows' text an AI step has Silo's AI read in one run, at most (default 2,000); the rest in later runs. */
  extractRowsPerRun?: number;
  /** D400: keep what a system's text holds without asking (default: in a commercial cell). */
  keepsFoundTables?: boolean;
}

export function createWorkspaceService(options: WorkspaceOptions = {}) {
  return defineService({
    name: 'workspace',
    // redis-data: idempotency keys of the keyed operations, and each view's last result reference.
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      const workspace: WorkspaceDeps = {
        databases: deps.databases, services: deps.services, data: deps.redis.data!, logger: deps.logger,
        engine: options.engine ?? createContractEngine(deps.services),
        // D400: in a commercial cell, what a system's text holds is kept as a table without anyone asking (Siloes on).
        keepsFoundTables: options.keepsFoundTables ?? deps.config.cell.kind === 'commercial',
        ...(options.extractRowsPerRun === undefined ? {} : { extractRowsPerRun: options.extractRowsPerRun }),
      };
      // Background work (4 Dec 2026): what a system's text holds found and kept after the request returns, as whoever asked.
      const jobs = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, {
        service: 'workspace', handlers: [...textFindingJobs(workspace), ...ownDocumentJobs(workspace), trainingJob(workspace), evalRunJob(workspace), exportJob(workspace), workRunJob(workspace), skillDraftJob(workspace), pipelineUpdatesJob(workspace)], concurrency: 4,
      });
      workspace.wake = () => jobs.wake();
      const c = workspaceController(workspace);
      const metrology = metrologyController(workspace);
      // Skills and their runs (8 Dec 2026).
      const work = workController(workspace);
      const workers = [jobs, ...(options.sweep === false ? []
        : [pipelineDueWorker(workspace, { tickMs: options.sweepTickMs ?? 15_000, batch: 20, concurrency: 2, now: options.now ?? Date.now })])];
      return {
        workers,
        routes: [
          route(recordWorkspaceInteraction, c.recordWorkspaceInteraction),
          route(wk.listSkills, work.listSkills), route(wk.getSkill, work.getSkill), route(wk.getSkillVersion, work.getSkillVersion), route(wk.createSkill, work.createSkill),
          route(wk.saveSkillDraft, work.saveSkillDraft), route(wk.submitSkillVersion, work.submitSkillVersion), route(wk.decideSkillVersion, work.decideSkillVersion),
          route(wk.draftSkill, work.draftSkill), route(wk.addSkillFile, work.addSkillFile), route(wk.listSkillFiles, work.listSkillFiles),
          route(wk.exportSkillPackage, work.exportSkillPackage), route(wk.importSkillPackage, work.importSkillPackage),
          route(wk.startWorkRun, work.startWorkRun), route(wk.listWorkRuns, work.listWorkRuns), route(wk.getWorkRun, work.getWorkRun),
          route(wk.decideWorkRun, work.decideWorkRun), route(wk.produceWorkRun, work.produceWorkRun),
          route(wk.keepRunAsTest, work.keepRunAsTest), route(wk.listSkillTests, work.listSkillTests), route(wk.runSkillTests, work.runSkillTests), route(wk.askToChangeSkill, work.askToChangeSkill), route(wk.publishWorkRun, work.publishWorkRun),
          route(wb.createWorkbook, c.createWorkbook), route(wb.listWorkbooks, c.listWorkbooks), route(wb.getWorkbook, c.getWorkbook),
          route(wb.saveWorkbook, c.saveWorkbook), route(wb.readWorkbookRanges, c.readWorkbookRanges), route(wb.copyWorkbook, c.copyWorkbook), route(wb.writeAskWorkbook, c.writeAskWorkbook),
          route(wb.archiveWorkbook, c.archiveWorkbook), route(wb.shareWorkbook, c.shareWorkbook), route(wb.revokeWorkbookShare, c.revokeWorkbookShare),
          route(wb.listWorkbookShares, c.listWorkbookShares), route(wb.exportWorkbook, c.exportWorkbook),
          route(rp.createReport, c.createReport), route(rp.listReports, c.listReports), route(rp.getReport, c.getReport), route(rp.saveReport, c.saveReport),
          route(rp.readReportBlocks, c.readReportBlocks), route(rp.copyReport, c.copyReport), route(rp.writeAskReport, c.writeAskReport), route(rp.archiveReport, c.archiveReport), route(rp.shareReport, c.shareReport),
          route(rp.revokeReportShare, c.revokeReportShare), route(rp.listReportShares, c.listReportShares), route(rp.exportReport, c.exportReport),
          route(pr.createProcess, c.createProcess), route(pr.listProcesses, c.listProcesses), route(pr.getProcess, c.getProcess), route(pr.saveProcess, c.saveProcess),
          route(pr.readProcessAnalysis, c.readProcessAnalysis), route(pr.copyProcess, c.copyProcess), route(pr.archiveProcess, c.archiveProcess),
          route(pr.shareProcess, c.shareProcess), route(pr.revokeProcessShare, c.revokeProcessShare), route(pr.listProcessShares, c.listProcessShares),
          route(pr.exportProcess, c.exportProcess),
          // D315: measurement plans and runs.
          route(mc.createMeasurementPlan, metrology.createMeasurementPlan), route(mc.listMeasurementPlans, metrology.listMeasurementPlans),
          route(mc.getMeasurementPlan, metrology.getMeasurementPlan), route(mc.saveMeasurementPlan, metrology.saveMeasurementPlan),
          route(mc.archiveMeasurementPlan, metrology.archiveMeasurementPlan), route(mc.runMeasurement, metrology.runMeasurement),
          route(mc.listMeasurementRuns, metrology.listMeasurementRuns), route(mc.readMeasurementView, metrology.readMeasurementView),
          // ENG-622: the capability registry.
          route(rg.searchBlocks, c.searchBlocks), route(rg.getBlock, c.getBlock), route(rg.publishBlock, c.publishBlock), route(rg.publishBlockVersion, c.publishBlockVersion),
          route(rg.archiveBlock, c.archiveBlock), route(rg.runBlock, c.runBlock), route(rg.testBlock, c.testBlock), route(rg.checkComposition, c.checkComposition),
          // ENG-625: Ask's computations.
          route(computeDocument, c.computeDocument),
          route(pl.createPipeline, c.createPipeline), route(pl.listPipelines, c.listPipelines), route(pl.getPipeline, c.getPipeline), route(pl.savePipeline, c.savePipeline),
          route(pl.listPipelineVersions, c.listPipelineVersions), route(pl.getPipelineVersion, c.getPipelineVersion), route(pl.restorePipelineVersion, c.restorePipelineVersion),
          route(pl.listPipelineUpdates, c.listPipelineUpdates), route(pl.checkPipelineUpdate, c.checkPipelineUpdate), route(pl.decidePipelineUpdate, c.decidePipelineUpdate),
          route(pl.setPipelineUpdateLimits, c.setPipelineUpdateLimits), route(pl.relationshipsChanged, c.relationshipsChanged),
          route(pl.locatePipelineNotice, c.locatePipelineNotice),
          route(pl.previewPipeline, c.previewPipeline), route(pl.previewPipelineDocument, c.previewPipelineDocument), route(pl.stagePipelinePlan, c.stagePipelinePlan), route(pl.runPipeline, c.runPipeline), route(pl.makePipelineTable, c.makePipelineTable), route(pl.listPipelineRuns, c.listPipelineRuns), route(pl.getPipelineRun, c.getPipelineRun),
          route(pl.archivePipeline, c.archivePipeline),
          route(pl.setPipelineSchedule, c.setPipelineSchedule), route(pl.removePipelineSchedule, c.removePipelineSchedule), route(pl.resumePipelineSchedule, c.resumePipelineSchedule),
          // D391: evaluations of AI functions.
          route(fe.createFunctionEval, c.createFunctionEval), route(fe.listFunctionEvals, c.listFunctionEvals), route(fe.getFunctionEval, c.getFunctionEval),
          route(fe.addFunctionEvalCase, c.addFunctionEvalCase), route(fe.removeFunctionEvalCase, c.removeFunctionEvalCase), route(fe.runFunctionEval, c.runFunctionEval), route(fe.startFunctionEvalRun, c.startFunctionEvalRun),
          route(tf.findTextTables, c.findTextTables), route(tf.listTextFindings, c.listTextFindings), route(tf.keepTextFinding, c.keepTextFinding), route(tf.declineTextFinding, c.declineTextFinding),
          route(tf.startTextFindings, c.startTextFindings), route(tf.startKeepTextFinding, c.startKeepTextFinding),
          route(ps.addMyFile, c.addMyFile), route(ps.replaceMyFile, c.replaceMyFile), route(ps.listMySources, c.listMySources), route(ps.removeMySource, c.removeMySource),
          route(ps.listPersonalProviders, c.listPersonalProviders), route(ps.allowPersonalProvider, c.allowPersonalProvider),
          route(ps.listMyOwnableConnections, c.listMyOwnableConnections), route(ps.makeConnectionMine, c.makeConnectionMine),
          route(ps.shareMySource, c.shareMySource), route(ps.unshareMySource, c.unshareMySource),
          route(ps.giveMySource, c.giveMySource), route(ps.completeOwnGift, c.completeOwnGift),
          route(fe.getFunctionEvalRun, c.getFunctionEvalRun), route(fe.archiveFunctionEval, c.archiveFunctionEval),
          route(ag.createAiAgent, c.createAiAgent), route(ag.listAiAgents, c.listAiAgents), route(ag.getAiAgent, c.getAiAgent), route(ag.saveAiAgent, c.saveAiAgent),
          route(ag.copyAiAgent, c.copyAiAgent), route(ag.archiveAiAgent, c.archiveAiAgent), route(ag.shareAiAgent, c.shareAiAgent),
          route(ag.revokeAiAgentShare, c.revokeAiAgentShare), route(ag.listAiAgentShares, c.listAiAgentShares),
          route(nbc.createNotebook, c.createNotebook), route(nbc.listNotebooks, c.listNotebooks), route(nbc.getNotebook, c.getNotebook), route(nbc.saveNotebook, c.saveNotebook),
          route(nbc.askNotebookQuestion, c.askNotebookQuestion), route(nbc.runNotebook, c.runNotebook), route(nbc.copyNotebook, c.copyNotebook), route(nbc.writeAskNotebook, c.writeAskNotebook),
          route(nbc.archiveNotebook, c.archiveNotebook), route(nbc.shareNotebook, c.shareNotebook), route(nbc.revokeNotebookShare, c.revokeNotebookShare),
          route(nbc.listNotebookShares, c.listNotebookShares), route(nbc.exportNotebook, c.exportNotebook),
          route(mlc.createMlModel, c.createMlModel), route(mlc.listMlModels, c.listMlModels), route(mlc.getMlModel, c.getMlModel), route(mlc.saveMlModel, c.saveMlModel),
          route(mlc.trainMlModel, c.trainMlModel), route(mlc.startMlTraining, c.startMlTraining), route(mlc.listMlModelVersions, c.listMlModelVersions), route(mlc.getMlModelVersion, c.getMlModelVersion),
          route(mlc.publishMlModelVersion, c.publishMlModelVersion), route(mlc.predictMlModel, c.predictMlModel), route(mlc.predictMlModelForCron, c.predictMlModelForCron), route(mlc.archiveMlModel, c.archiveMlModel),
          route(mlc.shareMlModel, c.shareMlModel), route(mlc.revokeMlModelShare, c.revokeMlModelShare), route(mlc.listMlModelShares, c.listMlModelShares),
          route(saveView, c.saveView), route(listViews, c.listViews), route(openView, c.openView), route(renameView, c.renameView),
          route(archiveView, c.archiveView), route(favouriteView, c.favouriteView), route(unfavouriteView, c.unfavouriteView),
          route(runView, c.runView), route(copyView, c.copyView), route(getDashboard, c.getDashboard), route(exportDashboard, c.exportDashboard), route(moveTile, c.moveTile),
          route(anc.createAnalysis, c.createAnalysis), route(anc.createAnalysisFromTurn, c.createAnalysisFromTurn), route(anc.createAnalysisFromAppChart, c.createAnalysisFromAppChart), route(anc.readAnalysis, c.readAnalysis), route(anc.runAnalysis, c.runAnalysis),
          route(shareView, c.shareView), route(revokeShare, c.revokeShare), route(listShares, c.listShares),
          route(getSharingPolicy, c.getSharingPolicy), route(setOrganisationSharingPolicy, c.setOrganisationSharingPolicy),
          route(setScopeSharingPolicy, c.setScopeSharingPolicy),
          route(transferViews, c.transferViews), route(listInheritedViews, c.listInheritedViews), route(reviewInheritedView, c.reviewInheritedView),
          route(getPreferences, c.getPreferences), route(readRail, c.readRail), route(readBriefing, c.readBriefing),
          route(followResource, c.followResource), route(unfollowResource, c.unfollowResource), route(listFollows, c.listFollows), route(listMyBackgroundJobs, c.listMyBackgroundJobs), route(startExport, c.startExport), route(readBackgroundJob, c.readBackgroundJob), route(cancelBackgroundJob, c.cancelBackgroundJob), route(updatePreferences, c.updatePreferences), route(markHomeSeen, c.markHomeSeen),
          route(listFavourites, c.listFavourites), route(addFavourite, c.addFavourite), route(removeFavourite, c.removeFavourite),
          route(listShortcuts, c.listShortcuts), route(addShortcut, c.addShortcut), route(updateShortcut, c.updateShortcut), route(removeShortcut, c.removeShortcut),
          route(listTerminologySkins, c.listTerminologySkins), route(setTerminologySkin, c.setTerminologySkin),
          route(supersedeTerminologySkin, c.supersedeTerminologySkin),
        ],
      };
    },
  });
}

export const service = createWorkspaceService();
