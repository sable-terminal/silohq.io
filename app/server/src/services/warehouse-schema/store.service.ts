// Where a Warehouse's tables live (spec 69.14; D326, ENG-587): Silo's own BigQuery, one dataset in
// the organisation's Warehouse project; or the organisation's own database or warehouse, in the
// schema chosen when the Warehouse was made. Every Warehouse service reads and writes its tables
// through this one interface, so what the Warehouse means is the same wherever it is kept.
//
// - Silo's BigQuery: the warehouse generator's statements, run by the BigQuery adapter, unchanged.
// - The organisation's store: Silo's own operations on its tables through connect-runtime
//   (contracts/connect-runtime/siloStore.contract.ts), never SQL: the SQL engine generates each
//   dialect's statements there. Each table, with the column each Warehouse column is kept in, is
//   recorded in siloes.store_tables (wh__<table>), so nothing reads the customer's catalogue. A
//   current row is replaced whole (its earlier row deleted, the merged row inserted) in one call,
//   which through the Silo Agent is one transaction; its first observation and any column the
//   write does not name are carried from the row it replaces, as BigQuery's MERGE leaves them.
//   Values read back are given as BigQuery's TO_JSON_STRING gives them, so the services above
//   compare and record them alike. A large aggregate is counted here, over a bounded read
//   (keptAggregate.service.ts); past the bound it is declined and answered live.
//
// Values are record values in flight: never logged, never in an error.

