// Each Warehouse follows the C.H.A.O.S map (ENG-680): at each interval, every active Warehouse, acting as its own
// principal, takes the types the map has added, keeps each type's properties to its active ones and stops keeping
// retired types (services/warehouse-provisioner/follow.service.ts). One Warehouse failing never stops the others.

import type { Worker } from '../../infra/service.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { followMap } from '../../services/warehouse-provisioner/follow.service.ts';
import type { WarehouseDeps } from '../../services/warehouse-schema/warehouse.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

export function followMapWorker(deps: WarehouseDeps): Worker {
  return {
    name: 'warehouse-follow-map',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(deps.config.followIntervalSeconds * 1_000, signal).catch(() => undefined);
        if (signal.aborted) break;
        const due = await inTransaction(deps.databases.pool('control'), {}, (db) => warehouseProjectRepo.listActive(db, 500))
          .catch((error: unknown) => { deps.logger.failure('listing Warehouses to follow the map failed', error, { event: 'warehouse.follow_failed' }); return []; });
        for (const w of due) {
          if (signal.aborted) break;
          if (w.servicePrincipalId === null) continue;
          const ctx = { request: { organisationId: w.organisationId, servicePrincipalId: w.servicePrincipalId }, correlationId: uuidv7() };
          await followMap(deps, ctx, w.id).catch((error: unknown) => {
            deps.logger.failure('a Warehouse could not follow the map this time; the next interval tries again', error, { event: 'warehouse.follow_failed', organisationId: w.organisationId });
          });
        }
      }
    },
  };
}
