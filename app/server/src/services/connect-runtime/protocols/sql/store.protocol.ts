// D326: the statements of a Silo kept in a customer's own database or warehouse
// (contracts/connect-runtime/siloStore.contract.ts). Generated, never written by hand: the schema,
// table and columns are Silo's own names, quoted by the dialect; every value is a bound parameter.
//
// The columns an Import Silo keeps are the same everywhere (an Import field's types), each kept as
// the dialect keeps it best:
//
//   type       postgres        mysql          sqlserver          oracle                       snowflake     databricks     bigquery
//   string     text            longtext       nvarchar(max)      varchar2(4000)               varchar       string         STRING
//   integer    bigint          bigint         bigint             number(19)                   number(19,0)  bigint         INT64
//   decimal    numeric(38,9)   decimal(38,9)  decimal(38,9)      number(38,9)                 number(38,9)  decimal(38,9)  NUMERIC
//   boolean    boolean         boolean        bit                number(1)                    boolean       boolean        BOOL
//   date       date            date           date               date                         date          date           DATE
//   timestamp  timestamptz     datetime(6)    datetimeoffset(6)  timestamp(6) with time zone  timestamp_tz  timestamp      TIMESTAMP
//   json       jsonb           json           nvarchar(max)      clob                         variant       string         JSON
//
// MySQL's datetime has no zone: an instant is kept as its UTC wall clock. Oracle keeps text Silo
// compares (its row references and file ids) as varchar2, whose limit is 4,000 bytes without the
// database's extended strings: a longer value stops the load, naming the column. Each value is bound
// as text where a dialect's drivers or statement API would otherwise read it differently, and cast
// by the database (Oracle's numbers read with an explicit decimal point, whatever its NLS settings).
//
// Statements are kept small enough for every dialect: at most 1,000 rows an insert (SQL Server's
// limit) and as many values as the dialect binds safely, and row references 900 to a list (Oracle
// takes 1,000 in an IN list, SQL Server 2,100 parameters in a statement).
//
// The Warehouse kept in a customer's store (ENG-587) adds rows deleted and updated by condition, a
// table emptied, columns retired, and reads: rows by condition in an order, at most a limit, and
// counts. A read gives each value back as its column type says, whatever the system keeps
// (storeValueFrom): JSON is read as its text, so a JSON string is never mistaken for JSON.

import type { StoreColumn, StoreColumnType, StoreCondition, StoreOperation, StoreRead } from '../../../../contracts/connect-runtime/siloStore.contract.ts';
import type { FieldType } from '../../../../contracts/connect/manifest.contract.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { ident, render, sql, STATEMENT_API_DIALECTS, type Dialect, type RenderedSql, type SqlFragment } from '../../../../utils/sqlBuilder.util.ts';
import { TypedValue } from './write.protocol.ts';

/** The dialects a Silo's rows may be kept in: every grammar of the SQL engine. */
export const STORE_DIALECTS: readonly Dialect[] = ['postgres', 'mysql', 'sqlserver', 'oracle', 'snowflake', 'databricks', 'bigquery'];

const COLUMN_TYPE: Record<Dialect, Record<StoreColumnType, SqlFragment>> = {
  postgres: {
    string: sql`text`, integer: sql`bigint`, decimal: sql`numeric(38,9)`, boolean: sql`boolean`, date: sql`date`, timestamp: sql`timestamptz`, json: sql`jsonb`,
  },
  mysql: {
    string: sql`longtext`, integer: sql`bigint`, decimal: sql`decimal(38,9)`, boolean: sql`boolean`, date: sql`date`, timestamp: sql`datetime(6)`, json: sql`json`,
  },
  sqlserver: {
    string: sql`nvarchar(max)`, integer: sql`bigint`, decimal: sql`decimal(38,9)`, boolean: sql`bit`, date: sql`date`, timestamp: sql`datetimeoffset(6)`,
    json: sql`nvarchar(max)`,
  },
  oracle: {
    string: sql`varchar2(4000)`, integer: sql`number(19)`, decimal: sql`number(38,9)`, boolean: sql`number(1)`, date: sql`date`,
    timestamp: sql`timestamp(6) with time zone`, json: sql`clob`,
  },
  snowflake: {
    string: sql`varchar`, integer: sql`number(19,0)`, decimal: sql`number(38,9)`, boolean: sql`boolean`, date: sql`date`, timestamp: sql`timestamp_tz`,
    json: sql`variant`,
  },
  databricks: {
    string: sql`string`, integer: sql`bigint`, decimal: sql`decimal(38,9)`, boolean: sql`boolean`, date: sql`date`, timestamp: sql`timestamp`, json: sql`string`,
  },
  bigquery: {
    string: sql`STRING`, integer: sql`INT64`, decimal: sql`NUMERIC`, boolean: sql`BOOL`, date: sql`DATE`, timestamp: sql`TIMESTAMP`, json: sql`JSON`,
  },
};

