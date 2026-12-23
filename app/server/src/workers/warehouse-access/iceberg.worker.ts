// The nightly removal of Iceberg tables' deleted rows (ENG-708; Tommy, 23 December 2026, D-27): at 02:00 UTC each night,
// every organisation's Iceberg tables have their deleted rows rewritten out, their history older than seven days expired,
// and the files no longer named deleted from the store (dataSiloIceberg.service, cleanIcebergTables); then (ENG-712) each
// organisation's prefix is swept of the files no table names any more, once a day old. Each database, and each
// organisation's sweep, is worked on by one replica at a time. Counts only are logged.

import type { Worker } from '../../infra/service.infra.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import { cleanIcebergTables } from '../../services/warehouse-access/dataSiloIceberg.service.ts';
import { sleep } from '../../utils/time.util.ts';

/** The hour, UTC, the run starts. */
export const ICEBERG_NIGHTLY_HOUR = 2;

/** How long from now until the next run. */
export function untilNextRun(now: Date): number {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), ICEBERG_NIGHTLY_HOUR));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

export function icebergNightlyWorker(deps: AccessDeps): Worker {
  return {
    name: 'warehouse-access-iceberg-nightly',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(untilNextRun(new Date()), signal).catch(() => undefined);
        if (signal.aborted) break;
        try {
          const done = await cleanIcebergTables(deps);
          if (done.tables + done.failed > 0) deps.logger.info('Iceberg tables\' deleted rows removed', { event: 'data_silo.iceberg_cleaned', ...done });
        } catch (error) {
          deps.logger.failure('the nightly removal of Iceberg tables\' deleted rows stopped; the next night tries again', error, { event: 'data_silo.iceberg_clean_failed' });
        }
      }
    },
  };
}
