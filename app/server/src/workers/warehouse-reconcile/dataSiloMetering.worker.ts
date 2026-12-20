// Data Silo metering on a schedule (ENG-677): every interval, each active Data Silo's billable bytes.

import type { Worker } from '../../infra/service.infra.ts';
import { measureDataSilos, type DataSiloMeteringDeps } from '../../services/warehouse-reconcile/dataSiloMetering.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

export function dataSiloMeteringWorker(deps: DataSiloMeteringDeps): Worker {
  return {
    name: 'data-silo-metering',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(deps.intervalSeconds * 1_000, signal).catch(() => undefined);
        if (signal.aborted) break;
        await measureDataSilos(deps, uuidv7()).catch((error: unknown) => {
          deps.logger.failure('a Data Silo metering pass failed', error, { event: 'data_silo.metering_pass_failed' });
        });
      }
    },
  };
}
