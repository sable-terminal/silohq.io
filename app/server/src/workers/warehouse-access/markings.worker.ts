// The marking check (spec 69.16): at each interval, every Warehouse with live direct SQL
// grants is checked; one that now holds marked data has its grants ended by the system.
// ENG-701 (D-17): at the same interval, every Data Silo view on its maker's rights is checked against what its maker may
// read now (a person suspended or gone, a team left), and removed where they may no longer read what it reads.

import type { Worker } from '../../infra/service.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { warehouseSqlGrantRepo } from '../../repos/siloes/index.repo.ts';
import { enforceMarkings, type AccessDeps } from '../../services/warehouse-access/access.service.ts';
import { enforceViewMakers } from '../../services/warehouse-access/dataSilo.service.ts';
import { dataSiloViewRepo } from '../../repos/siloes/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

export async function checkGrants(deps: AccessDeps): Promise<number> {
  const projects = await inTransaction(deps.databases.pool('control'), {}, (db) => warehouseSqlGrantRepo.projectsWithLiveGrants(db, 1_000), { readOnly: true });
  let ended = 0;
  for (const p of projects) {
    ended += await enforceMarkings(deps, p.organisationId, p.warehouseProjectId, uuidv7()).catch((error: unknown) => {
      deps.logger.failure('a Warehouse\'s direct grants could not be checked against markings', error, {
        event: 'warehouse.access_check_failed', organisationId: p.organisationId,
      });
      return 0;
    });
  }
  return ended;
}

/** Every organisation's views on their makers' rights checked (D-17): how many were removed. */
export async function checkViewMakers(deps: AccessDeps): Promise<number> {
  if (deps.dataSilo === undefined) return 0;
  const organisations = await inTransaction(deps.databases.pool('control'), {}, (db) => dataSiloViewRepo.organisationsWithLive(db, 10_000), { readOnly: true });
  let removed = 0;
  for (const organisationId of organisations) {
    removed += await enforceViewMakers(deps, { organisationId }, uuidv7()).catch((error: unknown) => {
      deps.logger.failure('a Data Silo\'s views could not be checked against their makers\' access', error, { event: 'data_silo.view_check_failed', organisationId });
      return 0;
    });
  }
  return removed;
}

export function markingsWorker(deps: AccessDeps): Worker {
  return {
    name: 'warehouse-access-markings',
    async run(signal) {
      while (!signal.aborted) {
        await sleep(deps.config.accessCheckSeconds * 1_000, signal).catch(() => undefined);
        if (signal.aborted) break;
        await checkGrants(deps);
        await checkViewMakers(deps);
      }
    },
  };
}
