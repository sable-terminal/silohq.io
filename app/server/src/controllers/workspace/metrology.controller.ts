// Measurement plans and runs (D315): thin, over services/workspace/metrology.service.ts.

import type * as m from '../../contracts/workspace/metrology.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { WorkspaceDeps } from '../../services/workspace/deps.service.ts';
import * as metrology from '../../services/workspace/metrology.service.ts';

export function metrologyController(deps: WorkspaceDeps): {
  createMeasurementPlan: RouteHandlers<typeof m.createMeasurementPlan>;
  listMeasurementPlans: RouteHandlers<typeof m.listMeasurementPlans>;
  getMeasurementPlan: RouteHandlers<typeof m.getMeasurementPlan>;
  saveMeasurementPlan: RouteHandlers<typeof m.saveMeasurementPlan>;
  archiveMeasurementPlan: RouteHandlers<typeof m.archiveMeasurementPlan>;
  runMeasurement: RouteHandlers<typeof m.runMeasurement>;
  listMeasurementRuns: RouteHandlers<typeof m.listMeasurementRuns>;
  readMeasurementView: RouteHandlers<typeof m.readMeasurementView>;
} {
  return {
    createMeasurementPlan: { handle: (input, ctx) => metrology.createPlan(deps, ctx, input.body), resultRef: (out) => out.id, replay: (ref, ctx) => metrology.getPlan(deps, ctx, ref!) },
    listMeasurementPlans: { handle: (input, ctx) => metrology.listPlans(deps, ctx, input.query) },
    getMeasurementPlan: { handle: (input, ctx) => metrology.getPlan(deps, ctx, input.params.planId) },
    saveMeasurementPlan: { handle: (input, ctx) => metrology.savePlan(deps, ctx, input.params.planId, input.body) },
    archiveMeasurementPlan: { handle: (input, ctx) => metrology.archivePlan(deps, ctx, input.params.planId) },
    runMeasurement: {
      handle: (input, ctx) => metrology.runMeasurement(deps, ctx, input.params.planId, input.body), resultRef: (out) => `${out.planId}.${out.id}`,
      // A retry: the run the first request started, as it stands now (its figures are in the Silo, not kept here).
      replay: async (ref, ctx) => { const [planId, runId] = ref!.split('.'); return (await metrology.listRuns(deps, ctx, planId!)).runs.find((r) => r.id === runId)!; },
    },
    listMeasurementRuns: { handle: (input, ctx) => metrology.listRuns(deps, ctx, input.params.planId) },
    readMeasurementView: { handle: (input, ctx) => metrology.readView(deps, ctx, input.params.planId, input.body.scan) },
  };
}
