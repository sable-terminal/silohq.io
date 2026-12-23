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
// - ENG-678: what the vault store physically holds for it (files awaiting the engine's recycler, its Iceberg tables),
//   Silo's cost side, is measured at most once a day: every object under the vault's path counted and summed, and
//   recorded beside the billable bytes in siloes.data_silo_vault_measurements. Never billed, never shown to the
//   organisation; for the margin check (decision 1). Backups join it once the Data Silo's backups exist.

import type { MeasurementView } from '../../contracts/bigquery-metering/metering.contract.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import type { ObjectKey, ObjectStore } from '../../infra/objectStorage.infra.ts';
import { dataSiloDatabaseRepo, dataSiloVaultMeasurementRepo, siloRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { measureStore } from '../bigquery-metering/metering.service.ts';
import { billableBytes } from '../warehouse-schema/dataSiloStore.service.ts';
import { placeOf } from '../warehouse-schema/store.service.ts';

export interface DataSiloMeteringDeps {
  databases: Databases;
  logger: Logger;
  dataSilo: DataSiloEngine;
  intervalSeconds: number;
  now: () => number;
  /** ENG-678: the vault store as Silo reaches it, listing sizes, and the cell its paths begin with; none, none measured. */
  vault?: { store: Pick<ObjectStore, 'listDated'>; cellId: string } | undefined;
}

/** How often a Data Silo's vault is measured (ENG-678): listing a large vault is not free. */
export const VAULT_MEASURE_EVERY_MS = 24 * 3_600_000;
/** The most objects one measurement lists; past it the figures are recorded as at least these. */
const VAULT_LIST_LIMIT = 2_000_000;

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
      const billable = async () => {
        let total = 0n;
        for (const database of databases) total += await billableBytes(deps.dataSilo.admin, { database });
        return total;
      };
      let held: bigint | undefined;
      measured.push(...await measureStore(deps, w.organisationId, {
        silo: found.silo, store: 'data_silo', pricePerGibMonth: '0', pricePerTib: '0',
        bytesHeld: async () => (held = await billable()),
        bytesScanned: async (windows) => windows.map(() => 0n),
      }, correlationId));
      // A vault that cannot be measured is logged apart: the billable bytes above are recorded either way.
      await measureVault(deps, w.organisationId, found.project, async () => held ?? await billable()).catch((error: unknown) => {
        deps.logger.failure('a Data Silo\'s vault could not be measured; the next pass tries again', error, {
          event: 'data_silo.vault_measure_failed', organisationId: w.organisationId,
        });
      });
    } catch (error) {
      deps.logger.failure('a Data Silo could not be measured; the next pass measures its windows', error, {
        event: 'data_silo.metering_failed', organisationId: w.organisationId,
      });
    }
  }
  return measured;
}

/**
 * ENG-678: what the vault store physically holds for one Data Silo, at most once a day: every object under its vault's
 * path counted and summed, beside its billable bytes. Nothing where the cell gives no vault store or the Data Silo has no
 * vault yet.
 */
export async function measureVault(deps: DataSiloMeteringDeps, organisationId: string, project: { id: string; dataSiloVault: string | null },
  billable: () => Promise<bigint>): Promise<void> {
  const listDated = deps.vault?.store.listDated;
  if (deps.vault === undefined || listDated === undefined || project.dataSiloVault === null) return;
  const pool = deps.databases.pool('control');
  const scope = { organisationId };
  const latest = await inTransaction(pool, scope, (db) => dataSiloVaultMeasurementRepo.latestFor(db, project.id), { readOnly: true });
  const now = deps.now();
  if (latest !== undefined && now - Date.parse(latest.measuredAt) < VAULT_MEASURE_EVERY_MS) return;
  const objects = await listDated.call(deps.vault.store, 'files', `${deps.vault.cellId}/${project.dataSiloVault}` as ObjectKey, VAULT_LIST_LIMIT);
  const physical = objects.reduce((total, o) => total + BigInt(o.bytes), 0n);
  const billed = await billable();
  await inTransaction(pool, scope, (db) => dataSiloVaultMeasurementRepo.insert(db, {
    id: uuidv7(), organisationId, warehouseProjectId: project.id, measuredAt: new Date(now).toISOString(),
    objects: String(objects.length), physicalBytes: physical.toString(), billableBytes: billed.toString(), truncated: objects.length >= VAULT_LIST_LIMIT,
  }));
}
