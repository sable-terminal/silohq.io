// The Data Silo's own databases and SQL in the product (ENG-687; Data Silo 13.1): Siloes → Data Silo. Making, sharing
// and dropping a database needs data_silo.manage. Reading the page, running SQL and opening a database's tables are
// warehouse-access's to decide: anyone with access to one of the organisation's databases, or data_silo.manage, and
// what a statement may then read or change is the engine's to enforce, through the person's own engine user and
// roles. A person's statements and results are their own.

import * as d from '../warehouse/dataSilo.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';

const manage = { permission: 'data_silo.manage' };
const DECIDES = 'warehouse-access decides: a person with access to one of the organisation\'s own databases, or data_silo.manage, may use the Data Silo; '
  + 'what each statement reads or changes is enforced by the engine through their own engine user and roles (ENG-687)';
const forward = <T>(output: T): T => output;

export const readDataSiloRoute = definePublicRoute({
  name: 'readDataSilo', method: 'GET', path: '/data-silo', session: 'complete', decidedByService: DECIDES,
  response: d.readDataSilo.response, forwards: d.readDataSilo, call: () => ({}), reply: forward,
});

export const createDataSiloDatabaseRoute = definePublicRoute({
  name: 'createDataSiloDatabase', method: 'POST', path: '/data-silo/databases', session: 'complete', permission: manage,
  body: d.createDataSiloDatabase.body, response: d.createDataSiloDatabase.response, status: 201, forwards: d.createDataSiloDatabase,
  call: (input) => ({ body: input.body }), reply: forward,
});

