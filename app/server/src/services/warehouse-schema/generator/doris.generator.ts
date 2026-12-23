// The warehouse generator for a Data Silo (docs/siloDataSilo.doc.md, ENG-672): the same statements
// as warehouse.generator.ts, for the Data Silo's engine (Apache Doris) instead of BigQuery, rendered
// through utils/sqlBuilder.util.ts. The engine speaks MySQL's quoting and placeholders, so its
// statements render with the mysql dialect's rules: backtick identifiers, ? for every value. The
// adapter (infra/doris.infra.ts) runs each as a server-side prepared statement and writes no SQL.
//
// Table shapes are the Warehouse's (spec 69.14), kept as the engine keeps tables:
// - a current table and the Action ledger are Unique Key tables on their id, merge-on-write, so a
//   MERGE updates only the columns it names and leaves the rest (checked on 4.2.0, 20 December 2026);
// - a history table and a link table are Duplicate Key tables: rows are appended.
// - Every column carries its Warehouse type as its comment, so the store reads a table's columns back
//   as the Warehouse types them. A list of strings is kept as JSON, which the engine escapes
//   correctly; its own array text does not (["a", "d"e"]).
// - A table is made in the organisation's database without naming a storage vault: it takes the
//   database's vault, named once when the Data Silo is provisioned. Making a table LIKE another
//   copies the other's vault, so it is never done here.
//
// Values are bound with a cast to the column's engine type, so a null is typed and a value is read
// as that type, never as text. No statement here reads a table as it was: Silo's as-of reads come
// from the Warehouse's history, and the adapter refuses the engine's point-in-time clause.
//
// Limits are bound too. The engine takes no placeholder after LIMIT, so a bound read keeps its first n
// rows with QUALIFY row_number() over the same order.

import type { DorisStatement } from '../../../infra/doris.infra.ts';
import { AppError } from '../../../utils/errors.util.ts';
import { ident, literal, render, sql, type SqlFragment } from '../../../utils/sqlBuilder.util.ts';
import {
  FIRST_OBSERVED_COLUMN, HASHES_COLUMN, HISTORY_COLUMNS, ID_COLUMN, LEDGER_COLUMNS, LEDGER_TABLE, LINK_COLUMNS,
  type AcrossLink, type AggregateFn, type AggregateOp, type Column, type ColumnType,
} from './warehouse.generator.ts';

/** Where a Data Silo's tables live: the organisation's database. */
export interface DorisRef {
  database: string;
}

// The engine's type for each Warehouse column type, and the comment that names the Warehouse type.
const TYPE_SQL: Record<ColumnType, SqlFragment> = {
  'STRING': sql`STRING`, 'INT64': sql`BIGINT`, 'NUMERIC': sql`DECIMAL(38, 9)`, 'BOOL': sql`BOOLEAN`, 'DATE': sql`DATE`,
  'TIMESTAMP': sql`DATETIME(6)`, 'JSON': sql`JSON`, 'ARRAY<STRING>': sql`JSON`,
};
const COMMENT_SQL: Record<ColumnType, SqlFragment> = {
  'STRING': sql`COMMENT 'STRING'`, 'INT64': sql`COMMENT 'INT64'`, 'NUMERIC': sql`COMMENT 'NUMERIC'`, 'BOOL': sql`COMMENT 'BOOL'`,
  'DATE': sql`COMMENT 'DATE'`, 'TIMESTAMP': sql`COMMENT 'TIMESTAMP'`, 'JSON': sql`COMMENT 'JSON'`, 'ARRAY<STRING>': sql`COMMENT 'ARRAY<STRING>'`,
};

// A key column: the engine keys no STRING column. Every key of the Warehouse's shapes is a STRING id.
const KEY_SQL = sql`VARCHAR(1024) NOT NULL COMMENT 'STRING'`;

// The cast a bound value takes for each column type.
const CAST_SQL = TYPE_SQL;

/** The Warehouse type a column's comment names; undefined for a column Silo did not make. */
export function columnTypeOf(comment: unknown): ColumnType | undefined {
  const text = String(comment ?? '');
  return (Object.keys(COMMENT_SQL) as ColumnType[]).find((t) => t === text);
}

const table = (ref: DorisRef, name: string) => ident(ref.database, name);
const statement = (fragment: SqlFragment): DorisStatement => {
  const rendered = render(fragment, 'mysql');
  return { text: rendered.text, values: rendered.values };
};
const bound = (value: unknown, type: ColumnType) => sql`cast(${value} as ${CAST_SQL[type]})`;
const list = (values: readonly unknown[], type: ColumnType) => sql.join(values.map((v) => bound(bindValue(v, type), type)), sql`, `);

// ----------------------------------------------------------------------------- values

/** A NUMERIC as the engine binds it: digits, at most nine after the point, never an exponent. */
function decimalText(value: unknown): string {
  let text = typeof value === 'number' ? (Math.abs(value) < 1e21 ? value.toFixed(9) : String(value)) : String(value).trim();
  if (/e/i.test(text)) text = Number(text).toFixed(9);
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) return text;
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length <= 9) return `${sign}${whole}${fraction === '' ? '' : `.${fraction}`}`;
  let scaled = BigInt(`${whole}${fraction.slice(0, 9)}`);
  if (Number(fraction[9]) >= 5) scaled += 1n;
  const digits = scaled.toString().padStart(10, '0');
  return `${sign}${digits.slice(0, -9)}.${digits.slice(-9)}`;
}

const ISO = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/;

