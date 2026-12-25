// The credential service's ledger endpoints (ENG-714): Silo's Xero connection, its calls and its revocation, for the
// billing service.

import type { connectLedger, revokeLedger, sendLedgerRequest } from '../../contracts/credential/ledger.contract.ts';
import type { HandlerContext, RouteHandlers } from '../../infra/http.infra.ts';
import type { Caller } from '../../services/credential/connectionCredential.service.ts';
import type { LedgerCredentials } from '../../services/credential/ledger.service.ts';

const callerOf = (ctx: HandlerContext): Caller => ({ request: ctx.request, caller: ctx.caller, correlationId: ctx.correlationId });

export function ledgerController(ledger: LedgerCredentials) {
  return {
    connect: {
      handle: ({ body }, ctx) => ledger.connect(callerOf(ctx), body),
    } satisfies RouteHandlers<typeof connectLedger>,
    send: {
      handle: ({ body }, ctx) => ledger.send(callerOf(ctx), body),
    } satisfies RouteHandlers<typeof sendLedgerRequest>,
    revoke: {
      handle: ({ body }, ctx) => ledger.revoke(callerOf(ctx), body.credentialId),
    } satisfies RouteHandlers<typeof revokeLedger>,
  };
}
