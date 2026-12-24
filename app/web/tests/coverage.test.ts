// The build check (guarantee 1): every route a browser may call is called from the client, by
// name, from the page that homes it. The only exceptions are routes no page fetches (a browser
// navigates to them, or another device calls them), each with its reason in NOT_FETCHED.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUTES } from '../src/api/routes.generated.ts';
import { calledRoutes } from './coverage.helper.ts';

/** Routes a browser reaches without a page calling them by name, and why. */
const NOT_FETCHED: Record<string, string> = {
  askQuestion: 'background work (4 Dec 2026): the web client asks through startAskTurn and is told when it is answered; API clients and the SDK keep the answer in the request',
  findTextTables: 'background work (4 Dec 2026): the web client asks through startTextFindings and follows the job; the builder and API clients keep the answer in the request',
  keepTextFinding: 'background work (4 Dec 2026): the web client asks through startKeepTextFinding and follows the job; API clients keep the answer in the request',
  inferConnection: 'background work (4 Dec 2026): the web client asks through startConnectionInference and reads the probe once done; the builder and API clients keep the answer in the request',
  runRecognitionScan: 'background work (4 Dec 2026): the web client asks through startRecognitionScan and follows the job; API clients keep the answer in the request',
  computeRecognitionAssociations: 'background work (4 Dec 2026): the web client asks through startRecognitionAssociations and follows the job; API clients keep the answer in the request',
  trainMlModel: 'background work (4 Dec 2026): the web client asks through startMlTraining and follows the job; API clients keep the answer in the request',
  runFunctionEval: 'background work (4 Dec 2026): the web client asks through startFunctionEvalRun and follows the job; API clients keep the answer in the request',
  runMediaSyncNow: 'background work (4 Dec 2026): the web client asks through startMediaSyncRun and follows the job; API clients keep the answer in the request',
  registerSpatialPlan: 'background work (4 Dec 2026): the web client asks through startSpatialPlanRegistration and follows the job; API clients keep the answer in the request',
  registerAssetModel: 'background work (4 Dec 2026): the web client asks through startAssetModelRegistration and follows the job; API clients keep the answer in the request',
  exportToFiles: 'background work (4 Dec 2026): the web client asks through startExportToFiles and follows the job; API clients keep the answer in the request',
  deriveAndApplyOntology: 'background work (ENG-657, 19 Dec 2026): the web client makes types through startDeriveAndApplyOntology and follows the job; API clients keep the answer in the request',
  runNamedPlan: 'D425: plans in the model\'s names come from an API client\'s code and AI agents (the MCP server\'s query tool, the SDK); no page writes one',
  createSkill: 'Work (8 Dec 2026): in the web client Silo writes a skill from a description (draftSkill) and people change it by asking; a skill written in full comes from API clients',
  readObjectChanges: 'D426: an object\'s page reads its one history (readObjectHistory), which gathers these changes; API clients may read them alone',
  getWebhook: 'DM6: the Webhooks page lists each webhook with everything it shows (listWebhooks); code reads one webhook alone',
  readDeveloperIdentity: 'DM8: for tools such as Silo\'s CLI to say who a token is; a page knows who is signed in from the session',
  ...Object.fromEntries(['createActionEventSubscription', 'listActionEventSubscriptions', 'setActionEventSubscriptionStatus'].map((r) => [r,
    'DM6: deprecated, replaced by the webhook routes the Webhooks page calls; kept until their sunset for callers written against them'])),
  ...Object.fromEntries(['createRecognitionLens', 'updateRecognitionLens', 'openRecognitionLens', 'copyRecognitionLens', 'shareRecognitionLens', 'listRecognitionLensShares',
    'revokeRecognitionLensShare', 'listSharedRecognitionLenses', 'recordRecognitionLensDisposition'].map((r) => [r,
    'Lenses folded into each person\'s own model (4 Dec 2026): decisions on findings are their own wherever findings show, and the word Lens left the interface; the routes stay for API clients'])),
};

test('every route is called from the client, or says why no page fetches it', async () => {
  const called = await calledRoutes();
  const uncalled = Object.keys(ROUTES).filter((r) => !called.has(r) && NOT_FETCHED[r] === undefined);
  assert.deepEqual(uncalled, [], 'routes no page calls: build their page, or say why no page fetches them');
  const fetched = Object.keys(NOT_FETCHED).filter((r) => called.has(r));
  assert.deepEqual(fetched, [], 'routes said not to be fetched that a page now calls');
  const gone = Object.keys(NOT_FETCHED).filter((r) => !(r in ROUTES));
  assert.deepEqual(gone, [], 'listed routes that no longer exist');
});
