// warehouse-reconcile (spec 69.15): row counts and a sample of keys against the sources, on
// a schedule and on request; drift is resynced, an unreachable source marks the table stale.
// It also meters each Data Silo's billable bytes on its own interval (ENG-677), and what its vault physically holds
// once a day (ENG-678).

import { reconcileWarehouse } from '../../contracts/warehouse/warehouse.contract.ts';
import { reconcileController } from '../../controllers/warehouse-reconcile/reconcile.controller.ts';
import type { BigQueryAdapter } from '../../infra/bigquery.infra.ts';
import { route } from '../../infra/http.infra.ts';
import { createObjectStore, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import { warehouseBigQueryFrom, warehouseDataSiloFrom } from '../../services/warehouse-schema/warehouse.service.ts';
import { scheduledReconcileWorker } from '../../workers/warehouse-reconcile/scheduled.worker.ts';
import { dataSiloMeteringWorker } from '../../workers/warehouse-reconcile/dataSiloMetering.worker.ts';

export function createWarehouseReconcileService(options: {
  bigQuery?: BigQueryAdapter; dataSilo?: DataSiloEngine; schedule?: boolean; meter?: boolean;
  /** ENG-678: the vault store as Silo reaches it; built from the cell's settings when not given. */
  vaultStore?: Pick<ObjectStore, 'listDated'>;
} = {}) {
  return defineService({
    name: 'warehouse-reconcile',
    needs: { postgres: ['control'] },
    async create(deps) {
      const bigQuery = options.bigQuery ?? warehouseBigQueryFrom(deps.config);
      const dataSilo = options.dataSilo ?? warehouseDataSiloFrom(deps.config);
      const shared = { databases: deps.databases, services: deps.services, logger: deps.logger, bigQuery, dataSilo, config: deps.config.warehouse };
      const c = reconcileController(shared);
      const c0 = deps.config.dataSilo;
      // ENG-678: the vault's store through its S3 API with the vault's keys, where Silo reaches it (as warehouse-access does).
      const vaultStore = options.vaultStore ?? (c0 === undefined ? undefined : await createObjectStore({
        provider: 's3', filesBucket: c0.vaultBucket, s3Endpoint: c0.vaultSiloEndpoint ?? c0.vaultEndpoint, s3Region: c0.vaultRegion,
        s3ForcePathStyle: c0.vaultPathStyle, s3AccessKeyId: c0.vaultAccessKey, s3SecretAccessKey: c0.vaultSecretKey,
      }));
      return {
        routes: [route(reconcileWarehouse, c.reconcileWarehouse)],
        workers: [
          ...(options.schedule === false ? [] : [scheduledReconcileWorker(shared)]),
          // ENG-677: each Data Silo's billable bytes, where the cell offers a Data Silo.
          ...(options.meter === false || dataSilo === undefined || deps.config.dataSilo === undefined ? [] : [dataSiloMeteringWorker({
            databases: deps.databases, logger: deps.logger, dataSilo, intervalSeconds: deps.config.dataSilo.meteringIntervalSeconds, now: () => Date.now(),
            ...(vaultStore === undefined ? {} : { vault: { store: vaultStore, cellId: deps.config.cell.id } }),
          })]),
        ],
        close: async () => {
          if (options.bigQuery === undefined) await bigQuery?.close();
          if (options.dataSilo === undefined) await dataSilo?.close();
        },
      };
    },
  });
}

export const service = createWarehouseReconcileService();
