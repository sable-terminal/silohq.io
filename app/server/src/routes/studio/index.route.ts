// studio (spec 35): app definitions as data, validated on every save and every publish
// against the bound ontology version; drafts, review by someone other than the author,
// publication, rollback and archive; sharing on the saved-view model and publication to
// scopes; structural templates; and opening an app under the viewer's own permissions.
// No script runs in an app's page; a custom piece's code runs here, in the sandbox, over the viewer's rows, unless the
// organisation turned custom pieces off (ENG-569). Silo's AI
// drafts an app from a person's description, or changes a draft as they ask (8 Dec 2026), on this service's background
// worker, as the person who asked.

import {
  abandonAppBranch, compareAppVersions, listAppBranches, mergeAppBranch, openAppBranch, saveAppBranchDraft,
  listAppReleases, promoteAppRelease, rollBackAppRelease, exportAppPackage, importAppPackage,
  approveVersion, archiveApp, archiveAppTestFixture, copyApp, createApp, createAppTestFixture, getApp, getAppVersion, listApps, listAppShares, listTemplates, openApp, previewApp, publishToScope, returnVersion, runAppVariable, evaluateAppExpressions, appChartSteps, revokeAppShare, rollbackApp, saveDraft, shareApp, submitForReview, withdrawPublication, listPublications,
} from '../../contracts/studio/app.contract.ts';
import { createObjectViewLayout, getObjectViewLayout, listObjectViewLayouts } from '../../contracts/studio/layout.contract.ts';
import { studioController } from '../../controllers/studio/studio.controller.ts';
import { listInheritedApps, reviewInheritedApp, transferApps } from '../../contracts/studio/transfer.contract.ts';
import { askToChangeApp, draftApp, listAppDrafting, undoAppDrafting } from '../../contracts/studio/drafting.contract.ts';
import { renderAppPiece } from '../../contracts/studio/piece.contract.ts';
import { getStudioSettings, setCustomPieces } from '../../contracts/studio/settings.contract.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { draftingJob } from '../../services/studio/drafting.service.ts';
import type { StudioDeps } from '../../services/studio/deps.service.ts';

export const service = defineService({
  name: 'studio',
  // redis-data: idempotency keys of the keyed operations.
  needs: { postgres: ['control'], redis: ['data'] },
  create(deps) {
    let worker: JobWorker | undefined;
    const studio: StudioDeps = { databases: deps.databases, services: deps.services, logger: deps.logger, wake: () => worker?.wake() };
    // Drafting holds a model call for up to a few minutes: two at once per replica.
    worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, { service: 'studio', handlers: [draftingJob(studio)], concurrency: 2 });
    const c = studioController(studio);
    return {
      workers: [worker],
      routes: [
        route(draftApp, c.draftApp), route(askToChangeApp, c.askToChangeApp), route(listAppDrafting, c.listAppDrafting), route(undoAppDrafting, c.undoAppDrafting),
        route(renderAppPiece, c.renderAppPiece), route(getStudioSettings, c.getStudioSettings), route(setCustomPieces, c.setCustomPieces),
        route(transferApps, c.transferApps), route(listInheritedApps, c.listInheritedApps), route(reviewInheritedApp, c.reviewInheritedApp),
        route(createApp, c.createApp), route(listApps, c.listApps), route(getApp, c.getApp), route(getAppVersion, c.getAppVersion),
        route(saveDraft, c.saveDraft), route(submitForReview, c.submitForReview), route(approveVersion, c.approveVersion),
        route(listAppBranches, c.listAppBranches), route(openAppBranch, c.openAppBranch), route(saveAppBranchDraft, c.saveAppBranchDraft),
        route(compareAppVersions, c.compareAppVersions), route(mergeAppBranch, c.mergeAppBranch), route(abandonAppBranch, c.abandonAppBranch),
        route(exportAppPackage, c.exportAppPackage), route(importAppPackage, c.importAppPackage),
        route(listAppReleases, c.listAppReleases), route(promoteAppRelease, c.promoteAppRelease), route(rollBackAppRelease, c.rollBackAppRelease),
        route(returnVersion, c.returnVersion), route(rollbackApp, c.rollbackApp), route(archiveApp, c.archiveApp), route(copyApp, c.copyApp),
        route(openApp, c.openApp), route(runAppVariable, c.runAppVariable), route(evaluateAppExpressions, c.evaluateAppExpressions), route(appChartSteps, c.appChartSteps), route(shareApp, c.shareApp), route(revokeAppShare, c.revokeAppShare), route(listAppShares, c.listAppShares),
        route(publishToScope, c.publishToScope), route(withdrawPublication, c.withdrawPublication), route(listPublications, c.listPublications), route(listTemplates, c.listTemplates), route(previewApp, c.previewApp),
        route(createAppTestFixture, c.createAppTestFixture), route(archiveAppTestFixture, c.archiveAppTestFixture),
        route(createObjectViewLayout, c.createObjectViewLayout), route(getObjectViewLayout, c.getObjectViewLayout), route(listObjectViewLayouts, c.listObjectViewLayouts),
      ],
    };
  },
});
