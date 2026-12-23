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
import { recordValue } from '../../utils/recordValue.util.ts';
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
  /** ENG-691 (D-18): a share another organisation made with this one: that organisation's name. Read only. */
  sharedBy: z.string().nullable(),
  /** ENG-690 (D-11): the engine's own tables, or Iceberg tables in the organisation's Iceberg catalog. */
  format: z.enum(['engine', 'iceberg']),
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
  /** ENG-691 (D-18): whether the reader may share databases with other organisations and accept shares (org.sharing.manage). */
  canShare: z.boolean(),
  /** ENG-690 (D-11): whether a database may be made as Iceberg tables: the cell has an Iceberg catalog. */
  iceberg: z.boolean(),
  /**
   * ENG-693 (D-19): the reader's own views of the Warehouse in SQL, as Silo's policy lets them see it, by its name in the
   * engine; made, and made current, before each of their statements. Null where the Warehouse is not in the Data Silo.
   */
  warehouseViews: z.string().nullable(),
  /**
   * ENG-693 (D-19 2A): where people's own tools connect to the Data Silo, through Silo's proxy, as host:port; null where this
   * Silo offers no proxy.
   */
  toolsAddress: z.string().nullable(),
  /** Every active database for a manager; for anyone else, those they have access to. */
  databases: z.array(dataSiloDatabaseView),
});
export type DataSiloOverview = z.infer<typeof dataSiloOverview>;

export const dataSiloColumnView = z.object({ name: z.string(), type: z.string(), nullable: z.boolean() });
/** How a materialised view refreshes (ENG-689): when its tables change, on a schedule, or when asked; and its last refresh. */
export type DataSiloRefreshView = z.infer<typeof dataSiloRefreshView>;
export const dataSiloRefreshView = z.object({
  when: z.enum(['on_change', 'schedule', 'manual']),
  /** A schedule's interval, as the engine states it ("1 HOUR"). */
  every: z.string().nullable(),
  last: z.enum(['succeeded', 'running', 'failed', 'not_yet']),
  /** Whether its refresh job is paused. */
  paused: z.boolean(),
});

export const dataSiloTableView = z.object({
  name: z.string(),
  kind: z.enum(['table', 'view', 'materialized_view']),
  columns: z.array(dataSiloColumnView),
  /** A materialised view's refresh; null for anything else. */
  refresh: dataSiloRefreshView.nullable(),
});

/** The types an alias function's parameters may have (ENG-694, D-15). */
export const FUNCTION_PARAMETER_TYPES = ['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp'] as const;

/** An alias function Silo made in one of the organisation's own databases (ENG-694, D-15). */
export const dataSiloFunctionView = z.object({
  id: z.uuid(),
  name: z.string(),
  parameters: z.array(z.object({ name: z.string(), type: z.enum(FUNCTION_PARAMETER_TYPES) })),
  /** As its maker wrote it. */
  body: z.string(),
  createdBy: z.uuid(),
  createdAt: z.string(),
});
export type DataSiloFunctionView = z.infer<typeof dataSiloFunctionView>;

export const dataSiloDatabaseDetail = z.object({
  database: dataSiloDatabaseView,
  /** As the reader's own engine user sees them: none without access. */
  tables: z.array(dataSiloTableView),
  /** Its alias functions (D-15), for those who may read it: none without access. */
  functions: z.array(dataSiloFunctionView),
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
  /** Run by a Cron as its owner (scheduled SQL, ENG-689); null for one the person ran on the page. */
  automationRunId: z.uuid().nullable(),
  /** ENG-693 (D-19 2A): run from the person's own tool, through the sign-in made for it; null from the page or a Cron. */
  toolCredentialId: z.uuid().nullable(),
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
  body: z.strictObject({
    name: databaseName, description: z.string().trim().max(500).optional(),
    /**
     * ENG-690 (D-11): how its tables are kept: the engine's own (the default), or Iceberg tables in the organisation's
     * Iceberg catalog, which can be read as they were at an earlier time and cloned as branches and tags.
     */
    format: z.enum(['engine', 'iceberg']).optional(),
  }),
  response: dataSiloDatabaseView, status: 201,
});

export const readDataSiloDatabase = defineContract({
  service: 'warehouse-access', name: 'readDataSiloDatabase', method: 'GET', path: '/v1/data-silo/databases/:databaseId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams,
  response: dataSiloDatabaseDetail,
});

