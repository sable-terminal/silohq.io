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

export const DATA_SILO_ROUTES = [
  readDataSiloRoute, createDataSiloDatabaseRoute, readDataSiloDatabaseRoute, dropDataSiloDatabaseRoute, grantDataSiloAccessRoute, revokeDataSiloAccessRoute,
  runDataSiloStatementRoute, listDataSiloStatementsRoute, readDataSiloStatementRoute, cancelDataSiloStatementRoute,
] as const;
