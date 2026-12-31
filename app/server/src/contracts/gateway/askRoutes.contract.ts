// Ask in the product (spec 36): threads and turns. Starting a thread and asking need
// query.compile (the ask service decides again, with query.advanced for an advanced
// compile). A thread is private: reading, renaming, archiving, scoping it and re-running
// its answers reach only the member's own threads, which the ask service scopes to the
// membership the gateway puts in the context.

import * as sh from '../ask/share.contract.ts';
import * as th from '../ask/thread.contract.ts';
import * as ck from '../ask/check.contract.ts';
import * as ar from '../ask/artifact.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';

const compile = { permission: 'query.compile' };

export const createAskThread = definePublicRoute({
  name: 'createAskThread', method: 'POST', path: '/ask/threads', session: 'complete', permission: compile,
  body: th.createThread.body, response: th.createThread.response, status: 201, forwards: th.createThread,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const listAskThreads = definePublicRoute({
  name: 'listAskThreads', method: 'GET', path: '/ask/threads', session: 'complete', ownRecords: true,
  query: th.listThreads.query, response: th.listThreads.response, forwards: th.listThreads,
  // The query crosses again as text: archived goes back to the form the contract parses.
  call: ({ query: { archived, ...rest } }) => ({ query: { ...rest, archived: String(archived) } }),
  reply: (output) => output,
});

export const readAskThread = definePublicRoute({
  name: 'readAskThread', method: 'GET', path: '/ask/threads/:threadId', session: 'complete', ownRecords: true,
  params: th.getThread.params, response: th.getThread.response, forwards: th.getThread,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** ENG-776: the values the asker's own answer was worked out with, for them alone. */
export const readAskTurnValues = definePublicRoute({
  name: 'readAskTurnValues', method: 'GET', path: '/ask/threads/:threadId/turns/:sequence/values', session: 'complete', ownRecords: true,
  params: th.readTurnValues.params, response: th.readTurnValues.response, forwards: th.readTurnValues,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const renameAskThread = definePublicRoute({
  name: 'renameAskThread', method: 'PATCH', path: '/ask/threads/:threadId', session: 'complete', ownRecords: true,
  params: th.renameThread.params, body: th.renameThread.body, response: th.renameThread.response, forwards: th.renameThread,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const archiveAskThread = definePublicRoute({
  name: 'archiveAskThread', method: 'POST', path: '/ask/threads/:threadId/archive', session: 'complete', ownRecords: true,
  params: th.archiveThread.params, response: th.archiveThread.response, forwards: th.archiveThread,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const scopeAskThread = definePublicRoute({
  name: 'scopeAskThread', method: 'PUT', path: '/ask/threads/:threadId/scope', session: 'complete', ownRecords: true,
  params: th.widenThreadScope.params, body: th.widenThreadScope.body, response: th.widenThreadScope.response, forwards: th.widenThreadScope,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const askQuestion = definePublicRoute({
  name: 'askQuestion', method: 'POST', path: '/ask/threads/:threadId/turns', session: 'complete', permission: compile,
  params: th.askQuestion.params, body: th.askQuestion.body, response: th.askQuestion.response, status: 201, forwards: th.askQuestion,
  maxBodyBytes: 16 * 1024,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

// Background work (4 Dec 2026): a question asked without waiting; the page shows it working, and the person may leave.
export const startAskTurn = definePublicRoute({
  name: 'startAskTurn', method: 'POST', path: '/ask/threads/:threadId/pending-turn', session: 'complete', permission: compile,
  params: th.startAskTurn.params, body: th.startAskTurn.body, response: th.startAskTurn.response, status: 202, forwards: th.startAskTurn,
  maxBodyBytes: 16 * 1024,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const retryPendingAskTurn = definePublicRoute({
  name: 'retryPendingAskTurn', method: 'POST', path: '/ask/threads/:threadId/pending-turn/retry', session: 'complete', permission: compile,
  params: th.retryPendingAskTurn.params, response: th.retryPendingAskTurn.response, status: 202, forwards: th.retryPendingAskTurn,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const discardPendingAskTurn = definePublicRoute({
  name: 'discardPendingAskTurn', method: 'DELETE', path: '/ask/threads/:threadId/pending-turn', session: 'complete', ownRecords: true,
  params: th.discardPendingAskTurn.params, response: th.discardPendingAskTurn.response, forwards: th.discardPendingAskTurn,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const readAskProgress = definePublicRoute({
  name: 'readAskProgress', method: 'GET', path: '/ask/progress/:progressId', session: 'complete', ownRecords: true,
  params: th.readAskProgress.params, response: th.readAskProgress.response, forwards: th.readAskProgress,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const rerunAskTurn = definePublicRoute({
  name: 'rerunAskTurn', method: 'POST', path: '/ask/threads/:threadId/turns/:sequence/runs', session: 'complete', ownRecords: true,
  params: th.rerunTurn.params, response: th.rerunTurn.response, forwards: th.rerunTurn,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** ENG-625: a computed answer worked out again, as the asker now; no model asked. */
export const recomputeAskTurn = definePublicRoute({
  name: 'recomputeAskTurn', method: 'POST', path: '/ask/threads/:threadId/turns/:sequence/computations', session: 'complete', ownRecords: true,
  params: th.recomputeTurn.params, response: th.recomputeTurn.response, forwards: th.recomputeTurn,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** D401: the records behind a figure of an answer, the group's by its key. */
export const listAskBehind = definePublicRoute({
  name: 'listAskBehind', reads: true, method: 'POST', path: '/ask/threads/:threadId/turns/:sequence/behind', session: 'complete', ownRecords: true,
  params: th.listTurnBehind.params, body: th.listTurnBehind.body, response: th.listTurnBehind.response, forwards: th.listTurnBehind,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

/** D385: an answer that read values from text, drafted as the pipeline that would keep them as a table. */
export const draftAskTable = definePublicRoute({
  name: 'draftAskTable', method: 'POST', path: '/ask/threads/:threadId/turns/:sequence/table-drafts', session: 'complete', ownRecords: true,
  params: th.draftTurnTable.params, response: th.draftTurnTable.response, forwards: th.draftTurnTable,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** The web context policy: the organisation's switch for anyone in it; scope policies where the reader holds ask.web.manage. */
export const readAskWebPolicy = definePublicRoute({
  name: 'readAskWebPolicy', method: 'GET', path: '/ask/web-policy', session: 'complete', ownRecords: true,
  response: th.readAskWebPolicy.response, forwards: th.readAskWebPolicy,
  call: () => ({}), reply: (output) => output,
});

/** ask.web.manage (36.7): the organisation's web context on or off. */
export const setAskWebPolicy = definePublicRoute({
  name: 'setAskWebPolicy', method: 'PUT', path: '/ask/web-policy', session: 'complete', permission: { permission: 'ask.web.manage' },
  body: th.setAskWebPolicy.body, response: th.setAskWebPolicy.response, forwards: th.setAskWebPolicy,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** ask.web.manage at the scope (D89): web context on or off there, domain lists, marked data covered. */
export const setAskWebScopePolicy = definePublicRoute({
  name: 'setAskWebScopePolicy', method: 'PUT', path: '/ask/web-policy/scopes/:scopeId', session: 'complete',
  permission: { permission: 'ask.web.manage', scopeId: (input) => input.params.scopeId },
  params: th.setAskWebScopePolicy.params, body: th.setAskWebScopePolicy.body, response: th.setAskWebScopePolicy.response, forwards: th.setAskWebScopePolicy,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

/** D396: a person's own answers kept as checks, and runs of them (each question compiled again, charged as a question). */
export const keepAskCheck = definePublicRoute({
  name: 'keepAskCheck', method: 'POST', path: '/ask/checks', session: 'complete', permission: compile,
  body: ck.keepAskCheck.body, response: ck.keepAskCheck.response, status: 201, forwards: ck.keepAskCheck,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const listAskChecks = definePublicRoute({
  name: 'listAskChecks', method: 'GET', path: '/ask/checks', session: 'complete', ownRecords: true,
  response: ck.listAskChecks.response, forwards: ck.listAskChecks,
  call: () => ({}), reply: (output) => output,
});
export const removeAskCheck = definePublicRoute({
  name: 'removeAskCheck', method: 'DELETE', path: '/ask/checks/:checkId', session: 'complete', ownRecords: true,
  params: ck.removeAskCheck.params, response: ck.removeAskCheck.response, forwards: ck.removeAskCheck,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const runAskChecks = definePublicRoute({
  name: 'runAskChecks', method: 'POST', path: '/ask/check-runs', session: 'complete', permission: compile,
  response: ck.runAskChecks.response, status: 201, forwards: ck.runAskChecks,
  call: () => ({}), reply: (output) => output,
});

/** D418: what Ask made in a thread, opened beside it: the thread's owner's alone; kept as a report (report.save) or (D420) a workbook (workbook.save), which the workspace service decides. */
export const listAskArtifacts = definePublicRoute({
  name: 'listAskArtifacts', method: 'GET', path: '/ask/threads/:threadId/artifacts', session: 'complete', ownRecords: true,
  params: ar.listAskArtifacts.params, response: ar.listAskArtifacts.response, forwards: ar.listAskArtifacts,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const readAskArtifact = definePublicRoute({
  name: 'readAskArtifact', method: 'GET', path: '/ask/artifacts/:artifactId', session: 'complete', ownRecords: true,
  params: ar.readAskArtifact.params, response: ar.readAskArtifact.response, forwards: ar.readAskArtifact,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const makeAskArtifact = definePublicRoute({
  name: 'makeAskArtifact', method: 'POST', path: '/ask/artifacts', session: 'complete', ownRecords: true,
  body: ar.makeAskArtifact.body, response: ar.makeAskArtifact.response, status: 201, forwards: ar.makeAskArtifact,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const editAskArtifact = definePublicRoute({
  name: 'editAskArtifact', method: 'POST', path: '/ask/artifacts/:artifactId/versions', session: 'complete', ownRecords: true,
  params: ar.editAskArtifact.params, body: ar.editAskArtifact.body, response: ar.editAskArtifact.response, status: 201, forwards: ar.editAskArtifact,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const showAskArtifactVersion = definePublicRoute({
  name: 'showAskArtifactVersion', method: 'POST', path: '/ask/artifacts/:artifactId/shown', session: 'complete', ownRecords: true,
  params: ar.showAskArtifactVersion.params, body: ar.showAskArtifactVersion.body, response: ar.showAskArtifactVersion.response, forwards: ar.showAskArtifactVersion,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const keepAskArtifact = definePublicRoute({
  name: 'keepAskArtifact', method: 'POST', path: '/ask/artifacts/:artifactId/report', session: 'complete', ownRecords: true,
  params: ar.keepAskArtifact.params, body: ar.keepAskArtifact.body, response: ar.keepAskArtifact.response, status: 201, forwards: ar.keepAskArtifact,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

/** D422: a replay of what Ask made: the markings it prints, and kept in Files as a video (file.export). */
export const readAskReplayMarkings = definePublicRoute({
  name: 'readAskReplayMarkings', reads: true, method: 'POST', path: '/ask/artifacts/:artifactId/replay-markings', session: 'complete', ownRecords: true,
  params: ar.readAskReplayMarkings.params, body: ar.readAskReplayMarkings.body, response: ar.readAskReplayMarkings.response, forwards: ar.readAskReplayMarkings,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const keepAskReplay = definePublicRoute({
  name: 'keepAskReplay', method: 'POST', path: '/ask/artifacts/:artifactId/replays', session: 'complete', permission: { permission: 'file.export' },
  params: ar.keepAskReplay.params, body: ar.keepAskReplay.body, response: ar.keepAskReplay.response, status: 201, forwards: ar.keepAskReplay, maxBodyBytes: 8 * 1024 * 1024,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

/** ENG-861: a picture of an answer's chart: drawn (with the markings it prints), and kept in Files as an SVG or a PNG (file.export). */
export const drawAskPicture = definePublicRoute({
  name: 'drawAskPicture', reads: true, method: 'POST', path: '/ask/artifacts/:artifactId/picture-drafts', session: 'complete', ownRecords: true,
  params: ar.drawAskPicture.params, body: ar.drawAskPicture.body, response: ar.drawAskPicture.response, forwards: ar.drawAskPicture,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const keepAskPicture = definePublicRoute({
  name: 'keepAskPicture', method: 'POST', path: '/ask/artifacts/:artifactId/pictures', session: 'complete', permission: { permission: 'file.export' },
  params: ar.keepAskPicture.params, body: ar.keepAskPicture.body, response: ar.keepAskPicture.response, status: 201, forwards: ar.keepAskPicture, maxBodyBytes: 8 * 1024 * 1024,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

// WS3: a change proposed from a turn's answer, kept with the turn so the thread shows it and how it stands.
export const keepAskTurnChange = definePublicRoute({
  name: 'keepAskTurnChange', method: 'POST', path: '/ask/threads/:threadId/turns/:sequence/changes', session: 'complete', ownRecords: true,
  params: th.keepAskTurnChange.params, body: th.keepAskTurnChange.body, response: th.keepAskTurnChange.response, status: 201, forwards: th.keepAskTurnChange,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

// Shared workspaces (WS5): the owner shares and revokes; a colleague reads it and runs its answers as themselves.
export const shareAskThread = definePublicRoute({
  name: 'shareAskThread', method: 'POST', path: '/ask/threads/:threadId/shares', session: 'complete', ownRecords: true,
  params: sh.shareAskThread.params, body: sh.shareAskThread.body, response: sh.shareAskThread.response, status: 201, forwards: sh.shareAskThread,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const listAskThreadShares = definePublicRoute({
  name: 'listAskThreadShares', method: 'GET', path: '/ask/threads/:threadId/shares', session: 'complete', ownRecords: true,
  params: sh.listAskThreadShares.params, response: sh.listAskThreadShares.response, forwards: sh.listAskThreadShares,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const revokeAskThreadShare = definePublicRoute({
  name: 'revokeAskThreadShare', method: 'POST', path: '/ask/thread-shares/:shareId/revoke', session: 'complete', ownRecords: true,
  params: sh.revokeAskThreadShare.params, response: sh.revokeAskThreadShare.response, forwards: sh.revokeAskThreadShare,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const listSharedAskThreads = definePublicRoute({
  name: 'listSharedAskThreads', method: 'GET', path: '/ask/shared-threads', session: 'complete', ownRecords: true,
  response: sh.listSharedAskThreads.response, forwards: sh.listSharedAskThreads, call: () => ({}), reply: (output) => output,
});
export const readSharedAskThread = definePublicRoute({
  name: 'readSharedAskThread', method: 'GET', path: '/ask/shared-threads/:threadId', session: 'complete', ownRecords: true,
  params: sh.readSharedAskThread.params, response: sh.readSharedAskThread.response, forwards: sh.readSharedAskThread,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const runSharedAskTurn = definePublicRoute({
  name: 'runSharedAskTurn', reads: true, method: 'POST', path: '/ask/shared-threads/:threadId/turns/:sequence/runs', session: 'complete', ownRecords: true,
  params: sh.runSharedAskTurn.params, body: sh.runSharedAskTurn.body, response: sh.runSharedAskTurn.response, forwards: sh.runSharedAskTurn,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const ASK_ROUTES = [
  keepAskTurnChange, shareAskThread, listAskThreadShares, revokeAskThreadShare, listSharedAskThreads, readSharedAskThread, runSharedAskTurn,
  createAskThread, listAskThreads, readAskThread, readAskTurnValues, renameAskThread, archiveAskThread, scopeAskThread, askQuestion, startAskTurn, retryPendingAskTurn, discardPendingAskTurn, readAskProgress, rerunAskTurn, recomputeAskTurn, draftAskTable, listAskBehind, readAskWebPolicy, setAskWebPolicy,
  setAskWebScopePolicy, keepAskCheck, listAskChecks, removeAskCheck, runAskChecks,
  listAskArtifacts, readAskArtifact, makeAskArtifact, editAskArtifact, showAskArtifactVersion, keepAskArtifact, readAskReplayMarkings, keepAskReplay, drawAskPicture, keepAskPicture,
];
