// compile (spec 26): questions in the organisation's own words become validated plans over
// the ontology, through the reader's vocabulary, the model gateway, two checks, the
// planner's bounds and a charge, then run by the executor. Structured plans enter at
// compile without a model call.

import { readObjectHistory } from '../../contracts/compile/objectHistory.contract.ts';
import {
  comparePlans, compileFailure, compilePlan, compileQuestion, copyPlanBinding, openPlanValues, draftPlanTable, getCompiledPlan, getVocabulary, measureMetrics, runCompiledPlan, runNamedPlan, runPlanBehind, suggestQuestions,
} from '../../contracts/compile/compile.contract.ts';
import { analysisFromPlan, compileAnalysis, getAnalysis, runAnalysis } from '../../contracts/compile/analysis.contract.ts';
import { getOrganisationCalendar, setOrganisationCalendar } from '../../contracts/compile/calendar.contract.ts';
import {
  addMySet, carryMyMetric, copySharedElement, listMyShares, proposeMyCalculation, readMyObjectView, proposeMyMetric, proposeMyName, proposeMySet, readMemberModel, readMyLearning, readMyModel, recordMyUses, removeMyCalculation, removeMyMetric,
  removeMyName, removeMySet, removeMyShare, resetMyLearning, saveMyCalculation, saveMyMetric, setMyLearning, setMyName, shareMyElement,
} from '../../contracts/compile/personalModel.contract.ts';
import { personalModelController } from '../../controllers/compile/personalModel.controller.ts';
import { analysisController } from '../../controllers/compile/analysis.controller.ts';
import { calendarController } from '../../controllers/compile/calendar.controller.ts';
import { compileController } from '../../controllers/compile/compile.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';

export const service = defineService({
  name: 'compile',
  // control: compiled plans, the policy version, the calendar, the outbox; data: keyed outcomes.
  needs: { postgres: ['control'], redis: ['data'] },
  create(deps) {
    const compileDeps = {
      databases: deps.databases, services: deps.services, data: deps.redis.data!, bounds: deps.config.executorBounds, logger: deps.logger,
      narrowTypes: deps.config.compile.narrowTypes, keepPlans: deps.config.compile.keepPlans,
    };
    const c = compileController(compileDeps);
    const a = analysisController(compileDeps);
    const calendar = calendarController({ databases: deps.databases, services: deps.services });
    const own = personalModelController(compileDeps);
    return {
      routes: [
        route(getOrganisationCalendar, calendar.get), route(setOrganisationCalendar, calendar.set),
        route(compileQuestion, c.compileQuestion), route(compileFailure, c.compileFailure), route(compilePlan, c.compilePlan), route(getCompiledPlan, c.getCompiledPlan), route(draftPlanTable, c.draftPlanTable), route(comparePlans, c.comparePlans),
        route(getVocabulary, c.getVocabulary), route(runCompiledPlan, c.runCompiledPlan), route(runPlanBehind, c.runPlanBehind), route(suggestQuestions, c.suggestQuestions), route(copyPlanBinding, c.copyPlanBinding), route(openPlanValues, c.openPlanValues), route(measureMetrics, c.measureMetrics), route(runNamedPlan, c.runNamedPlan),
        route(compileAnalysis, a.compileAnalysis), route(runAnalysis, a.runAnalysis), route(getAnalysis, a.getAnalysis), route(analysisFromPlan, a.analysisFromPlan),
        // Each person's own model (4 Dec 2026).
        route(readMyModel, own.readMyModel), route(setMyName, own.setMyName), route(removeMyName, own.removeMyName), route(readMemberModel, own.readMemberModel),
        route(saveMyCalculation, own.saveMyCalculation), route(removeMyCalculation, own.removeMyCalculation),
        route(saveMyMetric, own.saveMyMetric), route(removeMyMetric, own.removeMyMetric),
        route(addMySet, own.addMySet), route(removeMySet, own.removeMySet),
        route(readMyLearning, own.readMyLearning), route(recordMyUses, own.recordMyUses), route(setMyLearning, own.setMyLearning), route(resetMyLearning, own.resetMyLearning),
        route(listMyShares, own.listMyShares), route(shareMyElement, own.shareMyElement), route(removeMyShare, own.removeMyShare),
        route(copySharedElement, own.copySharedElement), route(proposeMyMetric, own.proposeMyMetric),
        route(proposeMyCalculation, own.proposeMyCalculation), route(proposeMyName, own.proposeMyName), route(proposeMySet, own.proposeMySet), route(readMyObjectView, own.readMyObjectView), route(carryMyMetric, own.carryMyMetric), route(readObjectHistory, own.readObjectHistory),
      ],
    };
  },
});