/** A value cast to a column's type: MySQL casts a whole number as SIGNED, having no BIGINT in CAST. */
const castType = (dialect: Dialect, type: StoreColumnType): SqlFragment => (dialect === 'mysql' && type === 'integer' ? sql`signed` : COLUMN_TYPE[dialect][type]);

/** Values one statement binds, kept well inside what each dialect and its driver or API takes. */
const VALUES_PER_STATEMENT: Record<Dialect, number> = {
  postgres: 30_000, mysql: 30_000, sqlserver: 2_000, oracle: 10_000, snowflake: 5_000, databricks: 1_000, bigquery: 5_000,
};
const ROWS_PER_INSERT = 1_000;
const REFS_PER_LIST = 900;

/** The type a statement API binds a value of this column as (D349's typed values). */
const BOUND_AS: Record<StoreColumnType, FieldType> = {
  string: 'string', integer: 'integer', decimal: 'string', boolean: 'boolean', date: 'date', timestamp: 'date-time', json: 'string',
};

/** A column's type, as this dialect keeps it. */
export const columnType = (dialect: Dialect, type: StoreColumnType): SqlFragment => COLUMN_TYPE[dialect][type];

const isApi = (dialect: Dialect): boolean => STATEMENT_API_DIALECTS.includes(dialect);

const DECIMAL_TEXT = /^-?\d{1,29}(\.\d{1,9})?$/;
const INTEGER_TEXT = /^-?\d{1,19}$/;
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/** An instant as this dialect reads it from text: UTC, microseconds; undefined where it is not one. */
function instantText(dialect: Dialect, value: string): string | undefined {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  // Microseconds where the text has them; Date keeps milliseconds only.
  const micro = /\.(\d{1,6})/.exec(value)?.[1]?.padEnd(6, '0') ?? '000000';
  const iso = new Date(ms).toISOString();
  const wall = `${iso.slice(0, 10)} ${iso.slice(11, 19)}.${micro}`;
  if (dialect === 'mysql') return wall;
  if (dialect === 'oracle') return `${iso.slice(0, 10)}T${iso.slice(11, 19)}.${micro}+00:00`;
  return `${iso.slice(0, 19)}.${micro}Z`;
}