import {
  keptName, keptTableName, readSiloStore, runSiloStore, STORE_LIST_MAX, STORE_READ_MAX_BYTES, STORE_READ_MAX_ROWS,
  type StoreColumn, type StoreColumnType, type StoreCondition, type StoreOperation, type StoreRead,
} from '../../contracts/connect-runtime/siloStore.contract.ts';
import type { BigQueryAdapter, DatasetRef, JobLabels } from '../../infra/bigquery.infra.ts';
import type { DataSiloEngine } from '../../infra/doris.infra.ts';
import type { WarehousePlace } from '../../contracts/warehouse/warehouse.contract.ts';
import { dataSiloStore } from './dataSiloStore.service.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { StoreTable, WarehouseProject } from '../../models/siloes/index.model.ts';
import { storeTableRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { dropColumns as dropColumnsStatement } from './generator/index.generator.ts';
import {
  addColumns, aggregateCurrent, changesAfter, changesBetween, clearLedgerValues, countRows, createTable, deleteHistoryBefore, FIRST_OBSERVED_COLUMN,
  HISTORY_COLUMNS, ID_COLUMN, insertHistory, insertLinks, LEDGER_COLUMNS, LEDGER_TABLE, LINK_COLUMNS, mergeCurrent, mergeLedger, presentKeys,
  readAsOfCurrent, readCurrent, truncateTable, HASHES_COLUMN, type AcrossLink, type AggregateFn, type AggregateOp, type Column, type ColumnType,
} from './generator/warehouse.generator.ts';
import { aggregateKept } from './keptAggregate.service.ts';

/** A row as a Warehouse service reads it: values as BigQuery's TO_JSON_STRING renders them where the statement asks so. */
export type WarehouseRow = Record<string, unknown>;

export interface AggregateInput {
  groupBy: readonly string[];
  measures: readonly { fn: AggregateFn; column: string | null }[];
  filters: readonly { column: string; type: ColumnType; op: AggregateOp; value?: unknown }[];
  counted: readonly string[];
  limit: number;
}

export interface WarehouseStore {
  /** Kept in the organisation's own store, not Silo's BigQuery. */
  readonly kept: boolean;
  /** A table's columns and their types; undefined where there is no such table. */
  columns(table: string): Promise<Map<string, ColumnType | undefined> | undefined>;
  createTable(table: string, columns: readonly Column[]): Promise<void>;
  addColumns(table: string, columns: readonly Column[]): Promise<void>;
  dropColumns(table: string, names: readonly string[]): Promise<void>;
  /** Current rows upserted by object id: the first observation kept, columns not named left as they were. Bytes scanned. */
  mergeCurrent(table: string, columns: readonly Column[], rows: WarehouseRow[]): Promise<number>;
  insertHistory(table: string, rows: WarehouseRow[]): Promise<number>;
  /** A link table's rows replaced by these. */
  replaceLinks(table: string, rows: WarehouseRow[], batchRows: number): Promise<void>;
  /** Every row of a table removed, the table kept: rows removed, where the system says. */
  truncate(table: string): Promise<number>;
  /** Current rows by id: the id, the stored hashes and each value column as JSON text. */
  readCurrent(table: string, valueColumns: readonly string[], ids: readonly string[]): Promise<{ rows: WarehouseRow[]; bytes: number }>;
  countRows(table: string): Promise<{ n: number; bytes: number }>;
  presentKeys(table: string, ids: readonly string[]): Promise<Set<string>>;
  deleteHistoryBefore(table: string, before: string): Promise<number>;
  /** Ledger rows inserted once by ledger id: rows added. */
  mergeLedger(rows: WarehouseRow[]): Promise<number>;
  clearLedgerValues(column: 'prior_values' | 'new_values', receiptIds: readonly string[]): Promise<number>;
  readAsOfCurrent(table: string, columns: readonly string[], asOf: string, limit: number): Promise<WarehouseRow[]>;
  /** The first change after the instant to each property of each object; undefined past the store's bound. */
  changesAfter(historyTable: string, properties: readonly string[], asOf: string, ids: readonly string[]): Promise<WarehouseRow[] | undefined>;
  changesBetween(historyTable: string, properties: readonly string[], from: string, to: string, ids: readonly string[], limit: number): Promise<WarehouseRow[]>;
  /** The aggregate's rows (generator: aggregateCurrent); undefined where the store declines it as too large. */
  aggregateCurrent(table: string, input: AggregateInput, across?: AcrossLink): Promise<WarehouseRow[] | undefined>;
  /** Purging a Warehouse kept in the organisation's store: every table Silo made there goes. The schema is theirs, and stays. */
  dropAll(): Promise<number>;
}

export interface StoreDeps {
  databases: Databases;
  services: ServiceClient;
  bigQuery: BigQueryAdapter | undefined;
  /** The cell's Data Silo engine (ENG-670); undefined where the cell offers no Data Silo. */
  dataSilo?: DataSiloEngine | undefined;
}

type Call = { request: import('../../infra/postgres.infra.ts').RequestContext; correlationId: string };

/** Where a Warehouse is kept (ENG-670): Silo's BigQuery has its project, a Data Silo its database, the organisation's own store neither. */
export function placeOf(project: Pick<WarehouseProject, 'gcpProjectId' | 'dataSiloDatabase'>): WarehousePlace {
  if (project.gcpProjectId !== null) return 'bigquery';
  return project.dataSiloDatabase !== null ? 'data_silo' : 'own_store';
}

/** Kept in the organisation's own store: no Warehouse project of Silo's and no Data Silo. */
export const isKept = (project: Pick<WarehouseProject, 'gcpProjectId' | 'dataSiloDatabase'>): boolean => placeOf(project) === 'own_store';

/** The store a Warehouse is kept in, as this service uses it. */
export function storeOf(deps: StoreDeps, ctx: Call, project: WarehouseProject, labels: Omit<JobLabels, 'organisation'>): WarehouseStore {
  if (isKept(project)) return keptStore(deps, ctx, project);
  if (placeOf(project) === 'data_silo') {
    if (deps.dataSilo === undefined) {
      throw new AppError('configuration', 'the Warehouse is kept in a Data Silo, and this service has no Data Silo engine configured (DATA_SILO_HOST)', {
        code: 'config.data_silo_missing',
      });
    }
    // As the organisation's own engine user (ENG-676): the engine keeps it in its own database and vault.
    return dataSiloStore(deps.dataSilo.forOrganisation(project.dataSiloDatabase!), { database: project.dataSiloDatabase!, vault: project.dataSiloVault! },
      { bulkRows: deps.dataSilo.bulkRows });
  }
  if (deps.bigQuery === undefined) {
    throw new AppError('configuration', 'the Warehouse needs BIGQUERY_PROJECT_ID and BIGQUERY_LOCATION', { code: 'config.bigquery_missing' });
  }
  return bigQueryStore(deps.bigQuery, { projectId: project.gcpProjectId!, dataset: project.dataset }, { organisation: project.organisationId, ...labels });
}

// ----------------------------------------------------------------------------- Silo's BigQuery

export function bigQueryStore(bigQuery: BigQueryAdapter, ref: DatasetRef, labels: JobLabels): WarehouseStore {
  const options = { labels };
  const run = (statement: Parameters<BigQueryAdapter['run']>[1]) => bigQuery.run(ref, statement, options);
  const columnTypeOf = (type: string, mode: string): ColumnType | undefined => {
    const base = ({ INTEGER: 'INT64', INT64: 'INT64', BOOLEAN: 'BOOL', BOOL: 'BOOL', STRING: 'STRING', NUMERIC: 'NUMERIC', DATE: 'DATE',
      TIMESTAMP: 'TIMESTAMP', JSON: 'JSON' } as Record<string, ColumnType>)[type.toUpperCase()];
    if (mode === 'REPEATED') return base === 'STRING' ? 'ARRAY<STRING>' : undefined;
    return base;
  };
  return {
    kept: false,
    async columns(table) {
      const info = await bigQuery.getTable({ ...ref, table });
      return info === undefined ? undefined : new Map(info.columns.map((c) => [c.name, columnTypeOf(c.type, c.mode)]));
    },
    async createTable(table, columns) { await run(createTable(ref, table, columns)); },
    async addColumns(table, columns) { await run(addColumns(ref, table, columns)); },
    async dropColumns(table, names) { await run(dropColumnsStatement(ref, table, [...names])); },
    async mergeCurrent(table, columns, rows) { return (await run(mergeCurrent(ref, table, columns, rows))).bytesProcessed; },
    async insertHistory(table, rows) { return (await run(insertHistory(ref, table, rows))).bytesProcessed; },
    async replaceLinks(table, rows, batchRows) {
      await run(truncateTable(ref, table));
      for (let i = 0; i < rows.length; i += batchRows) await run(insertLinks(ref, table, rows.slice(i, i + batchRows)));
    },
    async truncate(table) { return (await run(truncateTable(ref, table))).affectedRows ?? 0; },
    async readCurrent(table, valueColumns, ids) {
      const out = await run(readCurrent(ref, table, valueColumns, [...ids]));
      return { rows: out.rows, bytes: out.bytesProcessed };
    },
    async countRows(table) {
      const out = await run(countRows(ref, table));
      return { n: Number(out.rows[0]?.['n'] ?? 0), bytes: out.bytesProcessed };
    },
    async presentKeys(table, ids) { return new Set((await run(presentKeys(ref, table, [...ids]))).rows.map((r) => String(r[ID_COLUMN.name]))); },
    async deleteHistoryBefore(table, before) { return (await run(deleteHistoryBefore(ref, table, before))).affectedRows ?? 0; },
    async mergeLedger(rows) { return (await run(mergeLedger(ref, rows))).affectedRows ?? 0; },
    async clearLedgerValues(column, receiptIds) { return (await run(clearLedgerValues(ref, column, [...receiptIds]))).affectedRows ?? 0; },
    async readAsOfCurrent(table, columns, asOf, limit) { return (await run(readAsOfCurrent(ref, table, columns, asOf, limit))).rows; },
    async changesAfter(historyTable, properties, asOf, ids) { return (await run(changesAfter(ref, historyTable, properties, asOf, ids))).rows; },
    async changesBetween(historyTable, properties, from, to, ids, limit) {
      return (await run(changesBetween(ref, historyTable, properties, from, to, ids, limit))).rows;
    },
    async aggregateCurrent(table, input, across) { return (await run(aggregateCurrent(ref, table, input, across))).rows; },
    async dropAll() {
      throw new AppError('integrity', 'a Warehouse in Silo\'s BigQuery is purged with its dataset and project', { code: 'warehouse.purge_path' });
    },
  };
}

// ----------------------------------------------------------------------------- the organisation's store

/** The store's type for each Warehouse column type: an array of strings is kept as JSON. */
const STORE_TYPE: Record<ColumnType, StoreColumnType> = {
  'STRING': 'string', 'INT64': 'integer', 'NUMERIC': 'decimal', 'BOOL': 'boolean', 'DATE': 'date', 'TIMESTAMP': 'timestamp', 'JSON': 'json',
  'ARRAY<STRING>': 'json',
};

/** A Warehouse column of a kept table: its name, its column in the customer's table, both types. */
interface KeptColumn {
  name: string;
  column: string;
  type: StoreColumnType;
  warehouseType: ColumnType;
  required: boolean;
}

/** The record of a Warehouse table kept in the organisation's store. */
export const keptRecordOf = (table: string): string => `wh__${table}`;

/** Operations one call carries (the contract's bound), and rows one insert carries. */
const OPS_PER_CALL = 50;
const ROWS_PER_INSERT = 10_000;

function pieces<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** A NUMERIC as the store binds it: digits, at most nine after the point (rounded half away from zero), never an exponent. */
export function decimalOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let text = typeof value === 'number' ? (Number.isFinite(value) ? (Math.abs(value) < 1e21 ? value.toFixed(12) : String(value)) : '') : String(value).trim();
  if (/e/i.test(text)) text = Number(text).toFixed(12);
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) return text;
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length <= 9) return `${sign}${whole}${fraction === '' ? '' : `.${fraction}`}`;
  // Round at the ninth place, carrying into the whole part where it reaches it.
  let scaled = BigInt(`${whole}${fraction.slice(0, 9)}`);
  if (Number(fraction[9]) >= 5) scaled += 1n;
  const digits = scaled.toString().padStart(10, '0');
  const kept = `${digits.slice(0, -9)}.${digits.slice(-9)}`.replace(/0+$/, '').replace(/\.$/, '');
  return kept === '0' ? '0' : `${sign}${kept}`;
}