/**
 * An alias function made for a person who may write the database (ENG-694; Tommy, 22 December 2026, D-15): its body one
 * call of the engine's functions over its parameters, such as round(x * 1.2, 2), read and written again by Silo. Whoever
 * may read the database may call it.
 */
export const createDataSiloFunction = defineContract({
  service: 'warehouse-access', name: 'createDataSiloFunction', method: 'POST', path: '/v1/data-silo/databases/:databaseId/functions',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams,
  body: z.strictObject({
    name: z.string().trim().regex(/^[a-z][a-z0-9_]{0,63}$/, 'a lower-case letter, then letters, digits and underscores'),
    parameters: z.array(z.strictObject({ name: z.string().trim().regex(/^[a-z][a-z0-9_]{0,63}$/), type: z.enum(FUNCTION_PARAMETER_TYPES) })).max(10),
    body: z.string().trim().min(1).max(2_000),
  }),
  response: dataSiloFunctionView, status: 201,
});

export const removeDataSiloFunction = defineContract({
  service: 'warehouse-access', name: 'removeDataSiloFunction', method: 'DELETE', path: '/v1/data-silo/databases/:databaseId/functions/:functionId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ databaseId: z.uuid(), functionId: z.uuid() }),
  response: dataSiloFunctionView,
});

export const dropDataSiloDatabase = defineContract({
  service: 'warehouse-access', name: 'dropDataSiloDatabase', method: 'POST', path: '/v1/data-silo/databases/:databaseId/drop',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: databaseParams,
  /** The database's name, typed again: dropping it removes every table in it. */
  body: z.strictObject({ confirmName: z.string().trim().toLowerCase() }),
  response: dataSiloDatabaseView,
});

/** The job "Remove deleted rows now" runs as (ENG-708, D-27). */
export const DATA_SILO_REMOVE_DELETED_ROWS_JOB = 'data_silo_remove_deleted_rows';

/**
 * ENG-708 (Tommy, 23 December 2026, D-27): the bytes of an Iceberg table's deleted rows removed from storage now, for an
 * erasure request, with every earlier version of the table: it can no longer be read as it was. Otherwise the nightly
 * run removes them once they are seven days old. For a person who manages the Data Silo (data_silo.manage); it runs as
 * background work, and they are told when it ends.
 */
export const removeDataSiloDeletedRows = defineContract({
  service: 'warehouse-access', name: 'removeDataSiloDeletedRows', method: 'POST', path: '/v1/data-silo/databases/:databaseId/tables/:table/remove-deleted-rows',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ databaseId: z.uuid(), table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'a table name') }),
  response: z.object({ jobId: z.uuid() }), status: 202,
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

// ----------------------------------------------------------------------------- loads (ENG-688; Data Silo 13.2)
//
// A file loaded into one of the organisation's own tables: uploaded on the page, from Files, or from a bucket
// connection (a key, or a prefix ending * for every file under it). Silo reads the file, through the connection where
// it is a bucket's, so no key ever reaches the engine, and streams it into the engine as the person's own engine user:
// strict, each table column filled from a column of the file, every file into a staging table first and from there
// into the table in one transaction, so a load lands whole or not at all. Rows the engine cannot read as their
// columns' types are rejected, counted, and their reasons kept for the person, within the share they allowed (none by
// default). A marked file or connection is refused: its marking could not be kept in the organisation's databases.

/** The largest file uploaded on the page: as one request carries it. */
export const LOAD_UPLOAD_MAX_BYTES = 48 * 1024 * 1024;
const uploadBase64 = recordValue(z.base64().min(4).max(Math.ceil(LOAD_UPLOAD_MAX_BYTES / 3) * 4));

export const loadSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('upload'), name: z.string().trim().min(1).max(200).refine((n) => !/[\u0000-\u001f/\\]/.test(n), 'a name has no control characters or slashes'), contentBase64: uploadBase64 }),
  z.strictObject({ kind: z.literal('file'), fileId: z.uuid() }),
  z.strictObject({
    kind: z.literal('bucket'), connectionId: z.uuid(),
    /** A file's key, or a prefix ending * for every file under it. */
    path: z.string().trim().min(1).max(1_024).regex(/^[A-Za-z0-9_.\-=+,@ ()/]+\*?$/, 'a file\'s key, or a prefix ending *')
      .refine((p) => !p.startsWith('/') && p.split('/').every((part) => part !== '.' && part !== '..'), 'a path never climbs'),
  }),
]);
export type LoadSource = z.infer<typeof loadSource>;