/** A TIMESTAMP as the engine binds it: UTC, to the microsecond, without a zone (the column is UTC). */
function timestampText(value: unknown): string {
  const text = value instanceof Date ? value.toISOString() : String(value).trim();
  const match = ISO.exec(text);
  if (match === null) return text;
  const [, date, time, fraction = '', zone] = match;
  if (zone === undefined || zone === 'Z' || /^[+-]00:?00$/.test(zone)) return `${date} ${time}.${fraction.padEnd(6, '0').slice(0, 6)}`;
  // Another offset: moved to UTC (to the millisecond, as Date keeps it).
  const iso = new Date(text).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}.${iso.slice(20, 23)}000`;
}

/**
 * JSON text, checked: the engine would keep text that is not JSON as a null (a statement's cast gives
 * SQL NULL; text starting with n parses as JSON null on either path), where BigQuery refuses it
 * (ENG-684, checked on 4.2.0, 20 December 2026). The value is never in the error.
 */
function jsonText(value: string): string {
  try {
    JSON.parse(value);
  } catch {
    throw new AppError('validation', 'a value for a JSON column of a Data Silo is not JSON', { code: 'data_silo.invalid' });
  }
  return value;
}

/** A value as the service bound it for BigQuery (sync.service.ts), as the engine takes it. */
export function bindValue(value: unknown, type: ColumnType): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'STRING': return String(value);
    case 'INT64': return typeof value === 'bigint' ? value.toString() : String(value);
    case 'NUMERIC': return decimalText(value);
    case 'BOOL': return value === true || value === 'true' || value === 1;
    case 'DATE': return String(value).slice(0, 10);
    case 'TIMESTAMP': return timestampText(value);
    case 'JSON': return typeof value === 'string' ? jsonText(value) : JSON.stringify(value);
    case 'ARRAY<STRING>': return JSON.stringify(value);
  }
}

// ----------------------------------------------------------------------------- tables

/** How the engine keeps a table: by id, merged; or appended, by its first column. */
export function modelOf(columns: readonly Column[]): { kind: 'unique' | 'duplicate'; key: string } {
  const names = columns.map((c) => c.name);
  const first = names[0];
  const history = HISTORY_COLUMNS.every((c) => names.includes(c.name)) && names.length === HISTORY_COLUMNS.length;
  if (first === 'ledger_id') return { kind: 'unique', key: first };
  if (first === LINK_COLUMNS[0]!.name) return { kind: 'duplicate', key: first };
  if (first === ID_COLUMN.name) return history ? { kind: 'duplicate', key: first } : { kind: 'unique', key: first };
  throw new TypeError('a Data Silo table starts with its key column');
}

export function createTable(ref: DorisRef, name: string, columns: readonly Column[]): DorisStatement {
  const model = modelOf(columns);
  const defs = columns.map((c) => (c.name === model.key ? sql`${ident(c.name)} ${KEY_SQL}`
    : c.required === true ? sql`${ident(c.name)} ${TYPE_SQL[c.type]} NOT NULL ${COMMENT_SQL[c.type]}` : sql`${ident(c.name)} ${TYPE_SQL[c.type]} ${COMMENT_SQL[c.type]}`));
  const key = ident(model.key);
  const kept = model.kind === 'unique'
    ? sql`unique key(${key}) distributed by hash(${key}) buckets auto properties ('enable_unique_key_merge_on_write' = 'true')`
    : sql`duplicate key(${key}) distributed by hash(${key}) buckets auto`;
  return statement(sql`create table if not exists ${table(ref, name)} (${sql.join(defs, sql`, `)}) ${kept}`);
}

/** The engine's own text of a table, from which the store reads the storage vault it was made in. */
export function showCreateTable(ref: DorisRef, name: string): DorisStatement {
  return statement(sql`show create table ${table(ref, name)}`);
}

/** A table's columns with the Warehouse type each comment names. */
export function tableColumns(ref: DorisRef, name: string): DorisStatement {
  return statement(sql`select column_name as ${ident('name')}, column_comment as ${ident('comment')}
    from information_schema.columns where table_schema = ${ref.database} and table_name = ${name} order by ordinal_position`);
}

/** The tables of the organisation's database. */
export function listTables(ref: DorisRef): DorisStatement {
  return statement(sql`select table_name as ${ident('name')} from information_schema.tables where table_schema = ${ref.database} and table_type = 'BASE TABLE'`);
}

// ----------------------------------------------------------------------------- an organisation's Data Silo

/** Where a storage vault keeps its tables: the cell's object store, under the organisation's own path. */
export interface VaultSettings {
  endpoint: string;
  region: string;
  bucket: string;
  /** The path under the bucket that holds this vault's files. */
  path: string;
  provider: 'S3' | 'GCP';
  pathStyle: boolean;
  accessKey: string;
  secretKey: string;
}

/**
 * The organisation's storage vault (ENG-670). Its settings are quoted text, as the engine binds nothing
 * here: each is a literal the builder accepts (letters, digits and . _ : / + = @ -). The engine masks the
 * keys in its audit log (checked on 4.2.0, 20 December 2026).
 */
export function createVault(name: string, v: VaultSettings): DorisStatement {
  const setting = (key: string, value: string) => sql`${literal(key)} = ${literal(value)}`;
  const settings = [
    setting('type', 'S3'), setting('s3.endpoint', v.endpoint), setting('s3.region', v.region), setting('s3.bucket', v.bucket),
    setting('s3.root.path', v.path), setting('s3.access_key', v.accessKey), setting('s3.secret_key', v.secretKey),
    setting('provider', v.provider), setting('use_path_style', v.pathStyle ? 'true' : 'false'),
  ];
  return statement(sql`create storage vault if not exists ${ident(name)} properties (${sql.join(settings, sql`, `)})`);
}

/** The organisation's database, naming its vault: every table made in it is kept there. */
export function createDatabase(ref: DorisRef, vault: string): DorisStatement {
  return statement(sql`create database if not exists ${ident(ref.database)} properties (${literal('storage_vault_name')} = ${literal(vault)})`);
}

/** An organisation's engine user (ENG-676): named as its database, from anywhere ('%'), with its derived password. */
const userOf = (user: string) => sql`${literal(user)}@'%'`;

export function createUser(user: string, password: string): DorisStatement {
  return statement(sql`create user if not exists ${userOf(user)} identified by ${literal(password)}`);
}

/** The password set again: the cell's secret may have changed since the user was made. */
export function setUserPassword(user: string, password: string): DorisStatement {
  return statement(sql`alter user ${userOf(user)} identified by ${literal(password)}`);
}

/** Everything in its own database, and nothing outside it. */
export function grantDatabase(user: string, ref: DorisRef): DorisStatement {
  return statement(sql`grant select_priv, load_priv, alter_priv, create_priv, drop_priv on ${ident(ref.database)}.* to ${userOf(user)}`);
}

export function grantVault(user: string, vault: string): DorisStatement {
  return statement(sql`grant usage_priv on storage vault ${ident(vault)} to ${userOf(user)}`);
}

export function grantComputeGroup(user: string, computeGroup: string): DorisStatement {
  return statement(sql`grant usage_priv on compute group ${ident(computeGroup)} to ${userOf(user)}`);
}

/** The organisation's share of the compute group: the most CPU and memory it may take. */
export function createWorkloadGroup(name: string, computeGroup: string, limits: { cpuPercent: number; memoryPercent: number }): DorisStatement {
  return statement(sql`create workload group if not exists ${ident(name)} for ${ident(computeGroup)} properties (${workloadLimits(limits)})`);
}

export function alterWorkloadGroup(name: string, computeGroup: string, limits: { cpuPercent: number; memoryPercent: number }): DorisStatement {
  return statement(sql`alter workload group ${ident(name)} for ${ident(computeGroup)} properties (${workloadLimits(limits)})`);
}

function workloadLimits(limits: { cpuPercent: number; memoryPercent: number }): SqlFragment {
  const percent = (n: number) => literal(`${Math.max(1, Math.min(100, Math.round(n)))}%`);
  return sql`${literal('max_cpu_percent')} = ${percent(limits.cpuPercent)}, ${literal('max_memory_percent')} = ${percent(limits.memoryPercent)}`;
}

export function grantWorkloadGroup(user: string, name: string): DorisStatement {
  return statement(sql`grant usage_priv on workload group ${ident(name)} to ${userOf(user)}`);
}

export function setDefaultWorkloadGroup(user: string, name: string): DorisStatement {
  return statement(sql`set property for ${literal(user)} ${literal('default_workload_group')} = ${literal(name)}`);
}

/** A user may no longer use a workload group (an organisation moved to another, ENG-692 D-20). */
export function revokeWorkloadGroup(user: string, name: string): DorisStatement {
  return statement(sql`revoke usage_priv on workload group ${ident(name)} from ${userOf(user)}`);
}

/** The engine's workload groups, by name. */
export function listWorkloadGroups(): DorisStatement {
  return statement(sql`select name from information_schema.workload_groups`);
}

/** A frontend setting as the engine reports it: Key, Value, Type, IsMutable (ENG-692, D-20). */
export function showFrontendConfig(key: string): DorisStatement {
  return statement(sql`admin show frontend config like ${literal(key)}`);
}

/** A frontend setting changed on every frontend while they run; a restart reads fe.conf again, so it is set again before it is relied on. */
export function setFrontendsConfig(key: string, value: string): DorisStatement {
  return statement(sql`admin set all frontends config (${literal(key)} = ${literal(value)})`);
}

export function dropUser(user: string): DorisStatement {
  return statement(sql`drop user if exists ${userOf(user)}`);
}

export function dropWorkloadGroup(name: string, computeGroup: string): DorisStatement {
  return statement(sql`drop workload group if exists ${ident(name)} for ${ident(computeGroup)}`);
}

/** The organisation's database and every table in it (a Data Silo's purge). */
export function dropDatabase(ref: DorisRef): DorisStatement {
  return statement(sql`drop database if exists ${qualified(ref.database)} force`);
}

/** A database's name as the engine reads it: its own, or catalog-qualified (an Iceberg database, ENG-690: ice_<prefix>.<name>). */
function qualified(database: string): ReturnType<typeof ident> {
  return ident(...database.split('.'));
}

// ----------------------------------------------------------------------------- the engine's own guards

/**
 * Rules the engine itself enforces on every query, whoever sends it (ENG-675), ensured each time a Data
 * Silo is provisioned:
 * - silo_point_in_time: FOR TIME AS OF and FOR VERSION AS OF, which the engine accepts on its own tables
 *   and answers with the present (apache/doris#72124). Narrowed for Iceberg (ENG-690; Tommy, 22 December 2026,
 *   D-12): the clause is accepted only straight after a table named in full in an organisation's Iceberg catalog
 *   (ice_<prefix>.<database>.<table>, quoted or not), which only Silo makes; anywhere else it is refused, as
 *   before. Checked on 4.2.0: an unqualified name, an internal three-part name and a two-part ice_ name are refused.
 * - silo_ai_functions: the engine's AI functions (AI_GENERATE and the rest, EMBED), so every model call
 *   goes through Silo's gateway (decision 4, 20 December 2026). Its distance functions are arithmetic and
 *   stay.
 * The patterns are constant text. The engine unescapes the quoted pattern once, so each backslash the
 * pattern means is written twice in the statement (and twice again in this source).
 */
export const ENGINE_GUARDS = ['silo_point_in_time', 'silo_ai_functions'] as const;
export type EngineGuard = (typeof ENGINE_GUARDS)[number];

const GUARD_PROPERTIES: Record<EngineGuard, SqlFragment> = {
  silo_point_in_time: sql`properties ("sql" = "(?i)(?<!\\\\bice_[a-z0-9_]{1,63}\`?\\\\.\`?[a-z0-9_]{1,63}\`?\\\\.\`?[a-z0-9_]{1,63}\`?\\\\s{1,8})(?<!\\\\b\`ice_[a-z0-9_]{1,63}\`?\\\\.\`?[a-z0-9_]{1,63}\`?\\\\.\`?[a-z0-9_]{1,63}\`?\\\\s{1,8})\\\\bfor\\\\s+(system_)?(time|version)\\\\s+as\\\\s+of\\\\b", "global" = "true", "enable" = "true")`,
  silo_ai_functions: sql`properties ("sql" = "(?i)\\\\b(ai_[a-z]+|embed)\\\\s*\\\\(", "global" = "true", "enable" = "true")`,
};

/** A guard made; the engine refuses a second with its name, which alterGuard then keeps current. */
export function createGuard(name: EngineGuard): DorisStatement {
  return statement(sql`create sql_block_rule ${ident(name)} ${GUARD_PROPERTIES[name]}`);
}

export function alterGuard(name: EngineGuard): DorisStatement {
  return statement(sql`alter sql_block_rule ${ident(name)} ${GUARD_PROPERTIES[name]}`);
}

/**
 * The bounds of a person's own statements (ENG-696): one rule, not global, bound to each person's engine user and to
 * no one else, so Silo's own statements are untouched. It refuses table functions that reach outside the engine or
 * describe its nodes, storage named in the statement (OUTFILE, EXPORT, LOAD WITH S3, storage settings), and the
 * engine's own addresses and everyone's queries. Its pattern is utils/sqlScript.util.ts PERSON_BOUNDS_PATTERN, each
 * backslash written twice for the engine to unescape once (tests/utils/sqlScript.test.ts holds them equal).
 */
export const PERSON_BOUNDS = 'silo_person_bounds';
const PERSON_BOUNDS_PROPERTIES = sql`properties ("sql" = "(?i)\\\\x60?\\\\b(?:s3|hdfs|http|file|local|query|frontends|frontends_disks|backends|iceberg_meta|hudi_meta|paimon_meta)\\\\b\\\\x60?(?:\\\\s|\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/|--[^\\\\n]*\\\\n)*\\\\(|\\\\binto(?:\\\\s|\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/|--[^\\\\n]*\\\\n)+outfile\\\\b|\\\\bexport(?:\\\\s|\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/|--[^\\\\n]*\\\\n)+table\\\\b|\\\\bwith(?:\\\\s|\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/|--[^\\\\n]*\\\\n)+(?:s3|hdfs|broker)\\\\b|\\\\b(?:s3|aws|azure|gcs|hadoop)\\\\.[a-z_]+|\\\\bfs\\\\.defaultfs\\\\b|\\\\baws_(?:endpoint|access_key|secret_key|region)\\\\b|\\\\bshow(?:\\\\s|\\\\/\\\\*[\\\\s\\\\S]*?\\\\*\\\\/|--[^\\\\n]*\\\\n)+(?:frontends|backends|proc|broker)\\\\b|\\\\bactive_queries\\\\b|\\\\bbackend_active_tasks\\\\b", "global" = "false", "enable" = "true")`;

/** The person bounds made; the engine refuses a second with its name, which alterPersonBounds then keeps current. */
export function createPersonBounds(): DorisStatement {
  return statement(sql`create sql_block_rule ${ident(PERSON_BOUNDS)} ${PERSON_BOUNDS_PROPERTIES}`);
}

export function alterPersonBounds(): DorisStatement {
  return statement(sql`alter sql_block_rule ${ident(PERSON_BOUNDS)} ${PERSON_BOUNDS_PROPERTIES}`);
}

/** A person's engine user held to the bounds: the engine applies a rule that is not global only to the users that name it. */
export function bindPersonBounds(user: string): DorisStatement {
  return statement(sql`set property for ${literal(user)} ${literal('sql_block_rules')} = ${literal(PERSON_BOUNDS)}`);
}

/** Added columns are nullable: rows written before the column existed hold null (spec 69.14). */
export function addColumns(ref: DorisRef, name: string, columns: readonly Column[]): DorisStatement {
  return statement(sql`alter table ${table(ref, name)} add column (${sql.join(columns.map((c) => sql`${ident(c.name)} ${TYPE_SQL[c.type]} ${COMMENT_SQL[c.type]}`), sql`, `)})`);
}

export function dropColumns(ref: DorisRef, name: string, names: readonly string[]): DorisStatement {
  return statement(sql`alter table ${table(ref, name)} ${sql.join(names.map((n) => sql`drop column ${ident(n)}`), sql`, `)}`);
}

export function dropTable(ref: DorisRef, name: string): DorisStatement {
  return statement(sql`drop table if exists ${table(ref, name)} force`);
}

export function truncateTable(ref: DorisRef, name: string): DorisStatement {
  return statement(sql`truncate table ${table(ref, name)}`);
}

/** A table's tablets with their sizes: what the Data Silo meters (ENG-677). */
export function showTablets(ref: DorisRef, name: string): DorisStatement {
  return statement(sql`show tablets from ${table(ref, name)}`);
}

export function countRows(ref: DorisRef, name: string): DorisStatement {
  return statement(sql`select count(*) as ${ident('n')} from ${table(ref, name)}`);
}

// ----------------------------------------------------------------------------- writes

/** Rows as a derived table of bound, cast values: the MERGE's source. */
function sourceRows(columns: readonly Column[], rows: readonly Record<string, unknown>[]): SqlFragment {
  if (rows.length === 0) throw new TypeError('a Data Silo write needs at least one row');
  return sql.join(rows.map((row) => sql`select ${sql.join(columns.map((c) => sql`${bound(bindValue(row[c.name], c.type), c.type)} as ${ident(c.name)}`), sql`, `)}`),
    sql` union all `);
}

/** Upserts current rows by object id: the first observation inserted once, columns not named left as they were. */
export function mergeCurrent(ref: DorisRef, name: string, columns: readonly Column[], rows: readonly Record<string, unknown>[]): DorisStatement {
  return statement(mergeCurrentSql(ref, name, columns, sql`(${sourceRows(columns, rows)})`));
}

/** The same upsert, from a staging table a bulk load filled (ENG-679). */
export function mergeCurrentFrom(ref: DorisRef, name: string, columns: readonly Column[], stage: string): DorisStatement {
  return statement(mergeCurrentSql(ref, name, columns, sql`${table(ref, stage)}`));
}

function mergeCurrentSql(ref: DorisRef, name: string, columns: readonly Column[], source: SqlFragment): SqlFragment {
  const others = columns.filter((c) => c.name !== ID_COLUMN.name && c.name !== FIRST_OBSERVED_COLUMN.name);
  const id = ident(ID_COLUMN.name);
  const matched = others.length === 0 ? sql``
    : sql`when matched then update set ${sql.join(others.map((c) => sql`${ident(c.name)} = s.${ident(c.name)}`), sql`, `)} `;
  const unmatched = sql`when not matched then insert (${sql.join(columns.map((c) => sql`${ident(c.name)}`), sql`, `)})
    values (${sql.join(columns.map((c) => sql`s.${ident(c.name)}`), sql`, `)})`;
  return sql`merge into ${table(ref, name)} t using ${source} s on t.${id} = s.${id} ${matched}${unmatched}`;
}

/** Rows appended: a history table's changes or a link table's links. */
export function insertRows(ref: DorisRef, name: string, columns: readonly Column[], rows: readonly Record<string, unknown>[]): DorisStatement {
  if (rows.length === 0) throw new TypeError('a Data Silo write needs at least one row');
  const values = rows.map((row) => sql`(${sql.join(columns.map((c) => bound(bindValue(row[c.name], c.type), c.type)), sql`, `)})`);
  return statement(sql`insert into ${table(ref, name)} (${sql.join(columns.map((c) => sql`${ident(c.name)}`), sql`, `)}) values ${sql.join(values, sql`, `)}`);
}

/** Ledger rows by ledger id, inserted once: a repeated write of the same Action adds nothing. */
export function mergeLedger(ref: DorisRef, rows: readonly Record<string, unknown>[]): DorisStatement {
  return statement(mergeLedgerSql(ref, sql`(${sourceRows(LEDGER_COLUMNS, rows)})`));
}

/** The same, from a staging table a bulk load filled (ENG-679). */
export function mergeLedgerFrom(ref: DorisRef, stage: string): DorisStatement {
  return statement(mergeLedgerSql(ref, sql`${table(ref, stage)}`));
}

function mergeLedgerSql(ref: DorisRef, source: SqlFragment): SqlFragment {
  const id = ident('ledger_id');
  return sql`merge into ${table(ref, LEDGER_TABLE)} t using ${source} s on t.${id} = s.${id}
    when not matched then insert (${sql.join(LEDGER_COLUMNS.map((c) => sql`${ident(c.name)}`), sql`, `)})
    values (${sql.join(LEDGER_COLUMNS.map((c) => sql`s.${ident(c.name)}`), sql`, `)})`;
}

// ----------------------------------------------------------------------------- bulk loads (ENG-679)

/**
 * A staging table for a bulk merge: the target's columns, appended, in the organisation's database (so
 * its vault, never made LIKE the target, which would copy the target's). Dropped once merged.
 */
export function createStage(ref: DorisRef, name: string, columns: readonly Column[]): DorisStatement {
  const key = ident(columns[0]!.name);
  const defs = columns.map((c, i) => (i === 0 ? sql`${ident(c.name)} ${KEY_SQL}` : sql`${ident(c.name)} ${TYPE_SQL[c.type]} ${COMMENT_SQL[c.type]}`));
  return statement(sql`create table ${table(ref, name)} (${sql.join(defs, sql`, `)}) duplicate key(${key}) distributed by hash(${key}) buckets auto`);
}


/** Receipt purge (48.2): one value column of the ledger cleared on the rows of these receipts. */
export function clearLedgerValues(ref: DorisRef, column: 'prior_values' | 'new_values', receiptIds: readonly string[]): DorisStatement {
  return statement(sql`update ${table(ref, LEDGER_TABLE)} set ${ident(column)} = null
    where ${ident('receipt_id')} in (${list(receiptIds, 'STRING')}) and ${ident(column)} is not null`);
}

/** History observed before the cutoff (70.1), counted first: the engine reports no count for this delete. */
export function countHistoryBefore(ref: DorisRef, name: string, before: string): DorisStatement {
  return statement(sql`select count(*) as ${ident('n')} from ${table(ref, name)} where ${ident('observed_at')} < ${bound(bindValue(before, 'TIMESTAMP'), 'TIMESTAMP')}`);
}

export function deleteHistoryBefore(ref: DorisRef, name: string, before: string): DorisStatement {
  return statement(sql`delete from ${table(ref, name)} where ${ident('observed_at')} < ${bound(bindValue(before, 'TIMESTAMP'), 'TIMESTAMP')}`);
}

// ----------------------------------------------------------------------------- reads

/** Current rows by id: the id, the stored hashes, and each value column (rendered as JSON text by the store). */
export function readCurrent(ref: DorisRef, name: string, valueColumns: readonly string[], ids: readonly string[]): DorisStatement {
  const selected = [ID_COLUMN.name, HASHES_COLUMN.name, ...valueColumns].map((c) => sql`${ident(c)}`);
  return statement(sql`select ${sql.join(selected, sql`, `)} from ${table(ref, name)} where ${ident(ID_COLUMN.name)} in (${list(ids, 'STRING')})`);
}

export function presentKeys(ref: DorisRef, name: string, ids: readonly string[]): DorisStatement {
  return statement(sql`select ${ident(ID_COLUMN.name)} from ${table(ref, name)} where ${ident(ID_COLUMN.name)} in (${list(ids, 'STRING')})`);
}

/** An as-of read's current rows (69.6): objects first observed by the instant (or before the column existed), bounded, by id. */
export function readAsOfCurrent(ref: DorisRef, name: string, columns: readonly string[], asOf: string, limit: number): DorisStatement {
  const id = ident(ID_COLUMN.name);
  const first = ident(FIRST_OBSERVED_COLUMN.name);
  const values = columns.map((c) => sql`, ${ident(c)}, ${ident(`${c}__disputed`)}`);
  return statement(sql`select ${id}${sql.join(values, sql``)} from ${table(ref, name)}
    where (${first} is null or ${first} <= ${bound(bindValue(asOf, 'TIMESTAMP'), 'TIMESTAMP')})
    qualify row_number() over (order by ${id}) <= ${limit} order by ${id}`);
}

/** The first change after an instant to each of these properties of these objects (69.6). */
export function changesAfter(ref: DorisRef, historyName: string, properties: readonly string[], asOf: string, ids: readonly string[]): DorisStatement {
  const id = ident(ID_COLUMN.name);
  return statement(sql`select ${id}, ${ident('property')}, ${ident('previous_value')} from ${table(ref, historyName)}
    where ${ident('observed_at')} > ${bound(bindValue(asOf, 'TIMESTAMP'), 'TIMESTAMP')}
      and ${ident('property')} in (${list(properties, 'STRING')}) and ${id} in (${list(ids, 'STRING')})
    qualify row_number() over (partition by ${id}, ${ident('property')} order by ${ident('observed_at')}) = 1`);
}

/** Every change in a half-open period to these properties of these objects, oldest first (69.16); at most limit. */
export function changesBetween(ref: DorisRef, historyName: string, properties: readonly string[], from: string, to: string, ids: readonly string[],
  limit: number): DorisStatement {
  const id = ident(ID_COLUMN.name);
  const order = sql`${id}, ${ident('property')}, ${ident('observed_at')}`;
  return statement(sql`select ${id}, ${ident('property')}, ${ident('observed_at')}, ${ident('previous_value')}, ${ident('new_value')}
    from ${table(ref, historyName)}
    where ${ident('observed_at')} >= ${bound(bindValue(from, 'TIMESTAMP'), 'TIMESTAMP')} and ${ident('observed_at')} < ${bound(bindValue(to, 'TIMESTAMP'), 'TIMESTAMP')}
      and ${ident('property')} in (${list(properties, 'STRING')}) and ${id} in (${list(ids, 'STRING')})
    qualify row_number() over (order by ${order}) <= ${limit} order by ${order}`);
}

/** The input of an aggregate, with each column's Warehouse type (the engine groups JSON by its text). */
export interface DorisAggregateInput {
  groupBy: readonly string[];
  measures: readonly { fn: AggregateFn; column: string | null }[];
  filters: readonly { column: string; type: ColumnType; op: AggregateOp; value?: unknown }[];
  counted: readonly string[];
  limit: number;
  typeOf(column: string): ColumnType | undefined;
}

const isJson = (type: ColumnType | undefined): boolean => type === 'JSON' || type === 'ARRAY<STRING>';

/**
 * An aggregate over the current table (69.6; decision 2026-11-14) with the engine's rules for disputes,
 * as warehouse.generator.ts aggregateCurrent states them. Keys and measures come back as the engine
 * holds them; the store renders them as JSON text and orders the groups as BigQuery does.
 */
export function aggregateCurrent(ref: DorisRef, name: string, input: DorisAggregateInput, across?: AcrossLink & { typeOf(column: string): ColumnType | undefined }): DorisStatement {
  const disputed = (c: string) => sql`coalesce(${ident(`${c}__disputed`)}, false)`;
  const keyOf = (prefix: SqlFragment, c: string) => (isJson(input.typeOf(c)) ? sql`cast(${prefix}${ident(c)} as string)` : sql`${prefix}${ident(c)}`);
  const tests = input.filters.map((f, i) => {
    const column = ident(f.column);
    let test: SqlFragment;
    if (f.op === 'is_null') test = sql`${column} is null and not ${disputed(f.column)}`;
    else if (f.op === 'not_null') test = sql`${column} is not null`;
    else if (f.op === 'in') test = (f.value as unknown[]).length === 0 ? sql`false` : sql`${column} in (${list(f.value as unknown[], f.type)})`;
    else {
      const op = { eq: sql`=`, neq: sql`!=`, lt: sql`<`, lte: sql`<=`, gt: sql`>`, gte: sql`>=` }[f.op];
      test = sql`${column} ${op} ${bound(bindValue(f.value, f.type), f.type)}`;
    }
    return sql`, coalesce((${test}), false) as ${ident(`_f${i}`)}, ${disputed(f.column)} as ${ident(`_d${i}`)}`;
  });
  const met = (i: number) => ident(`_f${i}`);
  const passes = input.filters.length === 0 ? sql`true` : sql.join(input.filters.map((_, i) => sql`${met(i)}`), sql` and `);
  const filterDisputed = input.filters.length === 0 ? sql`false`
    : sql.join(input.filters.map((_, i) => sql`(${ident(`_d${i}`)}${sql.join(input.filters.slice(0, i).map((__, j) => sql` and ${met(j)}`), sql``)})`), sql` or `);
  const keyDisputed = input.groupBy.length === 0 ? sql`false` : sql.join(input.groupBy.map((c) => disputed(c)), sql` or `);
  const keyExprs = input.groupBy.map((c) => sql`if(${ident('_state')} = 'ok', ${keyOf(sql``, c)}, null)`);
  const keys = keyExprs.map((k, i) => sql`, ${k} as ${ident(`_k${i}`)}`);
  const countIf = (test: SqlFragment) => sql`sum(case when ${test} then 1 else 0 end)`;
  const measure = (fn: AggregateFn, column: SqlFragment, out: string, json: boolean) => ({
    count: sql``,
    count_distinct: sql`, count(distinct ${json ? sql`cast(${column} as string)` : column}) as ${ident(out)}`,
    sum: sql`, sum(${column}) as ${ident(out)}`,
    avg: sql`, sum(${column}) as ${ident(out)}`,
    min: sql`, min(${column}) as ${ident(out)}`,
    max: sql`, max(${column}) as ${ident(out)}`,
  }[fn]);
  const measures = input.measures.map((m, i) => {
    if (m.column === null) return sql``;
    const column = sql`${ident(m.column)}`;
    return sql`, ${countIf(sql`${column} is not null`)} as ${ident(`_m${i}_n`)}${measure(m.fn, column, `_m${i}`, isJson(input.typeOf(m.column)))}`;
  });
  const counted = input.counted.map((c, i) => sql`, ${countIf(sql`${ident(c)} is not null`)} as ${ident(`_v${i}`)}, ${countIf(disputed(c))} as ${ident(`_w${i}`)}`);
  const groupKeys = keyExprs.map((k) => sql`, ${k}`);
  const keyNames = input.groupBy.map((_, i) => ident(`_k${i}`));
  const filtered = sql`with f as (select *${sql.join(tests, sql``)} from ${table(ref, name)}),
    r as (select *, case when ${filterDisputed} then 'filter' when ${keyDisputed} then 'key' else 'ok' end as ${ident('_state')}
      from f where (${passes}) or (${filterDisputed})),
    a as (select ${ident('_state')}${sql.join(keys, sql``)}, count(*) as ${ident('_rows')}${sql.join(measures, sql``)}${sql.join(counted, sql``)}
      from r group by ${ident('_state')}${sql.join(groupKeys, sql``)})`;
  const order = (prefix: SqlFragment) => sql.join([sql`${prefix}${ident('_state')}`, ...keyNames.map((k) => sql`${prefix}${k}`)], sql`, `);
  if (across === undefined) {
    return statement(sql`${filtered}
    select * from a qualify row_number() over (order by ${order(sql``)}) <= ${input.limit} order by ${order(sql``)}`);
  }
  // Across one link (69.6; D116): each group's distinct linked objects, measured once per group (26.11).
  const near = ident(across.reverse ? 'to_object_id' : 'from_object_id');
  const far = ident(across.reverse ? 'from_object_id' : 'to_object_id');
  const linkedValues = across.measures.map((m, i) => (m.column === null ? sql``
    : sql`, ${isJson(across.typeOf(m.column)) ? sql`cast(t.${ident(m.column)} as string)` : sql`t.${ident(m.column)}`} as ${ident(`_c${i}`)}`));
  const linkedMeasures = across.measures.map((m, i) => {
    if (m.column === null) return sql`, count(${ident('_linked')}) as ${ident(`_l${i}`)}`;
    const column = sql`${ident(`_c${i}`)}`;
    return sql`, count(${ident('_linked')}) as ${ident(`_l${i}_all`)}, ${countIf(sql`${column} is not null`)} as ${ident(`_l${i}_n`)}${measure(m.fn, column, `_l${i}`, false)}`;
  });
  const keyedR = input.groupBy.map((c, i) => sql`, if(r.${ident('_state')} = 'ok', ${keyOf(sql`r.`, c)}, null) as ${ident(`_k${i}`)}`);
  const keyed = sql.join([ident('_state'), ...keyNames].map((k) => sql`${k}`), sql`, `);
  const joined = sql.join([sql`a.${ident('_state')} = b.${ident('_state')}`, ...keyNames.map((k) => sql`a.${k} <=> b.${k}`)], sql` and `);
  const linkedOut = across.measures.map((m, i) => (m.column === null ? sql`, b.${ident(`_l${i}`)}`
    : sql`, b.${ident(`_l${i}_all`)}, b.${ident(`_l${i}_n`)}${m.fn === 'count' ? sql`` : sql`, b.${ident(`_l${i}`)}`}`));
  return statement(sql`${filtered},
    d as (select distinct r.${ident('_state')}${sql.join(keyedR, sql``)}, t.${ident(ID_COLUMN.name)} as ${ident('_linked')}${sql.join(linkedValues, sql``)}
      from r join ${table(ref, across.linkTable)} l on l.${near} = r.${ident(ID_COLUMN.name)}
      join ${table(ref, across.targetTable)} t on t.${ident(ID_COLUMN.name)} = l.${far}),
    b as (select ${keyed}${sql.join(linkedMeasures, sql``)} from d group by ${keyed})
    select a.*${sql.join(linkedOut, sql``)} from a left join b on ${joined}
    qualify row_number() over (order by ${order(sql`a.`)}) <= ${input.limit} order by ${order(sql`a.`)}`);
}

// ----------------------------------------------------------------------------- the organisation's own databases (ENG-687)

/** One of the organisation's own databases, naming its vault. Never "if not exists": a name the engine has is refused. */
export function createOwnDatabase(engineName: string, vault: string): DorisStatement {
  return statement(sql`create database ${ident(engineName)} properties (${literal('storage_vault_name')} = ${literal(vault)})`);
}

/**
 * An organisation's Iceberg catalog in the engine (ENG-690; D-10, D-23): the organisation's catalog in Apache Polaris,
 * signed in to as the organisation's own principal, which reaches no other. Where the store gives short-lived
 * credentials the catalog hands the engine credentials for one table at a time; otherwise the engine uses the vault's
 * keys, as for its own tables. The engine masks the sign-in credential and the keys (checked on 4.2.0, 22 December 2026).
 */
export function createIcebergCatalog(name: string, c: {
  uri: string; warehouse: string; clientId: string; clientSecret: string; vend: boolean;
  store: { endpoint: string; region: string; pathStyle: boolean; accessKey?: string | undefined; secretKey?: string | undefined };
}): DorisStatement {
  const props: [string, string][] = [
    ['type', 'iceberg'], ['iceberg.catalog.type', 'rest'], ['iceberg.rest.uri', c.uri], ['warehouse', c.warehouse],
    ['iceberg.rest.security.type', 'oauth2'], ['iceberg.rest.oauth2.credential', `${c.clientId}:${c.clientSecret}`], ['iceberg.rest.oauth2.scope', 'PRINCIPAL_ROLE:ALL'],
    ['iceberg.rest.vended-credentials-enabled', c.vend ? 'true' : 'false'],
    ['s3.endpoint', c.store.endpoint], ['s3.region', c.store.region], ['use_path_style', c.store.pathStyle ? 'true' : 'false'],
    ...(c.vend || c.store.accessKey === undefined ? [] : [['s3.access_key', c.store.accessKey], ['s3.secret_key', c.store.secretKey ?? '']] as [string, string][]),
  ];
  return statement(sql`create catalog if not exists ${ident(name)} properties (${sql.join(props.map(([k, v]) => sql`${literal(k)} = ${literal(v)}`), sql`, `)})`);
}

export function dropCatalog(name: string): DorisStatement {
  return statement(sql`drop catalog if exists ${ident(name)}`);
}

/** The engine's cached view of an external catalog dropped, so the next listing reads the catalog itself (ENG-712). */
export function refreshCatalog(name: string): DorisStatement {
  return statement(sql`refresh catalog ${ident(name)}`);
}

/**
 * An Iceberg table's files, every snapshot's (ENG-690): data and delete files, manifests and manifest lists, from the
 * table's metadata tables, named table$all_files and the like as the engine reads them.
 */
export function icebergAllFiles(table: string): DorisStatement {
  return statement(sql`select file_path from ${metadataTable(table, 'all_files')}`);
}
export function icebergAllManifests(table: string): DorisStatement {
  return statement(sql`select path from ${metadataTable(table, 'all_manifests')}`);
}
export function icebergManifestLists(table: string): DorisStatement {
  return statement(sql`select manifest_list from ${metadataTable(table, 'snapshots')}`);
}
/** Every metadata file the table has written, its current one last (ENG-712): where its location is. */
export function icebergMetadataFiles(table: string): DorisStatement {
  return statement(sql`select file from ${metadataTable(table, 'metadata_log_entries')}`);
}
/** How many delete files the table's current snapshot holds (D-27): rows deleted and not yet rewritten out. */
export function icebergDeleteFileCount(table: string): DorisStatement {
  return statement(sql`select count(*) as n from ${metadataTable(table, 'files')} where content <> 0`);
}

/** Every data file of an Iceberg table rewritten, its deleted rows left out (the engine skips a table of fewer than five files unless told). */
export function rewriteIcebergTable(table: string): DorisStatement {
  return statement(sql`alter table ${qualified(table)} execute rewrite_data_files("min-input-files" = "1", "rewrite-all" = "true")`);
}

/**
 * An Iceberg table's history expired (the engine leaves the files: ENG-690): every snapshot older than the time given
 * (D-27's nightly run keeps seven days), or, without one, every snapshot but the latest. The latest is always kept.
 */
export function expireIcebergSnapshots(table: string, olderThan?: Date): DorisStatement {
  return olderThan === undefined
    ? statement(sql`alter table ${qualified(table)} execute expire_snapshots("retain_last" = "1")`)
    : statement(sql`alter table ${qualified(table)} execute expire_snapshots(${literal('older_than')} = ${literal(String(olderThan.getTime()))}, "retain_last" = "1")`);
}

function metadataTable(table: string, which: 'files' | 'all_files' | 'all_manifests' | 'snapshots' | 'metadata_log_entries'): ReturnType<typeof ident> {
  const parts = table.split('.');
  return ident(...parts.slice(0, -1), `${parts[parts.length - 1]}$${which}`);
}

/** An Iceberg database: a namespace in the organisation's Iceberg catalog. Never "if not exists". */
export function createIcebergDatabase(qualifiedName: string): DorisStatement {
  return statement(sql`create database ${qualified(qualifiedName)}`);
}

/** A database's read or write role: the people with that access hold it. */
export function createRole(role: string): DorisStatement {
  return statement(sql`create role if not exists ${literal(role)}`);
}

export function dropRole(role: string): DorisStatement {
  return statement(sql`drop role if exists ${literal(role)}`);
}

/** Read: its tables' rows and its views. */
export function grantRoleRead(role: string, database: string): DorisStatement {
  return statement(sql`grant select_priv, show_view_priv on ${qualified(database)}.* to role ${literal(role)}`);
}

/** Write: read, and load, change, make and drop tables. */
export function grantRoleWrite(role: string, database: string): DorisStatement {
  return statement(sql`grant select_priv, show_view_priv, load_priv, alter_priv, create_priv, drop_priv on ${qualified(database)}.* to role ${literal(role)}`);
}

/** Write needs the organisation's vault to make a table in. */
export function grantRoleVault(role: string, vault: string): DorisStatement {
  return statement(sql`grant usage_priv on storage vault ${ident(vault)} to role ${literal(role)}`);
}

export function grantRole(role: string, user: string): DorisStatement {
  return statement(sql`grant ${literal(role)} to ${userOf(user)}`);
}

export function revokeRole(role: string, user: string): DorisStatement {
  return statement(sql`revoke ${literal(role)} from ${userOf(user)}`);
}

/** A new user may use the engine's own workload group: a person's may use only their organisation's. */
export function revokeNormalWorkloadGroup(user: string): DorisStatement {
  return statement(sql`revoke usage_priv on workload group ${literal('normal')} from ${userOf(user)}`);
}

/** A user's grants: its Roles column names the roles it holds. */
export function showGrants(user: string): DorisStatement {
  return statement(sql`show grants for ${userOf(user)}`);
}

/** The engine's connections and the query each is running (QueryId), as the administrator sees them. */
export function showProcesslist(): DorisStatement {
  return statement(sql`show processlist`);
}

/** Stops one query by its id; the engine takes the id only as quoted text. */
export function killQuery(queryId: string): DorisStatement {
  return statement(sql`kill query ${literal(queryId)}`);
}

/**
 * The engine's own session settings a MySQL driver asks for as it connects (ENG-693): Silo's proxy answers drivers with
 * these, so a tool reads times and names as the engine gives them.
 */
export function engineSessionSettings(): DorisStatement {
  return statement(sql`select @@time_zone as time_zone, @@system_time_zone as system_time_zone, @@sql_mode as sql_mode, @@lower_case_table_names as lower_case_table_names, @@max_allowed_packet as max_allowed_packet, @@transaction_isolation as transaction_isolation`);
}

/** The connection's own id, so a statement on it can be stopped. */
export function connectionIdStatement(): DorisStatement {
  return statement(sql`select connection_id()`);
}

/**
 * A person's session's limits: rows returned (one more than are kept, so more is known), the time it may take, and strict
 * casts. The engine takes session values as quoted text (checked on 4.2.0, 21 December 2026).
 */
export function sessionLimits(limits: { rows: number; timeoutSeconds: number }): DorisStatement[] {
  const whole = (n: number) => literal(String(Math.max(1, Math.floor(n))));
  return [
    statement(sql`set sql_select_limit = ${whole(limits.rows)}`),
    statement(sql`set query_timeout = ${whole(limits.timeoutSeconds)}`),
    // ENG-696: an invalid value fails the statement, never becomes a null (the engine's casts return null by default).
    statement(sql`set enable_strict_cast = ${literal('true')}`),
  ];
}

/** A database's tables and views, as the user asking may see them. */
export function listOwnTables(database: string): DorisStatement {
  const [catalog, schema] = database.includes('.') ? database.split('.') as [string, string] : [undefined, database];
  const tables = catalog === undefined ? sql`information_schema.tables` : sql`${ident(catalog, 'information_schema', 'tables')}`;
  return statement(sql`select table_name, table_type from ${tables} where table_schema = ${schema} order by table_name`);
}

/** A database's materialised views, how each refreshes and how its last refresh went (ENG-689), as the user asking may see them. */
export function listOwnMaterializedViews(database: string): DorisStatement {
  return statement(sql`select Name, State, RefreshState, RefreshInfo from mv_infos(${literal('database')} = ${literal(database)})`);
}

/** The types an alias function's parameters may have (ENG-694, D-15), as the load's columns are named. */
export type FunctionParameterType = 'string' | 'integer' | 'decimal' | 'double' | 'boolean' | 'date' | 'timestamp';
const PARAMETER_TYPE_SQL: Record<FunctionParameterType, SqlFragment> = {
  string: sql`VARCHAR(65533)`, integer: sql`BIGINT`, decimal: sql`DECIMAL(38, 9)`, double: sql`DOUBLE`, boolean: sql`BOOLEAN`, date: sql`DATE`, timestamp: sql`DATETIME(6)`,
};

/**
 * An alias function in one of the organisation's own databases, made for a person by the administrator (ENG-694, D-15:
 * the engine makes functions only for its administrator). Its body is the fragment aliasExpression.generator.ts read
 * from the person's text, written again from tokens.
 */
export function createAliasFunction(database: string, name: string, parameters: readonly { name: string; type: FunctionParameterType }[], body: SqlFragment): DorisStatement {
  const types = sql.join(parameters.map((p) => PARAMETER_TYPE_SQL[p.type]), sql`, `);
  const names = sql.join(parameters.map((p) => sql`${ident(p.name)}`), sql`, `);
  return statement(sql`create alias function ${ident(database, name)}(${types}) with parameter(${names}) as ${body}`);
}

/** An alias function gone, by its name and its parameters' types. */
export function dropAliasFunction(database: string, name: string, types: readonly FunctionParameterType[]): DorisStatement {
  return statement(sql`drop function ${ident(database, name)}(${sql.join(types.map((t) => PARAMETER_TYPE_SQL[t]), sql`, `)})`);
}

/** A database's functions with their signatures and bodies, as the user asking may see them. */
export function listOwnFunctions(database: string): DorisStatement {
  return statement(sql`show full functions from ${ident(database)}`);
}

/** A function called once with nulls of its parameters' types: how a new one is tried, as the person who made it. */
export function tryFunction(database: string, name: string, types: readonly FunctionParameterType[]): DorisStatement {
  const args = sql.join(types.map((t) => sql`cast(null as ${PARAMETER_TYPE_SQL[t]})`), sql`, `);
  return statement(sql`select ${ident(database, name)}(${args}) as ${ident('tried')}`);
}

/** Every row of a table, for an export (ENG-703): its names quoted, no values. */
export function exportRows(database: string, name: string): DorisStatement {
  return statement(sql`select * from ${ident(database, name)}`);
}

/** An export's session (ENG-703): how long it may read, and no cap on its rows. */
export function exportSession(timeoutSeconds: number): DorisStatement[] {
  return [statement(sql`set query_timeout = ${literal(String(Math.max(1, Math.floor(timeoutSeconds))))}`)];
}

export function listOwnColumns(database: string): DorisStatement {
  const [catalog, schema] = database.includes('.') ? database.split('.') as [string, string] : [undefined, database];
  const columns = catalog === undefined ? sql`information_schema.columns` : sql`${ident(catalog, 'information_schema', 'columns')}`;
  return statement(sql`select table_name, column_name, column_type, is_nullable from ${columns} where table_schema = ${schema} order by table_name, ordinal_position`);
}

/**
 * The views in these databases and what each reads, as the engine keeps it: every table and column named in full,
 * `internal`.`database`.`table` (ENG-697).
 */
export function listViewDefinitions(databases: readonly string[]): DorisStatement {
  return statement(sql`select table_schema as db, table_name as name, view_definition as definition from information_schema.views where table_schema in (${sql.list(databases)})`);
}

/** A database's materialised views and the query each refreshes from, every name in full (ENG-697). */
export function listMaterializedViewQueries(database: string): DorisStatement {
  return statement(sql`select Name as name, QuerySql as definition, MvProperties as properties from mv_infos(${literal('database')} = ${literal(database)})`);
}

/** The workload group a materialised view's refresh runs in (ENG-699): it runs as the engine's admin, so without one in the engine's own. */
export function setMaterializedViewWorkloadGroup(database: string, name: string, group: string): DorisStatement {
  return statement(sql`alter materialized view ${ident(database, name)} set (${literal('workload_group')} = ${literal(group)})`);
}

/**
 * A shared table as the receiving organisation reads it (ENG-691, D-18): a view Silo makes as the engine's admin, in the
 * database made for the share, over the sharer's table or view, with only the columns shared (every one where none are
 * named). The engine checks the reader's rights on the view alone, so they read it and never the sharer's database.
 */
export function createShareView(database: string, name: string, source: { database: string; table: string }, columns: readonly string[] | null): DorisStatement {
  const picked = columns === null ? sql`*` : sql.join(columns.map((c) => sql`${ident(c)}`), sql`, `);
  return statement(sql`create view ${ident(database, name)} as select ${picked} from ${ident(source.database, source.table)}`);
}

/**
 * A person's view of one of the Warehouse's tables under Silo's policy (ENG-693; Tommy, 22 December 2026, D-19), made as
 * the engine's admin in the person's own view database: only the columns they may see, each as policy shows it (as it
 * is, masked as Silo masks it: '****' and at most the last four characters of text, nothing of any other type; or
 * withheld as null), and, for a history table, only the changes of the properties they may see. The engine checks the
 * person's rights on the view alone (measured, 13.7), so the Warehouse's table under it stays out of their reach.
 */
export function createPolicyView(database: string, name: string, source: { database: string; table: string },
  columns: readonly { column: string; as?: string | undefined; show: 'value' | 'mask' | 'null' }[], onlyProperties?: readonly string[]): DorisStatement {
  const shown = sql.join(columns.map((c) => {
    const out = ident(c.as ?? c.column);
    const col = ident(c.column);
    if (c.show === 'value') return sql`${col} as ${out}`;
    if (c.show === 'null') return sql`cast(null as string) as ${out}`;
    return sql`case when ${col} is null then null when char_length(cast(${col} as string)) <= 4 then '****' else concat('****', right(cast(${col} as string), 4)) end as ${out}`;
  }), sql`, `);
  const where = onlyProperties === undefined ? sql`` : onlyProperties.length === 0 ? sql` where false`
    : sql` where ${ident('property')} in (${sql.join(onlyProperties.map((p) => sql`${literal(p)}`), sql`, `)})`;
  return statement(sql`create view ${ident(database, name)} as select ${shown} from ${ident(source.database, source.table)}${where}`);
}

export function revokeUserRead(user: string, database: string): DorisStatement {
  return statement(sql`revoke select_priv, show_view_priv on ${qualified(database)}.* from ${userOf(user)}`);
}

/** Read: a person's own view database, granted to them alone (ENG-693, D-19). */
export function grantUserRead(user: string, database: string): DorisStatement {
  return statement(sql`grant select_priv, show_view_priv on ${qualified(database)}.* to ${userOf(user)}`);
}

export function dropOwnView(database: string, name: string): DorisStatement {
  return statement(sql`drop view if exists ${ident(database, name)}`);
}

export function dropOwnMaterializedView(database: string, name: string): DorisStatement {
  return statement(sql`drop materialized view if exists ${ident(database, name)}`);
}

// ----------------------------------------------------------------------------- loads into the organisation's own tables (ENG-688)

/** The types a table made by a load takes, from what its file's columns were read as. */
export const LOADED_TYPES = ['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp', 'json'] as const;
export type LoadedType = (typeof LOADED_TYPES)[number];
const LOADED_TYPE_SQL: Record<LoadedType, SqlFragment> = {
  string: sql`STRING`, integer: sql`BIGINT`, decimal: sql`DECIMAL(38, 9)`, double: sql`DOUBLE`, boolean: sql`BOOLEAN`,
  date: sql`DATE`, timestamp: sql`DATETIME(6)`, json: sql`JSON`,
};

/** Types a unique key may hold (checked on 4.2.0): not floating point, not JSON; text as VARCHAR, not STRING. */
export const KEYABLE_TYPES: ReadonlySet<LoadedType> = new Set(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']);

/**
 * A table made by a load, from its file's columns: every column nullable, rows spread at random, kept in its database's
 * vault as every table there is. Without key columns it has no key (any first column may be text). With them (ENG-694,
 * D-13), they are its unique key, first and in their order as the engine requires, text among them as VARCHAR: rows are
 * spread by the key, and a row whose key is already there replaces it, so the table can be updated and merged into.
 */
export function createLoadedTable(database: string, name: string, columns: readonly { name: string; type: LoadedType }[], key: readonly string[] = []): DorisStatement {
  if (key.length === 0) {
    const defs = sql.join(columns.map((c) => sql`${ident(c.name)} ${LOADED_TYPE_SQL[c.type]} NULL`), sql`, `);
    return statement(sql`create table ${ident(database, name)} (${defs}) distributed by random buckets auto properties (${literal('enable_duplicate_without_keys_by_default')} = ${literal('true')})`);
  }
  const keyed = key.map((k) => columns.find((c) => c.name === k)!);
  if (keyed.some((c) => c === undefined || !KEYABLE_TYPES.has(c.type))) throw new TypeError('a key column must be one of the table\'s, of a type a key may hold');
  const rest = columns.filter((c) => !key.includes(c.name));
  const defs = sql.join([
    ...keyed.map((c) => sql`${ident(c.name)} ${c.type === 'string' ? sql`VARCHAR(65533)` : LOADED_TYPE_SQL[c.type]} NULL`),
    ...rest.map((c) => sql`${ident(c.name)} ${LOADED_TYPE_SQL[c.type]} NULL`),
  ], sql`, `);
  const names = sql.join(key.map((k) => sql`${ident(k)}`), sql`, `);
  return statement(sql`create table ${ident(database, name)} (${defs}) unique key(${names}) distributed by hash(${names}) buckets auto properties (${literal('enable_unique_key_merge_on_write')} = ${literal('true')})`);
}

/**
 * A staging table for a load: one column for each the load fills, named as the load reads it and typed as the target
 * column it fills, in the target's database and vault, no key. The files land here, read straight into these columns
 * (so strict mode holds for every value), and reach the target only together.
 */
export function createLoadStage(database: string, stage: string, target: string, pairs: readonly { staged: string; target: string }[]): DorisStatement {
  const columns = sql.join(pairs.map((p) => sql`${ident(p.target)} as ${ident(p.staged)}`), sql`, `);
  return statement(sql`create table ${ident(database, stage)} properties (${literal('enable_duplicate_without_keys_by_default')} = ${literal('true')}) as select ${columns} from ${ident(database, target)} where 1 = 0`);
}

/** The staged rows into the target, in one transaction: a load lands whole or not at all. */
export function insertFromStage(database: string, target: string, stage: string, pairs: readonly { staged: string; target: string }[]): DorisStatement {
  const into = sql.join(pairs.map((p) => sql`${ident(p.target)}`), sql`, `);
  const from = sql.join(pairs.map((p) => sql`${ident(p.staged)}`), sql`, `);
  return statement(sql`insert into ${ident(database, target)} (${into}) select ${from} from ${ident(database, stage)}`);
}

/** A table gone, bytes and all (a staging table, or a table a failed load made). */
export function dropOwnTable(database: string, name: string): DorisStatement {
  return statement(sql`drop table if exists ${ident(database, name)} force`);
}
