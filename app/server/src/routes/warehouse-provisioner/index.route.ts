// warehouse-provisioner (spec 69.13): "Create warehouse" and the recorded, retryable steps
// that build it. Refused in the sovereign build, where BigQuery is not (config: spec 69.18).

import { createWarehouse, getWarehouse, retryWarehouseProvisioning, adoptWarehouse, releaseWarehouse, keepWarehouseConnection } from '../../contracts/warehouse/warehouse.contract.ts';
import { warehouseController } from '../../controllers/warehouse-provisioner/warehouse.controller.ts';
import { cellLocation, type BigQueryAdapter } from '../../infra/bigquery.infra.ts';
import { route } from '../../infra/http.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import { warehouseBigQueryFrom, warehouseDataSiloFrom } from '../../services/warehouse-schema/warehouse.service.ts';
import { followMapWorker } from '../../workers/warehouse-provisioner/follow.worker.ts';

/** follow: false leaves the C.H.A.O.S map unfollowed (ENG-680), for tests that pin what a Warehouse keeps. */
export function createWarehouseProvisionerService(options: { bigQuery?: BigQueryAdapter; dataSilo?: DataSiloEngine; follow?: boolean } = {}) {
  return defineService({
    name: 'warehouse-provisioner',
    // redis-data: the idempotency keys of "Create warehouse".
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      const bigQuery = options.bigQuery ?? warehouseBigQueryFrom(deps.config);
      const dataSilo = options.dataSilo ?? warehouseDataSiloFrom(deps.config);
      const provisionerDeps = {
        databases: deps.databases, services: deps.services, logger: deps.logger, bigQuery, dataSilo, config: deps.config.warehouse,
        cellId: deps.config.cell.id, keyProjectId: deps.config.bigQuery?.projectId ?? 'unset',
        location: deps.config.bigQuery?.location ?? cellLocation(deps.config.cell.id, deps.config.cell.residency), now: () => Date.now(),
        dataSiloVault: deps.config.dataSilo === undefined ? undefined : {
          endpoint: deps.config.dataSilo.vaultEndpoint, region: deps.config.dataSilo.vaultRegion, bucket: deps.config.dataSilo.vaultBucket,
          provider: deps.config.dataSilo.vaultProvider, pathStyle: deps.config.dataSilo.vaultPathStyle,
          accessKey: deps.config.dataSilo.vaultAccessKey, secretKey: deps.config.dataSilo.vaultSecretKey,
        },
        dataSiloLimits: deps.config.dataSilo === undefined ? undefined : {
          cpuPercent: deps.config.dataSilo.organisationCpuPercent, memoryPercent: deps.config.dataSilo.organisationMemoryPercent,
        },
      };
      const c = warehouseController(provisionerDeps);
      return {
        routes: [route(createWarehouse, c.createWarehouse), route(getWarehouse, c.getWarehouse), route(retryWarehouseProvisioning, c.retryWarehouseProvisioning),
          route(adoptWarehouse, c.adoptWarehouse), route(releaseWarehouse, c.releaseWarehouse), route(keepWarehouseConnection, c.keepWarehouseConnection)],
        workers: options.follow === false ? [] : [followMapWorker(provisionerDeps)],
        close: async () => {
          if (options.bigQuery === undefined) await bigQuery?.close();
          if (options.dataSilo === undefined) await dataSilo?.close();
        },
      };
    },
  });
}

export const service = createWarehouseProvisionerService();
