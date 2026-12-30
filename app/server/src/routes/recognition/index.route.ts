// recognition (spec 38): the noticing half of Silo. Generic detectors compute findings over
// the organisation's own ontology, thresholds learn only from organisation dispositions, a
// model may order findings but never decides one exists, and each person keeps Lenses.
// Association analysis states co-occurrence in fixed, non-causal language, and investigation
// asks four questions of the estate, naming what it cannot answer without Capture.

import {
  computeAssociations, designateOutcome, investigate, listAssociations, listOutcomes, revokeOutcome, startAssociations,
} from '../../contracts/recognition/association.contract.ts';
import {
  configureDetector, getRun, listConfigurations, listDetectors, runDetectors, runScan, startScan,
} from '../../contracts/recognition/detector.contract.ts';
import {
  dispositionFinding, explainScreeningFinding, getFinding, listFindings, listFindingsRaisedSince, listScanFindings, listObjectFindings, rankFindings,
  recordMyDisposition, removeMyDisposition,
} from '../../contracts/recognition/finding.contract.ts';
import {
  copyLens, createLens, listLenses, listLensShares, listSharedLenses, openLens, recordLensDisposition, revokeLensShare, shareLens, updateLens,
} from '../../contracts/recognition/lens.contract.ts';
import { recognitionController } from '../../controllers/recognition/recognition.controller.ts';
import { authoritiesController } from '../../controllers/recognition/authorities.controller.ts';
import { suggestFieldAuthorities } from '../../contracts/recognition/authority.contract.ts';
import { route } from '../../infra/http.infra.ts';
import * as cl from '../../contracts/recognition/clauseLibrary.contract.ts';
import { explainClauseFinding } from '../../contracts/recognition/finding.contract.ts';
import { clausesController } from '../../controllers/recognition/clauses.controller.ts';
import { defineService } from '../../infra/service.infra.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { recognitionJobs } from '../../services/recognition/jobs.service.ts';
import type { RecognitionDeps } from '../../services/recognition/deps.service.ts';

export const service = defineService({
  name: 'recognition',
  needs: { postgres: ['control'] },
  create(deps) {
    // Background work (4 Dec 2026): the scan and the associations, run by this service's worker as whoever asked.
    let worker: JobWorker | undefined;
    const recognition: RecognitionDeps = { databases: deps.databases, services: deps.services, logger: deps.logger, wake: () => worker?.wake() };
    worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, { service: 'recognition', handlers: recognitionJobs(recognition), concurrency: 2 });
    const c = recognitionController(recognition);
    const clauses = clausesController({ databases: deps.databases, services: deps.services, logger: deps.logger });
    const authorities = authoritiesController(recognition);
    return {
      workers: [worker],
      routes: [
        route(listDetectors, c.listDetectors), route(configureDetector, c.configureDetector), route(listConfigurations, c.listConfigurations),
        route(runDetectors, c.runDetectors), route(runScan, c.runScan), route(startScan, c.startScan), route(getRun, c.getRun),
        route(listFindings, c.listFindings), route(listFindingsRaisedSince, c.listFindingsRaisedSince), route(listScanFindings, c.listScanFindings), route(getFinding, c.getFinding), route(explainScreeningFinding, c.explainScreeningFinding), route(listObjectFindings, c.listObjectFindings),
        route(dispositionFinding, c.dispositionFinding), route(rankFindings, c.rankFindings),
        route(designateOutcome, c.designateOutcome), route(revokeOutcome, c.revokeOutcome), route(listOutcomes, c.listOutcomes),
        route(computeAssociations, c.computeAssociations), route(startAssociations, c.startAssociations), route(listAssociations, c.listAssociations), route(investigate, c.investigate),
        route(createLens, c.createLens), route(listLenses, c.listLenses), route(updateLens, c.updateLens),
        route(shareLens, c.shareLens), route(listLensShares, c.listLensShares), route(revokeLensShare, c.revokeLensShare),
        route(openLens, c.openLens), route(listSharedLenses, c.listSharedLenses), route(copyLens, c.copyLens),
        route(recordLensDisposition, c.recordLensDisposition), route(recordMyDisposition, c.recordMyDisposition), route(removeMyDisposition, c.removeMyDisposition),
        // D314: clause libraries, and clause findings explained.
        route(cl.listClauseLibraries, clauses.listClauseLibraries), route(cl.getClauseLibrary, clauses.getClauseLibrary),
        route(cl.createClauseLibrary, clauses.createClauseLibrary), route(cl.saveClauseLibrary, clauses.saveClauseLibrary),
        route(cl.archiveClauseLibrary, clauses.archiveClauseLibrary), route(explainClauseFinding, clauses.explainClauseFinding),
        // ENG-831: which system decides where a type's systems disagree.
        route(suggestFieldAuthorities, authorities.suggestFieldAuthorities),
      ],
    };
  },
});
