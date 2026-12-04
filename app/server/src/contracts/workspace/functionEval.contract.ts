// D391, evaluations of AI functions (Foundry's AIP Evals): a person's suite of cases for one AI function (D390), each
// case taken from an object (the text the function reads, as the person saw it, sealed, and the value it should give,
// or that the text does not state one), run against a version of the function, main's or a branch's before it is
// proposed. Each run is scored and kept: a version's score, and a run scoring lower than the one before it with the same
// version (the model changing under it: drift), are shown. The text goes to the model through the gateway as a pipeline's
// AI step does, only while each system it came from lets Silo's AI read its text.

import { backgroundJobView } from './backgroundJob.contract.ts';
import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;
const name = z.string().trim().min(1).max(200);
const params = z.strictObject({ evalId: z.uuid() });

/** At most this many cases in one evaluation: a run reads each one's text. */
export const MAX_EVAL_CASES = 100;

const runSummary = z.object({
  id: z.uuid(),
  functionVersionId: z.uuid(),
  /** The function's version number, on main or the branch it was run on. */
  functionVersion: z.int(),
  branchId: z.uuid().nullable(),
  status: z.enum(['completed', 'failed']),
  failure: z.string().nullable(),
  model: z.string().nullable(),
  total: z.int(),
  passed: z.int(),
  /** It scored lower than the run before it of the same version: the model's reading changed under it. */
  drift: z.boolean(),
  startedAt: z.string(),
});

export const functionEvalView = z.object({
  id: z.uuid(), name: z.string(), ownerMembershipId: z.uuid(),
  functionId: z.uuid(),
  /** The function's name on main now; null where it is no longer there. */
  functionApiName: z.string().nullable(),
  objectTypeId: z.uuid(),
  cases: z.int(),
  latest: runSummary.nullable(),
  createdAt: z.string(), updatedAt: z.string(),
});

export const functionEvalCaseView = z.object({
  id: z.uuid(), objectId: z.uuid(),
  /** The object's title as its adder saw it, kept sealed with the case; null where they could not see it. */
  title: z.string().nullable(),
  /** The value the function should give; null: the text does not state one. */
  expected: z.json(),
  createdAt: z.string(),
});

export const functionEvalRunView = runSummary.extend({
  /** Each case: what it should give, what Silo's AI read, and whether they agree. */
  cases: z.array(z.object({ caseId: z.uuid(), objectId: z.uuid(), outcome: z.enum(['pass', 'fail']), expected: z.json(), got: z.json() })),
});

export const createFunctionEval = defineContract({
  service: 'workspace', name: 'createFunctionEval', method: 'POST', path: '/v1/function-evals', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  /** branchId: a function on a branch the caller may compile against, evaluated before it is proposed. */
  body: z.strictObject({ name, functionApiName: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), branchId: z.uuid().optional() }),
  response: functionEvalView, status: 201,
});

export const listFunctionEvals = defineContract({
  service: 'workspace', name: 'listFunctionEvals', method: 'GET', path: '/v1/function-evals', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ functionId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }),
  response: z.object({ evals: z.array(functionEvalView) }),
});

export const getFunctionEval = defineContract({
  service: 'workspace', name: 'getFunctionEval', method: 'GET', path: '/v1/function-evals/:evalId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  response: functionEvalView.extend({ caseList: z.array(functionEvalCaseView), runs: z.array(runSummary) }),
});

/** A case from an object: its text read now as the caller, through the executor, and kept sealed with the value it should give. */
export const addFunctionEvalCase = defineContract({
  service: 'workspace', name: 'addFunctionEvalCase', method: 'POST', path: '/v1/function-evals/:evalId/cases', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({
    objectId: z.uuid(), expected: z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]),
    /** The text read as the function on this branch reads it (its properties there), where it is not on main. */
    branchId: z.uuid().optional(),
  }),
  response: functionEvalCaseView, status: 201,
});

export const removeFunctionEvalCase = defineContract({
  service: 'workspace', name: 'removeFunctionEvalCase', method: 'DELETE', path: '/v1/function-evals/:evalId/cases/:caseId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ evalId: z.uuid(), caseId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

/** Every case run against the function's version on main, or on a branch the caller may compile against. */
export const runFunctionEval = defineContract({
  service: 'workspace', name: 'runFunctionEval', method: 'POST', path: '/v1/function-evals/:evalId/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({ branchId: z.uuid().optional() }),
  response: functionEvalRunView, status: 201,
  timeoutMs: 270_000,
});

/** Background work (4 Dec 2026): every case run after the request returns; the run appears once it is done. */
export const startFunctionEvalRun = defineContract({
  service: 'workspace', name: 'startFunctionEvalRun', method: 'POST', path: '/v1/function-evals/:evalId/run-jobs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  body: z.strictObject({ branchId: z.uuid().optional() }),
  response: z.object({ job: backgroundJobView }), status: 202,
});

export const getFunctionEvalRun = defineContract({
  service: 'workspace', name: 'getFunctionEvalRun', method: 'GET', path: '/v1/function-evals/:evalId/runs/:runId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ evalId: z.uuid(), runId: z.uuid() }),
  response: functionEvalRunView,
});

export const archiveFunctionEval = defineContract({
  service: 'workspace', name: 'archiveFunctionEval', method: 'POST', path: '/v1/function-evals/:evalId/archive', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params,
  response: z.object({ archived: z.boolean() }),
});