/** A value as the service bound it for BigQuery (sync.service.ts bind), as the store takes it. */
function toStore(value: unknown, type: ColumnType): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'JSON': return typeof value === 'string' ? JSON.parse(value) as unknown : value;
    case 'NUMERIC': return decimalOf(value);
    case 'INT64': return typeof value === 'number' ? value : Number(value);
    default: return value;
  }
}

/** A value read back from the store, as BigQuery's TO_JSON_STRING renders it: a NUMERIC as its digits, a bare JSON number. */
export function jsonText(value: unknown, type: ColumnType): string {
  if (value === null || value === undefined) return 'null';
  if (type === 'NUMERIC' && typeof value === 'string') return value;
  return JSON.stringify(value);
}

function keptStore(deps: StoreDeps, ctx: Call, project: WarehouseProject): WarehouseStore {
  const siloId = project.siloId;
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const pool = deps.databases.pool('control');

  const send = async (operations: StoreOperation[]): Promise<(number | null)[]> => {
    const affected: (number | null)[] = [];
    for (const batch of pieces(operations, OPS_PER_CALL)) {
      const out = await deps.services.call(runSiloStore, { params: { siloId }, body: { operations: batch } }, call);
      affected.push(...out.results.map((r) => r.affected));
    }
    return affected;
  };
  const read = async (body: StoreRead) => deps.services.call(readSiloStore, { params: { siloId }, body: { read: body } },
    { ...call, maxResponseBytes: STORE_READ_MAX_BYTES });
  const total = (counts: (number | null)[]): number => counts.reduce<number>((sum, c) => sum + (c ?? 0), 0);

  const record = (table: string): Promise<StoreTable | undefined> => inTransaction(pool, ctx.request, async (db) =>
    (await storeTableRepo.live(db, siloId)).find((t) => t.objectTable === keptRecordOf(table)), { readOnly: true });
  const columnsOf = (t: StoreTable): KeptColumn[] => t.columns as unknown as KeptColumn[];
  const asStore = (c: KeptColumn): StoreColumn => ({ name: c.column, type: c.type, required: c.required });
  /** The table's record, refused where Silo made no such table. */
  const known = async (table: string): Promise<{ name: string; columns: KeptColumn[]; byName: Map<string, KeptColumn> }> => {
    const found = await record(table);
    if (found === undefined) throw new AppError('not_found', `the Warehouse has no table ${table} in your store`, { code: 'warehouse.table_missing', details: { table } });
    const columns = columnsOf(found);
    return { name: found.tableName, columns, byName: new Map(columns.map((c) => [c.name, c])) };
  };
  const column = (t: Awaited<ReturnType<typeof known>>, name: string): KeptColumn => {
    const c = t.byName.get(name);
    if (c === undefined) throw new AppError('integrity', `the Warehouse table has no column ${name}`, { code: 'warehouse.column_missing', details: { column: name } });
    return c;
  };
  const keptColumn = (c: Column): KeptColumn => ({ name: c.name, column: keptName(c.name), type: STORE_TYPE[c.type], warehouseType: c.type, required: c.required === true });
  const clash = (columns: readonly KeptColumn[]): void => {
    if (new Set(columns.map((c) => c.column)).size !== columns.length) {
      throw new AppError('integrity', 'two Warehouse columns would share a column in your store', { code: 'warehouse.kept_column_clash' });
    }
  };
  const condition = (c: KeptColumn, test: 'in', values: readonly unknown[]): StoreCondition =>
    ({ test, column: c.column, type: c.type, values: values as never });
  const compare = (c: KeptColumn, test: 'eq' | 'lt' | 'lte' | 'gt' | 'gte', value: unknown): StoreCondition =>
    ({ test, column: c.column, type: c.type, value: value as never });

  /** At most n rows of a table, by the given columns, under the conditions, in the order; by the Warehouse's names. */
  const upTo = async (t: Awaited<ReturnType<typeof known>>, names: readonly string[], where: StoreCondition[],
    orderBy: { column: string; descending?: boolean }[], n: number): Promise<Record<string, unknown>[]> => {
    const cols = names.map((name) => column(t, name));
    const out = await read({
      op: 'select_rows', table: t.name, columns: cols.map(asStore), where,
      orderBy: orderBy.map((o) => ({ column: column(t, o.column).column, descending: o.descending ?? false })), limit: Math.min(n, STORE_READ_MAX_ROWS),
    });
    return out.rows.map((row) => Object.fromEntries(cols.map((c) => [c.name, row[c.column] ?? null])));
  };
  /** Every row under the conditions; undefined where there are more than one read returns. */
  const select = async (t: Awaited<ReturnType<typeof known>>, names: readonly string[], where: StoreCondition[],
    orderBy: { column: string; descending?: boolean }[] = []): Promise<Record<string, unknown>[] | undefined> => {
    const rows = await upTo(t, names, where, orderBy, STORE_READ_MAX_ROWS);
    return rows.length >= STORE_READ_MAX_ROWS ? undefined : rows;
  };
  const bounded = (rows: Record<string, unknown>[] | undefined): Record<string, unknown>[] => {
    if (rows === undefined) {
      throw new AppError('bounds', `more rows than one read of your store returns (${STORE_READ_MAX_ROWS})`, { code: 'warehouse.kept_read_bound', details: { limit: STORE_READ_MAX_ROWS } });
    }
    return rows;
  };

  /** Rows inserted: their values as the store takes them, in the record's columns. */
  const inserts = (t: Awaited<ReturnType<typeof known>>, names: readonly string[], rows: readonly WarehouseRow[]): StoreOperation[] => {
    const cols = names.map((n) => column(t, n));
    return pieces(rows, ROWS_PER_INSERT).map((batch): StoreOperation => ({
      op: 'insert_rows', table: t.name, columns: cols.map(asStore),
      rows: batch.map((row) => cols.map((c) => toStore(row[c.name], c.warehouseType))) as never,
    }));
  };

  return {
    kept: true,
    async columns(table) {
      const found = await record(table);
      return found === undefined ? undefined : new Map(columnsOf(found).map((c) => [c.name, c.warehouseType]));
    },

    async createTable(table, columns) {
      // Recorded and made in one step under the record's lock, so two services never make it twice.
      await inTransaction(pool, ctx.request, async (db) => {
        if (await storeTableRepo.liveForUpdate(db, siloId, keptRecordOf(table)) !== undefined) return;
        const kept = columns.map(keptColumn);
        clash(kept);
        const row = await storeTableRepo.insert(db, {
          id: uuidv7(), organisationId: project.organisationId, siloId, objectTable: keptRecordOf(table), tableName: keptTableName(siloId, table),
          columns: kept as never,
        });
        await send([{ op: 'create_table', table: row.tableName, columns: kept.map(asStore) }]);
      });
    },

    async addColumns(table, columns) {
      await inTransaction(pool, ctx.request, async (db) => {
        const found = await storeTableRepo.liveForUpdate(db, siloId, keptRecordOf(table));
        if (found === undefined) throw new AppError('not_found', `the Warehouse has no table ${table} in your store`, { code: 'warehouse.table_missing' });
        const had = columnsOf(found);
        const missing = columns.filter((c) => !had.some((h) => h.name === c.name)).map((c) => ({ ...keptColumn(c), required: false }));
        if (missing.length === 0) return;
        clash([...had, ...missing]);
        await send([{ op: 'add_columns', table: found.tableName, columns: missing.map(asStore) }]);
        await storeTableRepo.update(db, found.id, { columns: [...had, ...missing] as never, version: String(BigInt(found.version) + 1n) as never });
      });
    },

    async dropColumns(table, names) {
      await inTransaction(pool, ctx.request, async (db) => {
        const found = await storeTableRepo.liveForUpdate(db, siloId, keptRecordOf(table));
        if (found === undefined) return;
        const had = columnsOf(found);
        const going = had.filter((c) => names.includes(c.name));
        if (going.length === 0) return;
        await send([{ op: 'drop_columns', table: found.tableName, columns: going.map((c) => c.column) }]);
        await storeTableRepo.update(db, found.id, { columns: had.filter((c) => !names.includes(c.name)) as never, version: String(BigInt(found.version) + 1n) as never });
      });
    },

    async mergeCurrent(table, columns, rows) {
      if (rows.length === 0) return 0;
      const t = await known(table);
      const id = column(t, ID_COLUMN.name);
      const all = t.columns.map((c) => c.name);
      const given = new Set(columns.map((c) => c.name));
      // The rows replaced: every column, so what this write does not name is carried over.
      const before = new Map<string, Record<string, unknown>>();
      for (const piece of pieces(rows.map((r) => String(r[ID_COLUMN.name])), STORE_LIST_MAX)) {
        for (const row of bounded(await select(t, all, [condition(id, 'in', piece)]))) before.set(String(row[ID_COLUMN.name]), row);
      }
      const merged = rows.map((row) => {
        const had = before.get(String(row[ID_COLUMN.name]));
        const out: WarehouseRow = {};
        for (const c of t.columns) {
          // A value read back is already the store's; a value given is as the service bound it.
          const firstSeen = c.name === FIRST_OBSERVED_COLUMN.name && had !== undefined && had[c.name] !== null && had[c.name] !== undefined;
          if (given.has(c.name) && !firstSeen) out[c.name] = row[c.name];
          else out[c.name] = had === undefined ? null : fromRead(had[c.name], c.warehouseType);
        }
        return out;
      });
      const ids = merged.map((r) => String(r[ID_COLUMN.name]));
      await send([
        ...pieces(ids, STORE_LIST_MAX).map((piece): StoreOperation => ({ op: 'delete_rows', table: t.name, where: [condition(id, 'in', piece)] })),
        ...inserts(t, all, merged),
      ]);
      return 0;
    },

    async insertHistory(table, rows) {
      if (rows.length === 0) return 0;
      const t = await known(table);
      await send(inserts(t, HISTORY_COLUMNS.map((c) => c.name), rows));
      return 0;
    },

    async replaceLinks(table, rows) {
      const t = await known(table);
      await send([{ op: 'clear_table', table: t.name }, ...inserts(t, LINK_COLUMNS.map((c) => c.name), rows)]);
    },

    async truncate(table) {
      const t = await known(table);
      return total(await send([{ op: 'clear_table', table: t.name }]));
    },

    async readCurrent(table, valueColumns, ids) {
      const t = await known(table);
      const id = column(t, ID_COLUMN.name);
      const out: WarehouseRow[] = [];
      for (const piece of pieces(ids, STORE_LIST_MAX)) {
        for (const row of bounded(await select(t, [ID_COLUMN.name, HASHES_COLUMN.name, ...valueColumns], [condition(id, 'in', piece)]))) {
          out.push(Object.fromEntries([
            [ID_COLUMN.name, row[ID_COLUMN.name]], [HASHES_COLUMN.name, jsonText(row[HASHES_COLUMN.name], 'JSON')],
            ...valueColumns.map((c) => [c, jsonText(row[c], column(t, c).warehouseType)]),
          ]));
        }
      }
      return { rows: out, bytes: 0 };
    },

    async countRows(table) {
      const t = await known(table);
      // Counted by object: a row a concurrent write left twice counts once, and the next sync removes it.
      const distinct = t.byName.has(ID_COLUMN.name) ? column(t, ID_COLUMN.name).column : undefined;
      const out = await read({ op: 'count_rows', table: t.name, ...(distinct === undefined ? {} : { distinct }) });
      return { n: out.count ?? 0, bytes: 0 };
    },

    async presentKeys(table, ids) {
      const t = await known(table);
      const id = column(t, ID_COLUMN.name);
      const found = new Set<string>();
      for (const piece of pieces(ids, STORE_LIST_MAX)) {
        for (const row of bounded(await select(t, [ID_COLUMN.name], [condition(id, 'in', piece)]))) found.add(String(row[ID_COLUMN.name]));
      }
      return found;
    },

    async deleteHistoryBefore(table, before) {
      const t = await known(table);
      return total(await send([{ op: 'delete_rows', table: t.name, where: [compare(column(t, 'observed_at'), 'lt', before)] }]));
    },

    async mergeLedger(rows) {
      if (rows.length === 0) return 0;
      const t = await known(LEDGER_TABLE);
      const key = column(t, 'ledger_id');
      // Inserted once: a ledger id already there adds nothing.
      const there = new Set<string>();
      for (const piece of pieces(rows.map((r) => String(r['ledger_id'])), STORE_LIST_MAX)) {
        for (const row of bounded(await select(t, ['ledger_id'], [condition(key, 'in', piece)]))) there.add(String(row['ledger_id']));
      }
      const fresh = rows.filter((r) => !there.has(String(r['ledger_id'])));
      if (fresh.length > 0) await send(inserts(t, LEDGER_COLUMNS.map((c) => c.name), fresh));
      return fresh.length;
    },

    async clearLedgerValues(columnName, receiptIds) {
      if (receiptIds.length === 0) return 0;
      const t = await known(LEDGER_TABLE);
      const target = column(t, columnName);
      const receipt = column(t, 'receipt_id');
      return total(await send(pieces(receiptIds, STORE_LIST_MAX).map((piece): StoreOperation => ({
        op: 'update_rows', table: t.name, set: [{ column: target.column, type: target.type, value: null }],
        where: [condition(receipt, 'in', piece), { test: 'not_null', column: target.column }],
      }))));
    },

    async readAsOfCurrent(table, columns, asOf, limit) {
      const t = await known(table);
      const first = column(t, FIRST_OBSERVED_COLUMN.name);
      const names = [ID_COLUMN.name, ...columns.flatMap((c) => [c, `${c}__disputed`])];
      const order = [{ column: ID_COLUMN.name }];
      // First observed by the instant, or before the column was written (says nothing): two reads, one order.
      const seen = await upTo(t, names, [compare(first, 'lte', asOf)], order, limit);
      const older = await upTo(t, names, [{ test: 'is_null', column: first.column }], order, limit);
      const rows = dedupe([...seen, ...older]).sort((a, b) => byText(a[ID_COLUMN.name], b[ID_COLUMN.name])).slice(0, limit);
      return rows.map((row) => Object.fromEntries([
        [ID_COLUMN.name, row[ID_COLUMN.name]],
        ...columns.flatMap((c) => [[c, jsonText(row[c], column(t, c).warehouseType)], [`${c}__disputed`, row[`${c}__disputed`] ?? null]]),
      ]));
    },

    async changesAfter(historyTable, properties, asOf, ids) {
      const t = await known(historyTable);
      const firsts = new Map<string, Record<string, unknown>>();
      for (const piece of pieces(ids, STORE_LIST_MAX)) {
        for (const props of pieces(properties, STORE_LIST_MAX)) {
          const rows = await select(t, [ID_COLUMN.name, 'property', 'previous_value', 'observed_at'], [
            compare(column(t, 'observed_at'), 'gt', asOf), condition(column(t, 'property'), 'in', props), condition(column(t, ID_COLUMN.name), 'in', piece),
          ], [{ column: ID_COLUMN.name }, { column: 'property' }, { column: 'observed_at' }]);
          if (rows === undefined) return undefined;
          for (const row of rows) {
            const k = `${String(row[ID_COLUMN.name])}\u0000${String(row['property'])}`;
            const had = firsts.get(k);
            if (had === undefined || String(row['observed_at']) < String(had['observed_at'])) firsts.set(k, row);
          }
        }
      }
      return [...firsts.values()].map((row) => ({
        [ID_COLUMN.name]: row[ID_COLUMN.name], property: row['property'], previous_value: jsonText(row['previous_value'], 'JSON'),
      }));
    },

    async changesBetween(historyTable, properties, from, to, ids, limit) {
      const t = await known(historyTable);
      const out: Record<string, unknown>[] = [];
      // As the generator's statement: at most limit rows, in order. Each piece reads as many; together, the first limit.
      for (const piece of pieces(ids, STORE_LIST_MAX)) {
        for (const props of pieces(properties, STORE_LIST_MAX)) {
          out.push(...await upTo(t, [ID_COLUMN.name, 'property', 'observed_at', 'previous_value', 'new_value'], [
            compare(column(t, 'observed_at'), 'gte', from), compare(column(t, 'observed_at'), 'lt', to),
            condition(column(t, 'property'), 'in', props), condition(column(t, ID_COLUMN.name), 'in', piece),
          ], [{ column: ID_COLUMN.name }, { column: 'property' }, { column: 'observed_at' }], limit));
        }
      }
      return out.sort((a, b) => byText(a[ID_COLUMN.name], b[ID_COLUMN.name]) || byText(a['property'], b['property'])
        || byText(a['observed_at'], b['observed_at'])).slice(0, limit).map((row) => ({
        [ID_COLUMN.name]: row[ID_COLUMN.name], property: row['property'], observed_at: row['observed_at'],
        previous_value: jsonText(row['previous_value'], 'JSON'), new_value: jsonText(row['new_value'], 'JSON'),
      }));
    },

    async aggregateCurrent(table, input, across) {
      const t = await known(table);
      const used = [...new Set([...input.groupBy, ...input.filters.map((f) => f.column), ...input.counted,
        ...input.measures.flatMap((m) => (m.column === null ? [] : [m.column]))])];
      const names = [ID_COLUMN.name, ...used.flatMap((c) => [c, `${c}__disputed`])];
      const rows = await select(t, names, []);
      if (rows === undefined) return undefined;
      const typeOf = (c: string) => column(t, c).warehouseType;
      let linked: Parameters<typeof aggregateKept>[3];
      if (across !== undefined) {
        const links = await known(across.linkTable);
        const target = await known(across.targetTable);
        const linkRows = await select(links, ['from_object_id', 'to_object_id'], []);
        const targetColumns = [...new Set(across.measures.flatMap((m) => (m.column === null ? [] : [m.column])))];
        const targetRows = await select(target, [ID_COLUMN.name, ...targetColumns], []);
        if (linkRows === undefined || targetRows === undefined) return undefined;
        linked = { links: linkRows, targets: targetRows, typeOf: (c) => column(target, c).warehouseType };
      }
      return aggregateKept(rows, input, typeOf, linked, across);
    },

    async dropAll() {
      const tables = (await inTransaction(pool, ctx.request, (db) => storeTableRepo.live(db, siloId), { readOnly: true }))
        .filter((t) => t.objectTable.startsWith('wh__'));
      for (const t of tables) {
        await send([{ op: 'drop_table', table: t.tableName }]);
        await inTransaction(pool, ctx.request, (db) =>
          storeTableRepo.update(db, t.id, { droppedAt: new Date().toISOString(), version: String(BigInt(t.version) + 1n) as never }));
      }
      return tables.length;
    },
  };
}

/** A value read back from the store, as the store takes it again (a row carried over whole). */
function fromRead(value: unknown, type: ColumnType): unknown {
  if (value === null || value === undefined) return null;
  // JSON read back is the value it held; the service binds JSON as its text.
  if (type === 'JSON') return JSON.stringify(value);
  return value;
}

const byText = (a: unknown, b: unknown): number => {
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** One row an object, the first read kept. */
function dedupe(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const id = String(r[ID_COLUMN.name]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
