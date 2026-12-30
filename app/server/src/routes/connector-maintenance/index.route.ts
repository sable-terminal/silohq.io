// connector-maintenance (catalogue; spec 17.3 to 17.5): the weekly re-check, whether each system answers (ENG-818), drift detection
// and self-heal. Tests through conformance, observes through connect-runtime, charges repairs
// through metering, decisions through policy; records in connect.probe_runs (stage recheck)
// and connect.heal_proposals.

import {
  decideHealProposal, getHealProposal, getRecheck, listHealProposals, listRechecks, reportSourceDrift, requestRecheck,
} from '../../contracts/connector-maintenance/maintenance.contract.ts';
import { maintenanceController } from '../../controllers/connector-maintenance/maintenance.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService, type ServiceDefinition } from '../../infra/service.infra.ts';
import type { MaintenanceDeps } from '../../services/connector-maintenance/deps.service.ts';
import { createHeals } from '../../services/connector-maintenance/heals.service.ts';
import { createRechecks } from '../../services/connector-maintenance/recheck.service.ts';
import { jobWorker, type JobWorker } from '../../services/jobs/jobs.service.ts';
import { WEEKLY_DEFAULTS, weeklyRecheckWorker, type WeeklySettings } from '../../workers/connector-maintenance/weekly.worker.ts';
import { REACH_DEFAULTS, reachWorker, type ReachSettings } from '../../workers/connector-maintenance/reach.worker.ts';
import { createReach } from '../../services/connector-maintenance/reach.service.ts';

export interface MaintenanceOptions {
  weekly?: Partial<WeeklySettings>;
  /** ENG-818: the light check of whether each system answers; everySeconds 0 turns it off. */
  reach?: Partial<ReachSettings>;
  /** How long a re-check or a sandbox waits for its conformance run. */
  runTimeoutMs?: number;
  pollMs?: number;
}

export function createConnectorMaintenanceService(options: MaintenanceOptions = {}): ServiceDefinition {
  return defineService({
    name: 'connector-maintenance',
    // redis-data: idempotency keys and the per-connection re-check lock.
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      const stopping = new AbortController();
      // Background work (4 Dec 2026): re-checks and accepted repairs run by this service's worker, a few at a time.
      let worker: JobWorker | undefined;
      const maintenance: MaintenanceDeps = {
        databases: deps.databases, services: deps.services, data: deps.redis.data!, logger: deps.logger,
        runTimeoutMs: options.runTimeoutMs ?? 20 * 60_000, pollMs: options.pollMs ?? 1_000, signal: stopping.signal,
        wake: () => worker?.wake(),
      };
      const heals = createHeals(maintenance);
      const rechecks = createRechecks(maintenance, heals);
      worker = jobWorker({ databases: deps.databases, services: deps.services, logger: deps.logger }, {
        service: 'connector-maintenance', handlers: [rechecks.job(), heals.job()], concurrency: options.weekly?.concurrency ?? WEEKLY_DEFAULTS.concurrency,
      });
      const c = maintenanceController(rechecks, heals, maintenance.wake);
      return {
        routes: [
          route(requestRecheck, c.requestRecheck), route(reportSourceDrift, c.reportSourceDrift), route(getRecheck, c.getRecheck),
          route(listRechecks, c.listRechecks), route(listHealProposals, c.listHealProposals), route(getHealProposal, c.getHealProposal),
          route(decideHealProposal, c.decideHealProposal),
        ],
        workers: [worker, weeklyRecheckWorker(deps.databases, rechecks, deps.logger, { ...WEEKLY_DEFAULTS, ...options.weekly }),
          reachWorker(deps.databases, createReach(maintenance), deps.logger, { ...REACH_DEFAULTS, ...options.reach })],
        close: async () => {
          stopping.abort();
          await rechecks.close();
        },
      };
    },
  });
}

export const service = createConnectorMaintenanceService();
