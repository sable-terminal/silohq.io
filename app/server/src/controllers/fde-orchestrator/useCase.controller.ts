// The AI FDE's use cases (D325): thin, over services/fde-orchestrator/useCases.service.ts. The
// person comes from the request context; the gateway has checked what one permission can state,
// and the service decides the rest (who described it, who it is asked of; ENG-626: whose responsibility a requirement touches).

import * as u from '../../contracts/fde-orchestrator/useCase.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { UseCases } from '../../services/fde-orchestrator/useCases.service.ts';

export function useCaseController(useCases: UseCases) {
  return {
    describe: {
      handle: (input, ctx) => useCases.describe(ctx, input.params.engagementId, input.body.description, input.body.findingId),
      resultRef: (out) => out.id, replay: (ref, ctx) => useCases.get(ctx, ref!),
    } satisfies RouteHandlers<typeof u.describeUseCase>,
    list: { handle: (input, ctx) => useCases.list(ctx, input.params.engagementId) } satisfies RouteHandlers<typeof u.listUseCases>,
    get: { handle: (input, ctx) => useCases.get(ctx, input.params.useCaseId) } satisfies RouteHandlers<typeof u.getUseCase>,
    fixes: { handle: (input, ctx) => useCases.fixes(ctx, input.body.findings) } satisfies RouteHandlers<typeof u.listFindingFixes>,
    mine: { handle: (_input, ctx) => useCases.mine(ctx) } satisfies RouteHandlers<typeof u.listMyUseCaseQuestions>,
    answer: { handle: (input, ctx) => useCases.answer(ctx, input.params.questionId, input.body.answer) } satisfies RouteHandlers<typeof u.answerUseCaseQuestion>,
    assign: { handle: (input, ctx) => useCases.assign(ctx, input.params.questionId, input.body.membershipId) } satisfies RouteHandlers<typeof u.assignUseCaseQuestion>,
    build: { handle: (input, ctx) => useCases.build(ctx, input.params.useCaseId) } satisfies RouteHandlers<typeof u.buildUseCase>,
    abandon: { handle: (input, ctx) => useCases.abandon(ctx, input.params.useCaseId) } satisfies RouteHandlers<typeof u.abandonUseCase>,
    // ENG-626: the requirements contract.
    confirmRequirements: {
      handle: (input, ctx) => useCases.confirmRequirements(ctx, input.params.useCaseId, input.body.requirements),
    } satisfies RouteHandlers<typeof u.confirmUseCaseRequirements>,
    addRequirement: {
      handle: (input, ctx) => useCases.addRequirement(ctx, input.params.useCaseId, input.body),
      resultRef: (out) => out.id, replay: (ref, ctx) => useCases.get(ctx, ref!),
    } satisfies RouteHandlers<typeof u.addUseCaseRequirement>,
    amendRequirement: { handle: (input, ctx) => useCases.amendRequirement(ctx, input.params.requirementId, input.body) } satisfies RouteHandlers<typeof u.amendUseCaseRequirement>,
    withdrawRequirement: {
      handle: (input, ctx) => useCases.withdrawRequirement(ctx, input.params.requirementId, input.body),
    } satisfies RouteHandlers<typeof u.withdrawUseCaseRequirement>,
    waiveRequirement: { handle: (input, ctx) => useCases.waiveRequirement(ctx, input.params.requirementId, input.body) } satisfies RouteHandlers<typeof u.waiveUseCaseRequirement>,
    trace: { handle: (input, ctx) => useCases.trace(ctx, input.params.requirementId) } satisfies RouteHandlers<typeof u.getRequirementTrace>,
    affected: {
      handle: (input, ctx) => useCases.affected(ctx, input.query.artefactKind, input.query.artefactId),
    } satisfies RouteHandlers<typeof u.listAffectedRequirements>,
  };
}