/** One value, bound and cast as the column's type in this dialect. A value not of the type is refused, by column. */
export function valueOf(dialect: Dialect, column: Pick<StoreColumn, 'name' | 'type'>, value: unknown): SqlFragment {
  const refuse = (): never => {
    throw new AppError('validation', `${column.name} is not a ${column.type}`, { code: 'silo_store.value_type', details: { column: column.name, type: column.type } });
  };
  const bind = (v: unknown): unknown => (isApi(dialect) ? new TypedValue(v, BOUND_AS[column.type]) : v);
  if (value === null || value === undefined) {
    // A typed null: the API binds it as the column's type; a driver as null.
    return sql`${bind(null)}`;
  }
  switch (column.type) {
    case 'string':
      if (typeof value !== 'string') refuse();
      return sql`${bind(value)}`;
    case 'integer': {
      const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' && INTEGER_TEXT.test(value) ? value : refuse();
      if (dialect === 'oracle') return sql`to_number(${text})`;
      if (isApi(dialect)) return sql`${bind(text)}`;
      return sql`cast(${text} as ${castType(dialect, 'integer')})`;
    }
    case 'decimal': {
      const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' && DECIMAL_TEXT.test(value) ? value : refuse();
      if (!DECIMAL_TEXT.test(text)) refuse();
      // Oracle reads the decimal point as its NLS settings say unless told: told here.
      if (dialect === 'oracle') return sql`to_number(${text}, '99999999999999999999999999999.999999999', 'NLS_NUMERIC_CHARACTERS=''.,''')`;
      return sql`cast(${bind(text)} as ${castType(dialect, 'decimal')})`;
    }
    case 'boolean':
      if (typeof value !== 'boolean') refuse();
      if (dialect === 'oracle') return sql`${value ? 1 : 0}`;
      return sql`${bind(value)}`;
    case 'date': {
      if (typeof value !== 'string' || !DATE_TEXT.test(value)) refuse();
      if (dialect === 'oracle') return sql`to_date(${value}, 'YYYY-MM-DD')`;
      if (dialect === 'mysql' || dialect === 'databricks' || dialect === 'bigquery') return sql`${bind(value)}`;
      return sql`cast(${bind(value)} as date)`;
    }
    case 'timestamp': {
      const text = typeof value === 'string' ? instantText(dialect, value) : undefined;
      if (text === undefined) return refuse();
      if (dialect === 'oracle') return sql`to_timestamp_tz(${text}, 'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM')`;
      if (dialect === 'mysql' || dialect === 'databricks' || dialect === 'bigquery') return sql`${bind(text)}`;
      return sql`cast(${bind(text)} as ${castType(dialect, 'timestamp')})`;
    }
    case 'json': {
      const text = JSON.stringify(value);
      if (dialect === 'postgres') return sql`cast(${text} as jsonb)`;
      if (dialect === 'mysql') return sql`cast(${text} as json)`;
      if (dialect === 'snowflake') return sql`parse_json(${bind(text)})`;
      if (dialect === 'bigquery') return sql`parse_json(${bind(text)})`;
      return sql`${bind(text)}`;
    }
  }
}

function table(schema: string, name: string): SqlFragment {
  return sql`${ident(schema, name)}`;
}

/** One condition on a column, its values bound and cast as the column's type. JSON is never compared. */
function conditionOf(dialect: Dialect, condition: StoreCondition): SqlFragment {
  const column = sql`${ident(condition.column)}`;
  if (!('type' in condition)) return condition.test === 'is_null' ? sql`${column} is null` : sql`${column} is not null`;
  if (condition.type === 'json') {
    throw new AppError('validation', `${condition.column} holds JSON, which is not compared`, { code: 'silo_store.json_condition', details: { column: condition.column } });
  }
  const typed = { name: condition.column, type: condition.type };
  if ('values' in condition) return sql`${column} in (${sql.join(condition.values.map((v) => valueOf(dialect, typed, v)), sql`, `)})`;
  const op = { eq: sql`=`, lt: sql`<`, lte: sql`<=`, gt: sql`>`, gte: sql`>=` }[condition.test];
  return sql`${column} ${op} ${valueOf(dialect, typed, condition.value)}`;
}

function whereOf(dialect: Dialect, conditions: readonly StoreCondition[]): SqlFragment {
  return conditions.length === 0 ? sql`` : sql` where ${sql.join(conditions.map((c) => conditionOf(dialect, c)), sql` and `)}`;
}

function columnDefinition(dialect: Dialect, column: StoreColumn): SqlFragment {
  const type = COLUMN_TYPE[dialect][column.type];
  return column.required ? sql`${ident(column.name)} ${type} not null` : sql`${ident(column.name)} ${type}`;
}

/** Splits a list into pieces of at most size. */
function pieces<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const SYSTEM = {
  rowRef: { name: '_row_ref', type: 'string' },
  fileId: { name: '_file_id', type: 'string' },
  version: { name: '_definition_version', type: 'integer' },
  receivedAt: { name: '_received_at', type: 'timestamp' },
} as const;

/** The rows of one file in a table: its received time and id. */
function fileRows(dialect: Dialect, fileId: string, receivedAt: string): SqlFragment {
  return sql`${ident(SYSTEM.receivedAt.name)} = ${valueOf(dialect, SYSTEM.receivedAt, receivedAt)} and ${ident(SYSTEM.fileId.name)} = ${valueOf(dialect, SYSTEM.fileId, fileId)}`;
}

function refsIn(dialect: Dialect, refs: readonly string[]): SqlFragment {
  return sql`${ident(SYSTEM.rowRef.name)} in (${sql.join(refs.map((r) => valueOf(dialect, SYSTEM.rowRef, r)), sql`, `)})`;
}

