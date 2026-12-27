// compile's endpoints. A keyed compile keeps its whole outcome in the data plane, so a
// retry under the same key replays it without a second model call or charge.

import type {
  comparePlans, compileFailure, compilePlan, compileQuestion, copyPlanBinding, openPlanValues, draftPlanTable, getCompiledPlan, getVocabulary, measureMetrics, runCompiledPlan, runNamedPlan, runPlanBehind, suggestQuestions,
} from '../../contracts/compile/compile.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import {
  comparePlansOf, compiledPlan, compileFailureStatement, compileQuestion as compile, compileStructured, copyBinding, openOwnValues, draftTable, keepOutcome, measureMetricsNow, replayOutcome, runNamedPlanNow, runBehind, runCompiled, suggestFirstQuestions, vocabularyOf, type CompileDeps,
} from '../../services/compile/compile.service.ts';

export function compileController(deps: CompileDeps): {
  compileQuestion: RouteHandlers<typeof compileQuestion>;
  compilePlan: RouteHandlers<typeof compilePlan>;
  getCompiledPlan: RouteHandlers<typeof getCompiledPlan>;
  draftPlanTable: RouteHandlers<typeof draftPlanTable>;
  comparePlans: RouteHandlers<typeof comparePlans>;
  getVocabulary: RouteHandlers<typeof getVocabulary>;
  runCompiledPlan: RouteHandlers<typeof runCompiledPlan>;
  runPlanBehind: RouteHandlers<typeof runPlanBehind>;
  measureMetrics: RouteHandlers<typeof measureMetrics>;
  runNamedPlan: RouteHandlers<typeof runNamedPlan>;
  suggestQuestions: RouteHandlers<typeof suggestQuestions>;
  copyPlanBinding: RouteHandlers<typeof copyPlanBinding>;
  openPlanValues: RouteHandlers<typeof openPlanValues>;
  compileFailure: RouteHandlers<typeof compileFailure>;
} {
  // The outcome's reference, kept when the outcome is: handle writes it, resultRef reads it.
  const refs = new WeakMap<object, string>();
  return {
    compileQuestion: {
      async handle({ body }, ctx) {
        const outcome = await compile(deps, ctx, body);
        refs.set(outcome, await keepOutcome(deps, ctx, outcome));
        return outcome;
      },
      resultRef: (outcome) => refs.get(outcome as object) ?? '',
      replay: (ref, ctx) => replayOutcome(deps, ctx, ref),
    },
    compilePlan: { handle: ({ body }, ctx) => compileStructured(deps, ctx, body) },
    getCompiledPlan: { handle: ({ params }, ctx) => compiledPlan(deps, ctx, params.planId) },
    draftPlanTable: { handle: ({ params, body }, ctx) => draftTable(deps, ctx, params.planId, body.bindingId) },
    comparePlans: { handle: ({ body }, ctx) => comparePlansOf(deps, ctx, body) },
    getVocabulary: { handle: ({ query }, ctx) => vocabularyOf(deps, ctx, query.ontologyVersionId, query.branchId) },
    runCompiledPlan: { handle: ({ params, body }, ctx) => runCompiled(deps, ctx, params.planId, body) },
    runPlanBehind: { handle: ({ params, body }, ctx) => runBehind(deps, ctx, params.planId, body) },
    measureMetrics: { handle: ({ body }, ctx) => measureMetricsNow(deps, ctx, body.metricIds, body.carried) },
    runNamedPlan: { handle: ({ body }, ctx) => runNamedPlanNow(deps, ctx, body.plan) },
    suggestQuestions: { handle: (_input, ctx) => suggestFirstQuestions(deps, ctx) },
    copyPlanBinding: { handle: ({ params, body }, ctx) => copyBinding(deps, ctx, params.bindingId, body.toBindingId) },
    openPlanValues: { handle: ({ params, body }, ctx) => openOwnValues(deps, ctx, body.planId, params.bindingId) },
    compileFailure: {
      async handle({ body }, ctx) {
        const outcome = await compileFailureStatement(deps, ctx, body);
        refs.set(outcome, await keepOutcome(deps, ctx, outcome as never));
        return outcome;
      },
      resultRef: (outcome) => refs.get(outcome as object) ?? '',
      replay: async (ref, ctx) => (await replayOutcome(deps, ctx, ref)) as never,
    },
  };
}
