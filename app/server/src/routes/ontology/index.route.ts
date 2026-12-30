// ontology (spec Part IV): the organisation's one ontology. Elements authored on branches,
// derivation from connections' declared schemas, reviewed proposals merged into immutable
// versions, saved object sets, and the version manifest every reader of the ontology uses.

import { listFieldAliases, removeFieldAlias, setFieldAlias } from '../../contracts/ontology/fieldAlias.contract.ts';
import { rankObjectTypes } from '../../contracts/ontology/embedding.contract.ts';
import { putFunction, putInterface, putLinkType, putMetric, putObjectType, putSharedProperty } from '../../contracts/ontology/element.contract.ts';
import { getActiveVersion, getManifest, getVersionManifest, listVersions } from '../../contracts/ontology/manifest.contract.ts';
import { listPropertyMappings } from '../../contracts/ontology/mapping.contract.ts';
import { archiveObjectSet, getObjectSet, listObjectSets, saveObjectSet } from '../../contracts/ontology/objectSet.contract.ts';
import { deprecateElement, openRollback, retireElement, retireOwnTypes } from '../../contracts/ontology/lifecycle.contract.ts';
import { listFieldProfiles, profileConnection } from '../../contracts/ontology/profile.contract.ts';
import { answerSetupQuestion, listSetupQuestions } from '../../contracts/ontology/setup.contract.ts';
import {
  answerRelationshipQuestion, listStandingAnswers, withdrawStandingAnswer, forgetRelationshipLesson, decideRelationship, disputeRelationship, getRelationship, listRelationshipChains, listRelationshipQuestions, listRelationships,
  markRelationshipsStale, recordRelationshipChains, standRoutes,
  undoRelationshipChange, recordWrittenJoins, proveRelationships, retestRelationships,
} from '../../contracts/ontology/relationshipMap.contract.ts';
import { jobWorker } from '../../services/jobs/jobs.service.ts';
import { typesJob } from '../../services/ontology/derivation.service.ts';
import { relationshipTestsJob } from '../../services/ontology/relationshipMap.service.ts';
import { settleProvenLinks } from '../../services/ontology/setup.service.ts';
import {
  abandonBranch, approveProposal, confirmDecisions, getBranch, getBranchChanges, getProposal, listBranches, listProposals, mergeProposal,
  deriveAndApply, openBranch, proposeOwnElement, rebaseBranch, rejectProposal, startDerivation, startDeriveAndApply, submitProposal, withdrawProposal,
} from '../../contracts/ontology/proposal.contract.ts';
import { ontologyController } from '../../controllers/ontology/ontology.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService, type ServiceDefinition, type Worker } from '../../infra/service.infra.ts';
import type { OntologyDeps } from '../../services/ontology/deps.service.ts';
import { createRetirementReminders, type RetirementReminders } from '../../services/ontology/retirementNotices.service.ts';
import { REMINDER_SWEEP_MS, retirementReminderWorker } from '../../workers/ontology/retirementReminders.worker.ts';

