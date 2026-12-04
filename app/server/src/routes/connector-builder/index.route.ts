// connector-builder (catalogue; spec 16.3): the AI route to a connector. Documentation to a
// draft (OpenAPI compiled; pasted documentation through the model gateway), then probe,
// reconcile, conform and propose in the background, each stage recorded in
// connect.probe_runs; the person confirms, and a holder of connector.verify verifies.

import {
  confirmBuild, draftConnector, getBuild, getConnectorDraft, previewBuild, probeBuild, rebuildConnection, startConnectorDraft,
} from '../../contracts/connector-builder/build.contract.ts';
import { buildController } from '../../controllers/connector-builder/build.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { createConnectorBuilder } from '../../services/connector-builder/builder.service.ts';

export const service = defineService({
  name: 'connector-builder',
  // redis-data holds the idempotency keys of drafts, probes and confirmations, and (D368) drafts written in the background.
  needs: { postgres: ['control'], redis: ['data'] },
  create(deps) {
    // Background work (4 Dec 2026): drafts, probes, rebuilds and carry-ons run by this service's worker as whoever asked.
    let worker: JobWorker | undefined;
    const builder = createConnectorBuilder({
      databases: deps.databases, services: deps.services, logger: deps.logger, data: deps.redis.data!, wake: () => worker?.wake(),
    });
    worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, { service: 'connector-builder', handlers: builder.jobs(), concurrency: 4 });
    const c = buildController(builder);
    return {
      routes: [
        route(draftConnector, c.draftConnector), route(startConnectorDraft, c.startConnectorDraft), route(getConnectorDraft, c.getConnectorDraft),
        route(probeBuild, c.probeBuild), route(rebuildConnection, c.rebuildConnection), route(getBuild, c.getBuild),
        route(previewBuild, c.previewBuild), route(confirmBuild, c.confirmBuild),
      ],
      workers: [worker],
      close: () => builder.close(),
    };
  },
});