export const LOAD_FORMATS = ['csv', 'json', 'parquet'] as const;
export const loadFormat = z.strictObject({
  format: z.enum(LOAD_FORMATS),
  /** CSV: the separator, and whether the first line names the columns (it does by default). */
  separator: z.enum([',', '\t', ';', '|']).optional(),
  header: z.boolean().optional(),
  /** JSON: one object a line, or one array of objects. */
  layout: z.enum(['lines', 'array']).optional(),
});
export type LoadFormat = z.infer<typeof loadFormat>;

export const LOADED_COLUMN_TYPES = ['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp', 'json'] as const;
/** The types a column identifying a row may have (ENG-694, D-13): the engine keys on neither floating point nor JSON. */
export const KEY_COLUMN_TYPES = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp'] as const;
const columnName = z.string().min(1).max(128);

export const loadPreview = z.object({
  format: loadFormat,
  /** The file's columns, as read from its first rows, with the type each looks to hold. */
  columns: z.array(z.object({ name: z.string(), type: z.enum(LOADED_COLUMN_TYPES) })),
  /** Its first rows, values as text. */
  rows: z.array(z.array(z.string().nullable())),
  /** For a bucket prefix: the files it names (at most 1,000), and their bytes. */
  files: z.array(z.object({ path: z.string(), bytes: z.int() })),
  bytes: z.int(),
});
export type LoadPreview = z.infer<typeof loadPreview>;

export const LOAD_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export const dataSiloLoadView = z.object({
  id: z.uuid(),
  databaseId: z.uuid(),
  table: z.string(),
  newTable: z.boolean(),
  source: z.object({ kind: z.enum(['upload', 'file', 'bucket']), name: z.string().nullable(), fileId: z.uuid().nullable(), connectionId: z.uuid().nullable() }),
  format: z.enum(LOAD_FORMATS),
  /** A new table's columns that identify a row: its unique key (D-13). */
  key: z.array(z.string()),
  maxRejectedPercent: z.int(),
  status: z.enum(LOAD_STATUSES),
  jobId: z.uuid().nullable(),
  filesTotal: z.int().nullable(),
  filesLoaded: z.int().nullable(),
  rowsLoaded: z.int().nullable(),
  rowsRejected: z.int().nullable(),
  /** The engine's reasons for rejected rows, each quoting its line: the person's own, kept 30 days. */
  reasons: z.array(z.string()),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type DataSiloLoadView = z.infer<typeof dataSiloLoadView>;

/** The job a load runs as. */
export const DATA_SILO_LOAD_JOB = 'data_silo_load';

export const previewDataSiloLoad = defineContract({
  service: 'warehouse-access', name: 'previewDataSiloLoad', method: 'POST', path: '/v1/data-silo/load-previews',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  timeoutMs: 120_000,
  body: z.strictObject({ source: loadSource, format: loadFormat.optional() }),
  response: loadPreview,
  maxBodyBytes: Math.ceil(LOAD_UPLOAD_MAX_BYTES / 3) * 4 + 16_384,
});

export const startDataSiloLoad = defineContract({
  service: 'warehouse-access', name: 'startDataSiloLoad', method: 'POST', path: '/v1/data-silo/loads',
  callers: ['gateway'], context: 'organisation', idempotency: 'keyed',
  timeoutMs: 120_000,
  body: z.strictObject({
    databaseId: z.uuid(),
    /** An existing table, or a new one made from the file's columns. */
    table: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('existing'), name: z.string().min(1).max(64) }),
      z.strictObject({ kind: z.literal('new'), name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'a letter or underscore, then letters, digits and underscores') }),
    ]),
    source: loadSource,
    format: loadFormat,
    /** Each table column and the file column that fills it; a new table's columns with their types. */
    mapping: z.array(z.strictObject({ source: columnName, target: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), type: z.enum(LOADED_COLUMN_TYPES).optional() })).min(1).max(500),
    /**
     * A new table's columns that identify a row, in order (ENG-694, D-13): its unique key, so it can be updated and merged
     * into, and a row whose key is already there replaces it. Each one of the mapping's columns, of a KEY_COLUMN_TYPES type.
     */
    key: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)).min(1).max(16).optional(),
    /** The share of rows that may be rejected, as a percentage: 0 (none, the default) to 50. */
    maxRejectedPercent: z.int().min(0).max(50).optional(),
  }),
  response: dataSiloLoadView, status: 202,
  maxBodyBytes: Math.ceil(LOAD_UPLOAD_MAX_BYTES / 3) * 4 + 65_536,
});