export function createOntologyService(options: {
  now?: () => Date;
  /** Send due retirement reminders on a timer (default true); a test runs the sweep itself. */
  sweep?: boolean;
  /** A test's handle on the reminder sweep. */
  onReminders?: (reminders: RetirementReminders) => void;
  /** C.H.A.O.S: test links found in the background (default true); a test of validation on use turns it off. */
  relationshipTests?: boolean;
  /** ENG-799: a test's shorter waits for the follow-up passes of Silo's readings. */
  readingsRetryMs?: readonly number[];
} = {}): ServiceDefinition {
  return defineService({
    name: 'ontology',
    // redis-data holds the idempotency keys of the keyed operations.
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      const ontologyDeps: OntologyDeps = {
        databases: deps.databases, services: deps.services, logger: deps.logger, now: options.now, backgroundTests: options.relationshipTests ?? true,
        ...(options.readingsRetryMs === undefined ? {} : { readingsRetryMs: options.readingsRetryMs }),
      };
      // C.H.A.O.S (D441): links found are tested in the background, as the person who connected the system (CH-23).
      const tests = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, {
        service: 'ontology', handlers: [relationshipTestsJob(ontologyDeps, settleProvenLinks), typesJob(ontologyDeps)], concurrency: 2,
      });
      ontologyDeps.wakeJobs = () => tests.wake();
      const c = ontologyController(ontologyDeps);
      const reminders = createRetirementReminders(ontologyDeps);
      options.onReminders?.(reminders);
      const workers: Worker[] = [tests, ...(options.sweep === false ? [] : [retirementReminderWorker(reminders, REMINDER_SWEEP_MS, deps.logger)])];
      return {
        workers,
        routes: [
          route(getVersionManifest, c.getVersionManifest), route(getManifest, c.getManifest), route(getActiveVersion, c.getActiveVersion),
          route(listVersions, c.listVersions), route(listPropertyMappings, c.listPropertyMappings),
          route(setFieldAlias, c.setFieldAlias), route(removeFieldAlias, c.removeFieldAlias), route(listFieldAliases, c.listFieldAliases),
          route(putObjectType, c.putObjectType), route(putLinkType, c.putLinkType), route(putSharedProperty, c.putSharedProperty),
          route(putInterface, c.putInterface), route(putFunction, c.putFunction), route(putMetric, c.putMetric),
          route(openBranch, c.openBranch), route(listBranches, c.listBranches), route(getBranch, c.getBranch),
          route(getBranchChanges, c.getBranchChanges), route(abandonBranch, c.abandonBranch), route(rebaseBranch, c.rebaseBranch),
          route(submitProposal, c.submitProposal), route(listProposals, c.listProposals), route(getProposal, c.getProposal),
          route(approveProposal, c.approveProposal), route(rejectProposal, c.rejectProposal), route(withdrawProposal, c.withdrawProposal),
          route(mergeProposal, c.mergeProposal), route(proposeOwnElement, c.proposeOwnElement),
          route(startDerivation, c.startDerivation), route(deriveAndApply, c.deriveAndApply), route(startDeriveAndApply, c.startDeriveAndApply), route(confirmDecisions, c.confirmDecisions),
          route(profileConnection, c.profileConnection), route(listFieldProfiles, c.listFieldProfiles),
          route(listSetupQuestions, c.listSetupQuestions), route(answerSetupQuestion, c.answerSetupQuestion),
          route(deprecateElement, c.deprecateElement), route(retireElement, c.retireElement), route(retireOwnTypes, c.retireOwnTypes), route(openRollback, c.openRollback),
          route(saveObjectSet, c.saveObjectSet), route(listObjectSets, c.listObjectSets), route(getObjectSet, c.getObjectSet),
          route(archiveObjectSet, c.archiveObjectSet), route(rankObjectTypes, c.rankObjectTypes),
          // C.H.A.O.S (D441): where each inferred route stands, tested against its source records where asked.
          route(standRoutes, c.standRoutes), route(listRelationships, c.listRelationships), route(getRelationship, c.getRelationship),
          route(recordRelationshipChains, c.recordRelationshipChains), route(listRelationshipChains, c.listRelationshipChains),
          route(disputeRelationship, c.disputeRelationship), route(decideRelationship, c.decideRelationship),
          // Stage 12: links waiting on a person's word, asked about once per name.
          route(listRelationshipQuestions, c.listRelationshipQuestions), route(answerRelationshipQuestion, c.answerRelationshipQuestion),
          route(listStandingAnswers, c.listStandingAnswers), route(withdrawStandingAnswer, c.withdrawStandingAnswer), route(forgetRelationshipLesson, c.forgetRelationshipLesson),
          route(undoRelationshipChange, c.undoRelationshipChange), route(markRelationshipsStale, c.markRelationshipsStale),
          // Stage 7: joins already written down.
          route(recordWrittenJoins, c.recordWrittenJoins),
          // Stage 8: proof that can be re-run.
          route(proveRelationships, c.proveRelationships), route(retestRelationships, c.retestRelationships),
        ],
      };
    },
  });
}

export const service = createOntologyService();
