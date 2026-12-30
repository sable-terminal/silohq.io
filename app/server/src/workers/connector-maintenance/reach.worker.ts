// ENG-818: every minute, and at once again while a full batch was due, the connections due a light check (every 15
// minutes, or 2 minutes after a failed one), across organisations (identifiers only, through a definer function), read
// as the service a few at a time (services/connector-maintenance/reach.service.ts). A check that cannot run is logged;
// the next pass takes it again.

import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { Worker } from '../../infra/service.infra.ts';
import { connectionReachRepo } from '../../repos/connect/index.repo.ts';
import { CHECK_EVERY_SECONDS, RETRY_AFTER_SECONDS, type Reach } from '../../services/connector-maintenance/reach.service.ts';
import { sleep } from '../../utils/time.util.ts';

export interface ReachSettings {
  /** How often the worker looks for connections due. */
  intervalMs: number;
  /** A connection is due when its last check is older than this; 0 turns the checks off. */
  everySeconds: number;
  /** After a failed check, how soon it is checked again. */
  retrySeconds: number;
  /** Checks in flight at once in this process. */
  concurrency: number;
  /** Connections taken per pass. */
  batch: number;
}

export const REACH_DEFAULTS: ReachSettings = { intervalMs: 60_000, everySeconds: CHECK_EVERY_SECONDS, retrySeconds: RETRY_AFTER_SECONDS, concurrency: 8, batch: 100 };

export function reachWorker(databases: Databases, reach: Reach, logger: Logger, settings: ReachSettings): Worker {
  const pool = databases.pool('control');
  return {
    name: 'connector-maintenance-reach',
    async run(signal) {
      while (!signal.aborted && settings.everySeconds > 0) {
        try {
          // A full batch is followed by the next at once, so a cell with thousands of connections keeps to the interval
          // (the ENG-804 trial: 2,716 connections, 100 a minute, fell behind); the worker rests only once none is due.
          for (let full = true; full && !signal.aborted;) {
            const due = await inTransaction(pool, {}, (db) => connectionReachRepo.due(db, settings.everySeconds, settings.retrySeconds, settings.batch), { readOnly: true });
            full = due.length >= settings.batch;
            const queue = [...due];
            const lane = async (): Promise<void> => {
              for (let next = queue.shift(); next !== undefined && !signal.aborted; next = queue.shift()) {
                try {
                  await reach.check(next.organisationId, next.connectionId);
                } catch (error) {
                  logger.failure('a reach check could not run', error, { event: 'maintenance.reach_failed', organisationId: next.organisationId, resourceId: next.connectionId });
                }
              }
            };
            await Promise.all(Array.from({ length: Math.max(1, settings.concurrency) }, lane));
          }
        } catch (error) {
          logger.failure('the reach pass failed; the next pass retries', error, { event: 'maintenance.reach_pass_failed' });
        }
        await sleep(settings.intervalMs, signal).catch(() => undefined);
      }
    },
  };
}