export const listDataSiloLoads = defineContract({
  service: 'warehouse-access', name: 'listDataSiloLoads', method: 'GET', path: '/v1/data-silo/loads',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  response: z.object({ loads: z.array(dataSiloLoadView) }),
});

export const readDataSiloLoad = defineContract({
  service: 'warehouse-access', name: 'readDataSiloLoad', method: 'GET', path: '/v1/data-silo/loads/:loadId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ loadId: z.uuid() }),
  response: dataSiloLoadView,
});

export const cancelDataSiloLoad = defineContract({
  service: 'warehouse-access', name: 'cancelDataSiloLoad', method: 'POST', path: '/v1/data-silo/loads/:loadId/cancel',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ loadId: z.uuid() }),
  response: dataSiloLoadView,
});

// ----------------------------------------------------------------------------- streams (ENG-688, D-1)

/**
 * A stream from a Kafka topic into one of the organisation's own tables (ENG-688; Tommy, 22 December 2026, D-1: "Silo
 * reads the topic"). Silo reads the topic through one of the organisation's Kafka connections, whose login the credential
 * service holds, and loads it batch by batch as its owner's own engine user, each batch whole or not at all within the
 * share of rows they allow to be rejected. The offsets are Silo's: nothing is committed to the brokers. Each batch's
 * time counts against the compute allowance, and the stream pauses while the allowance is used and runs again once there
 * is compute. A batch that cannot be loaded pauses it and tells its owner.
 */
export const STREAM_STATUSES = ['running', 'paused', 'stopped'] as const;
export const STREAM_BATCH_STATUSES = ['loading', 'loaded', 'failed'] as const;
const tableColumn = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'a letter or underscore, then letters, digits and underscores');
const topicField = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

export const dataSiloStreamBatchView = z.object({
  sequence: z.int(),
  status: z.enum(STREAM_BATCH_STATUSES),
  messages: z.int(),
  /** Null where the engine had taken the batch on an earlier attempt and did not say again how many rows. */
  rowsLoaded: z.int().nullable(),
  rowsRejected: z.int().nullable(),
  /** Messages the topic's retention removed before Silo read them. */
  messagesExpired: z.int(),
  /** Why rows were rejected: the engine's, quoting values from the topic, or a message's place in it; kept 30 days. */
  reasons: z.array(z.string()),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  attempts: z.int(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type DataSiloStreamBatchView = z.infer<typeof dataSiloStreamBatchView>;

export const dataSiloStreamView = z.object({
  id: z.uuid(),
  databaseId: z.uuid(),
  table: z.string(),
  newTable: z.boolean(),
  connectionId: z.uuid(),
  /** The connection's object that is the topic. */
  object: z.string(),
  /** Each table column and the topic's field that fills it. */
  mapping: z.array(z.object({ field: z.string(), column: z.string() })),
  key: z.array(z.string()),
  maxRejectedPercent: z.int(),
  startFrom: z.enum(['earliest', 'latest']),
  everySeconds: z.int(),
  status: z.enum(STREAM_STATUSES),
  /** Why it is paused: by a person, by the compute allowance (it runs again once there is compute), or by a batch that failed. */
  pausedBy: z.enum(['person', 'compute', 'failure']).nullable(),
  /** Whether the person asking made it. */
  mine: z.boolean(),
  batchesLoaded: z.int(),
  rowsLoaded: z.int(),
  rowsRejected: z.int(),
  messagesExpired: z.int(),
  messagesSkipped: z.int(),
  /** Why it paused; on one running, the last problem it met and is trying again past. */
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  lastBatchAt: z.string().nullable(),
  createdAt: z.string(),
  stoppedAt: z.string().nullable(),
  /** Its latest batches, newest first: on a read of one stream. */
  batches: z.array(dataSiloStreamBatchView).optional(),
});
export type DataSiloStreamView = z.infer<typeof dataSiloStreamView>;

export const streamPreview = z.object({
  /** The connection's topics, each with its fields and the type a new table's column for each would have. */
  topics: z.array(z.object({
    object: z.string(), label: z.string(), topic: z.string(),
    fields: z.array(z.object({ name: z.string(), type: z.enum(LOADED_COLUMN_TYPES) })),
  })),
  /** For the topic chosen: its partitions, the messages it holds, and its latest records (at most 10), values as text. */
  sample: z.object({
    partitions: z.int(),
    messagesHeld: z.int(),
    columns: z.array(z.string()),
    rows: recordValue(z.array(z.array(z.string().nullable()))),
    /** Latest messages that would be rejected, by their place in the topic. */
    rejected: z.array(z.string()),
  }).nullable(),
});
export type StreamPreview = z.infer<typeof streamPreview>;

export const previewDataSiloStream = defineContract({
  service: 'warehouse-access', name: 'previewDataSiloStream', method: 'POST', path: '/v1/data-silo/stream-previews',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  timeoutMs: 120_000,
  body: z.strictObject({ connectionId: z.uuid(), object: topicField.optional() }),
  response: streamPreview,
});

export const createDataSiloStream = defineContract({
  service: 'warehouse-access', name: 'createDataSiloStream', method: 'POST', path: '/v1/data-silo/streams',
  callers: ['gateway'], context: 'organisation', idempotency: 'keyed',
  timeoutMs: 120_000,
  body: z.strictObject({
    databaseId: z.uuid(),
    connectionId: z.uuid(),
    object: topicField,
    /** An existing table (columns matched to the topic's fields by name), or a new one made from the topic's fields. */
    table: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('existing'), name: z.string().min(1).max(64) }),
      z.strictObject({ kind: z.literal('new'), name: tableColumn }),
    ]),
    /** Each table column and the topic's field that fills it; by default every field into the column of its name. */
    mapping: z.array(z.strictObject({ field: topicField, column: tableColumn })).min(1).max(500).optional(),
    /** A new table's columns that identify a row (D-13): a message whose key is there already replaces its row. */
    key: z.array(tableColumn).min(1).max(16).optional(),
    maxRejectedPercent: z.int().min(0).max(50).optional(),
    /** The topic's messages from its first, or only those that arrive from now on. */
    startFrom: z.enum(['earliest', 'latest']),
    everySeconds: z.int().min(10).max(3_600).optional(),
  }),
  response: dataSiloStreamView,
  status: 201,
});

