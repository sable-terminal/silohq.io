// The organisation's own databases in its Data Silo, and SQL in them (ENG-687): thin, over services/warehouse-access.

import type {
  cancelDataSiloLoad, cancelDataSiloStatement, createDataSiloDatabase, dropDataSiloDatabase, grantDataSiloAccess, listDataSiloLoads, listDataSiloStatements,
  previewDataSiloLoad, readDataSilo, readDataSiloDatabase, readDataSiloLoad, readDataSiloStatement, revokeDataSiloAccess, runDataSiloStatement, startDataSiloLoad,
  cancelDataSiloExport, downloadDataSiloExport, listDataSiloExports, readDataSiloExport, setDataSiloOwnGroup, startDataSiloExport,
  createDataSiloFunction, removeDataSiloFunction, checkDataSiloCronStatement, runDataSiloCronStatement, readDataSiloCronStatement, reportDataSiloCronStatement,
  previewDataSiloStream, createDataSiloStream, listDataSiloStreams, readDataSiloStream, pauseDataSiloStream, resumeDataSiloStream, stopDataSiloStream,
  offerDataSiloShare, listDataSiloShares, withdrawDataSiloShare, readDataSiloShareOffer, acceptDataSiloShare,
  createDataSiloToolCredential, listDataSiloToolCredentials, revokeDataSiloToolCredential, removeDataSiloDeletedRows,
} from '../../contracts/warehouse/dataSilo.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { AccessDeps } from '../../services/warehouse-access/access.service.ts';
import * as dataSilo from '../../services/warehouse-access/dataSilo.service.ts';
import * as loads from '../../services/warehouse-access/dataSiloLoad.service.ts';
import * as exports from '../../services/warehouse-access/dataSiloExport.service.ts';
import * as groups from '../../services/warehouse-access/dataSiloGroups.service.ts';
import * as functions from '../../services/warehouse-access/dataSiloFunctions.service.ts';
import * as cron from '../../services/warehouse-access/dataSiloCron.service.ts';
import * as streams from '../../services/warehouse-access/dataSiloStream.service.ts';
import * as tools from '../../services/warehouse-access/dataSiloTools.service.ts';
import * as shares from '../../services/warehouse-access/dataSiloShare.service.ts';
import * as iceberg from '../../services/warehouse-access/dataSiloIceberg.service.ts';

