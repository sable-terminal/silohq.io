// warehouse-reconcile (spec 69.15): row counts and a sample of keys against the sources, on
// a schedule and on request; drift is resynced, an unreachable source marks the table stale.
// It also meters each Data Silo's billable bytes on its own interval (ENG-677).

import { reconcileWarehouse } from '../../contracts/warehouse/warehouse.contract.ts';
import { reconcileController } from '../../controllers/warehouse-reconcile/reconcile.controller.ts';
import type { BigQueryAdapter } from '../../infra/bigquery.infra.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import { warehouseBigQueryFrom, warehouseDataSiloFrom } from '../../services/warehouse-schema/warehouse.service.ts';
import { scheduledReconcileWorker } from '../../workers/warehouse-reconcile/scheduled.worker.ts';
import { dataSiloMeteringWorker } from '../../workers/warehouse-reconcile/dataSiloMetering.worker.ts';

export function createWarehouseReconcileService(options: { bigQuery?: BigQueryAdapter; dataSilo?: DataSiloEngine; schedule?: boolean; meter?: boolean } = {}) {
  return defineService({
    name: 'warehouse-reconcile',
    needs: { postgres: ['control'] },
    create(deps) {
      const bigQuery = options.bigQuery ?? warehouseBigQueryFrom(deps.config);
      const dataSilo = options.dataSilo ?? warehouseDataSiloFrom(deps.config);
      const shared = { databases: deps.databases, services: deps.services, logger: deps.logger, bigQuery, dataSilo, config: deps.config.warehouse };
      const c = reconcileController(shared);
      return {
        routes: [route(reconcileWarehouse, c.reconcileWarehouse)],
        workers: [
          ...(options.schedule === false ? [] : [scheduledReconcileWorker(shared)]),
          // ENG-677: each Data Silo's billable bytes, where the cell offers a Data Silo.
          ...(options.meter === false || dataSilo === undefined || deps.config.dataSilo === undefined ? [] : [dataSiloMeteringWorker({
            databases: deps.databases, logger: deps.logger, dataSilo, intervalSeconds: deps.config.dataSilo.meteringIntervalSeconds, now: () => Date.now(),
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
