// Asking and running (spec 26, 27): a question compiled to an answer, a refusal or a
// clarification; a plan in structure run without a model call; a stored plan; the reader's
// vocabulary for building plans in Explorer and Studio; and the further pages of a result.
// The gateway decides the route's permission first; compile decides query.compile and
// query.advanced again, and every element is checked against the reader's vocabulary.

import * as cp from '../compile/compile.contract.ts';
import * as pm from '../compile/personalModel.contract.ts';
import * as oh from '../compile/objectHistory.contract.ts';
import * as cal from '../compile/calendar.contract.ts';
import * as ex from '../executor/result.contract.ts';
import * as se from '../executor/series.contract.ts';
import * as at from '../executor/actionTargets.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';

const view = { permission: 'ontology.view' };

export const compileQuestionRoute = definePublicRoute({
  name: 'compileQuestion', reads: true, method: 'POST', path: '/questions', session: 'complete', permission: { permission: 'query.compile' },
  body: cp.compileQuestion.body, response: cp.compileQuestion.response, forwards: cp.compileQuestion,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const runStructuredPlan = definePublicRoute({
  name: 'runStructuredPlan', reads: true, method: 'POST', path: '/plans', session: 'complete', permission: view,
  body: cp.compilePlan.body, response: cp.compilePlan.response, forwards: cp.compilePlan,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const readCompiledPlan = definePublicRoute({
  name: 'readCompiledPlan', method: 'GET', path: '/plans/:planId', session: 'complete', permission: view,
  params: cp.getCompiledPlan.params, response: cp.getCompiledPlan.response, forwards: cp.getCompiledPlan,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** D423: the organisation's metrics, each worked out now against its target, as the reader. Never metered. */
export const measureOntologyMetrics = definePublicRoute({
  name: 'measureOntologyMetrics', reads: true, method: 'POST', path: '/metrics/measurements', session: 'complete', permission: view,
  body: cp.measureMetrics.body, response: cp.measureMetrics.response, forwards: cp.measureMetrics,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** D425: a plan in the model's names, run as the caller: an API client's (code and AI agents: the MCP server's query tool), never a page's. Never metered. */
export const runNamedPlan = definePublicRoute({
  name: 'runNamedPlan', reads: true, method: 'POST', path: '/plans/named', session: 'complete', permission: view,
  body: cp.runNamedPlan.body, response: cp.runNamedPlan.response, forwards: cp.runNamedPlan,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** D405: questions to start from, written from the person's own data. */
export const readQuestionSuggestions = definePublicRoute({
  name: 'readQuestionSuggestions', method: 'GET', path: '/question-suggestions', session: 'complete', permission: { permission: 'query.compile' },
  response: cp.suggestQuestions.response, forwards: cp.suggestQuestions,
  call: () => ({}), reply: (output) => output,
});

export const readVocabulary = definePublicRoute({
  name: 'readVocabulary', method: 'GET', path: '/vocabulary', session: 'complete', permission: view,
  query: cp.getVocabulary.query, response: cp.getVocabulary.response, forwards: cp.getVocabulary,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});

/** A result again, header and first page (spec 31.2): its own actor's, which the executor checks. */
export const readResult = definePublicRoute({
  name: 'readResult', method: 'GET', path: '/results/:queryId', session: 'complete', ownRecords: true,
  params: ex.readResult.params, response: ex.readResult.response, forwards: ex.readResult,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** A result put into words by Silo's AI for its own actor (2026-12-02), under the result_narrative carve-out. */
export const narrateResult = definePublicRoute({
  name: 'narrateResult', reads: true, method: 'POST', path: '/results/:queryId/narratives', session: 'complete', ownRecords: true,
  params: ex.narrateResultFor.params, body: ex.narrateResultFor.body, response: ex.narrateResultFor.response, forwards: ex.narrateResultFor,
  call: (input) => ({ params: input.params, body: input.body }), reply: (output) => output,
});

/** A result's pages are its own actor's: the executor checks, so no permission covers them. */
export const readResultPage = definePublicRoute({
  name: 'readResultPage', method: 'GET', path: '/results/:queryId/pages/:page', session: 'complete', ownRecords: true,
  params: ex.readResultPage.params, response: ex.readResultPage.response, forwards: ex.readResultPage,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** One object, read live under the reader's access (spec 34.2, 34.3), with their own calculations and sets of its type. */
export const readObjectView = definePublicRoute({
  name: 'readObjectView', reads: true, method: 'POST', path: '/objects/view', session: 'complete', permission: view,
  body: pm.readMyObjectView.body, response: pm.readMyObjectView.response, forwards: pm.readMyObjectView,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** D426: one object's history across systems: its systems' dates, observed changes, Silo's Actions and findings. */
export const readObjectHistory = definePublicRoute({
  name: 'readObjectHistory', reads: true, method: 'POST', path: '/objects/history', session: 'complete', permission: view,
  body: oh.readObjectHistory.body, response: oh.readObjectHistory.response, forwards: oh.readObjectHistory,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** One object's time series (D311): its points, by window or as a chart, read where they live under the reader's access. */
export const readSeries = definePublicRoute({
  name: 'readSeries', reads: true, method: 'POST', path: '/objects/series', session: 'complete', permission: view,
  body: se.readSeries.body, response: se.readSeries.response, forwards: se.readSeries,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** A selection's targets for an Action (spec 29.6): what a proposal from the canvas would write, for one who may propose. */
export const resolveActionTargets = definePublicRoute({
  name: 'resolveActionTargets', reads: true, method: 'POST', path: '/objects/action-targets', session: 'complete', permission: { permission: 'mutation.propose' },
  body: at.resolveActionTargets.body, response: at.resolveActionTargets.response, forwards: at.resolveActionTargets, maxBodyBytes: 512 * 1024,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const readOrganisationCalendar = definePublicRoute({
  name: 'readOrganisationCalendar', method: 'GET', path: '/organisation/calendar', session: 'complete', decidedByService: 'any member reads the calendar their periods are reckoned in',
  response: cal.getOrganisationCalendar.response, forwards: cal.getOrganisationCalendar, call: () => ({}), reply: (o) => o,
});

export const setOrganisationCalendarRoute = definePublicRoute({
  name: 'setOrganisationCalendar', method: 'PUT', path: '/organisation/calendar', session: 'complete', permission: { permission: 'calendar.manage' },
  body: cal.setOrganisationCalendar.body, response: cal.setOrganisationCalendar.response, forwards: cal.setOrganisationCalendar,
  call: (i) => ({ body: i.body }), reply: (o) => o,
});

// Each person's own model (docs/siloPersonalModel.doc.md; 4 Dec 2026): their own names reach only their own records
// (compile scopes each to the membership in the context); an administrator's read is decided by compile, through policy
// over the person read.
export const readMyModel = definePublicRoute({
  name: 'readMyModel', method: 'GET', path: '/my-model', session: 'complete', ownRecords: true,
  response: pm.readMyModel.response, forwards: pm.readMyModel,
  call: () => ({}), reply: (output) => output,
});

export const setMyName = definePublicRoute({
  name: 'setMyName', method: 'PUT', path: '/my-model/names', session: 'complete', ownRecords: true,
  body: pm.setMyName.body, response: pm.setMyName.response, forwards: pm.setMyName,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const removeMyName = definePublicRoute({
  name: 'removeMyName', method: 'DELETE', path: '/my-model/names/:nameId', session: 'complete', ownRecords: true,
  params: pm.removeMyName.params, response: pm.removeMyName.response, forwards: pm.removeMyName,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** Stage 2: a person's own calculations and metrics, their own records only. */
export const saveMyCalculation = definePublicRoute({
  name: 'saveMyCalculation', method: 'PUT', path: '/my-model/calculations', session: 'complete', ownRecords: true,
  body: pm.saveMyCalculation.body, response: pm.saveMyCalculation.response, forwards: pm.saveMyCalculation,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const removeMyCalculation = definePublicRoute({
  name: 'removeMyCalculation', method: 'DELETE', path: '/my-model/calculations/:calculationId', session: 'complete', ownRecords: true,
  params: pm.removeMyCalculation.params, response: pm.removeMyCalculation.response, forwards: pm.removeMyCalculation,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const saveMyMetric = definePublicRoute({
  name: 'saveMyMetric', method: 'PUT', path: '/my-model/metrics', session: 'complete', ownRecords: true,
  body: pm.saveMyMetric.body, response: pm.saveMyMetric.response, forwards: pm.saveMyMetric,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const removeMyMetric = definePublicRoute({
  name: 'removeMyMetric', method: 'DELETE', path: '/my-model/metrics/:metricId', session: 'complete', ownRecords: true,
  params: pm.removeMyMetric.params, response: pm.removeMyMetric.response, forwards: pm.removeMyMetric,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** Stage 3: a saved set put in a person's model, or taken out; their own records only. */
export const addMySet = definePublicRoute({
  name: 'addMySet', method: 'PUT', path: '/my-model/sets', session: 'complete', ownRecords: true,
  body: pm.addMySet.body, response: pm.addMySet.response, forwards: pm.addMySet,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const removeMySet = definePublicRoute({
  name: 'removeMySet', method: 'DELETE', path: '/my-model/sets/:setId', session: 'complete', ownRecords: true,
  params: pm.removeMySet.params, response: pm.removeMySet.response, forwards: pm.removeMySet,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** Stage 4: what Silo learns from how a person works, their own records only. */
export const readMyLearning = definePublicRoute({
  name: 'readMyLearning', method: 'GET', path: '/my-model/learning', session: 'complete', ownRecords: true,
  response: pm.readMyLearning.response, forwards: pm.readMyLearning,
  call: () => ({}), reply: (output) => output,
});

export const recordMyUses = definePublicRoute({
  name: 'recordMyUses', method: 'POST', path: '/my-model/uses', session: 'complete', ownRecords: true,
  body: pm.recordMyUses.body, response: pm.recordMyUses.response, forwards: pm.recordMyUses,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const setMyLearning = definePublicRoute({
  name: 'setMyLearning', method: 'PUT', path: '/my-model/learning', session: 'complete', ownRecords: true,
  body: pm.setMyLearning.body, response: pm.setMyLearning.response, forwards: pm.setMyLearning,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const resetMyLearning = definePublicRoute({
  name: 'resetMyLearning', method: 'DELETE', path: '/my-model/learning/uses', session: 'complete', ownRecords: true,
  response: pm.resetMyLearning.response, forwards: pm.resetMyLearning,
  call: () => ({}), reply: (output) => output,
});

/** Stage 6: sharing from a person's own model, and proposing a metric of theirs (decided by ontology as any proposal). */
export const listMyShares = definePublicRoute({
  name: 'listMyShares', method: 'GET', path: '/my-model/shares', session: 'complete', ownRecords: true,
  response: pm.listMyShares.response, forwards: pm.listMyShares,
  call: () => ({}), reply: (output) => output,
});

export const shareMyElement = definePublicRoute({
  name: 'shareMyElement', method: 'POST', path: '/my-model/shares', session: 'complete', ownRecords: true,
  body: pm.shareMyElement.body, response: pm.shareMyElement.response, forwards: pm.shareMyElement,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const removeMyShare = definePublicRoute({
  name: 'removeMyShare', method: 'DELETE', path: '/my-model/shares/:shareId', session: 'complete', ownRecords: true,
  params: pm.removeMyShare.params, response: pm.removeMyShare.response, forwards: pm.removeMyShare,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const copySharedElement = definePublicRoute({
  name: 'copySharedElement', method: 'POST', path: '/my-model/shares/:shareId/copies', session: 'complete', ownRecords: true,
  params: pm.copySharedElement.params, response: pm.copySharedElement.response, forwards: pm.copySharedElement,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const proposeMyMetric = definePublicRoute({
  name: 'proposeMyMetric', method: 'POST', path: '/my-model/metrics/:metricId/proposals', session: 'complete', ownRecords: true,
  params: pm.proposeMyMetric.params, response: pm.proposeMyMetric.response, forwards: pm.proposeMyMetric,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const proposeMyCalculation = definePublicRoute({
  name: 'proposeMyCalculation', method: 'POST', path: '/my-model/calculations/:calculationId/proposals', session: 'complete', ownRecords: true,
  params: pm.proposeMyCalculation.params, response: pm.proposeMyCalculation.response, forwards: pm.proposeMyCalculation,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const proposeMyName = definePublicRoute({
  name: 'proposeMyName', method: 'POST', path: '/my-model/names/:nameId/proposals', session: 'complete', ownRecords: true,
  params: pm.proposeMyName.params, response: pm.proposeMyName.response, forwards: pm.proposeMyName,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});
export const proposeMySet = definePublicRoute({
  name: 'proposeMySet', method: 'POST', path: '/my-model/sets/:setId/proposals', session: 'complete', ownRecords: true,
  params: pm.proposeMySet.params, response: pm.proposeMySet.response, forwards: pm.proposeMySet,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const readMemberModel = definePublicRoute({
  name: 'readMemberModel', method: 'POST', path: '/admin/members/:membershipId/model-reads', session: 'complete',
  decidedByService: 'compile asks policy for member.model_read over the person read (organisation-wide or on a scope they belong to), and records the read',
  params: pm.readMemberModel.params, response: pm.readMemberModel.response, forwards: pm.readMemberModel,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const QUERY_ROUTES = [readMyModel, setMyName, removeMyName, saveMyCalculation, removeMyCalculation, saveMyMetric, removeMyMetric, addMySet, removeMySet, readMyLearning, recordMyUses, setMyLearning, resetMyLearning, listMyShares, shareMyElement, removeMyShare, copySharedElement, proposeMyMetric, proposeMyCalculation, proposeMyName, proposeMySet, readMemberModel, compileQuestionRoute, runStructuredPlan, readCompiledPlan, readVocabulary, readQuestionSuggestions, readResult, readResultPage, narrateResult, readObjectView, readObjectHistory, readSeries, resolveActionTargets,
  readOrganisationCalendar, setOrganisationCalendarRoute, measureOntologyMetrics, runNamedPlan];
