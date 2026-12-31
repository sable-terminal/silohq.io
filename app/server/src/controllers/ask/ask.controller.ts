// Ask's endpoints: contracts to the service, nothing more.

import { listAskThreadShares, listSharedAskThreads, readSharedAskThread, revokeAskThreadShare, runSharedAskTurn, shareAskThread } from '../../contracts/ask/share.contract.ts';
import * as sharing from '../../services/ask/shares.service.ts';
import * as changes from '../../services/ask/changes.service.ts';
import type { keepAskTurnChange } from '../../contracts/ask/thread.contract.ts';
import type {
  archiveThread, askQuestion, createThread, getThread, readTurnValues, listThreads, renameThread, readAskProgress, readAskWebPolicy, rerunTurn, recomputeTurn, draftTurnTable, listTurnBehind, setAskWebPolicy, setAskWebScopePolicy, widenThreadScope,
  discardPendingAskTurn, retryPendingAskTurn, startAskTurn,
} from '../../contracts/ask/thread.contract.ts';
import type { keepAskCheck, listAskChecks, removeAskCheck, runAskChecks } from '../../contracts/ask/check.contract.ts';
import type { drawAskPicture, editAskArtifact, keepAskArtifact, keepAskPicture, keepAskReplay, listAskArtifacts, makeAskArtifact, readAskArtifact, readAskReplayMarkings, showAskArtifactVersion } from '../../contracts/ask/artifact.contract.ts';
import * as artifacts from '../../services/ask/artifacts.service.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { getExport } from '../../contracts/files/file.contract.ts';
import * as asking from '../../services/ask/ask.service.ts';
import type { AskDeps } from '../../services/ask/ask.service.ts';

