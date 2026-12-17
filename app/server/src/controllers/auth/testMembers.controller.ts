// ENG-628: auth's endpoints for a browser run's test identities: parsed input to the service and back.

import type { endTestMembers, startTestMembers } from '../../contracts/auth/testMembers.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { AuthDeps } from '../../services/auth/deps.service.ts';
import * as tests from '../../services/auth/testMembers.service.ts';

export function testMembersController(deps: AuthDeps): {
  startTestMembers: RouteHandlers<typeof startTestMembers>;
  endTestMembers: RouteHandlers<typeof endTestMembers>;
} {
  return {
    startTestMembers: { handle: (input, ctx) => tests.startTestMembers(deps, ctx, input.body) },
    endTestMembers: { handle: (input, ctx) => tests.endTestMembers(deps, ctx, input.body.runId) },
  };
}
