// ask (spec 36): the AI assistant over the ontology. Private threads scoped to the page
// they were opened from; each turn a compile and, for a plan, an execution under the
// asker's own access; an answer, a refusal or a clarification, all finished replies.

import { listAskThreadShares, listSharedAskThreads, readSharedAskThread, revokeAskThreadShare, runSharedAskTurn, shareAskThread } from '../../contracts/ask/share.contract.ts';
import { keepAskTurnChange,
  archiveThread, askQuestion, createThread, getThread, readTurnValues, listThreads, renameThread, readAskProgress, readAskWebPolicy, rerunTurn, recomputeTurn, draftTurnTable, listTurnBehind, setAskWebPolicy, setAskWebScopePolicy, widenThreadScope,
  discardPendingAskTurn, retryPendingAskTurn, startAskTurn,
} from '../../contracts/ask/thread.contract.ts';
import { askChecksJob, askTurnJob } from '../../services/ask/ask.service.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { keepAskCheck, listAskChecks, removeAskCheck, runAskChecks } from '../../contracts/ask/check.contract.ts';
import { drawAskPicture, editAskArtifact, keepAskArtifact, keepAskPicture, keepAskReplay, listAskArtifacts, makeAskArtifact, readAskArtifact, readAskReplayMarkings, showAskArtifactVersion } from '../../contracts/ask/artifact.contract.ts';
import { createWebSearch, type WebSearch } from '../../infra/webSearch.infra.ts';
import { filesDocuments, type DocumentSearch } from '../../services/ask/documents.service.ts';
import { askController } from '../../controllers/ask/ask.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { sealedQuestions, type QuestionVault } from '../../services/ask/questionVault.service.ts';
import { createContractEngine } from '../../services/workspace/contractEngine.service.ts';
import type { QueryEngine } from '../../services/workspace/queryEngine.service.ts';

export function createAskService(options: {
  engine?: QueryEngine; vault?: QuestionVault; webSearch?: WebSearch; documents?: DocumentSearch | null;
  /** Background work: questions answered at once by this service's worker; default 8. */
  jobConcurrency?: number;
} = {}) {
  return defineService({
    name: 'ask',
    // redis-data holds the idempotency keys (a retried question replays its turn) and each question's progress.
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      // Background work (4 Dec 2026): questions asked without waiting, answered by this worker as their askers.
      let worker: JobWorker | undefined;
      const askDeps = {
        databases: deps.databases, services: deps.services, logger: deps.logger,
        engine: options.engine ?? createContractEngine(deps.services), vault: options.vault ?? sealedQuestions(deps.services),
        webSearch: options.webSearch ?? (deps.config.webSearch === undefined ? undefined : createWebSearch(deps.config.webSearch)),
        // D313: the asker's own documents through Files; null turns them off (a cell under test without Files).
        documents: options.documents === null ? undefined : options.documents ?? filesDocuments(deps.services),
        // D344: how far a question has got, read by the asker's page while it waits.
        progress: deps.redis.data,
        // What an answer worked out in the background says once, kept while its result is.
        kept: deps.redis.data,
        wake: () => worker?.wake(),
      };
      worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, {
        service: 'ask', handlers: [askTurnJob(askDeps), askChecksJob(askDeps)], concurrency: options.jobConcurrency ?? 8, pollMs: 1_000,
      });
      const c = askController(askDeps);
      return {
        routes: [
          route(createThread, c.createThread), route(listThreads, c.listThreads), route(getThread, c.getThread), route(readTurnValues, c.readTurnValues),
          route(renameThread, c.renameThread), route(archiveThread, c.archiveThread), route(widenThreadScope, c.widenThreadScope),
          route(shareAskThread, c.shareAskThread), route(listAskThreadShares, c.listAskThreadShares), route(revokeAskThreadShare, c.revokeAskThreadShare),
          route(listSharedAskThreads, c.listSharedAskThreads), route(readSharedAskThread, c.readSharedAskThread), route(runSharedAskTurn, c.runSharedAskTurn),
          route(keepAskTurnChange, c.keepAskTurnChange),
          route(startAskTurn, c.startAskTurn), route(retryPendingAskTurn, c.retryPendingAskTurn), route(discardPendingAskTurn, c.discardPendingAskTurn),
          route(askQuestion, c.askQuestion), route(readAskProgress, c.readAskProgress), route(rerunTurn, c.rerunTurn), route(recomputeTurn, c.recomputeTurn), route(draftTurnTable, c.draftTurnTable), route(listTurnBehind, c.listTurnBehind),
          route(keepAskCheck, c.keepAskCheck), route(listAskChecks, c.listAskChecks), route(removeAskCheck, c.removeAskCheck), route(runAskChecks, c.runAskChecks), route(setAskWebPolicy, c.setAskWebPolicy),
          route(setAskWebScopePolicy, c.setAskWebScopePolicy), route(readAskWebPolicy, c.readAskWebPolicy),
          route(listAskArtifacts, c.listAskArtifacts), route(readAskArtifact, c.readAskArtifact), route(makeAskArtifact, c.makeAskArtifact),
          route(editAskArtifact, c.editAskArtifact), route(showAskArtifactVersion, c.showAskArtifactVersion), route(keepAskArtifact, c.keepAskArtifact),
          route(readAskReplayMarkings, c.readAskReplayMarkings), route(keepAskReplay, c.keepAskReplay),
          route(drawAskPicture, c.drawAskPicture), route(keepAskPicture, c.keepAskPicture),
        ],
        workers: [worker],
      };
    },
  });
}

export const service = createAskService();