export const listDataSiloStreams = defineContract({
  service: 'warehouse-access', name: 'listDataSiloStreams', method: 'GET', path: '/v1/data-silo/streams',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(200).optional() }),
  /** The person's own streams; everyone's for a person with data_silo.manage, who may pause and stop any. */
  response: z.object({ streams: z.array(dataSiloStreamView), mayManage: z.boolean() }),
});

export const readDataSiloStream = defineContract({
  service: 'warehouse-access', name: 'readDataSiloStream', method: 'GET', path: '/v1/data-silo/streams/:streamId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ streamId: z.uuid() }),
  response: dataSiloStreamView,
});

export const pauseDataSiloStream = defineContract({
  service: 'warehouse-access', name: 'pauseDataSiloStream', method: 'POST', path: '/v1/data-silo/streams/:streamId/pause',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ streamId: z.uuid() }),
  response: dataSiloStreamView,
});

export const resumeDataSiloStream = defineContract({
  service: 'warehouse-access', name: 'resumeDataSiloStream', method: 'POST', path: '/v1/data-silo/streams/:streamId/resume',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ streamId: z.uuid() }),
  body: z.strictObject({
    /** After a batch that could not be loaded: go on past its messages, which are then not loaded. Otherwise it is tried again. */
    pastFailedBatch: z.boolean().optional(),
    /** A new share of rows that may be rejected, from now on. */
    maxRejectedPercent: z.int().min(0).max(50).optional(),
  }),
  response: dataSiloStreamView,
});

export const stopDataSiloStream = defineContract({
  service: 'warehouse-access', name: 'stopDataSiloStream', method: 'POST', path: '/v1/data-silo/streams/:streamId/stop',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ streamId: z.uuid() }),
  response: dataSiloStreamView,
});

// ----------------------------------------------------------------------------- sharing between organisations (ENG-691, D-18)

/**
 * Tables of one of the organisation's own databases shared, read only, with another organisation in the same cell
 * (ENG-691; Tommy, 22 December 2026, D-18). Both sides approve, each with org.sharing.manage held across the
 * organisation: the sharer offers it and is given a code once, to send to the other organisation, whose super admin
 * accepts it within seven days and names the database it becomes there. The receiver gives its own people read access
 * to it; they read only what was shared, and may copy it into their own databases (a copy stays after the share ends).
 * Either side ends it at any time, and access ends at once. Only the organisation's own databases are shared, never the
 * Warehouse's, and a share received cannot be shared on.
 */