function insertStatements(dialect: Dialect, schema: string, op: Extract<StoreOperation, { op: 'insert_rows' }>): SqlFragment[] {
  const width = op.columns.length;
  for (const [i, row] of op.rows.entries()) {
    if (row.length !== width) {
      throw new AppError('validation', `row ${i} does not match its columns`, { code: 'silo_store.row_width', details: { row: i, columns: width, given: row.length } });
    }
  }
  // What one row binds, as rendered (a dialect may bind more than one value a column).
  const first = op.rows[0]!;
  const perRow = Math.max(1, render(sql`(${sql.join(first.map((v, i) => valueOf(dialect, op.columns[i]!, v)), sql`, `)})`, dialect).values.length, width);
  const perStatement = Math.max(1, Math.min(ROWS_PER_INSERT, Math.floor(VALUES_PER_STATEMENT[dialect] / perRow)));
  const target = table(schema, op.table);
  const names = sql.join(op.columns.map((c) => sql`${ident(c.name)}`), sql`, `);
  return pieces(op.rows, perStatement).map((rows) => {
    const tuples = rows.map((row) => sql`(${sql.join(row.map((v, i) => valueOf(dialect, op.columns[i]!, v)), sql`, `)})`);
    if (dialect === 'oracle') {
      // Oracle has no multi-row VALUES: INSERT ALL, one INTO a row.
      return sql`insert all ${sql.join(tuples.map((t) => sql`into ${target} (${names}) values ${t}`), sql` `)} select 1 from dual`;
    }
    if (dialect === 'snowflake') {
      // Snowflake evaluates no function in a VALUES clause of an INSERT: rows are selected from VALUES instead.
      const plain = rows.map((row) => sql`(${sql.join(row.map((v, i) => snowflakeRaw(op.columns[i]!, v)), sql`, `)})`);
      const picked = sql.join(op.columns.map((c, i) => snowflakeColumn(c, i + 1)), sql`, `);
      return sql`insert into ${target} (${names}) select ${picked} from values ${sql.join(plain, sql`, `)}`;
    }
    return sql`insert into ${target} (${names}) values ${sql.join(tuples, sql`, `)}`;
  });
}

/** Snowflake: each value bound as text (or its own type), converted as it is selected from VALUES. */
function snowflakeRaw(column: StoreColumn, value: unknown): SqlFragment {
  if (value === null || value === undefined) return sql`${new TypedValue(null, BOUND_AS[column.type])}`;
  if (column.type === 'json') return sql`${new TypedValue(JSON.stringify(value), 'string')}`;
  if (column.type === 'timestamp') {
    const text = typeof value === 'string' ? instantText('snowflake', value) : undefined;
    if (text === undefined) return valueOf('snowflake', column, value);
    return sql`${new TypedValue(text, 'string')}`;
  }
  // The checks of valueOf, then the value as text where it is cast below.
  valueOf('snowflake', column, value);
  return sql`${new TypedValue(column.type === 'decimal' || column.type === 'integer' ? String(value) : value, column.type === 'boolean' ? 'boolean' : 'string')}`;
}

/** A VALUES list's column as Snowflake names it (COLUMN1, COLUMN2, ...), converted to the column's type. */
function snowflakeColumn(column: StoreColumn, position: number): SqlFragment {
  const source = sql`${ident(`COLUMN${position}`)}`;
  switch (column.type) {
    case 'json': return sql`parse_json(${source})`;
    case 'boolean': case 'string': return source;
    default: return sql`cast(${source} as ${COLUMN_TYPE.snowflake[column.type]})`;
  }
}

