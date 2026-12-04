// Recognition in the product (spec 38): the detector registry and each type's
// configuration, on-demand runs, findings with their panel on an object view, organisation
// dispositions, ranking, the member's own Lenses, outcomes and association analysis, and
// investigation. The gateway decides the route's
// permission first; the recognition service decides again where the type is the resource,
// and applies the reader's visibility to every finding.

import * as a from '../recognition/association.contract.ts';
import * as cl from '../recognition/clauseLibrary.contract.ts';
import * as d from '../recognition/detector.contract.ts';
import * as f from '../recognition/finding.contract.ts';
import * as l from '../recognition/lens.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';

const view = { permission: 'ontology.view' };
const run = { permission: 'recognition.run' };

export const listRecognitionDetectors = definePublicRoute({
  name: 'listRecognitionDetectors', method: 'GET', path: '/recognition/detectors', session: 'complete', permission: run,
  response: d.listDetectors.response, forwards: d.listDetectors, call: () => ({}), reply: (output) => output,
});

export const configureRecognitionDetector = definePublicRoute({
  name: 'configureRecognitionDetector', method: 'PUT', path: '/recognition/object-types/:objectTypeId/detectors/:detector', session: 'complete',
  permission: { permission: 'recognition.configure', resource: (input: { params: { objectTypeId: string } }) => ({ type: 'object_type' as const, id: input.params.objectTypeId }) },
  params: d.configureDetector.params, body: d.configureDetector.body, response: d.configureDetector.response, forwards: d.configureDetector,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const listRecognitionConfigurations = definePublicRoute({
  name: 'listRecognitionConfigurations', method: 'GET', path: '/recognition/object-types/:objectTypeId/detectors', session: 'complete', permission: view,
  params: d.listConfigurations.params, response: d.listConfigurations.response, forwards: d.listConfigurations,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const runRecognitionDetectors = definePublicRoute({
  name: 'runRecognitionDetectors', method: 'POST', path: '/recognition/runs', session: 'complete', permission: run,
  body: d.runDetectors.body, response: d.runDetectors.response, forwards: d.runDetectors,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** D414: the scan set up and run: what is going wrong, found from what Silo understood. */
export const runRecognitionScan = definePublicRoute({
  name: 'runRecognitionScan', method: 'POST', path: '/recognition/scan', session: 'complete', permission: run,
  response: d.runScan.response, forwards: d.runScan,
  call: () => ({}), reply: (output) => output,
});

// Background work (4 Dec 2026): the scan asked for and followed as a job; what it finds is listed as before.
export const startRecognitionScan = definePublicRoute({
  name: 'startRecognitionScan', method: 'POST', path: '/recognition/scan-jobs', session: 'complete', permission: run,
  response: d.startScan.response, status: 202, forwards: d.startScan,
  call: () => ({}), reply: (output) => output,
});

export const readRecognitionRun = definePublicRoute({
  name: 'readRecognitionRun', method: 'GET', path: '/recognition/runs/:runId', session: 'complete', permission: view,
  params: d.getRun.params, response: d.getRun.response, forwards: d.getRun, call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** D414: what the scan found, most at stake first, as the reader may see it. */
export const listScanFindings = definePublicRoute({
  name: 'listScanFindings', method: 'GET', path: '/recognition/scan/findings', session: 'complete', permission: view,
  query: f.listScanFindings.query, response: f.listScanFindings.response, forwards: f.listScanFindings,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});

export const listRecognitionFindings = definePublicRoute({
  name: 'listRecognitionFindings', method: 'GET', path: '/recognition/findings', session: 'complete', permission: view,
  query: f.listFindings.query, response: f.listFindings.response, forwards: f.listFindings,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});

export const readRecognitionFinding = definePublicRoute({
  name: 'readRecognitionFinding', method: 'GET', path: '/recognition/findings/:findingId', session: 'complete', permission: view,
  params: f.getFinding.params, query: f.getFinding.query, response: f.getFinding.response, forwards: f.getFinding,
  call: (input) => ({ params: input.params, query: input.query }), reply: (output) => output,
});

/** Why a name screening finding was raised (D307), from both objects' values as the reader may see them now. */
export const explainScreeningFinding = definePublicRoute({
  name: 'explainScreeningFinding', method: 'GET', path: '/recognition/findings/:findingId/screening', session: 'complete', permission: view,
  params: f.explainScreeningFinding.params, response: f.explainScreeningFinding.response, forwards: f.explainScreeningFinding,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const listObjectFindings = definePublicRoute({
  name: 'listObjectFindings', method: 'GET', path: '/recognition/object-types/:objectTypeId/objects/:objectId/findings', session: 'complete',
  permission: view, params: f.listObjectFindings.params, query: f.listObjectFindings.query, response: f.listObjectFindings.response,
  forwards: f.listObjectFindings, call: (input) => ({ params: input.params, query: input.query }), reply: (output) => output,
});

export const dispositionRecognitionFinding = definePublicRoute({
  name: 'dispositionRecognitionFinding', method: 'POST', path: '/recognition/findings/:findingId/disposition', session: 'complete',
  permission: { permission: 'finding.disposition' }, params: f.dispositionFinding.params, body: f.dispositionFinding.body,
  response: f.dispositionFinding.response, forwards: f.dispositionFinding,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const rankRecognitionFindings = definePublicRoute({
  name: 'rankRecognitionFindings', reads: true, method: 'POST', path: '/recognition/rankings', session: 'complete', permission: run,
  body: f.rankFindings.body, response: f.rankFindings.response, forwards: f.rankFindings,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const createRecognitionLens = definePublicRoute({
  name: 'createRecognitionLens', method: 'POST', path: '/recognition/lenses', session: 'complete', ownRecords: true,
  body: l.createLens.body, response: l.createLens.response, status: 201, forwards: l.createLens,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const listRecognitionLenses = definePublicRoute({
  name: 'listRecognitionLenses', method: 'GET', path: '/recognition/lenses', session: 'complete', ownRecords: true,
  response: l.listLenses.response, forwards: l.listLenses, call: () => ({}), reply: (output) => output,
});

export const updateRecognitionLens = definePublicRoute({
  name: 'updateRecognitionLens', method: 'PATCH', path: '/recognition/lenses/:lensId', session: 'complete', ownRecords: true,
  params: l.updateLens.params, body: l.updateLens.body, response: l.updateLens.response, forwards: l.updateLens,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const recordRecognitionLensDisposition = definePublicRoute({
  name: 'recordRecognitionLensDisposition', method: 'PUT', path: '/recognition/lenses/:lensId/dispositions/:findingId', session: 'complete',
  ownRecords: true, params: l.recordLensDisposition.params, body: l.recordLensDisposition.body, response: l.recordLensDisposition.response,
  forwards: l.recordLensDisposition, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

/** Their own model (stage 3): a person's own decision on a finding they may see; their own records only. */
export const recordMyFindingDecision = definePublicRoute({
  name: 'recordMyFindingDecision', method: 'PUT', path: '/recognition/my-dispositions/:findingId', session: 'complete',
  ownRecords: true, params: f.recordMyDisposition.params, body: f.recordMyDisposition.body, response: f.recordMyDisposition.response,
  forwards: f.recordMyDisposition, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const removeMyFindingDecision = definePublicRoute({
  name: 'removeMyFindingDecision', method: 'DELETE', path: '/recognition/my-dispositions/:findingId', session: 'complete',
  ownRecords: true, params: f.removeMyDisposition.params, response: f.removeMyDisposition.response,
  forwards: f.removeMyDisposition, call: (input) => ({ params: input.params }), reply: (output) => output,
});

const LENS_DECIDES = 'recognition decides: the Lens owner shares it, and a recipient opens it under their own access (decision 2026-11-14)';

export const shareRecognitionLens = definePublicRoute({
  name: 'shareRecognitionLens', method: 'POST', path: '/recognition/lenses/:lensId/shares', session: 'complete',
  permission: { permission: 'lens.share' }, params: l.shareLens.params, body: l.shareLens.body, response: l.shareLens.response, status: 201,
  forwards: l.shareLens, call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const listRecognitionLensShares = definePublicRoute({
  name: 'listRecognitionLensShares', method: 'GET', path: '/recognition/lenses/:lensId/shares', session: 'complete', ownRecords: true,
  params: l.listLensShares.params, response: l.listLensShares.response, forwards: l.listLensShares,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const revokeRecognitionLensShare = definePublicRoute({
  name: 'revokeRecognitionLensShare', method: 'DELETE', path: '/recognition/lens-shares/:shareId', session: 'complete', ownRecords: true,
  params: l.revokeLensShare.params, response: l.revokeLensShare.response, forwards: l.revokeLensShare,
  call: (input) => ({ params: input.params }), reply: () => undefined,
});

export const openRecognitionLens = definePublicRoute({
  name: 'openRecognitionLens', method: 'GET', path: '/recognition/lenses/:lensId', session: 'complete', decidedByService: LENS_DECIDES,
  params: l.openLens.params, response: l.openLens.response, forwards: l.openLens, call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const listSharedRecognitionLenses = definePublicRoute({
  name: 'listSharedRecognitionLenses', method: 'GET', path: '/recognition/shared-lenses', session: 'complete', decidedByService: LENS_DECIDES,
  response: l.listSharedLenses.response, forwards: l.listSharedLenses, call: () => ({}), reply: (output) => output,
});

export const copyRecognitionLens = definePublicRoute({
  name: 'copyRecognitionLens', method: 'POST', path: '/recognition/lenses/:lensId/copy', session: 'complete', decidedByService: LENS_DECIDES,
  params: l.copyLens.params, body: l.copyLens.body, response: l.copyLens.response, status: 201, forwards: l.copyLens,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

export const designateRecognitionOutcome = definePublicRoute({
  name: 'designateRecognitionOutcome', method: 'POST', path: '/recognition/outcomes', session: 'complete',
  permission: { permission: 'outcome.designate', resource: (input: { body: { objectTypeId: string } }) => ({ type: 'object_type' as const, id: input.body.objectTypeId }) },
  body: a.designateOutcome.body, response: a.designateOutcome.response, status: 201, forwards: a.designateOutcome,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const revokeRecognitionOutcome = definePublicRoute({
  name: 'revokeRecognitionOutcome', method: 'POST', path: '/recognition/outcomes/:outcomeId/revoke', session: 'complete',
  permission: { permission: 'outcome.designate' }, params: a.revokeOutcome.params, response: a.revokeOutcome.response, forwards: a.revokeOutcome,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const listRecognitionOutcomes = definePublicRoute({
  name: 'listRecognitionOutcomes', method: 'GET', path: '/recognition/outcomes', session: 'complete', permission: view,
  query: a.listOutcomes.query, response: a.listOutcomes.response, forwards: a.listOutcomes,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});

export const computeRecognitionAssociations = definePublicRoute({
  name: 'computeRecognitionAssociations', method: 'POST', path: '/recognition/associations/computations', session: 'complete', permission: run,
  response: a.computeAssociations.response, status: 201, forwards: a.computeAssociations, call: () => ({}), reply: (output) => output,
});

// Background work (4 Dec 2026): the associations computed as a job; listed as before once done.
export const startRecognitionAssociations = definePublicRoute({
  name: 'startRecognitionAssociations', method: 'POST', path: '/recognition/association-jobs', session: 'complete', permission: run,
  response: a.startAssociations.response, status: 202, forwards: a.startAssociations, call: () => ({}), reply: (output) => output,
});

export const listRecognitionAssociations = definePublicRoute({
  name: 'listRecognitionAssociations', method: 'GET', path: '/recognition/associations', session: 'complete', permission: view,
  query: a.listAssociations.query, response: a.listAssociations.response, forwards: a.listAssociations,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});

export const investigateRecognition = definePublicRoute({
  name: 'investigateRecognition', reads: true, method: 'POST', path: '/recognition/investigations', session: 'complete', permission: run,
  body: a.investigate.body, response: a.investigate.response, forwards: a.investigate,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

// D314: clause libraries (recognition.configure), and a clause finding explained (as reading the finding is, then the document under the reader's access).
const configure = { permission: 'recognition.configure' };
export const listClauseLibraries = definePublicRoute({
  name: 'listClauseLibraries', method: 'GET', path: '/recognition/clause-libraries', session: 'complete', permission: configure,
  query: cl.listClauseLibraries.query, response: cl.listClauseLibraries.response, forwards: cl.listClauseLibraries,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});
export const getClauseLibrary = definePublicRoute({
  name: 'getClauseLibrary', method: 'GET', path: '/recognition/clause-libraries/:libraryId', session: 'complete', permission: configure,
  params: cl.getClauseLibrary.params, response: cl.getClauseLibrary.response, forwards: cl.getClauseLibrary,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const createClauseLibrary = definePublicRoute({
  name: 'createClauseLibrary', method: 'POST', path: '/recognition/clause-libraries', session: 'complete', permission: configure,
  body: cl.createClauseLibrary.body, response: cl.createClauseLibrary.response, status: 201, forwards: cl.createClauseLibrary,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});
export const saveClauseLibrary = definePublicRoute({
  name: 'saveClauseLibrary', method: 'PUT', path: '/recognition/clause-libraries/:libraryId', session: 'complete', permission: configure,
  params: cl.saveClauseLibrary.params, body: cl.saveClauseLibrary.body, response: cl.saveClauseLibrary.response, forwards: cl.saveClauseLibrary,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});
export const archiveClauseLibrary = definePublicRoute({
  name: 'archiveClauseLibrary', method: 'POST', path: '/recognition/clause-libraries/:libraryId/archive', session: 'complete', permission: configure,
  params: cl.archiveClauseLibrary.params, response: cl.archiveClauseLibrary.response, forwards: cl.archiveClauseLibrary,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const explainClauseFinding = definePublicRoute({
  name: 'explainClauseFinding', method: 'GET', path: '/recognition/findings/:findingId/clauses', session: 'complete', permission: view,
  params: f.explainClauseFinding.params, response: f.explainClauseFinding.response, forwards: f.explainClauseFinding,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const RECOGNITION_ROUTES = [
  listRecognitionDetectors, configureRecognitionDetector, listRecognitionConfigurations, runRecognitionDetectors, runRecognitionScan, startRecognitionScan, readRecognitionRun,
  listRecognitionFindings, listScanFindings, readRecognitionFinding, explainScreeningFinding, listObjectFindings, dispositionRecognitionFinding, rankRecognitionFindings,
  createRecognitionLens, listRecognitionLenses, updateRecognitionLens, recordRecognitionLensDisposition, recordMyFindingDecision, removeMyFindingDecision,
  shareRecognitionLens, listRecognitionLensShares, revokeRecognitionLensShare, openRecognitionLens, listSharedRecognitionLenses, copyRecognitionLens,
  designateRecognitionOutcome, revokeRecognitionOutcome, listRecognitionOutcomes, computeRecognitionAssociations, startRecognitionAssociations, listRecognitionAssociations,
  investigateRecognition,
  listClauseLibraries, getClauseLibrary, createClauseLibrary, saveClauseLibrary, archiveClauseLibrary, explainClauseFinding,
] as const;
