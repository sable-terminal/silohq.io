// The auth service's Developer Mode endpoints (ENG-722): contracts to services/auth/developerCredentials.

import type {
  createDeveloperCredential, issueDeveloperSession, listDeveloperCredentials, recordDeveloperRequests, resolveBearerSession,
  revokeDeveloperCredential, rotateDeveloperCredential,
} from '../../contracts/auth/developerCredential.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { AuthDeps } from '../../services/auth/deps.service.ts';
import * as developer from '../../services/auth/developerCredentials.service.ts';

export function developerController(deps: AuthDeps): {
  createDeveloperCredential: RouteHandlers<typeof createDeveloperCredential>;
  listDeveloperCredentials: RouteHandlers<typeof listDeveloperCredentials>;
  revokeDeveloperCredential: RouteHandlers<typeof revokeDeveloperCredential>;
  rotateDeveloperCredential: RouteHandlers<typeof rotateDeveloperCredential>;
  issueDeveloperSession: RouteHandlers<typeof issueDeveloperSession>;
  resolveBearerSession: RouteHandlers<typeof resolveBearerSession>;
  recordDeveloperRequests: RouteHandlers<typeof recordDeveloperRequests>;
} {
  return {
    createDeveloperCredential: { handle: (input, ctx) => developer.createCredential(deps, ctx, input.body) },
    listDeveloperCredentials: { handle: (input, ctx) => developer.listCredentials(deps, ctx, input.query.every === 'true') },
    revokeDeveloperCredential: { handle: (input, ctx) => developer.revokeCredential(deps, ctx, input.params.credentialId) },
    rotateDeveloperCredential: { handle: (input, ctx) => developer.rotateCredential(deps, ctx, input.params.credentialId) },
    issueDeveloperSession: { handle: (input, ctx) => developer.issueDeveloperSession(deps, input.body, ctx.correlationId) },
    resolveBearerSession: { handle: (input) => developer.resolveBearer(deps, input.body.accessToken, input.body.writes === true) },
    recordDeveloperRequests: {
      async handle(input) {
        await developer.recordRequests(deps, input.body.requests);
      },
    },
  };
}