/** One operation's statements, in order. */
export function storeStatementsOf(dialect: Dialect, schema: string, op: StoreOperation): SqlFragment[] {
  const target = table(schema, op.table);
  switch (op.op) {
    case 'create_table': {
      const columns = sql.join(op.columns.map((c) => columnDefinition(dialect, c)), sql`, `);
      // SQL Server and Oracle before 23c make no table "if not exists": the cell's record of tables decides instead.
      if (dialect === 'sqlserver' || dialect === 'oracle') return [sql`create table ${target} (${columns})`];
      // Delta drops a column only with column mapping by name, which a retired Warehouse column needs (70.1).
      if (dialect === 'databricks') {
        return [sql`create table if not exists ${target} (${columns}) tblproperties ('delta.columnMapping.mode' = 'name', 'delta.minReaderVersion' = '2', 'delta.minWriterVersion' = '5')`];
      }
      return [sql`create table if not exists ${target} (${columns})`];
    }
    case 'add_columns': {
      const each = op.columns.map((c) => columnDefinition(dialect, { ...c, required: false }));
      switch (dialect) {
        case 'oracle': return [sql`alter table ${target} add (${sql.join(each, sql`, `)})`];
        case 'sqlserver': return [sql`alter table ${target} add ${sql.join(each, sql`, `)}`];
        case 'databricks': return [sql`alter table ${target} add columns (${sql.join(each, sql`, `)})`];
        case 'snowflake': return [sql`alter table ${target} add column ${sql.join(each, sql`, `)}`];
        default: return [sql`alter table ${target} ${sql.join(each.map((c) => sql`add column ${c}`), sql`, `)}`];
      }
    }
    case 'insert_rows': return insertStatements(dialect, schema, op);
    case 'delete_file_rows': {
      const file = fileRows(dialect, op.fileId, op.receivedAt);
      if (op.replacing === undefined) return [sql`delete from ${target} where ${file}`];
      const version = valueOf(dialect, SYSTEM.version, op.replacing.definitionVersion);
      return [
        sql`delete from ${target} where ${file} and ${ident(SYSTEM.version.name)} <> ${version}`,
        ...pieces(op.replacing.rowRefs, REFS_PER_LIST).map((refs) => sql`delete from ${target} where ${file} and ${refsIn(dialect, refs)}`),
      ];
    }
    case 'delete_received_before':
      return [sql`delete from ${target} where ${ident(SYSTEM.receivedAt.name)} < ${valueOf(dialect, SYSTEM.receivedAt, op.before)}`];
    case 'set_certain': {
      const file = fileRows(dialect, op.fileId, op.receivedAt);
      const certain = valueOf(dialect, { name: op.column, type: 'string' }, 'certain');
      return pieces(op.rowRefs, REFS_PER_LIST).map((refs) => sql`update ${target} set ${ident(op.column)} = ${certain} where ${file} and ${refsIn(dialect, refs)}`);
    }
    case 'drop_table':
      // Oracle's PURGE skips its recycle bin, so a purge leaves nothing behind there (70.2).
      return [dialect === 'oracle' ? sql`drop table ${target} purge` : sql`drop table if exists ${target}`];
    case 'delete_rows':
      return [sql`delete from ${target}${whereOf(dialect, op.where)}`];
    case 'clear_table':
      return [sql`delete from ${target}`];
    case 'update_rows': {
      const set = op.set.map((s) => sql`${ident(s.column)} = ${valueOf(dialect, { name: s.column, type: s.type }, s.value)}`);
      return [sql`update ${target} set ${sql.join(set, sql`, `)}${whereOf(dialect, op.where)}`];
    }
    case 'drop_columns': {
      const names = op.columns.map((c) => sql`${ident(c)}`);
      switch (dialect) {
        case 'oracle': return [sql`alter table ${target} drop (${sql.join(names, sql`, `)})`];
        case 'sqlserver': case 'snowflake': return [sql`alter table ${target} drop column ${sql.join(names, sql`, `)}`];
        case 'databricks': return [sql`alter table ${target} drop columns (${sql.join(names, sql`, `)})`];
        case 'mysql': return [sql`alter table ${target} ${sql.join(names.map((n) => sql`drop column ${n}`), sql`, `)}`];
        default: return [sql`alter table ${target} ${sql.join(names.map((n) => sql`drop column if exists ${n}`), sql`, `)}`];
      }
    }
  }
}

/** A JSON column read as its text, so the value comes back as the JSON it holds whatever the driver makes of it. */
function readColumn(dialect: Dialect, column: StoreColumn): SqlFragment {
  const name = sql`${ident(column.name)}`;
  if (column.type !== 'json') return sql`${name} as ${ident(column.name)}`;
  switch (dialect) {
    case 'postgres': return sql`cast(${name} as text) as ${ident(column.name)}`;
    case 'mysql': return sql`cast(${name} as char) as ${ident(column.name)}`;
    case 'snowflake': return sql`to_json(${name}) as ${ident(column.name)}`;
    case 'bigquery': return sql`to_json_string(${name}) as ${ident(column.name)}`;
    default: return sql`${name} as ${ident(column.name)}`;
  }
}

