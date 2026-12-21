// warehouse-access: the organisation's own databases in its Data Silo, and SQL in them (ENG-687; Data Silo 13.1,
// docs/siloDataSilo.doc.md).
//
// - An organisation whose Warehouse is kept in a Data Silo makes its own databases there, beside the Warehouse's.
//   Each is named in the engine as the organisation's prefix (from its slug), an underscore and its name.
// - Access to each is given to a person, a team (a scope and those beneath it) or everyone, to read or to write.
//   Each person who runs SQL has an engine user of their own whose roles mirror that access, so the engine itself
//   enforces it; their roles are brought into line before each statement and whenever access is taken away.
// - A statement is the person's own text, sent unchanged as their engine user, as a background job in their
//   session. Its result is kept a day and its record 30 days, and only they read either.
// - data_silo.manage makes, shares and drops databases. Anyone with access to one of them, or that permission,
//   may run SQL; what a statement may read or change is the engine's to enforce.
// - Running a statement and making a database are keyed: a retry returns the first result, so a statement never runs
//   twice for one ask. The rest are safe to repeat: a grant already given is returned, a revoke, a drop or a cancel
//   already done is returned as it stands.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const instant = z.string();

/** The organisation's own name for a database: a letter, then letters, digits and underscores, 40 at most. */
export const databaseName = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a letter, then letters, digits and underscores (40 at most)');

export const DATA_SILO_ACCESS_LEVELS = ['read', 'write'] as const;
export const dataSiloAccessLevel = z.enum(DATA_SILO_ACCESS_LEVELS);
export type DataSiloAccessLevel = z.infer<typeof dataSiloAccessLevel>;

export const dataSiloGrantee = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('membership'), membershipId: z.uuid() }),
  z.strictObject({ kind: z.literal('scope'), scopeId: z.uuid() }),
  z.strictObject({ kind: z.literal('organisation') }),
]);
export type DataSiloGrantee = z.infer<typeof dataSiloGrantee>;

export const dataSiloAccessView = z.object({
  id: z.uuid(),
  grantee: dataSiloGrantee,
  level: dataSiloAccessLevel,
  grantedBy: z.uuid(),
  grantedAt: instant,
  revokedAt: instant.nullable(),
});
export type DataSiloAccessView = z.infer<typeof dataSiloAccessView>;

export const dataSiloDatabaseView = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Its name in the engine, as SQL names it from another database. */
  engineName: z.string(),
  description: z.string().nullable(),
  status: z.enum(['active', 'dropped']),
  createdBy: z.uuid(),
  createdAt: instant,
  /** The reader's own access: through any of their grants, the highest; null without one. */
  myAccess: dataSiloAccessLevel.nullable(),
});
export type DataSiloDatabaseView = z.infer<typeof dataSiloDatabaseView>;

/** Why the organisation cannot use a Data Silo of its own, where it cannot. */
export const DATA_SILO_UNAVAILABLE = ['no_warehouse', 'not_in_data_silo', 'provisioning', 'failed', 'cell_without_data_silo'] as const;

export const dataSiloOverview = z.object({
  available: z.boolean(),
  unavailableReason: z.enum(DATA_SILO_UNAVAILABLE).nullable(),
  /** The prefix every database name takes in the engine. */
  prefix: z.string().nullable(),
  /** Whether the reader may make, share and drop databases (data_silo.manage). */
  canManage: z.boolean(),
  /** Whether the reader may run SQL: access to a database, or data_silo.manage. */
  canQuery: z.boolean(),
  /** Every active database for a manager; for anyone else, those they have access to. */
  databases: z.array(dataSiloDatabaseView),
});
export type DataSiloOverview = z.infer<typeof dataSiloOverview>;

export const dataSiloColumnView = z.object({ name: z.string(), type: z.string(), nullable: z.boolean() });
export const dataSiloTableView = z.object({
  name: z.string(),
  kind: z.enum(['table', 'view']),
  columns: z.array(dataSiloColumnView),
});

export const dataSiloDatabaseDetail = z.object({
  database: dataSiloDatabaseView,
  /** As the reader's own engine user sees them: none without access. */
  tables: z.array(dataSiloTableView),
  /** The live grants, for a manager; empty for anyone else. */
  access: z.array(dataSiloAccessView),
});

