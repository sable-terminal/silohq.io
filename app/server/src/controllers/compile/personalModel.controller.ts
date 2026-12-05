// Each person's own model (docs/siloPersonalModel.doc.md; 4 Dec 2026): their own names, calculations and metrics, and
// administrators' reads; stage 4, what Silo learns from how they work.

import type {
  addMySet, readMemberModel, readMyLearning, readMyModel, recordMyUses, removeMyCalculation, removeMyMetric, removeMyName, removeMySet, resetMyLearning,
  saveMyCalculation, saveMyMetric, setMyLearning, setMyName,
} from '../../contracts/compile/personalModel.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { CompileDeps } from '../../services/compile/compile.service.ts';
import {
  addMySetNow, readMemberModelNow, readMyModelNow, removeMyCalculationNow, removeMyMetricNow, removeMyNameNow, removeMySetNow, saveMyCalculationNow, saveMyMetricNow,
  setMyNameNow,
} from '../../services/compile/personalModel.service.ts';
import { readMyLearningNow, recordMyUsesNow, resetMyLearningNow, setMyLearningNow } from '../../services/compile/learning.service.ts';

export function personalModelController(deps: CompileDeps): {
  readMyModel: RouteHandlers<typeof readMyModel>;
  setMyName: RouteHandlers<typeof setMyName>;
  removeMyName: RouteHandlers<typeof removeMyName>;
  saveMyCalculation: RouteHandlers<typeof saveMyCalculation>;
  removeMyCalculation: RouteHandlers<typeof removeMyCalculation>;
  saveMyMetric: RouteHandlers<typeof saveMyMetric>;
  removeMyMetric: RouteHandlers<typeof removeMyMetric>;
  addMySet: RouteHandlers<typeof addMySet>;
  removeMySet: RouteHandlers<typeof removeMySet>;
  readMemberModel: RouteHandlers<typeof readMemberModel>;
  readMyLearning: RouteHandlers<typeof readMyLearning>;
  recordMyUses: RouteHandlers<typeof recordMyUses>;
  setMyLearning: RouteHandlers<typeof setMyLearning>;
  resetMyLearning: RouteHandlers<typeof resetMyLearning>;
} {
  return {
    readMyModel: { handle: (_input, ctx) => readMyModelNow(deps, ctx) },
    setMyName: { handle: ({ body }, ctx) => setMyNameNow(deps, ctx, body) },
    removeMyName: { handle: ({ params }, ctx) => removeMyNameNow(deps, ctx, params.nameId) },
    saveMyCalculation: { handle: ({ body }, ctx) => saveMyCalculationNow(deps, ctx, body) },
    removeMyCalculation: { handle: ({ params }, ctx) => removeMyCalculationNow(deps, ctx, params.calculationId) },
    saveMyMetric: { handle: ({ body }, ctx) => saveMyMetricNow(deps, ctx, body) },
    removeMyMetric: { handle: ({ params }, ctx) => removeMyMetricNow(deps, ctx, params.metricId) },
    addMySet: { handle: ({ body }, ctx) => addMySetNow(deps, ctx, body.objectSetId) },
    removeMySet: { handle: ({ params }, ctx) => removeMySetNow(deps, ctx, params.setId) },
    readMemberModel: { handle: ({ params }, ctx) => readMemberModelNow(deps, ctx, params.membershipId) },
    readMyLearning: { handle: (_input, ctx) => readMyLearningNow(deps, ctx) },
    recordMyUses: { handle: ({ body }, ctx) => recordMyUsesNow(deps, ctx, body.uses) },
    setMyLearning: { handle: ({ body }, ctx) => setMyLearningNow(deps, ctx, body.on) },
    resetMyLearning: { handle: (_input, ctx) => resetMyLearningNow(deps, ctx) },
  };
}
