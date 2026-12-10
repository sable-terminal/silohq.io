// connector-builder's endpoints: parsed input to the AI builder and back.

import type {
  confirmBuild, draftConnector, getBuild, getConnectorDraft, getSetupEnvironment, previewBuild, probeBuild, provisionConnection, rebuildConnection, repairSignIn,
  startConnectorDraft,
} from '../../contracts/connector-builder/build.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { ConnectorBuilder } from '../../services/connector-builder/builder.service.ts';

export function buildController(builder: ConnectorBuilder) {
  return {
    draftConnector: {
      handle: ({ body }, ctx) => builder.draft(ctx, body),
      // The sandbox connection identifies the build: a retry reads it back.
      resultRef: (out) => out.connectionId,
      replay: (ref, ctx) => builder.get(ctx, ref!),
    } satisfies RouteHandlers<typeof draftConnector>,
    startConnectorDraft: {
      handle: ({ body }, ctx) => builder.startDraft(ctx, body),
      // The draft identifies itself: a retry gets the same one back.
      resultRef: (out) => out.draftId,
      replay: async (ref) => ({ draftId: ref! }),
    } satisfies RouteHandlers<typeof startConnectorDraft>,
    getConnectorDraft: {
      handle: ({ params }, ctx) => builder.getDraft(ctx, params.draftId),
    } satisfies RouteHandlers<typeof getConnectorDraft>,
    probeBuild: {
      handle: ({ params }, ctx) => builder.probe(ctx, params.connectionId),
      resultRef: (out) => out.connectionId,
      replay: (ref, ctx) => builder.get(ctx, ref!),
    } satisfies RouteHandlers<typeof probeBuild>,
    rebuildConnection: {
      handle: ({ params }, ctx) => builder.rebuild(ctx, params.connectionId),
      resultRef: (out) => out.connectionId,
      replay: (ref, ctx) => builder.get(ctx, ref!),
    } satisfies RouteHandlers<typeof rebuildConnection>,
    repairSignIn: {
      handle: ({ params, body }, ctx) => builder.repairSignIn(ctx, params.connectionId, body),
    } satisfies RouteHandlers<typeof repairSignIn>,
    provisionConnection: {
      handle: ({ params, body }, ctx) => builder.provision(ctx, params.connectionId, body.values),
    } satisfies RouteHandlers<typeof provisionConnection>,
    getSetupEnvironment: {
      handle: async () => builder.setupEnvironment(),
    } satisfies RouteHandlers<typeof getSetupEnvironment>,
    getBuild: {
      handle: ({ params }, ctx) => builder.get(ctx, params.connectionId),
    } satisfies RouteHandlers<typeof getBuild>,
    previewBuild: {
      handle: ({ params, body }, ctx) => builder.preview(ctx, params.connectionId, body.object, body.limit),
    } satisfies RouteHandlers<typeof previewBuild>,
    confirmBuild: {
      handle: ({ params, body }, ctx) => builder.confirm(ctx, params.connectionId, body.decisions),
      resultRef: (out) => out.connectionId,
      replay: (ref, ctx) => builder.get(ctx, ref!),
    } satisfies RouteHandlers<typeof confirmBuild>,
  };
}
