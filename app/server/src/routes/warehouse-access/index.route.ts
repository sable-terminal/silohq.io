// warehouse-access (spec 69.16, 69.17, 69.20): direct SQL for a customer's analysts, never
// where marked data is held, and the Warehouse's exit by hand-over or Parquet export. ENG-687: the
// organisation's own databases in its Data Silo, and SQL in them, each statement a job in its person's session.

import {
  exportWarehouse, grantWarehouseSqlAccess, handOverWarehouse, listWarehouseSqlGrants, purgeWarehouse, purgeWarehouseType, revokeWarehouseSqlAccess,
} from '../../contracts/warehouse/access.contract.ts';
import {
  cancelDataSiloLoad, cancelDataSiloStatement, createDataSiloDatabase, dropDataSiloDatabase, grantDataSiloAccess, listDataSiloLoads, listDataSiloStatements,
  previewDataSiloLoad, readDataSilo, readDataSiloDatabase, readDataSiloLoad, readDataSiloStatement, revokeDataSiloAccess, runDataSiloStatement, startDataSiloLoad,
  cancelDataSiloExport, downloadDataSiloExport, listDataSiloExports, readDataSiloExport, setDataSiloOwnGroup, startDataSiloExport,
  createDataSiloFunction, removeDataSiloFunction, checkDataSiloCronStatement, runDataSiloCronStatement, readDataSiloCronStatement, reportDataSiloCronStatement,
  previewDataSiloStream, createDataSiloStream, listDataSiloStreams, readDataSiloStream, pauseDataSiloStream, resumeDataSiloStream, stopDataSiloStream,
  offerDataSiloShare, listDataSiloShares, withdrawDataSiloShare, readDataSiloShareOffer, acceptDataSiloShare,
  createDataSiloToolCredential, listDataSiloToolCredentials, revokeDataSiloToolCredential, removeDataSiloDeletedRows,
} from '../../contracts/warehouse/dataSilo.contract.ts';
import { accessController } from '../../controllers/warehouse-access/access.controller.ts';
import { dataSiloController } from '../../controllers/warehouse-access/dataSilo.controller.ts';
import type { BigQueryAdapter } from '../../infra/bigquery.infra.ts';
import { route } from '../../infra/http.infra.ts';
import { createObjectStore, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import { createPolarisAdapter } from '../../infra/polaris.infra.ts';
import { jobWorker } from '../../services/jobs/jobs.service.ts';
import { statementJob } from '../../services/warehouse-access/dataSilo.service.ts';
import { loadJob } from '../../services/warehouse-access/dataSiloLoad.service.ts';
import { exportJob } from '../../services/warehouse-access/dataSiloExport.service.ts';
import { removeDeletedRowsJob } from '../../services/warehouse-access/dataSiloIceberg.service.ts';
import { warehouseBigQueryFrom, warehouseDataSiloFrom } from '../../services/warehouse-schema/warehouse.service.ts';
import { markingsWorker } from '../../workers/warehouse-access/markings.worker.ts';
import { statementsSweepWorker } from '../../workers/warehouse-access/statements.worker.ts';
import { groupsWorker } from '../../workers/warehouse-access/groups.worker.ts';
import { icebergNightlyWorker } from '../../workers/warehouse-access/iceberg.worker.ts';
import { streamsWorker } from '../../workers/warehouse-access/streams.worker.ts';
import { toolsProxyWorker } from '../../workers/warehouse-access/toolsProxy.worker.ts';

/**
 * schedule: the marking check and the statements' housekeeping (off in tests that drive them). statements: the worker
 * that runs people's own SQL statements (ENG-687), on unless a test turns it off. streams: the worker that loads Kafka
 * topics' batches (ENG-688, D-1), on unless a test that drives it turns it off. toolsProxy (ENG-693, D-19 2A): the proxy for
 * people's own tools, where the cell names its port (DATA_SILO_PROXY_PORT); a test gives its own address (port 0 for any)
 * and is told the port it got, or turns it off.
 */
export function createWarehouseAccessService(options: {
  bigQuery?: BigQueryAdapter; dataSilo?: DataSiloEngine; store?: ObjectStore; filesBucket?: string; schedule?: boolean; statements?: boolean; streams?: boolean;
  /** The vault's store as Silo reaches it (D-27); built from the cell's settings when not given. */
  vaultStore?: ObjectStore;
  toolsProxy?: false | { port: number; bind?: string; onListening?: (port: number) => void };
} = {}) {
  return defineService({
    name: 'warehouse-access',
    needs: { postgres: ['control'], redis: ['data'] },
    async create(deps) {
      const bigQuery = options.bigQuery ?? warehouseBigQueryFrom(deps.config);
      const dataSilo = options.dataSilo ?? warehouseDataSiloFrom(deps.config);
      const storage = deps.config.objectStorage;
      const store = options.store ?? (storage?.filesBucket === undefined ? undefined : await createObjectStore(storage));
      const c0 = deps.config.dataSilo;
      // ENG-693 (D-19 2A): where the proxy listens, and the address people are told; a test's port is known once it listens.
      const proxy = options.toolsProxy === false || c0 === undefined ? undefined
        : options.toolsProxy !== undefined ? { port: options.toolsProxy.port, bind: options.toolsProxy.bind ?? '127.0.0.1', address: undefined }
          : c0.proxyPort === undefined ? undefined : { port: c0.proxyPort, bind: c0.proxyBind, address: c0.proxyAddress ?? `localhost:${c0.proxyPort}` };
      const tools = proxy === undefined ? undefined : { address: proxy.address ?? `localhost:${proxy.port}` };
      const iceberging = c0?.catalogUri !== undefined && c0.catalogClientSecret !== undefined;
      // D-27: the vault's store as Silo reaches it, to delete the files of an Iceberg table's deleted rows. The store's S3
      // API either way: Google Cloud Storage's interoperable one with the vault's HMAC keys, as the engine uses it.
      const vaultStore = !iceberging || c0 === undefined ? undefined : options.vaultStore ?? await createObjectStore({
        provider: 's3', filesBucket: c0.vaultBucket, s3Endpoint: c0.vaultSiloEndpoint ?? c0.vaultEndpoint, s3Region: c0.vaultRegion,
        s3ForcePathStyle: c0.vaultPathStyle, s3AccessKeyId: c0.vaultAccessKey, s3SecretAccessKey: c0.vaultSecretKey,
      });
      const shared = {
        databases: deps.databases, services: deps.services, logger: deps.logger, bigQuery, dataSilo, config: deps.config.warehouse, store,
        filesBucket: options.filesBucket ?? storage?.filesBucket,
        tools, data: deps.redis.data,
        // ENG-690 (D-10, D-23): the cell's Iceberg catalog, where it has one.
        iceberg: !iceberging || c0?.catalogUri === undefined || c0.catalogClientSecret === undefined ? undefined : {
          polaris: createPolarisAdapter({ uri: c0.catalogUri, realm: c0.catalogRealm, clientId: c0.catalogClientId, clientSecret: c0.catalogClientSecret }),
          engineUri: c0.catalogEngineUri ?? c0.catalogUri, vend: c0.catalogVendCredentials, cellId: deps.config.cell.id, userKey: c0.userKey,
          vault: {
            provider: c0.vaultProvider, endpoint: c0.vaultEndpoint, region: c0.vaultRegion, bucket: c0.vaultBucket, pathStyle: c0.vaultPathStyle,
            accessKey: c0.vaultAccessKey, secretKey: c0.vaultSecretKey,
          },
          vaultStore,
        },
      };
      const c = accessController(shared);
      const d = dataSiloController(shared);
      return {
        routes: [
          route(grantWarehouseSqlAccess, c.grantWarehouseSqlAccess), route(revokeWarehouseSqlAccess, c.revokeWarehouseSqlAccess),
          route(listWarehouseSqlGrants, c.listWarehouseSqlGrants), route(handOverWarehouse, c.handOverWarehouse), route(exportWarehouse, c.exportWarehouse),
          route(purgeWarehouse, c.purgeWarehouse), route(purgeWarehouseType, c.purgeWarehouseType),
          route(readDataSilo, d.readDataSilo), route(createDataSiloDatabase, d.createDataSiloDatabase), route(readDataSiloDatabase, d.readDataSiloDatabase),
          route(dropDataSiloDatabase, d.dropDataSiloDatabase), route(grantDataSiloAccess, d.grantDataSiloAccess), route(revokeDataSiloAccess, d.revokeDataSiloAccess),
          route(runDataSiloStatement, d.runDataSiloStatement), route(listDataSiloStatements, d.listDataSiloStatements),
          route(readDataSiloStatement, d.readDataSiloStatement), route(cancelDataSiloStatement, d.cancelDataSiloStatement),
          route(previewDataSiloLoad, d.previewDataSiloLoad), route(startDataSiloLoad, d.startDataSiloLoad), route(listDataSiloLoads, d.listDataSiloLoads),
          route(readDataSiloLoad, d.readDataSiloLoad), route(cancelDataSiloLoad, d.cancelDataSiloLoad),
          route(startDataSiloExport, d.startDataSiloExport), route(listDataSiloExports, d.listDataSiloExports),
          route(readDataSiloExport, d.readDataSiloExport), route(cancelDataSiloExport, d.cancelDataSiloExport),
          route(downloadDataSiloExport, d.downloadDataSiloExport), route(setDataSiloOwnGroup, d.setDataSiloOwnGroup),
          route(createDataSiloFunction, d.createDataSiloFunction), route(removeDataSiloFunction, d.removeDataSiloFunction),
          route(checkDataSiloCronStatement, d.checkDataSiloCronStatement), route(runDataSiloCronStatement, d.runDataSiloCronStatement),
          route(readDataSiloCronStatement, d.readDataSiloCronStatement),
          route(reportDataSiloCronStatement, d.reportDataSiloCronStatement),
          route(previewDataSiloStream, d.previewDataSiloStream), route(createDataSiloStream, d.createDataSiloStream),
          route(listDataSiloStreams, d.listDataSiloStreams), route(readDataSiloStream, d.readDataSiloStream),
          route(pauseDataSiloStream, d.pauseDataSiloStream), route(resumeDataSiloStream, d.resumeDataSiloStream), route(stopDataSiloStream, d.stopDataSiloStream),
          route(offerDataSiloShare, d.offerDataSiloShare), route(listDataSiloShares, d.listDataSiloShares), route(withdrawDataSiloShare, d.withdrawDataSiloShare),
          route(readDataSiloShareOffer, d.readDataSiloShareOffer), route(acceptDataSiloShare, d.acceptDataSiloShare),
          route(createDataSiloToolCredential, d.createDataSiloToolCredential), route(listDataSiloToolCredentials, d.listDataSiloToolCredentials),
          route(revokeDataSiloToolCredential, d.revokeDataSiloToolCredential), route(removeDataSiloDeletedRows, d.removeDataSiloDeletedRows),
        ],
        workers: [
          ...(options.schedule === false ? [] : [markingsWorker(shared), statementsSweepWorker(shared), groupsWorker(shared), icebergNightlyWorker(shared)]),
          ...(options.streams === false ? [] : [streamsWorker(shared)]),
          ...(proxy === undefined || c0 === undefined || dataSilo === undefined ? [] : [toolsProxyWorker(shared, {
            port: proxy.port, bind: proxy.bind, tls: c0.proxyTls, maxConnections: c0.proxyMaxConnections, maxPerPerson: c0.proxyMaxPerPerson,
            onListening(port) {
              if (tools !== undefined && proxy.address === undefined) tools.address = `localhost:${port}`;
              if (options.toolsProxy !== false && options.toolsProxy !== undefined) options.toolsProxy.onListening?.(port);
            },
          })]),
          ...(options.statements === false ? [] : [jobWorker(shared, { service: 'warehouse-access', handlers: [statementJob(shared), loadJob(shared), exportJob(shared), removeDeletedRowsJob(shared)] })]),
        ],
        close: async () => {
          if (options.bigQuery === undefined) await bigQuery?.close();
          if (options.dataSilo === undefined) await dataSilo?.close();
        },
      };
    },
  });
}

export const service = createWarehouseAccessService();
