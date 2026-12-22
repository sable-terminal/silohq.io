// D326 stage 2: a Silo's files kept in the customer's own bucket or SFTP server: Silo's own file
// operations on them, and the check before one is chosen (contracts/connect-runtime/siloFiles.contract.ts).

import type { readConnectionBucket } from '../../contracts/connect-runtime/connectionBucket.contract.ts';
import type { readConnectionTopic } from '../../contracts/connect-runtime/connectionTopic.contract.ts';
import { readConnectionTopic as topic } from '../../services/connect-runtime/connectionTopic.service.ts';
import type { checkSiloFiles, runSiloFiles } from '../../contracts/connect-runtime/siloFiles.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { RuntimeDeps } from '../../services/connect-runtime/read.service.ts';
import { checkSiloFiles as check, readConnectionBucket as bucket, runSiloFiles as run } from '../../services/connect-runtime/siloFiles.service.ts';

export function siloFilesController(deps: RuntimeDeps): {
  run: RouteHandlers<typeof runSiloFiles>; check: RouteHandlers<typeof checkSiloFiles>; bucket: RouteHandlers<typeof readConnectionBucket>;
  topic: RouteHandlers<typeof readConnectionTopic>;
} {
  const caller = (ctx: Parameters<RouteHandlers<typeof runSiloFiles>['handle']>[1]) =>
    ({ caller: ctx.caller, request: ctx.request, correlationId: ctx.correlationId, signal: ctx.signal });
  return {
    run: { handle: ({ params, body }, ctx) => run(deps, caller(ctx), params.siloId, body.operation) },
    check: { handle: ({ body }, ctx) => check(deps, caller(ctx), body) },
    // ENG-688: a bucket connection's own files, for a load into the Data Silo.
    bucket: { handle: ({ params, body }, ctx) => bucket(deps, caller(ctx), params.connectionId, body.operation) },
    // ENG-688 (D-1): a Kafka connection's topic, for a stream into the Data Silo.
    topic: { handle: ({ params, body }, ctx) => topic(deps, caller(ctx), params.connectionId, body.object, body.operation) },
  };
}