export const STATEMENT_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;

export const dataSiloStatementView = z.object({
  id: z.uuid(),
  databaseId: z.uuid().nullable(),
  sql: z.string(),
  status: z.enum(STATEMENT_STATUSES),
  jobId: z.uuid().nullable(),
  rowsReturned: z.int().nullable(),
  rowsAffected: z.int().nullable(),
  truncated: z.boolean(),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  queuedAt: instant,
  startedAt: instant.nullable(),
  finishedAt: instant.nullable(),
});
export type DataSiloStatementView = z.infer<typeof dataSiloStatementView>;

export const dataSiloResultView = z.object({
  columns: z.array(z.object({ name: z.string(), type: z.string() })),
  /** Values as text, or null: numbers and times exactly as the engine gave them. */
  rows: z.array(z.array(z.string().nullable())),
  /** The engine's own words for a failure, where it named the person's own SQL. */
  engineMessage: z.string().nullable(),
  expiresAt: instant,
});
export type DataSiloResultView = z.infer<typeof dataSiloResultView>;

/** The job a statement runs as. */
export const DATA_SILO_STATEMENT_JOB = 'data_silo_statement';

const databaseParams = z.strictObject({ databaseId: z.uuid() });
const statementParams = z.strictObject({ statementId: z.uuid() });

export const readDataSilo = defineContract({
  service: 'warehouse-access', name: 'readDataSilo', method: 'GET', path: '/v1/data-silo',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  response: dataSiloOverview,
});

export const createDataSiloDatabase = defineContract({
  service: 'warehouse-access', name: 'createDataSiloDatabase', method: 'POST', path: '/v1/data-silo/databases',
  callers: ['gateway'], context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ name: databaseName, description: z.string().trim().max(500).optional() }),
  response: dataSiloDatabaseView, status: 201,
});

export const readDataSiloDatabase = defineContract({
  service: 'warehouse-access', name: 'readDataSiloDatabase', method: 'GET', path: '/v1/data-silo/databases/:databaseId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams,
  response: dataSiloDatabaseDetail,
});

export const dropDataSiloDatabase = defineContract({
  service: 'warehouse-access', name: 'dropDataSiloDatabase', method: 'POST', path: '/v1/data-silo/databases/:databaseId/drop',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams,
  /** The database's name, typed again: dropping it removes every table in it. */
  body: z.strictObject({ confirmName: z.string().trim().toLowerCase() }),
  response: dataSiloDatabaseView,
});

export const grantDataSiloAccess = defineContract({
  service: 'warehouse-access', name: 'grantDataSiloAccess', method: 'POST', path: '/v1/data-silo/databases/:databaseId/access',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams,
  body: z.strictObject({ grantee: dataSiloGrantee, level: dataSiloAccessLevel }),
  response: dataSiloAccessView, status: 201,
});

export const revokeDataSiloAccess = defineContract({
  service: 'warehouse-access', name: 'revokeDataSiloAccess', method: 'POST', path: '/v1/data-silo/databases/:databaseId/access/:accessId/revoke',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams.extend({ accessId: z.uuid() }),
  response: dataSiloAccessView,
});

export const runDataSiloStatement = defineContract({
  service: 'warehouse-access', name: 'runDataSiloStatement', method: 'POST', path: '/v1/data-silo/statements',
  callers: ['gateway'], context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ sql: z.string().max(100_000), databaseId: z.uuid().optional() }),
  response: dataSiloStatementView, status: 202,
});

export const listDataSiloStatements = defineContract({
  service: 'warehouse-access', name: 'listDataSiloStatements', method: 'GET', path: '/v1/data-silo/statements',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  response: z.object({ statements: z.array(dataSiloStatementView) }),
});

export const readDataSiloStatement = defineContract({
  service: 'warehouse-access', name: 'readDataSiloStatement', method: 'GET', path: '/v1/data-silo/statements/:statementId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: statementParams,
  response: z.object({ statement: dataSiloStatementView, result: dataSiloResultView.nullable() }),
});

export const cancelDataSiloStatement = defineContract({
  service: 'warehouse-access', name: 'cancelDataSiloStatement', method: 'POST', path: '/v1/data-silo/statements/:statementId/cancel',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: statementParams,
  response: dataSiloStatementView,
});
