// The auth service's Developer Mode endpoints (ENG-722): contracts to services/auth/developerCredentials, the
// organisation's controls (ENG-725) to services/auth/developerPolicy, and usage and request history (ENG-726) to
// services/auth/developerUsage; work asked for from code (ENG-732) to services/auth/developerJobs.

import type {
  createDeveloperCredential, describeIdentity, issueDeveloperSession, readDeveloperTerms, listDeveloperCredentials, recordDeveloperRequests, resolveBearerSession,
  revokeDeveloperCredential, rotateDeveloperCredential, updateDeveloperCredential,
} from '../../contracts/auth/developerCredential.contract.ts';
import type { checkJobSession, openJobSession } from '../../contracts/auth/developerJob.contract.ts';
import type { readDeveloperPolicy, updateDeveloperPolicy } from '../../contracts/auth/developerPolicy.contract.ts';
import type { listDeveloperRequests, readDeveloperUsage } from '../../contracts/auth/developerUsage.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { AuthDeps } from '../../services/auth/deps.service.ts';
import * as developer from '../../services/auth/developerCredentials.service.ts';
import * as jobs from '../../services/auth/developerJobs.service.ts';
import * as policy from '../../services/auth/developerPolicy.service.ts';
import * as usage from '../../services/auth/developerUsage.service.ts';

export function developerController(deps: AuthDeps): {
  createDeveloperCredential: RouteHandlers<typeof createDeveloperCredential>;
  listDeveloperCredentials: RouteHandlers<typeof listDeveloperCredentials>;
  revokeDeveloperCredential: RouteHandlers<typeof revokeDeveloperCredential>;
  rotateDeveloperCredential: RouteHandlers<typeof rotateDeveloperCredential>;
  updateDeveloperCredential: RouteHandlers<typeof updateDeveloperCredential>;
  readDeveloperPolicy: RouteHandlers<typeof readDeveloperPolicy>;
  updateDeveloperPolicy: RouteHandlers<typeof updateDeveloperPolicy>;
  issueDeveloperSession: RouteHandlers<typeof issueDeveloperSession>;
  resolveBearerSession: RouteHandlers<typeof resolveBearerSession>;
  describeIdentity: RouteHandlers<typeof describeIdentity>;
  readDeveloperTerms: RouteHandlers<typeof readDeveloperTerms>;
  openJobSession: RouteHandlers<typeof openJobSession>;
  checkJobSession: RouteHandlers<typeof checkJobSession>;
  recordDeveloperRequests: RouteHandlers<typeof recordDeveloperRequests>;
  listDeveloperRequests: RouteHandlers<typeof listDeveloperRequests>;
  readDeveloperUsage: RouteHandlers<typeof readDeveloperUsage>;
} {
  return {
    createDeveloperCredential: { handle: (input, ctx) => developer.createCredential(deps, ctx, input.body) },
    listDeveloperCredentials: { handle: (input, ctx) => developer.listCredentials(deps, ctx, input.query.every === 'true') },
    revokeDeveloperCredential: { handle: (input, ctx) => developer.revokeCredential(deps, ctx, input.params.credentialId) },
    rotateDeveloperCredential: { handle: (input, ctx) => developer.rotateCredential(deps, ctx, input.params.credentialId) },
    updateDeveloperCredential: { handle: (input, ctx) => developer.updateCredential(deps, ctx, input.params.credentialId, input.body) },
    readDeveloperPolicy: { handle: (_input, ctx) => policy.readPolicy(deps, ctx) },
    updateDeveloperPolicy: { handle: (input, ctx) => policy.updatePolicy(deps, ctx, input.body) },
    issueDeveloperSession: { handle: (input, ctx) => developer.issueDeveloperSession(deps, input.body, ctx.correlationId) },
    resolveBearerSession: { handle: (input) => developer.resolveBearer(deps, input.body.accessToken, input.body.writes === true, input.body.paying === true) },
    describeIdentity: { handle: (_input, ctx) => developer.describeIdentity(deps, ctx) },
    readDeveloperTerms: { handle: (_input, ctx) => developer.readTerms(deps, ctx) },
    openJobSession: { handle: (input, ctx) => jobs.openJobSession(deps, ctx, input.body) },
    checkJobSession: { handle: (input, ctx) => jobs.checkJobSession(deps, ctx, input.body) },
    recordDeveloperRequests: {
      async handle(input) {
        await developer.recordRequests(deps, input.body.requests);
      },
    },
    listDeveloperRequests: { handle: (input, ctx) => usage.listRequests(deps, ctx, input.query) },
    readDeveloperUsage: { handle: (input, ctx) => usage.readUsage(deps, ctx, input.query) },
  };
}