export const readDataSiloDatabaseRoute = definePublicRoute({
  name: 'readDataSiloDatabase', method: 'GET', path: '/data-silo/databases/:databaseId', session: 'complete', decidedByService: DECIDES,
  params: d.readDataSiloDatabase.params, response: d.readDataSiloDatabase.response, forwards: d.readDataSiloDatabase,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const dropDataSiloDatabaseRoute = definePublicRoute({
  name: 'dropDataSiloDatabase', method: 'POST', path: '/data-silo/databases/:databaseId/drop', session: 'complete', permission: manage,
  params: d.dropDataSiloDatabase.params, body: d.dropDataSiloDatabase.body, response: d.dropDataSiloDatabase.response, forwards: d.dropDataSiloDatabase,
  call: (input) => ({ params: input.params, body: input.body }), reply: forward,
});

export const grantDataSiloAccessRoute = definePublicRoute({
  name: 'grantDataSiloAccess', method: 'POST', path: '/data-silo/databases/:databaseId/access', session: 'complete', permission: manage,
  params: d.grantDataSiloAccess.params, body: d.grantDataSiloAccess.body, response: d.grantDataSiloAccess.response, status: 201, forwards: d.grantDataSiloAccess,
  call: (input) => ({ params: input.params, body: input.body }), reply: forward,
});

export const revokeDataSiloAccessRoute = definePublicRoute({
  name: 'revokeDataSiloAccess', method: 'POST', path: '/data-silo/databases/:databaseId/access/:accessId/revoke', session: 'complete', permission: manage,
  params: d.revokeDataSiloAccess.params, response: d.revokeDataSiloAccess.response, forwards: d.revokeDataSiloAccess,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const runDataSiloStatementRoute = definePublicRoute({
  name: 'runDataSiloStatement', method: 'POST', path: '/data-silo/statements', session: 'complete', decidedByService: DECIDES,
  body: d.runDataSiloStatement.body, response: d.runDataSiloStatement.response, status: 202, forwards: d.runDataSiloStatement,
  call: (input) => ({ body: input.body }), reply: forward,
});

export const listDataSiloStatementsRoute = definePublicRoute({
  name: 'listDataSiloStatements', method: 'GET', path: '/data-silo/statements', session: 'complete', ownRecords: true,
  query: d.listDataSiloStatements.query, response: d.listDataSiloStatements.response, forwards: d.listDataSiloStatements,
  call: (input) => ({ query: input.query }), reply: forward,
});

export const readDataSiloStatementRoute = definePublicRoute({
  name: 'readDataSiloStatement', method: 'GET', path: '/data-silo/statements/:statementId', session: 'complete', ownRecords: true,
  params: d.readDataSiloStatement.params, response: d.readDataSiloStatement.response, forwards: d.readDataSiloStatement,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const cancelDataSiloStatementRoute = definePublicRoute({
  name: 'cancelDataSiloStatement', method: 'POST', path: '/data-silo/statements/:statementId/cancel', session: 'complete', ownRecords: true,
  params: d.cancelDataSiloStatement.params, response: d.cancelDataSiloStatement.response, forwards: d.cancelDataSiloStatement,
  call: (input) => ({ params: input.params }), reply: forward,
});

// ENG-688: files loaded into the organisation's own tables. Whether the person may write the table is
// warehouse-access's, and the engine's, to decide; a load is the person's own.
const LOAD_DECIDES = 'warehouse-access decides: a person loads a file they may open into a table of a database they may write, '
  + 'and the engine enforces that write as their own engine user (ENG-688)';

export const previewDataSiloLoadRoute = definePublicRoute({
  name: 'previewDataSiloLoad', method: 'POST', path: '/data-silo/load-previews', session: 'complete', decidedByService: LOAD_DECIDES, reads: true,
  body: d.previewDataSiloLoad.body, response: d.previewDataSiloLoad.response, forwards: d.previewDataSiloLoad,
  maxBodyBytes: Math.ceil(d.LOAD_UPLOAD_MAX_BYTES / 3) * 4 + 16_384, call: (input) => ({ body: input.body }), reply: forward,
});

export const startDataSiloLoadRoute = definePublicRoute({
  name: 'startDataSiloLoad', method: 'POST', path: '/data-silo/loads', session: 'complete', decidedByService: LOAD_DECIDES,
  body: d.startDataSiloLoad.body, response: d.startDataSiloLoad.response, status: 202, forwards: d.startDataSiloLoad,
  maxBodyBytes: Math.ceil(d.LOAD_UPLOAD_MAX_BYTES / 3) * 4 + 65_536, call: (input) => ({ body: input.body }), reply: forward,
});

export const listDataSiloLoadsRoute = definePublicRoute({
  name: 'listDataSiloLoads', method: 'GET', path: '/data-silo/loads', session: 'complete', ownRecords: true,
  query: d.listDataSiloLoads.query, response: d.listDataSiloLoads.response, forwards: d.listDataSiloLoads,
  call: (input) => ({ query: input.query }), reply: forward,
});

export const readDataSiloLoadRoute = definePublicRoute({
  name: 'readDataSiloLoad', method: 'GET', path: '/data-silo/loads/:loadId', session: 'complete', ownRecords: true,
  params: d.readDataSiloLoad.params, response: d.readDataSiloLoad.response, forwards: d.readDataSiloLoad,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const cancelDataSiloLoadRoute = definePublicRoute({
  name: 'cancelDataSiloLoad', method: 'POST', path: '/data-silo/loads/:loadId/cancel', session: 'complete', ownRecords: true,
  params: d.cancelDataSiloLoad.params, response: d.cancelDataSiloLoad.response, forwards: d.cancelDataSiloLoad,
  call: (input) => ({ params: input.params }), reply: forward,
});

const EXPORT_DECIDES = 'warehouse-access decides: a person exports a database they may read, read as their own engine user, or the Warehouse with silo.manage; '
  + 'never stopped by the compute allowance (ENG-703, D-16)';

export const startDataSiloExportRoute = definePublicRoute({
  name: 'startDataSiloExport', method: 'POST', path: '/data-silo/exports', session: 'complete', decidedByService: EXPORT_DECIDES,
  body: d.startDataSiloExport.body, response: d.startDataSiloExport.response, status: 202, forwards: d.startDataSiloExport,
  call: (input) => ({ body: input.body }), reply: forward,
});

export const listDataSiloExportsRoute = definePublicRoute({
  name: 'listDataSiloExports', method: 'GET', path: '/data-silo/exports', session: 'complete', ownRecords: true,
  query: d.listDataSiloExports.query, response: d.listDataSiloExports.response, forwards: d.listDataSiloExports,
  call: (input) => ({ query: input.query }), reply: forward,
});

export const readDataSiloExportRoute = definePublicRoute({
  name: 'readDataSiloExport', method: 'GET', path: '/data-silo/exports/:exportId', session: 'complete', ownRecords: true,
  params: d.readDataSiloExport.params, response: d.readDataSiloExport.response, forwards: d.readDataSiloExport,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const cancelDataSiloExportRoute = definePublicRoute({
  name: 'cancelDataSiloExport', method: 'POST', path: '/data-silo/exports/:exportId/cancel', session: 'complete', ownRecords: true,
  params: d.cancelDataSiloExport.params, response: d.cancelDataSiloExport.response, forwards: d.cancelDataSiloExport,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const downloadDataSiloExportRoute = definePublicRoute({
  name: 'downloadDataSiloExport', method: 'GET', path: '/data-silo/exports/:exportId/content', session: 'complete', ownRecords: true,
  params: d.downloadDataSiloExport.params, query: d.downloadDataSiloExport.query, response: d.downloadDataSiloExport.response,
  forwards: d.downloadDataSiloExport, call: (input) => ({ params: input.params, query: input.query }), reply: forward,
});

const FUNCTION_DECIDES = 'warehouse-access decides: a person who may write the database makes or removes its alias functions, which Silo makes '
  + 'for them from a body it reads and writes again (ENG-694, D-15)';

export const createDataSiloFunctionRoute = definePublicRoute({
  name: 'createDataSiloFunction', method: 'POST', path: '/data-silo/databases/:databaseId/functions', session: 'complete', decidedByService: FUNCTION_DECIDES,
  params: d.createDataSiloFunction.params, body: d.createDataSiloFunction.body, response: d.createDataSiloFunction.response, status: 201,
  forwards: d.createDataSiloFunction, call: (input) => ({ params: input.params, body: input.body }), reply: forward,
});

export const removeDataSiloFunctionRoute = definePublicRoute({
  name: 'removeDataSiloFunction', method: 'DELETE', path: '/data-silo/databases/:databaseId/functions/:functionId', session: 'complete', decidedByService: FUNCTION_DECIDES,
  params: d.removeDataSiloFunction.params, response: d.removeDataSiloFunction.response,
  forwards: d.removeDataSiloFunction, call: (input) => ({ params: input.params }), reply: forward,
});

export const DATA_SILO_ROUTES = [
  readDataSiloRoute, createDataSiloDatabaseRoute, readDataSiloDatabaseRoute, dropDataSiloDatabaseRoute, grantDataSiloAccessRoute, revokeDataSiloAccessRoute,
  runDataSiloStatementRoute, listDataSiloStatementsRoute, readDataSiloStatementRoute, cancelDataSiloStatementRoute,
  previewDataSiloLoadRoute, startDataSiloLoadRoute, listDataSiloLoadsRoute, readDataSiloLoadRoute, cancelDataSiloLoadRoute,
  startDataSiloExportRoute, listDataSiloExportsRoute, readDataSiloExportRoute, cancelDataSiloExportRoute, downloadDataSiloExportRoute,
  createDataSiloFunctionRoute, removeDataSiloFunctionRoute,
] as const;