export function dataSiloController(deps: AccessDeps): {
  readDataSilo: RouteHandlers<typeof readDataSilo>;
  createDataSiloDatabase: RouteHandlers<typeof createDataSiloDatabase>;
  readDataSiloDatabase: RouteHandlers<typeof readDataSiloDatabase>;
  dropDataSiloDatabase: RouteHandlers<typeof dropDataSiloDatabase>;
  grantDataSiloAccess: RouteHandlers<typeof grantDataSiloAccess>;
  revokeDataSiloAccess: RouteHandlers<typeof revokeDataSiloAccess>;
  runDataSiloStatement: RouteHandlers<typeof runDataSiloStatement>;
  listDataSiloStatements: RouteHandlers<typeof listDataSiloStatements>;
  readDataSiloStatement: RouteHandlers<typeof readDataSiloStatement>;
  cancelDataSiloStatement: RouteHandlers<typeof cancelDataSiloStatement>;
  previewDataSiloLoad: RouteHandlers<typeof previewDataSiloLoad>;
  startDataSiloLoad: RouteHandlers<typeof startDataSiloLoad>;
  listDataSiloLoads: RouteHandlers<typeof listDataSiloLoads>;
  readDataSiloLoad: RouteHandlers<typeof readDataSiloLoad>;
  cancelDataSiloLoad: RouteHandlers<typeof cancelDataSiloLoad>;
  startDataSiloExport: RouteHandlers<typeof startDataSiloExport>;
  listDataSiloExports: RouteHandlers<typeof listDataSiloExports>;
  readDataSiloExport: RouteHandlers<typeof readDataSiloExport>;
  cancelDataSiloExport: RouteHandlers<typeof cancelDataSiloExport>;
  downloadDataSiloExport: RouteHandlers<typeof downloadDataSiloExport>;
  setDataSiloOwnGroup: RouteHandlers<typeof setDataSiloOwnGroup>;
  createDataSiloFunction: RouteHandlers<typeof createDataSiloFunction>;
  previewDataSiloStream: RouteHandlers<typeof previewDataSiloStream>;
  createDataSiloStream: RouteHandlers<typeof createDataSiloStream>;
  listDataSiloStreams: RouteHandlers<typeof listDataSiloStreams>;
  readDataSiloStream: RouteHandlers<typeof readDataSiloStream>;
  pauseDataSiloStream: RouteHandlers<typeof pauseDataSiloStream>;
  resumeDataSiloStream: RouteHandlers<typeof resumeDataSiloStream>;
  stopDataSiloStream: RouteHandlers<typeof stopDataSiloStream>;
  offerDataSiloShare: RouteHandlers<typeof offerDataSiloShare>;
  listDataSiloShares: RouteHandlers<typeof listDataSiloShares>;
  withdrawDataSiloShare: RouteHandlers<typeof withdrawDataSiloShare>;
  readDataSiloShareOffer: RouteHandlers<typeof readDataSiloShareOffer>;
  acceptDataSiloShare: RouteHandlers<typeof acceptDataSiloShare>;
  createDataSiloToolCredential: RouteHandlers<typeof createDataSiloToolCredential>;
  listDataSiloToolCredentials: RouteHandlers<typeof listDataSiloToolCredentials>;
  revokeDataSiloToolCredential: RouteHandlers<typeof revokeDataSiloToolCredential>;
  removeDataSiloFunction: RouteHandlers<typeof removeDataSiloFunction>;
  checkDataSiloCronStatement: RouteHandlers<typeof checkDataSiloCronStatement>;
  runDataSiloCronStatement: RouteHandlers<typeof runDataSiloCronStatement>;
  readDataSiloCronStatement: RouteHandlers<typeof readDataSiloCronStatement>;
  reportDataSiloCronStatement: RouteHandlers<typeof reportDataSiloCronStatement>;
  removeDataSiloDeletedRows: RouteHandlers<typeof removeDataSiloDeletedRows>;
} {
  return {
    readDataSilo: { handle: (_input, ctx) => dataSilo.readDataSilo(deps, ctx) },
    createDataSiloDatabase: {
      handle: (input, ctx) => dataSilo.createDatabase(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried create answers with the database it made, as it stands now.
      replay: (ref, ctx) => dataSilo.replayDatabase(deps, ctx, ref!),
    },
    readDataSiloDatabase: { handle: (input, ctx) => dataSilo.readDatabase(deps, ctx, input.params.databaseId) },
    dropDataSiloDatabase: { handle: (input, ctx) => dataSilo.dropOwnDatabase(deps, ctx, input.params.databaseId, input.body.confirmName) },
    removeDataSiloDeletedRows: { handle: (input, ctx) => iceberg.removeDeletedRowsNow(deps, ctx, input.params.databaseId, input.params.table) },
    grantDataSiloAccess: { handle: (input, ctx) => dataSilo.grantAccess(deps, ctx, input.params.databaseId, input.body.grantee, input.body.level) },
    revokeDataSiloAccess: { handle: (input, ctx) => dataSilo.revokeAccess(deps, ctx, input.params.databaseId, input.params.accessId) },
    runDataSiloStatement: {
      handle: (input, ctx) => dataSilo.runStatement(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried run never runs it again: it answers with the statement the first run queued, as it stands now.
      replay: (ref, ctx) => dataSilo.replayStatement(deps, ctx, ref!),
    },
    listDataSiloStatements: { handle: async (input, ctx) => ({ statements: await dataSilo.listStatements(deps, ctx, input.query.limit ?? 50) }) },
    readDataSiloStatement: { handle: (input, ctx) => dataSilo.readStatement(deps, ctx, input.params.statementId) },
    cancelDataSiloStatement: { handle: (input, ctx) => dataSilo.cancelStatement(deps, ctx, input.params.statementId) },
    // ENG-688: files loaded into the organisation's own tables.
    previewDataSiloLoad: { handle: (input, ctx) => loads.previewLoad(deps, ctx, input.body.source, input.body.format) },
    startDataSiloLoad: {
      handle: (input, ctx) => loads.startLoad(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried start never loads twice: it answers with the load the first one queued, as it stands now.
      replay: (ref, ctx) => loads.readLoad(deps, ctx, ref!),
    },
    listDataSiloLoads: { handle: async (input, ctx) => ({ loads: await loads.listLoads(deps, ctx, input.query.limit ?? 25) }) },
    readDataSiloLoad: { handle: (input, ctx) => loads.readLoad(deps, ctx, input.params.loadId) },
    cancelDataSiloLoad: { handle: (input, ctx) => loads.cancelLoad(deps, ctx, input.params.loadId) },
    // ENG-703: exports, never stopped by the compute allowance.
    startDataSiloExport: {
      handle: (input, ctx) => exports.startExport(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried start never exports twice: it answers with the export the first one queued, as it stands now.
      replay: (ref, ctx) => exports.readExport(deps, ctx, ref!),
    },
    listDataSiloExports: { handle: async (input, ctx) => ({ exports: await exports.listExports(deps, ctx, input.query.limit ?? 25) }) },
    readDataSiloExport: { handle: (input, ctx) => exports.readExport(deps, ctx, input.params.exportId) },
    cancelDataSiloExport: { handle: (input, ctx) => exports.cancelExport(deps, ctx, input.params.exportId) },
    downloadDataSiloExport: { handle: (input, ctx) => exports.downloadExport(deps, ctx, input.params.exportId, input.query) },
    // ENG-692 (D-20): staff, from the admin portal.
    setDataSiloOwnGroup: { handle: (input, ctx) => groups.setOwnGroup(deps, ctx, input.body) },
    // ENG-694 (D-15): alias functions, made by Silo for a person.
    createDataSiloFunction: { handle: (input, ctx) => functions.makeFunction(deps, ctx, input.params.databaseId, input.body) },
    removeDataSiloFunction: { handle: (input, ctx) => functions.removeFunction(deps, ctx, input.params.databaseId, input.params.functionId) },
    // ENG-689 (D-9): scheduled SQL, for the scheduler.
    checkDataSiloCronStatement: { handle: (input, ctx) => cron.checkCronStatement(deps, ctx, input.body) },
    runDataSiloCronStatement: { handle: (input, ctx) => cron.runCronStatement(deps, ctx, input.body) },
    readDataSiloCronStatement: { handle: (input, ctx) => cron.readCronStatement(deps, ctx, input.params.statementId) },
    reportDataSiloCronStatement: { handle: (input, ctx) => cron.reportCronStatement(deps, ctx, { statementId: input.params.statementId, ...input.body }) },
    // ENG-688 (D-1): Kafka topics streamed into the organisation's own tables, read by Silo.
    previewDataSiloStream: { handle: (input, ctx) => streams.previewStream(deps, ctx, input.body) },
    createDataSiloStream: {
      handle: (input, ctx) => streams.createStream(deps, ctx, input.body),
      resultRef: (out) => out.id,
      // A retried create never makes a second stream: it answers with the one the first made, as it stands now.
      replay: (ref, ctx) => streams.readStream(deps, ctx, ref!),
    },
    listDataSiloStreams: { handle: (input, ctx) => streams.listStreams(deps, ctx, input.query.limit) },
    readDataSiloStream: { handle: (input, ctx) => streams.readStream(deps, ctx, input.params.streamId) },
    pauseDataSiloStream: { handle: (input, ctx) => streams.pauseStream(deps, ctx, input.params.streamId) },
    resumeDataSiloStream: { handle: (input, ctx) => streams.resumeStream(deps, ctx, input.params.streamId, input.body) },
    stopDataSiloStream: { handle: (input, ctx) => streams.stopStream(deps, ctx, input.params.streamId) },
    // ENG-693 (D-19 2A): a person's own sign-ins for their tools, through Silo's proxy.
    createDataSiloToolCredential: { handle: (input, ctx) => tools.createToolCredential(deps, ctx, input.body) },
    listDataSiloToolCredentials: { handle: (_input, ctx) => tools.listToolCredentials(deps, ctx) },
    revokeDataSiloToolCredential: { handle: (input, ctx) => tools.revokeToolCredential(deps, ctx, input.params.credentialId) },
    // ENG-691 (D-18): sharing between organisations in the cell, both sides approving.
    offerDataSiloShare: { handle: (input, ctx) => shares.offerShare(deps, ctx, input.body) },
    listDataSiloShares: { handle: (input, ctx) => shares.listShares(deps, ctx, input.query.limit) },
    withdrawDataSiloShare: { handle: (input, ctx) => shares.withdrawShare(deps, ctx, input.params.shareId) },
    readDataSiloShareOffer: { handle: (input, ctx) => shares.readOffer(deps, ctx, input.body.code) },
    acceptDataSiloShare: { handle: (input, ctx) => shares.acceptShare(deps, ctx, input.body) },
  };
}
