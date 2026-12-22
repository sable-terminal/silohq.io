// Data Silo streams (ENG-688; Tommy, 22 December 2026, D-1): every few seconds, the streams due a batch are taken (each
// held by one worker at a time, across the cell's replicas) and a batch of each is read and loaded
// (services/warehouse-access/dataSiloStream.service.ts). Counts only are logged.

import type { Worker } from '../../infra/service.infra.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import { runDueStreams } from '../../services/warehouse-access/dataSiloStream.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

const EVERY_MS = 5_000;

export function streamsWorker(deps: AccessDeps): Worker {
  return {
    name: 'warehouse-access-data-silo-streams',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(EVERY_MS, signal).catch(() => undefined);
        if (signal.aborted) break;
        try {
          const loaded = await runDueStreams(deps, uuidv7());
          if (loaded > 0) deps.logger.info('Data Silo streams loaded batches', { event: 'data_silo.streams_loaded', count: loaded });
        } catch (error) {
          deps.logger.failure('the Data Silo streams due could not be taken; the next pass tries again', error, { event: 'data_silo.streams_failed' });
        }
      }
    },
  };
}
