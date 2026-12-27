// connector-builder (catalogue; spec 16.3): the AI route to a connector. Documentation to a
// draft (OpenAPI compiled; pasted documentation through the model gateway), then probe,
// reconcile, conform and propose in the background, each stage recorded in
// connect.probe_runs; the person confirms, and a holder of connector.verify verifies.

import { connectDatabase, readDatabaseTables } from '../../contracts/connector-builder/database.contract.ts';
import { databaseController } from '../../controllers/connector-builder/database.controller.ts';
import { createDatabases } from '../../services/connector-builder/database.service.ts';
import {
  confirmBuild, draftConnector, getBuild, getConnectorDraft, getSetupEnvironment, previewBuild, probeBuild, provisionConnection, rebuildConnection, repairSignIn,
  startConnectorDraft,
} from '../../contracts/connector-builder/build.contract.ts';
import {
  changeConnectorBatchItem, getConnectorBatch, listConnectorBatches, startConnectorBatch, testConnectorBatch,
} from '../../contracts/connector-builder/batch.contract.ts';
import { batchController } from '../../controllers/connector-builder/batch.controller.ts';
import { buildController } from '../../controllers/connector-builder/build.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { createConnectorBuilder } from '../../services/connector-builder/builder.service.ts';
import { createConnectorBatches } from '../../services/connector-builder/batch.service.ts';
import { createWebSearch, type WebSearch } from '../../infra/webSearch.infra.ts';
import { createSetupEnvironment, type SetupEnvironment } from '../../infra/setupEnvironment.infra.ts';

export interface ConnectorBuilderOptions {
  /** D428: the web search a list's systems are looked for with; by default the cell's own, where it has one. */
  webSearch?: WebSearch | undefined;
  /** D432: the setup environment a provider's own tool runs in; by default the cell's own, where it has one. */
  setup?: SetupEnvironment | undefined;
}

export function createConnectorBuilderService(options: ConnectorBuilderOptions = {}) {
  return defineService({
    name: 'connector-builder',
    // redis-data holds the idempotency keys of drafts, probes and confirmations, and (D368) drafts written in the background.
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      // Background work (4 Dec 2026): drafts, probes, rebuilds and carry-ons run by this service's worker as whoever asked.
      let worker: JobWorker | undefined;
      // D432: the throwaway environment, never on an air-gapped install (its configuration refuses one).
      const cellSetup = options.setup === undefined && deps.config.setup !== undefined ? createSetupEnvironment(deps.config.setup) : undefined;
      const builder = createConnectorBuilder({
        databases: deps.databases, services: deps.services, logger: deps.logger, data: deps.redis.data!, wake: () => worker?.wake(),
        setup: options.setup ?? cellSetup?.environment,
        ...(deps.config.setup === undefined ? {} : { setupTimeoutMs: deps.config.setup.timeoutSeconds * 1000 }),
      });
      // D428: several systems at once, the builder writing and testing each.
      const batches = createConnectorBatches({
        databases: deps.databases, services: deps.services, logger: deps.logger, builder, wake: () => worker?.wake(),
        webSearch: options.webSearch ?? (deps.config.webSearch === undefined ? undefined : createWebSearch(deps.config.webSearch)),
      });
      // D428: a list's systems are written and tested at once, so the worker runs more than one person's draft at a time.
      worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger },
        { service: 'connector-builder', handlers: [...builder.jobs(), ...batches.jobs()], concurrency: 8 });
      const c = buildController(builder);
      const b = batchController(batches);
      // ENG-768: a database, connected from its own tables.
      const d = databaseController(createDatabases({ services: deps.services }));
      return {
        routes: [
          route(draftConnector, c.draftConnector), route(startConnectorDraft, c.startConnectorDraft), route(getConnectorDraft, c.getConnectorDraft),
          route(probeBuild, c.probeBuild), route(rebuildConnection, c.rebuildConnection), route(repairSignIn, c.repairSignIn),
          route(provisionConnection, c.provisionConnection), route(getSetupEnvironment, c.getSetupEnvironment), route(getBuild, c.getBuild),
          route(previewBuild, c.previewBuild), route(confirmBuild, c.confirmBuild),
          route(startConnectorBatch, b.startConnectorBatch), route(listConnectorBatches, b.listConnectorBatches),
          route(getConnectorBatch, b.getConnectorBatch), route(changeConnectorBatchItem, b.changeConnectorBatchItem),
          route(testConnectorBatch, b.testConnectorBatch),
          route(connectDatabase, d.connectDatabase), route(readDatabaseTables, d.readDatabaseTables),
        ],
        workers: [worker],
        close: async () => {
          await builder.close();
          await cellSetup?.close();
        },
      };
    },
  });
}

export const service = createConnectorBuilderService();