export const SHARE_STATUSES = ['offered', 'expired', 'active', 'ended'] as const;
const shareName = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a lower-case letter, then lower-case letters, digits and underscores (at most 40)');
const sharedObject = z.strictObject({
  table: z.string().min(1).max(64),
  /** The columns shared; every one where left out. */
  columns: z.array(z.string().min(1).max(64)).min(1).max(500).optional(),
});

export const dataSiloShareView = z.object({
  id: z.uuid(),
  databaseId: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  objects: z.array(z.object({ table: z.string(), columns: z.array(z.string()).nullable() })),
  /** expired: offered, and not accepted within its seven days. */
  status: z.enum(SHARE_STATUSES),
  offeredAt: z.string(),
  offerExpiresAt: z.string(),
  /** The organisation that accepted it, by its name then. */
  receivingOrganisation: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  endedReason: z.enum(['withdrawn', 'ended_by_receiver', 'database_dropped']).nullable(),
  endedAt: z.string().nullable(),
});
export type DataSiloShareView = z.infer<typeof dataSiloShareView>;

export const offerDataSiloShare = defineContract({
  service: 'warehouse-access', name: 'offerDataSiloShare', method: 'POST', path: '/v1/data-silo/shares',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  timeoutMs: 60_000,
  body: z.strictObject({
    databaseId: z.uuid(),
    name: shareName,
    description: z.string().max(500).optional(),
    objects: z.array(sharedObject).min(1).max(100),
  }),
  /** The code is given here once: Silo keeps only its hash. */
  response: z.object({ share: dataSiloShareView, code: z.string() }),
  status: 201,
});

export const listDataSiloShares = defineContract({
  service: 'warehouse-access', name: 'listDataSiloShares', method: 'GET', path: '/v1/data-silo/shares',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(200).optional() }),
  response: z.object({ shares: z.array(dataSiloShareView), canShare: z.boolean() }),
});

export const withdrawDataSiloShare = defineContract({
  service: 'warehouse-access', name: 'withdrawDataSiloShare', method: 'POST', path: '/v1/data-silo/shares/:shareId/withdraw',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  timeoutMs: 60_000,
  params: z.strictObject({ shareId: z.uuid() }),
  response: dataSiloShareView,
});

const offerCode = z.string().regex(/^[A-Za-z0-9_-]{32}$/, 'the 32 characters of the code you were sent');
export const shareOfferView = z.object({
  /** The organisation offering it, by its name. */
  from: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  objects: z.array(z.object({ table: z.string(), columns: z.array(z.string()).nullable() })),
  offerExpiresAt: z.string(),
});
export type ShareOfferView = z.infer<typeof shareOfferView>;

/** A code's offer, read before it is accepted. POST, so the code is never in an address. */
export const readDataSiloShareOffer = defineContract({
  service: 'warehouse-access', name: 'readDataSiloShareOffer', method: 'POST', path: '/v1/data-silo/share-offers/read',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  body: z.strictObject({ code: offerCode }),
  response: shareOfferView,
});

export const acceptDataSiloShare = defineContract({
  service: 'warehouse-access', name: 'acceptDataSiloShare', method: 'POST', path: '/v1/data-silo/share-offers/accept',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  timeoutMs: 60_000,
  body: z.strictObject({ code: offerCode, name: shareName, description: z.string().max(500).optional() }),
  /** The database the share is in this organisation. */
  response: dataSiloDatabaseView,
  status: 201,
});

// ----------------------------------------------------------------------------- exports (ENG-703)

/**
 * An export from the organisation's Data Silo (ENG-703; Tommy, 22 December 2026, D-16: "allow the user to export their
 * data at any stage"): one of the organisation's own databases the person may read, or the Warehouse for a person who
 * manages its Silo (silo.manage), each table as Parquet files with schema.json beside them, for the person who asked to
 * download. Never refused by the compute allowance, and not counted against it.
 */
