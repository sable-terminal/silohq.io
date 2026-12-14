// actions' grants for conformance's write class, webhook deliveries and Silo stores through the agent (contracts/actions/grant.contract.ts).

import type { signSandboxWriteGrant, signSiloStoreGrant, signWebhookGrant } from '../../contracts/actions/grant.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { WriteBackDeps } from '../../services/actions/deps.service.ts';
import { signSandboxGrant, signSiloStoreGrant as signSiloStoreGrantFor, signWebhookGrant as signWebhookGrantFor } from '../../services/actions/grants.service.ts';

export function grantController(deps: WriteBackDeps): RouteHandlers<typeof signSandboxWriteGrant> {
  return { handle: ({ body }, ctx) => signSandboxGrant(deps, ctx, body) };
}

export function webhookGrantController(deps: WriteBackDeps): RouteHandlers<typeof signWebhookGrant> {
  return { handle: ({ params, body }, ctx) => signWebhookGrantFor(deps, ctx, params.deliveryId, body.payloadSha256) };
}

/** D326: Silo's own statements on the customer's store a Silo is kept in. */
export function siloStoreGrantController(deps: WriteBackDeps): RouteHandlers<typeof signSiloStoreGrant> {
  return { handle: ({ body }, ctx) => signSiloStoreGrantFor(deps, ctx, body) };
}
