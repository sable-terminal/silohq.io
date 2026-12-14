// D326: an Import Silo kept in the customer's own database or warehouse (docs/siloCapabilityProgramme
// .doc.md, "D326: copies where the customer keeps them"). The same rows as in Silo's own storage,
// one table per definition object, written through connect-runtime on the customer's connection
// (contracts/connect-runtime/siloStore.contract.ts): operations, never SQL.
//
// - Each table is recorded in siloes.store_tables with the column each field is kept in, so the
//   loader never reads the customer's catalogue. A new table is recorded and made in one step under
//   the record's lock; columns are added the same way, so two loads change a table in turn.
// - A load replaces its file's earlier rows and inserts the new ones in one call: through the Silo
//   Agent that is one transaction of the customer's database; over a statement API (Snowflake,
//   Databricks, BigQuery) the statements run one after another.
// - A purge counts the rows it removes, then drops the table, so a receipt says what went.
// Values are record values in flight: never logged, never in an error.

import { createHash } from 'node:crypto';
import { runSiloStore, type StoreColumn, type StoreOperation } from '../../contracts/connect-runtime/siloStore.contract.ts';
import { keptColumnOf, keptTableOf, type ImportFieldType } from '../../contracts/import-loader/load.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { Databases } from '../../infra/postgres.infra.ts';
import type { Silo, StoreTable } from '../../models/siloes/index.model.ts';
import { storeTableRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId' | 'idempotencyKey'>;

export interface KeptDeps {
  databases: Databases;
  services: ServiceClient;
}

/** A column of a kept table: the field or system column, its column in the customer's table, its type. */
export interface KeptColumn {
  name: string;
  column: string;
  type: ImportFieldType;
  required: boolean;
}

/** The system columns every kept table has, as Silo's own storage has them; the Silo's markings kept as JSON. */
export const KEPT_SYSTEM_COLUMNS: readonly Omit<KeptColumn, 'column'>[] = [
  { name: '_row_ref', type: 'string', required: true },
  { name: '_file_id', type: 'string', required: true },
  { name: '_silo_id', type: 'string', required: true },
  { name: '_definition_version', type: 'integer', required: true },
  { name: '_received_at', type: 'timestamp', required: true },
  { name: '_loaded_at', type: 'timestamp', required: true },
  { name: '_marking_ids', type: 'json', required: false },
];

/** Operations one call carries (the contract's bound), and rows or row refs one operation carries. */
const OPS_PER_CALL = 50;
const ROWS_PER_OPERATION = 10_000;
/** Every row a table holds, counted before it is dropped. */
const END_OF_TIME = '9999-12-31T00:00:00.000Z';

const columnsOf = (table: StoreTable): KeptColumn[] => table.columns as unknown as KeptColumn[];
const asStore = (c: KeptColumn): StoreColumn => ({ name: c.column, type: c.type, required: c.required });

function pieces<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Operations on the Silo's store through connect-runtime, at most a call's worth at a time; what each changed, in order. */
async function send(deps: KeptDeps, ctx: Context, siloId: string, operations: StoreOperation[]): Promise<(number | null)[]> {
  const affected: (number | null)[] = [];
  for (const batch of pieces(operations, OPS_PER_CALL)) {
    const out = await deps.services.call(runSiloStore, { params: { siloId }, body: { operations: batch } },
      { request: ctx.request, correlationId: ctx.correlationId });
    affected.push(...out.results.map((r) => r.affected));
  }
  return affected;
}

const total = (counts: (number | null)[]): number => counts.reduce<number>((sum, c) => sum + (c ?? 0), 0);

/**
 * The object's table, made where it is not there yet and given the columns it lacks: recorded and
 * changed under the record's lock. A field that changed type is refused, as in Silo's own storage.
 */
async function tableFor(deps: KeptDeps, ctx: Context, silo: Silo, objectTable: string, wanted: Omit<KeptColumn, 'column'>[])
  : Promise<{ table: StoreTable; columns: KeptColumn[]; added: string[] }> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const existing = await storeTableRepo.liveForUpdate(db, silo.id, objectTable);
    if (existing === undefined) {
      const columns = wanted.map((w) => ({ ...w, column: keptColumnOf(w.name) }));
      if (new Set(columns.map((c) => c.column)).size !== columns.length) {
        throw new AppError('validation', 'two fields would share a column in the store; rename one', { code: 'import.kept_column_clash' });
      }
      const table = await storeTableRepo.insert(db, {
        id: uuidv7(), organisationId: silo.organisationId, siloId: silo.id, objectTable, tableName: keptTableOf(silo.id, objectTable), columns: columns as never,
      });
      await send(deps, ctx, silo.id, [{ op: 'create_table', table: table.tableName, columns: columns.map(asStore) }]);
      return { table, columns, added: [] };
    }
    const columns = columnsOf(existing);
    const byName = new Map(columns.map((c) => [c.name, c]));
    for (const w of wanted) {
      const had = byName.get(w.name);
      if (had !== undefined && had.type !== w.type) {
        throw new AppError('validation', `the field ${w.name} changed type; declare it under a new name`, { code: 'import.field_type_changed', details: { field: w.name } });
      }
    }
    const missing = wanted.filter((w) => !byName.has(w.name)).map((w) => ({ ...w, required: false, column: keptColumnOf(w.name) }));
    if (missing.length === 0) return { table: existing, columns, added: [] };
    const taken = new Set(columns.map((c) => c.column));
    if (missing.some((m) => taken.has(m.column)) || new Set(missing.map((m) => m.column)).size !== missing.length) {
      throw new AppError('validation', 'two fields would share a column in the store; rename one', { code: 'import.kept_column_clash' });
    }
    await send(deps, ctx, silo.id, [{ op: 'add_columns', table: existing.tableName, columns: missing.map(asStore) }]);
    const all = [...columns, ...missing];
    const table = await storeTableRepo.update(db, existing.id, { columns: all as never, version: String(BigInt(existing.version) + 1n) as never });
    return { table: table ?? existing, columns: all, added: missing.map((m) => m.name) };
  });
}

