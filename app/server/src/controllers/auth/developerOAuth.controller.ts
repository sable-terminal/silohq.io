// The auth service's Developer Mode OAuth endpoints (ENG-723): contracts to services/auth/developerOAuth.

import type {
  createOAuthApplication, decideDeviceAuthorisation, decideOAuthAuthorisation, issueOAuthToken, listOAuthApplications, listOAuthGrants,
  readDeviceAuthorisation, readOAuthAuthorisation, registerOAuthClient, revokeOAuthApplication, revokeOAuthGrant, revokeOAuthToken,
  rotateOAuthApplicationSecret, startDeviceAuthorisation,
} from '../../contracts/auth/developerOAuth.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { AuthDeps } from '../../services/auth/deps.service.ts';
import * as oauth from '../../services/auth/developerOAuth.service.ts';

export function developerOAuthController(deps: AuthDeps): {
  createOAuthApplication: RouteHandlers<typeof createOAuthApplication>;
  listOAuthApplications: RouteHandlers<typeof listOAuthApplications>;
  revokeOAuthApplication: RouteHandlers<typeof revokeOAuthApplication>;
  rotateOAuthApplicationSecret: RouteHandlers<typeof rotateOAuthApplicationSecret>;
  listOAuthGrants: RouteHandlers<typeof listOAuthGrants>;
  revokeOAuthGrant: RouteHandlers<typeof revokeOAuthGrant>;
  readOAuthAuthorisation: RouteHandlers<typeof readOAuthAuthorisation>;
  decideOAuthAuthorisation: RouteHandlers<typeof decideOAuthAuthorisation>;
  startDeviceAuthorisation: RouteHandlers<typeof startDeviceAuthorisation>;
  readDeviceAuthorisation: RouteHandlers<typeof readDeviceAuthorisation>;
  decideDeviceAuthorisation: RouteHandlers<typeof decideDeviceAuthorisation>;
  issueOAuthToken: RouteHandlers<typeof issueOAuthToken>;
  revokeOAuthToken: RouteHandlers<typeof revokeOAuthToken>;
  registerOAuthClient: RouteHandlers<typeof registerOAuthClient>;
} {
  return {
    createOAuthApplication: { handle: (input, ctx) => oauth.createApplication(deps, ctx, input.body) },
    listOAuthApplications: { handle: (input, ctx) => oauth.listApplications(deps, ctx, input.query.every === 'true') },
    revokeOAuthApplication: { handle: (input, ctx) => oauth.revokeApplication(deps, ctx, input.params.applicationId) },
    rotateOAuthApplicationSecret: { handle: (input, ctx) => oauth.rotateApplicationSecret(deps, ctx, input.params.applicationId) },
    listOAuthGrants: { handle: (input, ctx) => oauth.listGrants(deps, ctx, input.query.every === 'true') },
    revokeOAuthGrant: { handle: (input, ctx) => oauth.revokeGrant(deps, ctx, input.params.grantId) },
    readOAuthAuthorisation: { handle: (input, ctx) => oauth.readAuthorisation(deps, ctx, input.query) },
    decideOAuthAuthorisation: { handle: (input, ctx) => oauth.decideAuthorisation(deps, ctx, input.body) },
    startDeviceAuthorisation: { handle: (input) => oauth.startDevice(deps, input.body) },
    readDeviceAuthorisation: { handle: (input, ctx) => oauth.readDevice(deps, ctx, input.query.userCode) },
    decideDeviceAuthorisation: { handle: (input, ctx) => oauth.decideDevice(deps, ctx, input.body) },
    issueOAuthToken: { handle: (input, ctx) => oauth.issueOAuthToken(deps, input.body, ctx.correlationId) },
    revokeOAuthToken: {
      async handle(input, ctx) {
        await oauth.revokeOAuthToken(deps, input.body, ctx.correlationId);
      },
    },
    registerOAuthClient: { handle: (input) => oauth.registerClient(deps, input.body) },
  };
}
