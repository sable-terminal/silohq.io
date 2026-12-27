// connector-builder's database endpoints (ENG-768): parsed input to services/connector-builder/database.service.ts and back.

import type { connectDatabase, readDatabaseTables } from '../../contracts/connector-builder/database.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { Databases } from '../../services/connector-builder/database.service.ts';

export function databaseController(databases: Databases) {
  return {
    connectDatabase: {
      handle: ({ body }, ctx) => databases.connect(ctx, body),
      // The connection identifies what was made: a retry answers with it and its connector.
      resultRef: (out) => out.connectionId,
      replay: (ref, ctx) => databases.made(ctx, ref!),
    } satisfies RouteHandlers<typeof connectDatabase>,
    readDatabaseTables: {
      handle: ({ params, body }, ctx) => databases.readTables(ctx, params.connectionId, body.schemas),
    } satisfies RouteHandlers<typeof readDatabaseTables>,
  };
}