export const EXPORT_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export const dataSiloExportView = z.object({
  id: z.uuid(),
  /** One of the organisation's own databases; null for the Warehouse. */
  databaseId: z.uuid().nullable(),
  status: z.enum(EXPORT_STATUSES),
  jobId: z.uuid().nullable(),
  /** The files made, by their place in the export: each table's parts. */
  files: z.array(z.object({ index: z.int(), table: z.string(), part: z.int(), name: z.string(), rows: z.int(), bytes: z.int() })),
  /** schema.json: each table's columns with the engine's types, its rows and its parts. */
  schema: z.boolean(),
  /** Tables left out, and why. */
  leftOut: z.array(z.object({ table: z.string(), reason: z.string() })),
  tables: z.int().nullable(),
  rows: z.int().nullable(),
  bytes: z.int().nullable(),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** When its files are removed. */
  expiresAt: z.string().nullable(),
  /** Its files were removed then. */
  removedAt: z.string().nullable(),
});
export type DataSiloExportView = z.infer<typeof dataSiloExportView>;

/** The job an export runs as. */
export const DATA_SILO_EXPORT_JOB = 'data_silo_export';
/** The largest piece of a file read at once: as base64 in JSON, within a service response's 8 MiB. */
export const EXPORT_PIECE_BYTES = 4 * 1024 * 1024;

export const startDataSiloExport = defineContract({
  service: 'warehouse-access', name: 'startDataSiloExport', method: 'POST', path: '/v1/data-silo/exports',
  callers: ['gateway'], context: 'organisation', idempotency: 'keyed',
  /** A database the person may read; without one, the Warehouse. */
  body: z.strictObject({ databaseId: z.uuid().optional() }),
  response: dataSiloExportView, status: 202,
});

export const listDataSiloExports = defineContract({
  service: 'warehouse-access', name: 'listDataSiloExports', method: 'GET', path: '/v1/data-silo/exports',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  response: z.object({ exports: z.array(dataSiloExportView) }),
});

export const readDataSiloExport = defineContract({
  service: 'warehouse-access', name: 'readDataSiloExport', method: 'GET', path: '/v1/data-silo/exports/:exportId',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ exportId: z.uuid() }),
  response: dataSiloExportView,
});

export const cancelDataSiloExport = defineContract({
  service: 'warehouse-access', name: 'cancelDataSiloExport', method: 'POST', path: '/v1/data-silo/exports/:exportId/cancel',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ exportId: z.uuid() }),
  response: dataSiloExportView,
});

/** A piece of one of the export's files (by its index) or of schema.json, from offset for at most EXPORT_PIECE_BYTES. */
export const downloadDataSiloExport = defineContract({
  service: 'warehouse-access', name: 'downloadDataSiloExport', method: 'GET', path: '/v1/data-silo/exports/:exportId/content',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ exportId: z.uuid() }),
  query: z.strictObject({
    file: z.union([z.literal('schema'), z.coerce.number().int().min(0)]),
    offset: z.coerce.number().int().min(0).default(0),
    length: z.coerce.number().int().min(1).max(EXPORT_PIECE_BYTES).default(EXPORT_PIECE_BYTES),
  }),
  response: z.object({
    name: z.string(),
    contentType: z.string(),
    /** The whole file's size and SHA-256, to check the assembled file against. */
    totalBytes: z.int(),
    sha256: z.string(),
    offset: z.int(),
    content: z.base64(),
  }),
});

// ----------------------------------------------------------------------------- workload groups (ENG-692, D-20)

/**
 * Silo staff give an organisation in a shared cell a Data Silo workload group of its own, or take it away (Tommy,
 * 22 December 2026, D-20): otherwise it shares its plan's (Pilot, Business or Enterprise). Applied at once; refused where
 * the engine holds as many groups as it may, or where the cell is not shared (each already has its own).
 */
export const setDataSiloOwnGroup = defineContract({
  service: 'warehouse-access', name: 'setDataSiloOwnGroup', method: 'POST', path: '/v1/data-silo/own-group',
  callers: ['admin-portal'], context: 'organisation', idempotency: 'none',
  body: z.strictObject({ own: z.boolean(), reason: z.string().trim().min(1).max(500) }),
  response: z.object({ group: z.string(), own: z.boolean() }),
});

// ----------------------------------------------------------------------------- scheduled SQL (ENG-689, D-9)

/**
 * Scheduled SQL is a Cron whose question is a Data Silo statement (Tommy, 22 December 2026, D-9): the scheduler keeps the
 * Cron and calls these for its statement, which runs as the Cron's owner's engine user. The statement as the page runs it.
 */
const cronStatement = z.strictObject({ databaseId: z.uuid(), sql: z.string().trim().min(1).max(100_000), ownerMembershipId: z.uuid() });

