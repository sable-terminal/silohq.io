// schema-inference (catalogue; spec 14.6, 16.3): a connection's objects read as probes
// through connect-runtime, their structure inferred with confidence and counted evidence,
// recorded in connect.probe_runs. Never a record value kept.

import { inferConnection, readConnectionInference, startConnectionInference } from '../../contracts/schema-inference/inference.contract.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { inferenceController } from '../../controllers/schema-inference/inference.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { createSchemaInference } from '../../services/schema-inference/schemaInference.service.ts';

export const service = defineService({
  name: 'schema-inference',
  needs: { postgres: ['control'] },
  create(deps) {
    // Background work (4 Dec 2026): a probe a person asked for, read by this service's worker as them.
    let worker: JobWorker | undefined;
    const inference = createSchemaInference({ databases: deps.databases, services: deps.services, logger: deps.logger, wake: () => worker?.wake() });
    worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, { service: 'schema-inference', handlers: [inference.job()], concurrency: 4 });
    const c = inferenceController(inference);
    return {
      routes: [route(inferConnection, c.inferConnection), route(startConnectionInference, c.startConnectionInference), route(readConnectionInference, c.readConnectionInference)],
      workers: [worker],
    };
  },
});
