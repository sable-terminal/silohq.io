// Bulk loads (D438): approved loads start as their chains decide; rejected or expired ones end. Their work itself runs
// on the actions service's background jobs.

import type { Logger } from '../../infra/logger.infra.ts';
import type { Worker } from '../../infra/service.infra.ts';
import type { BulkLoads } from '../../services/actions/bulkLoads.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

export function bulkLoadsWorker(loads: BulkLoads, intervalMs: number, logger: Logger): Worker {
  return {
    name: 'actions-bulk-loads',
    async run(signal) {
      while (!signal.aborted) {
        try {
          const moved = await loads.advance(uuidv7());
          if (moved > 0) logger.info('approved bulk loads started', { event: 'action.bulk_loads_started', count: moved });
        } catch (error) {
          logger.failure('a bulk load approval pass failed', error, { event: 'action.bulk_load_pass_failed' });
        }
        await sleep(intervalMs, signal).catch(() => undefined);
      }
    },
  };
}
