// connector-builder's endpoints for several systems at once (D428): parsed input to the list and back.

import type {
  changeConnectorBatchItem, getConnectorBatch, listConnectorBatches, startConnectorBatch, testConnectorBatch,
} from '../../contracts/connector-builder/batch.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { ConnectorBatches } from '../../services/connector-builder/batch.service.ts';

export function batchController(batches: ConnectorBatches) {
  return {
    startConnectorBatch: {
      handle: ({ body }, ctx) => batches.start(ctx, body),
      // The list identifies itself: a retry reads it back.
      resultRef: (out) => out.id,
      replay: (ref, ctx) => batches.read(ctx, ref!),
    } satisfies RouteHandlers<typeof startConnectorBatch>,
    listConnectorBatches: {
      handle: ({ query }, ctx) => batches.list(ctx, query.limit),
    } satisfies RouteHandlers<typeof listConnectorBatches>,
    getConnectorBatch: {
      handle: ({ params }, ctx) => batches.read(ctx, params.batchId),
    } satisfies RouteHandlers<typeof getConnectorBatch>,
    changeConnectorBatchItem: {
      handle: ({ params, body }, ctx) => batches.change(ctx, params.batchId, params.itemId, body),
      resultRef: (out) => out.id,
      replay: (ref, ctx) => batches.read(ctx, ref!),
    } satisfies RouteHandlers<typeof changeConnectorBatchItem>,
    testConnectorBatch: {
      handle: ({ params, body }, ctx) => batches.testMany(ctx, params.batchId, body.itemIds),
      resultRef: (out) => out.id,
      replay: (ref, ctx) => batches.read(ctx, ref!),
    } satisfies RouteHandlers<typeof testConnectorBatch>,
  };
}
