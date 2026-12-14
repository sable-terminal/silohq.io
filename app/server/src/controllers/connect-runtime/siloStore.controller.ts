// D326: a Silo kept in the customer's own database or warehouse: Silo's own operations on it, and
// the check before one is chosen (contracts/connect-runtime/siloStore.contract.ts).

import type { checkSiloStore, runSiloStore } from '../../contracts/connect-runtime/siloStore.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { RuntimeDeps } from '../../services/connect-runtime/read.service.ts';
import { checkSiloStore as check, runSiloStore as run } from '../../services/connect-runtime/siloStoreWrites.service.ts';

export function siloStoreController(deps: RuntimeDeps): { run: RouteHandlers<typeof runSiloStore>; check: RouteHandlers<typeof checkSiloStore> } {
  const caller = (ctx: Parameters<RouteHandlers<typeof runSiloStore>['handle']>[1]) =>
    ({ caller: ctx.caller, request: ctx.request, correlationId: ctx.correlationId, signal: ctx.signal });
  return {
    run: { handle: ({ params, body }, ctx) => run(deps, caller(ctx), params.siloId, body.operations) },
    check: { handle: ({ body }, ctx) => check(deps, caller(ctx), body) },
  };
}
