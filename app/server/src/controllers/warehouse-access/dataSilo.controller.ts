// The organisation's own databases in its Data Silo, and SQL in them (ENG-687): thin, over services/warehouse-access.

import type {
  cancelDataSiloStatement, createDataSiloDatabase, dropDataSiloDatabase, grantDataSiloAccess, listDataSiloStatements, readDataSilo,
  readDataSiloDatabase, readDataSiloStatement, revokeDataSiloAccess, runDataSiloStatement,
} from '../../contracts/warehouse/dataSilo.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import * as dataSilo from '../../services/warehouse-access/dataSilo.service.ts';

export function dataSiloController(deps: AccessDeps): {
  readDataSilo: RouteHandlers<typeof readDataSilo>;
  createDataSiloDatabase: RouteHandlers<typeof createDataSiloDatabase>;
  readDataSiloDatabase: RouteHandlers<typeof readDataSiloDatabase>;
  dropDataSiloDatabase: RouteHandlers<typeof dropDataSiloDatabase>;
  grantDataSiloAccess: RouteHandlers<typeof grantDataSiloAccess>;
  revokeDataSiloAccess: RouteHandlers<typeof revokeDataSiloAccess>;
  runDataSiloStatement: RouteHandlers<typeof runDataSiloStatement>;
  listDataSiloStatements: RouteHandlers<typeof listDataSiloStatements>;
  readDataSiloStatement: RouteHandlers<typeof readDataSiloStatement>;
  cancelDataSiloStatement: RouteHandlers<typeof cancelDataSiloStatement>;
} {
  return {
    readDataSilo: { handle: (_input, ctx) => dataSilo.readDataSilo(deps, ctx) },
    createDataSiloDatabase: {
      handle: (input, ctx) => dataSilo.createDatabase(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried create answers with the database it made, as it stands now.
      replay: (ref, ctx) => dataSilo.replayDatabase(deps, ctx, ref!),
    },
    readDataSiloDatabase: { handle: (input, ctx) => dataSilo.readDatabase(deps, ctx, input.params.databaseId) },
    dropDataSiloDatabase: { handle: (input, ctx) => dataSilo.dropOwnDatabase(deps, ctx, input.params.databaseId, input.body.confirmName) },
    grantDataSiloAccess: { handle: (input, ctx) => dataSilo.grantAccess(deps, ctx, input.params.databaseId, input.body.grantee, input.body.level) },
    revokeDataSiloAccess: { handle: (input, ctx) => dataSilo.revokeAccess(deps, ctx, input.params.databaseId, input.params.accessId) },
    runDataSiloStatement: {
      handle: (input, ctx) => dataSilo.runStatement(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried run never runs it again: it answers with the statement the first run queued, as it stands now.
      replay: (ref, ctx) => dataSilo.replayStatement(deps, ctx, ref!),
    },
    listDataSiloStatements: { handle: async (input, ctx) => ({ statements: await dataSilo.listStatements(deps, ctx, input.query.limit ?? 50) }) },
    readDataSiloStatement: { handle: (input, ctx) => dataSilo.readStatement(deps, ctx, input.params.statementId) },
    cancelDataSiloStatement: { handle: (input, ctx) => dataSilo.cancelStatement(deps, ctx, input.params.statementId) },
  };
}