export const checkDataSiloCronStatement = defineContract({
  service: 'warehouse-access', name: 'checkDataSiloCronStatement', method: 'POST', path: '/v1/data-silo/cron-statements/checks',
  callers: ['scheduler'], context: 'organisation', idempotency: 'none',
  body: cronStatement,
  response: z.object({ databaseName: z.string() }),
});

/** Started, and recorded in the owner's history: the scheduler reads it until it ends (a statement may run longer than a call waits). */
export const runDataSiloCronStatement = defineContract({
  service: 'warehouse-access', name: 'runDataSiloCronStatement', method: 'POST', path: '/v1/data-silo/cron-statements',
  callers: ['scheduler'], context: 'organisation', idempotency: 'none',
  body: cronStatement.extend({ automationRunId: z.uuid() }),
  response: z.object({ statementId: z.uuid() }), status: 202,
});

export const readDataSiloCronStatement = defineContract({
  service: 'warehouse-access', name: 'readDataSiloCronStatement', method: 'GET', path: '/v1/data-silo/cron-statements/:statementId',
  callers: ['scheduler'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ statementId: z.uuid() }),
  response: z.object({
    statementId: z.uuid(),
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
    failureCode: z.string().nullable(),
    failureMessage: z.string().nullable(),
    /** The rows kept with the statement (at most 10,000), for the Cron's condition: record values, never stored by the scheduler. */
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string().nullable())),
    rowsReturned: z.int().nullable(),
    rowsAffected: z.int().nullable(),
    truncated: z.boolean(),
  }),
});

export const reportDataSiloCronStatement = defineContract({
  service: 'warehouse-access', name: 'reportDataSiloCronStatement', method: 'POST', path: '/v1/data-silo/cron-statements/:statementId/reports',
  callers: ['scheduler'], context: 'organisation', idempotency: 'none',
  timeoutMs: 120_000,
  params: z.strictObject({ statementId: z.uuid() }),
  body: z.strictObject({ automationRunId: z.uuid(), name: z.string().trim().min(1).max(200), folderId: z.uuid().optional() }),
  response: z.object({ fileId: z.uuid(), rows: z.int() }),
});

// ----------------------------------------------------------------------------- the person's own tools (ENG-693)

/**
 * A sign-in for a person's own tools (ENG-693; Tommy, 22 December 2026, D-19 2A): their BI tool, a notebook, the mysql
 * client, any MySQL driver, reaching the Data Silo through Silo's proxy, never the engine. Its user name carries the
 * organisation's prefix; its password is shown once, when it is made, and kept only as a hash. Each statement a tool runs
 * is the person's, checked as the page checks theirs, and listed with them.
 */
export const TOOL_CREDENTIAL_DAYS = [30, 90, 365] as const;
export const dataSiloToolCredentialView = z.object({
  id: z.uuid(),
  label: z.string(),
  username: z.string(),
  status: z.enum(['active', 'expired', 'revoked']),
  createdAt: instant,
  expiresAt: instant,
  lastUsedAt: instant.nullable(),
  revokedAt: instant.nullable(),
});
export type DataSiloToolCredentialView = z.infer<typeof dataSiloToolCredentialView>;

export const createDataSiloToolCredential = defineContract({
  service: 'warehouse-access', name: 'createDataSiloToolCredential', method: 'POST', path: '/v1/data-silo/tool-credentials',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    label: z.string().trim().min(1).max(80),
    /** How long it signs in for: TOOL_CREDENTIAL_DAYS. */
    days: z.union([z.literal(30), z.literal(90), z.literal(365)]),
  }),
  /** The password is given here once: Silo keeps only its hash. */
  response: z.object({ credential: dataSiloToolCredentialView, password: z.string(), address: z.string() }),
  status: 201,
});

export const listDataSiloToolCredentials = defineContract({
  service: 'warehouse-access', name: 'listDataSiloToolCredentials', method: 'GET', path: '/v1/data-silo/tool-credentials',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  response: z.object({ credentials: z.array(dataSiloToolCredentialView), address: z.string().nullable() }),
});

export const revokeDataSiloToolCredential = defineContract({
  service: 'warehouse-access', name: 'revokeDataSiloToolCredential', method: 'POST', path: '/v1/data-silo/tool-credentials/:credentialId/revoke',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ credentialId: z.uuid() }),
  response: dataSiloToolCredentialView,
});