/** A read of one of Silo's tables: rows by condition in an order, at most the limit; or a count, aliased n. */
export function storeReadStatement(dialect: Dialect, schema: string, read: StoreRead): RenderedSql {
  const target = table(schema, read.table);
  if (read.op === 'count_rows') {
    const counted = read.distinct === undefined ? sql`count(*)` : sql`count(distinct ${ident(read.distinct)})`;
    return render(sql`select ${counted} as ${ident('n')} from ${target}`, dialect);
  }
  const columns = sql.join(read.columns.map((c) => readColumn(dialect, c)), sql`, `);
  const where = whereOf(dialect, read.where);
  const order = read.orderBy.length === 0 ? sql``
    : sql` order by ${sql.join(read.orderBy.map((o) => (o.descending ? sql`${ident(o.column)} desc` : sql`${ident(o.column)} asc`)), sql`, `)}`;
  switch (dialect) {
    case 'sqlserver': return render(sql`select top (${read.limit}) ${columns} from ${target}${where}${order}`, dialect);
    case 'oracle': return render(sql`select ${columns} from ${target}${where}${order} fetch first ${read.limit} rows only`, dialect);
    default: return render(sql`select ${columns} from ${target}${where}${order} limit ${read.limit}`, dialect);
  }
}

const DECIMAL_READ = /^-?\d+(\.\d+)?$/;

/** Digits without trailing zeros after the point: 12.500000000 reads as 12.5, 3.000 as 3. */
function decimalText(text: string): string {
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * A value read back as its column type gives it, whatever the system kept: databases without a
 * boolean keep 1 or 0, Oracle's date carries midnight, numbers may arrive as text, an instant in
 * any offset; JSON as its text. A value that is not of the type is refused, by column.
 */
export function storeValueFrom(column: Pick<StoreColumn, 'name' | 'type'>, raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  const refuse = (): never => {
    throw new AppError('integrity', `${column.name} read back as something other than a ${column.type}`, {
      code: 'silo_store.read_type', details: { column: column.name, type: column.type },
    });
  };
  switch (column.type) {
    case 'string':
      return typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : refuse();
    case 'integer': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      return Number.isInteger(n) ? n : refuse();
    }
    case 'decimal': {
      const text = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
      return DECIMAL_READ.test(text) ? decimalText(text) : refuse();
    }
    case 'boolean':
      if (typeof raw === 'boolean') return raw;
      if (raw === 1 || raw === '1' || raw === 'true') return true;
      if (raw === 0 || raw === '0' || raw === 'false') return false;
      return refuse();
    case 'date': {
      // A driver that decodes a date gives it at midnight UTC.
      if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toISOString().slice(0, 10) : refuse();
      if (typeof raw !== 'string') return refuse();
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
      // A date kept with a time (Oracle's DATE) at midnight.
      const ms = Date.parse(raw);
      return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : refuse();
    }
    case 'timestamp': {
      if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toISOString() : refuse();
      if (typeof raw !== 'string') return refuse();
      // A time without a zone was written as UTC (MySQL's datetime, Databricks's timestamp).
      const text = raw.trim().replace(' ', 'T');
      const zoned = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`;
      const ms = Date.parse(zoned);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : refuse();
    }
    case 'json': {
      if (typeof raw !== 'string') return raw;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return refuse();
      }
    }
  }
}

/** Rendered, as the dialect sends them. */
export function storeStatements(dialect: Dialect, schema: string, op: StoreOperation): RenderedSql[] {
  return storeStatementsOf(dialect, schema, op).map((f) => render(f, dialect));
}

/** The store check's read-back: the scratch row by its reference, its columns by their names. */
export function checkReadBack(dialect: Dialect, schema: string, tableName: string, rowRef: string): RenderedSql {
  const where = sql`${ident(SYSTEM.rowRef.name)} = ${valueOf(dialect, SYSTEM.rowRef, rowRef)}`;
  return render(sql`select ${ident(SYSTEM.rowRef.name)} as ${ident('row_ref')}, ${ident('value')} as ${ident('value')} from ${table(schema, tableName)} where ${where}`, dialect);
}
