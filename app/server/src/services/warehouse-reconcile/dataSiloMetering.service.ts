// Data Silo metering (ENG-677; decision 1, 20 December 2026): on each interval, every active Warehouse
// kept in a Data Silo has its billable bytes measured and recorded as storage_measured (store
// data_silo), through the same windows as every other Silo store (measureStore), so a month's mean of
// them is the organisation's average use.
// - ENG-687: the organisation's own databases there count with the Warehouse's database, against the same
//   allowance (ENG-682); and they are still measured after the Warehouse is purged, while any remain.
//
// - Billable bytes: stored table data after compression, before Silo's replicas and backups
//   (dataSiloStore.service.ts billableBytes), read as the engine's administrator.
// - No price: the per-TB price waits for ENG-671 (and spec 74.1's amendment). The measurements carry
//   zero cost, and billing leaves the data_silo store out explicitly (billing/siloCharges.service.ts
//   chargeable), so zero is never billed.
// - What the object store physically holds for it (files awaiting the engine's recycler, backups), the
//   cost side, is not read here: it needs a client of the vault store that lists sizes.

import type { MeasurementView } from '../../contracts/bigquery-metering/metering.contract.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import { dataSiloDatabaseRepo, siloRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { measureStore } from '../bigquery-metering/metering.service.ts';
import { billableBytes } from '../warehouse-schema/dataSiloStore.service.ts';
import { placeOf } from '../warehouse-schema/store.service.ts';

export interface DataSiloMeteringDeps {
  databases: Databases;
  logger: Logger;
  dataSilo: DataSiloEngine;
  intervalSeconds: number;
  now: () => number;
}

/** One pass: each active Data Silo measured for its completed windows; one that cannot be is logged and left for the next pass. */
export async function measureDataSilos(deps: DataSiloMeteringDeps, correlationId: string): Promise<MeasurementView[]> {
  const pool = deps.databases.pool('control');
  const active = await inTransaction(pool, {}, (db) => warehouseProjectRepo.listDataSilosToMeasure(db, 10_000), { readOnly: true });
  const measured: MeasurementView[] = [];
  for (const w of active) {
    try {
      const found = await inTransaction(pool, { organisationId: w.organisationId }, async (db) => {
        const project = await warehouseProjectRepo.findById(db, w.id);
        if (project === undefined || placeOf(project) !== 'data_silo') return undefined;
        const silo = await siloRepo.findById(db, project.siloId);
        const own = (await dataSiloDatabaseRepo.listActive(db)).map((d) => d.engineName);
        return silo === undefined ? undefined : { project, silo, own };
      }, { readOnly: true });
      if (found === undefined) continue;
      const databases = [...(found.project.status === 'purged' ? [] : [found.project.dataSiloDatabase!]), ...found.own];
      measured.push(...await measureStore(deps, w.organisationId, {
        silo: found.silo, store: 'data_silo', pricePerGibMonth: '0', pricePerTib: '0',
        bytesHeld: async () => {
          let total = 0n;
          for (const database of databases) total += await billableBytes(deps.dataSilo.admin, { database });
          return total;
        },
        bytesScanned: async (windows) => windows.map(() => 0n),
      }, correlationId));
    } catch (error) {
      deps.logger.failure('a Data Silo could not be measured; the next pass measures its windows', error, {
        event: 'data_silo.metering_failed', organisationId: w.organisationId,
      });
    }
  }
  return measured;
}