export interface KeptLoad {
  objectTable: string;
  fileId: string;
  receivedAt: string;
  definitionVersion: number;
  fields: { name: string; type: ImportFieldType; extracted: boolean }[];
  /** Each row by column name, as the loader built it: system columns, values, extraction flags. */
  rows: Record<string, unknown>[];
}

/** The file's rows in the customer's store: the table brought level, the file's earlier rows replaced, the new ones inserted. */
export async function loadKept(deps: KeptDeps, ctx: Context, silo: Silo, input: KeptLoad)
  : Promise<{ dataset: string; table: string; jobId: string; rowsLoaded: number; replayed: boolean; addedColumns: string[] }> {
  const wanted: Omit<KeptColumn, 'column'>[] = [
    ...KEPT_SYSTEM_COLUMNS,
    ...input.fields.flatMap((f): Omit<KeptColumn, 'column'>[] => [
      { name: f.name, type: f.type, required: false },
      ...(f.extracted ? [{ name: `${f.name}__method`, type: 'string' as const, required: false }, { name: `${f.name}__extraction_id`, type: 'string' as const, required: false }] : []),
    ]),
  ];
  const { table, columns, added } = await tableFor(deps, ctx, silo, input.objectTable, wanted);
  const names = new Set(wanted.map((w) => w.name));
  const used = columns.filter((c) => names.has(c.name));
  const rowRefs = input.rows.map((r) => String(r['_row_ref']));
  const operations: StoreOperation[] = [
    ...pieces(rowRefs, ROWS_PER_OPERATION).map((refs): StoreOperation => ({
      op: 'delete_file_rows', table: table.tableName, fileId: input.fileId, receivedAt: input.receivedAt,
      replacing: { definitionVersion: input.definitionVersion, rowRefs: refs },
    })),
    ...pieces(input.rows, ROWS_PER_OPERATION).map((rows): StoreOperation => ({
      op: 'insert_rows', table: table.tableName, columns: used.map(asStore),
      rows: rows.map((row) => used.map((c) => (row[c.name] === undefined ? null : row[c.name]) as never)) as never,
    })),
  ];
  if (input.rows.length === 0) operations.splice(0, operations.length, { op: 'delete_file_rows', table: table.tableName, fileId: input.fileId, receivedAt: input.receivedAt });
  await send(deps, ctx, silo.id, operations);
  const jobId = `silo_kept_${createHash('sha256').update(`${silo.organisationId}\u0000${ctx.idempotencyKey ?? uuidv7()}\u0000${table.tableName}`).digest('hex').slice(0, 40)}`;
  return { dataset: silo.rowsSchema!, table: table.tableName, jobId, rowsLoaded: input.rows.length, replayed: false, addedColumns: added };
}

