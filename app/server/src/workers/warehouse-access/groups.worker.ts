// Each organisation's Data Silo in the workload group it should run in (ENG-692; Tommy, 22 December 2026, D-20): every ten
// minutes, organisations whose plan changed are moved to their plan's group, in a shared cell
// (services/warehouse-access/dataSiloGroups.service.ts). Counts only are logged.

import type { Worker } from '../../infra/service.infra.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import { placeEveryOrganisation } from '../../services/warehouse-access/dataSiloGroups.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

const EVERY_MS = 10 * 60 * 1000;

export function groupsWorker(deps: AccessDeps): Worker {
  return {
    name: 'warehouse-access-data-silo-groups',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(EVERY_MS, signal).catch(() => undefined);
        if (signal.aborted) break;
        try {
          const moved = await placeEveryOrganisation(deps, uuidv7());
          if (moved > 0) deps.logger.info('Data Silos moved to their workload groups', { event: 'data_silo.groups_placed', count: moved });
        } catch (error) {
          deps.logger.failure('the Data Silos\' workload groups could not be checked; the next pass tries again', error, { event: 'data_silo.groups_failed' });
        }
      }
    },
  };
}