export function askController(deps: AskDeps) {
  return {
    createThread: {
      handle: (input, ctx) => asking.createThread(deps, ctx, input.body),
      resultRef: (out) => out.id,
      replay: (ref, ctx) => asking.readThread(deps, ctx, ref!),
    } satisfies RouteHandlers<typeof createThread>,
    listThreads: { handle: async (input, ctx) => ({ threads: await asking.listThreads(deps, ctx, input.query) }) } satisfies RouteHandlers<typeof listThreads>,
    getThread: { handle: (input, ctx) => asking.getThread(deps, ctx, input.params.threadId) } satisfies RouteHandlers<typeof getThread>,
    readTurnValues: { handle: (input, ctx) => asking.readTurnValues(deps, ctx, input.params.threadId, input.params.sequence) as never } satisfies RouteHandlers<typeof readTurnValues>,
    renameThread: {
      handle: (input, ctx) => asking.renameThread(deps, ctx, input.params.threadId, input.body.title),
    } satisfies RouteHandlers<typeof renameThread>,
    archiveThread: { handle: (input, ctx) => asking.archiveThread(deps, ctx, input.params.threadId) } satisfies RouteHandlers<typeof archiveThread>,
    shareAskThread: { handle: (input, ctx) => sharing.shareThread(deps, ctx, input.params.threadId, input.body.membershipId) } satisfies RouteHandlers<typeof shareAskThread>,
    keepAskTurnChange: { handle: (input, ctx) => changes.keepTurnChange(deps, ctx, input.params.threadId, input.params.sequence, input.body.mutationId) } satisfies RouteHandlers<typeof keepAskTurnChange>,
    listAskThreadShares: { handle: async (input, ctx) => ({ shares: await sharing.listShares(deps, ctx, input.params.threadId) }) } satisfies RouteHandlers<typeof listAskThreadShares>,
    revokeAskThreadShare: { handle: (input, ctx) => sharing.revokeShare(deps, ctx, input.params.shareId) } satisfies RouteHandlers<typeof revokeAskThreadShare>,
    listSharedAskThreads: { handle: async (_input, ctx) => ({ threads: await sharing.listSharedWithMe(deps, ctx) }) } satisfies RouteHandlers<typeof listSharedAskThreads>,
    readSharedAskThread: { handle: (input, ctx) => sharing.readShared(deps, ctx, input.params.threadId) } satisfies RouteHandlers<typeof readSharedAskThread>,
    runSharedAskTurn: { handle: (input, ctx) => sharing.runShared(deps, ctx, input.params.threadId, input.params.sequence) } satisfies RouteHandlers<typeof runSharedAskTurn>,
    widenThreadScope: {
      handle: (input, ctx) => asking.setScope(deps, ctx, input.params.threadId, input.body.scope),
    } satisfies RouteHandlers<typeof widenThreadScope>,
    // A retried question replays its turn by sequence: the model is never asked twice and nothing is charged twice.
    readAskProgress: {
      handle: (input, ctx) => asking.progressOf(deps, ctx, input.params.progressId),
    } satisfies RouteHandlers<typeof readAskProgress>,
    // Background work (4 Dec 2026): asked without waiting; a retried start replays the question it recorded.
    startAskTurn: {
      handle: (input, ctx) => asking.startTurn(deps, ctx, input.params.threadId, input.body),
      resultRef: (out) => `${out.thread.id}.${out.pending.id}.${out.pending.job.id}`,
      replay: (ref, ctx) => {
        const [threadId, turnId, jobId] = ref!.split('.');
        return asking.replayStart(deps, ctx, threadId!, turnId!, jobId!);
      },
    } satisfies RouteHandlers<typeof startAskTurn>,
    retryPendingAskTurn: { handle: (input, ctx) => asking.retryTurn(deps, ctx, input.params.threadId) } satisfies RouteHandlers<typeof retryPendingAskTurn>,
    discardPendingAskTurn: { handle: (input, ctx) => asking.discardTurn(deps, ctx, input.params.threadId) } satisfies RouteHandlers<typeof discardPendingAskTurn>,
    askQuestion: {
      handle: (input, ctx) => asking.ask(deps, ctx, input.params.threadId, input.body),
      resultRef: (out) => `${out.thread.id}.${out.turn.sequence}`,
      replay: (ref, ctx) => {
        const [threadId, sequence] = ref!.split('.');
        return asking.readTurn(deps, ctx, threadId!, Number(sequence));
      },
    } satisfies RouteHandlers<typeof askQuestion>,
    // ENG-625: a computed answer worked out again.
    recomputeTurn: { handle: (input, ctx) => asking.recompute(deps, ctx, input.params.threadId, input.params.sequence) } satisfies RouteHandlers<typeof recomputeTurn>,
    rerunTurn: {
      handle: (input, ctx) => asking.rerun(deps, ctx, input.params.threadId, input.params.sequence),
    } satisfies RouteHandlers<typeof rerunTurn>,
    // D418: what Ask made, beside the conversation.
    listAskArtifacts: { handle: (input, ctx) => artifacts.list(deps, ctx, input.params.threadId) } satisfies RouteHandlers<typeof listAskArtifacts>,
    readAskArtifact: { handle: (input, ctx) => artifacts.read(deps, ctx, input.params.artifactId) } satisfies RouteHandlers<typeof readAskArtifact>,
    makeAskArtifact: { handle: (input, ctx) => artifacts.make(deps, ctx, input.body) } satisfies RouteHandlers<typeof makeAskArtifact>,
    editAskArtifact: { handle: (input, ctx) => artifacts.edit(deps, ctx, input.params.artifactId, input.body) } satisfies RouteHandlers<typeof editAskArtifact>,
    showAskArtifactVersion: { handle: (input, ctx) => artifacts.show(deps, ctx, input.params.artifactId, input.body) } satisfies RouteHandlers<typeof showAskArtifactVersion>,
    keepAskArtifact: {
      handle: (input, ctx) => artifacts.keep(deps, ctx, input.params.artifactId, input.body),
      // The artifact and the report it was kept as, so a retry replies as the first did.
      resultRef: (out) => `${out.artifact.id}.${out.kept.kind}.${out.kept.id}`,
      replay: async (ref, ctx) => {
        const [artifactId, kind, id] = ref!.split('.') as [string, 'report' | 'workbook' | 'notebook', string];
        return { artifact: await artifacts.read(deps, ctx, artifactId), kept: { kind, id } };
      },
    } satisfies RouteHandlers<typeof keepAskArtifact>,
    // D422: replays kept as videos.
    readAskReplayMarkings: { handle: (input, ctx) => artifacts.replayMarkings(deps, ctx, input.params.artifactId, input.body.blockId) } satisfies RouteHandlers<typeof readAskReplayMarkings>,
    keepAskReplay: {
      handle: (input, ctx) => artifacts.keepReplay(deps, ctx, input.params.artifactId, input.body),
      resultRef: (out) => out.file.id,
      // A retry answers with the file kept the first time.
      replay: async (ref, ctx) => ({ file: await deps.services.call(getExport, { params: { fileId: ref! } }, { request: ctx.request, correlationId: ctx.correlationId }) }),
    } satisfies RouteHandlers<typeof keepAskReplay>,
    // ENG-861: pictures of an answer's chart.
    drawAskPicture: { handle: (input, ctx) => artifacts.drawPicture(deps, ctx, input.params.artifactId, input.body.blockId) } satisfies RouteHandlers<typeof drawAskPicture>,
    keepAskPicture: {
      handle: (input, ctx) => artifacts.keepPicture(deps, ctx, input.params.artifactId, input.body),
      resultRef: (out) => out.file.id,
      replay: async (ref, ctx) => ({ file: await deps.services.call(getExport, { params: { fileId: ref! } }, { request: ctx.request, correlationId: ctx.correlationId }) }),
    } satisfies RouteHandlers<typeof keepAskPicture>,
    // D396: checks of Ask.
    keepAskCheck: { handle: (input, ctx) => asking.keepCheck(deps, ctx, input.body) } satisfies RouteHandlers<typeof keepAskCheck>,
    listAskChecks: { handle: (_input, ctx) => asking.listChecks(deps, ctx) } satisfies RouteHandlers<typeof listAskChecks>,
    removeAskCheck: { handle: (input, ctx) => asking.removeCheck(deps, ctx, input.params.checkId) } satisfies RouteHandlers<typeof removeAskCheck>,
    runAskChecks: {
      handle: (_input, ctx) => asking.runChecks(deps, ctx),
      resultRef: (out) => out.id,
      replay: async (ref, ctx) => (await asking.listChecks(deps, ctx)).runs.find((r) => r.id === ref)!,
    } satisfies RouteHandlers<typeof runAskChecks>,
    listTurnBehind: {
      handle: (input, ctx) => asking.behind(deps, ctx, input.params.threadId, input.params.sequence, input.body.key),
    } satisfies RouteHandlers<typeof listTurnBehind>,
    draftTurnTable: {
      handle: (input, ctx) => asking.draftTable(deps, ctx, input.params.threadId, input.params.sequence),
    } satisfies RouteHandlers<typeof draftTurnTable>,
    readAskWebPolicy: {
      handle: (_input, ctx) => asking.readWebPolicy(deps, ctx),
    } satisfies RouteHandlers<typeof readAskWebPolicy>,
    setAskWebPolicy: {
      handle: (input, ctx) => asking.setWebPolicy(deps, ctx, input.body.enabled),
    } satisfies RouteHandlers<typeof setAskWebPolicy>,
    setAskWebScopePolicy: {
      handle: (input, ctx) => asking.setWebScopePolicy(deps, ctx, input.params.scopeId, input.body),
    } satisfies RouteHandlers<typeof setAskWebScopePolicy>,
  };
}