async function liveTables(deps: KeptDeps, ctx: Context, silo: Silo): Promise<StoreTable[]> {
  return inTransaction(deps.databases.pool('control'), ctx.request, (db) => storeTableRepo.live(db, silo.id), { readOnly: true });
}

/** Purging a file: its rows leave every table. */
export async function purgeFileKept(deps: KeptDeps, ctx: Context, silo: Silo, fileId: string, receivedAt: string): Promise<{ tables: number; rowsDeleted: number }> {
  const tables = await liveTables(deps, ctx, silo);
  if (tables.length === 0) return { tables: 0, rowsDeleted: 0 };
  const counts = await send(deps, ctx, silo.id, tables.map((t) => ({ op: 'delete_file_rows' as const, table: t.tableName, fileId, receivedAt })));
  return { tables: tables.length, rowsDeleted: total(counts) };
}

/** The retention sweep (70.1): rows received before the cutoff leave every table. */
export async function dropExpiredKept(deps: KeptDeps, ctx: Context, silo: Silo, before: string): Promise<{ tables: number; rowsDeleted: number }> {
  const tables = await liveTables(deps, ctx, silo);
  if (tables.length === 0) return { tables: 0, rowsDeleted: 0 };
  const counts = await send(deps, ctx, silo.id, tables.map((t) => ({ op: 'delete_received_before' as const, table: t.tableName, before })));
  return { tables: tables.length, rowsDeleted: total(counts) };
}

/** Confirmed values (68.4): their method becomes certain. A field without a method column is refused. */
export async function confirmKept(deps: KeptDeps, ctx: Context, silo: Silo, input: {
  objectTable: string; fileId: string; receivedAt: string; byField: Map<string, string[]>;
}): Promise<{ rowsUpdated: number }> {
  const table = (await liveTables(deps, ctx, silo)).find((t) => t.objectTable === input.objectTable);
  const columns = new Map((table === undefined ? [] : columnsOf(table)).map((c) => [c.name, c.column]));
  const operations: StoreOperation[] = [];
  for (const [field, refs] of input.byField) {
    const column = columns.get(`${field}__method`);
    if (table === undefined || column === undefined) {
      throw new AppError('validation', `${field} carries no extraction method to confirm`, { code: 'import.not_extracted', details: { field } });
    }
    for (const piece of pieces([...new Set(refs)], ROWS_PER_OPERATION)) {
      operations.push({ op: 'set_certain', table: table.tableName, column, fileId: input.fileId, receivedAt: input.receivedAt, rowRefs: piece });
    }
  }
  if (operations.length === 0) return { rowsUpdated: 0 };
  return { rowsUpdated: total(await send(deps, ctx, silo.id, operations)) };
}

/** Tables dropped from the customer's store, their rows counted first, and recorded as dropped. */
async function dropTables(deps: KeptDeps, ctx: Context, silo: Silo, tables: StoreTable[]): Promise<number> {
  let rows = 0;
  for (const t of tables) {
    const counts = await send(deps, ctx, silo.id, [
      { op: 'delete_received_before', table: t.tableName, before: END_OF_TIME },
      { op: 'drop_table', table: t.tableName },
    ]);
    rows += counts[0] ?? 0;
    await inTransaction(deps.databases.pool('control'), ctx.request, (db) =>
      storeTableRepo.update(db, t.id, { droppedAt: new Date().toISOString(), version: String(BigInt(t.version) + 1n) as never }));
  }
  return rows;
}

/** Purge object (70.2): every row of an imported object within the Silo; its table goes. */
export async function purgeObjectKept(deps: KeptDeps, ctx: Context, silo: Silo, objectTable: string): Promise<{ table: string; rowsDeleted: number; dropped: boolean }> {
  const table = (await liveTables(deps, ctx, silo)).find((t) => t.objectTable === objectTable);
  if (table === undefined) return { table: keptTableOf(silo.id, objectTable), rowsDeleted: 0, dropped: false };
  return { table: table.tableName, rowsDeleted: await dropTables(deps, ctx, silo, [table]), dropped: true };
}

/** Purging the Silo: every table it made in the customer's schema goes. The schema is theirs, and stays. */
export async function dropAllKept(deps: KeptDeps, ctx: Context, silo: Silo): Promise<{ dataset: string; dropped: boolean }> {
  const tables = await liveTables(deps, ctx, silo);
  await dropTables(deps, ctx, silo, tables);
  return { dataset: silo.rowsSchema!, dropped: tables.length > 0 };
}
