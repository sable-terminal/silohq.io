// A Warehouse kept in a Data Silo (docs/siloDataSilo.doc.md, ENG-672): the third backend of the
// Warehouse store (store.service.ts), beside Silo's BigQuery and the organisation's own database.
// Every statement is the warehouse generator's (generator/doris.generator.ts), run by the Data
// Silo adapter (infra/doris.infra.ts) as a prepared statement with every value bound.
//
// The services above read the same rows from it as from BigQuery:
// - values come back as BigQuery's TO_JSON_STRING renders them, rendered here from the engine's
//   values: a NUMERIC as its digits without trailing zeros, a TIMESTAMP as UTC ISO text, a null as
//   null, JSON and lists of strings as compact JSON text;
// - an aggregate's groups are ordered by state and then by each key's JSON text, as BigQuery orders
//   them; the read service asks for a few more groups than it shows, so the order never changes an
//   answer;
// - a read the engine would answer with more rows than the adapter allows says so (undefined) where
//   the store's contract allows it, and is refused elsewhere.
//
// Every table is made in the organisation's database, which names the organisation's storage vault.
// After making one, the store reads the vault the engine put it in and drops it if it is another's
// (a table made LIKE another takes the other's vault; one made in a database without a vault is
// refused by the engine).
//
// Large writes go as bulk loads (ENG-679) where the adapter offers them: an append straight into its
// table; a merge (current rows, the Action ledger) into a staging table in the organisation's database,
// then one MERGE from it, so it keeps the same rules as the statement path (columns not named left as
// they were, a ledger row inserted once). The staging table is counted before the merge, so a load the
// engine has committed but not yet shown is waited for, never merged short. Small writes stay statements:
// a load's table and transaction cost more than they save below a few thousand rows.
//
// Values are record values in flight: never logged, never in an error.

import { randomBytes } from 'node:crypto';
import type { DataSiloEngine, DataSiloPlacement, DorisAdapter } from '../../infra/doris.infra.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import type { WarehouseProject } from '../../models/siloes/index.model.ts';
import { entitlementRepo } from '../../repos/billing/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import {
  addColumns, aggregateCurrent, alterGuard, alterWorkloadGroup, changesAfter, changesBetween, clearLedgerValues, columnTypeOf, countHistoryBefore, countRows,
  alterPersonBounds, createGuard, createPersonBounds, createStage, createTable, createUser, createWorkloadGroup, dropUser, dropWorkloadGroup, ENGINE_GUARDS,
  grantComputeGroup, grantDatabase, grantVault,
  bindValue, grantWorkloadGroup, mergeCurrentFrom, mergeLedgerFrom, setDefaultWorkloadGroup, setUserPassword, showTablets,
  deleteHistoryBefore, dropColumns, dropTable, insertRows, listTables, mergeCurrent, mergeLedger, presentKeys, readAsOfCurrent, readCurrent,
  listWorkloadGroups, setFrontendsConfig, showCreateTable, showFrontendConfig, tableColumns, truncateTable, type DorisRef,
} from './generator/doris.generator.ts';
import { HASHES_COLUMN, HISTORY_COLUMNS, ID_COLUMN, LEDGER_COLUMNS, LINK_COLUMNS, type Column, type ColumnType } from './generator/warehouse.generator.ts';
import type { WarehouseRow, WarehouseStore } from './store.service.ts';

/** The organisation's Data Silo: its database, and the storage vault that database keeps its tables in. */
export interface DataSiloRef extends DorisRef {
  vault: string;
}

/** Values one statement binds (the protocol allows 65,535), and ids one IN list carries. */
const VALUES_PER_STATEMENT = 20_000;
const IDS_PER_LIST = 1_000;

function pieces<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const rowsPer = (columns: number): number => Math.max(1, Math.floor(VALUES_PER_STATEMENT / Math.max(1, columns)));

/** Bulk loads (ENG-679): from how many rows a write is loaded, and how many rows one load carries. */
export interface DataSiloStoreOptions {
  bulkRows?: number | undefined;
  rowsPerLoad?: number | undefined;
}
export const BULK_ROWS = 5_000;
const ROWS_PER_LOAD = 100_000;
/** How long a merge waits for staged rows the engine committed but has not yet shown. */
const STAGE_VISIBLE_MS = 30_000;
/** A staging table's name: never a Warehouse table's (those are object types' and links' names). */
const STAGE_PREFIX = 'silo_stage_';

// ----------------------------------------------------------------------------- values loaded (ENG-679)

/**
 * Rows as a bulk load carries them: one JSON object per line, each value as the generator binds it
 * (bindValue) and as the engine then reads it for its column, matching the cast a statement binds it
 * with (checked value by value on 4.2.0, 20 December 2026). Text, numbers, dates and times go as JSON
 * strings for the engine to read as the column's type; a JSON value goes as its text, which the engine
 * parses (a JSON string as an object would be read as the string's content). JSON.stringify escapes
 * every line break, so a value never starts a line. Lines of data, not SQL: the generator renders the
 * statements.
 */
export function loadLines(columns: readonly Column[], rows: readonly Record<string, unknown>[]): string {
  const keys = columns.map((c) => `${JSON.stringify(c.name)}:`);
  return rows.map((row) => `{${columns.map((c, i) => `${keys[i]}${loadValue(bindValue(row[c.name], c.type), c.type)}`).join(',')}}`).join('\n');
}

function loadValue(value: unknown, type: ColumnType): string {
  if (value === null || value === undefined) return 'null';
  if (type === 'BOOL') return value === true ? 'true' : 'false';
  return JSON.stringify(String(value));
}

// ----------------------------------------------------------------------------- values read back

/** A decimal's digits as BigQuery renders a NUMERIC: no trailing zeros, no bare point. */
export function decimalDigits(text: string): string {
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (match === null) return text;
  const [, sign, whole, fraction = ''] = match;
  const kept = fraction.replace(/0+$/, '');
  const digits = kept === '' ? whole! : `${whole}.${kept}`;
  return /^0(?:\.0*)?$/.test(digits) ? '0' : `${sign}${digits}`;
}

/** A DATETIME(6) the engine holds (UTC) as ISO text, as BigQuery renders a TIMESTAMP: fraction without trailing zeros. */
export function isoTimestamp(value: unknown): string {
  const text = String(value).trim();
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?/.exec(text);
  if (match === null) return text;
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  return `${match[1]}T${match[2]}${fraction === '' ? '' : `.${fraction}`}Z`;
}

const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 'true';

/**
 * A value read back from the engine, as BigQuery's TO_JSON_STRING renders it. The client hands a JSON
 * column back already parsed (a JSON string as a plain string); a value the statement cast to text
 * (an aggregate's JSON key) is still JSON text, and says so.
 */
export function jsonOf(value: unknown, type: ColumnType | undefined, asText = false): string {
  if (value === null || value === undefined) return 'null';
  switch (type) {
    case 'STRING': return JSON.stringify(String(value));
    case 'INT64': return String(value);
    case 'NUMERIC': return decimalDigits(String(value));
    case 'BOOL': return truthy(value) ? 'true' : 'false';
    case 'DATE': return JSON.stringify(String(value).slice(0, 10));
    case 'TIMESTAMP': return JSON.stringify(isoTimestamp(value));
    case 'JSON': case 'ARRAY<STRING>': return asText && typeof value === 'string' ? JSON.stringify(JSON.parse(value)) : JSON.stringify(value);
    default: return JSON.stringify(value);
  }
}

const flag = (value: unknown): boolean | null => (value === null || value === undefined ? null : truthy(value));

/** The storage vault the engine's own text of a table names. */
export function vaultOf(createText: string): string | undefined {
  return /"storage_vault_name"\s*=\s*"([^"]+)"/.exec(createText)?.[1];
}

const tooMany = (error: unknown): boolean => isAppError(error) && error.code === 'data_silo.rows_bound';

// ----------------------------------------------------------------------------- the engine's guards

/** The engine's own guards (ENG-675), made or kept current: run whenever a Data Silo is provisioned. */
export async function ensureEngineGuards(doris: DorisAdapter): Promise<void> {
  for (const guard of ENGINE_GUARDS) {
    try {
      await doris.run(createGuard(guard));
    } catch (error) {
      if (!(isAppError(error) && error.code === 'data_silo.exists')) throw error;
      await doris.run(alterGuard(guard));
    }
  }
  await ensurePersonBounds(doris);
}

/** The bounds of a person's own statements (ENG-696), made or kept current; bound to each person's user as it is made. */
export async function ensurePersonBounds(doris: DorisAdapter): Promise<void> {
  try {
    await doris.run(createPersonBounds());
  } catch (error) {
    if (!(isAppError(error) && error.code === 'data_silo.exists')) throw error;
    await doris.run(alterPersonBounds());
  }
}

// ----------------------------------------------------------------------------- an organisation's access

// ----------------------------------------------------------------------------- the organisation's share of compute (ENG-676, ENG-692)

/**
 * Where an organisation runs (Tommy, 22 December 2026, D-20). Each workload group costs every backend at least 30 threads
 * and about 1.7 MB (84 threads and ~5 MB as the engine makes one; a 4 GB backend failed at about 250), so in a shared
 * (commercial) cell organisations share their plan's group: Pilot, Business or Enterprise, from the source of the
 * entitlement in force. Silo staff may give one its own. In a dedicated cell, VPC-linked or not, and on site, each has its
 * own, named as its database.
 */
export const DATA_SILO_PLANS = ['pilot', 'business', 'enterprise'] as const;
export type DataSiloPlan = (typeof DATA_SILO_PLANS)[number];

/** An organisation's plan from its entitlement's source: a pilot, the Business subscription, or Enterprise (a contract, or sovereign terms). None reads as a pilot. */
export function planOf(source: string | undefined): DataSiloPlan {
  return source === 'subscription' ? 'business' : source === 'contract' || source === 'sovereign_terms' ? 'enterprise' : 'pilot';
}

/** A plan's shared group. */
export const planGroupOf = (plan: DataSiloPlan): string => `ds_plan_${plan}`;

/** The group an organisation runs in: its own where the cell is not shared or staff gave it one; otherwise its plan's. */
export function groupFor(placement: Pick<DataSiloPlacement, 'shared'>, organisation: { database: string; ownGroup: boolean; plan: DataSiloPlan }): string {
  return !placement.shared || organisation.ownGroup ? organisation.database : planGroupOf(organisation.plan);
}

/** The group an organisation's Data Silo should run in now, read in its own context: its plan from the entitlement in force. */
export async function desiredGroupOf(db: Queryable, engine: Pick<DataSiloEngine, 'placement'>, project: Pick<WarehouseProject, 'organisationId' | 'dataSiloDatabase' | 'dataSiloOwnGroup'>)
  : Promise<string> {
  const entitlement = await entitlementRepo.findOpen(db, project.organisationId);
  return groupFor(engine.placement, { database: project.dataSiloDatabase!, ownGroup: project.dataSiloOwnGroup, plan: planOf(entitlement?.source) });
}

/** Whether a group is an organisation's own (named as its database), not a plan's. */
export const isOwnGroup = (group: string): boolean => !group.startsWith('ds_plan_');

/**
 * Room for a group in the engine: none where it already holds as many as Silo lets it (placement.maxGroups); otherwise the
 * engine's own limit raised to that where it is lower. The engine's limit returns to fe.conf's on a frontend restart, so
 * it is checked each time a group is made.
 */
export async function ensureGroupRoom(engine: DataSiloEngine, group: string): Promise<void> {
  const groups = (await engine.admin.run(listWorkloadGroups())).rows.map((r) => String(r['name']));
  if (groups.includes(group)) return;
  if (groups.length >= engine.placement.maxGroups) {
    throw new AppError('capacity', 'the Data Silo engine holds as many workload groups as it is set to: give no more organisations a group of their own here',
      { code: 'data_silo.groups_full', details: { groups: groups.length, max: engine.placement.maxGroups } });
  }
  const limit = Number((await engine.admin.run(showFrontendConfig('workload_group_max_num'))).rows[0]?.['Value'] ?? 0);
  // The engine refuses a group that would bring it to its limit: one more than Silo's own most.
  if (limit <= engine.placement.maxGroups) await engine.admin.run(setFrontendsConfig('workload_group_max_num', String(engine.placement.maxGroups + 1)));
}

/**
 * The organisation's own engine user (ENG-676), named as its database: everything in that database and nothing outside it,
 * its own vault, the cell's compute group, and its workload group (D-20: its own or its plan's) as its default. Made by the
 * administrator, kept current when run again (its password, the group's limits).
 */
export async function ensureOrganisationAccess(engine: DataSiloEngine, ref: DataSiloRef, group: string): Promise<void> {
  const admin = engine.admin;
  const user = ref.database;
  await admin.run(createUser(user, engine.passwordOf(user)));
  await admin.run(setUserPassword(user, engine.passwordOf(user)));
  await admin.run(grantDatabase(user, ref));
  await admin.run(grantVault(user, ref.vault));
  await admin.run(grantComputeGroup(user, engine.computeGroup));
  await ensureGroupRoom(engine, group);
  await admin.run(createWorkloadGroup(group, engine.computeGroup, engine.placement.limits));
  await admin.run(alterWorkloadGroup(group, engine.computeGroup, engine.placement.limits));
  await admin.run(grantWorkloadGroup(user, group));
  await admin.run(setDefaultWorkloadGroup(user, group));
}

/** The organisation's user and workload group, gone (its purge, after its database). */
export async function removeOrganisationAccess(engine: DataSiloEngine, ref: DorisRef): Promise<void> {
  await engine.admin.run(dropUser(ref.database));
  await engine.admin.run(dropWorkloadGroup(ref.database, engine.computeGroup));
}

// ----------------------------------------------------------------------------- metering

/**
 * The bytes a Data Silo is billed for (ENG-677; decision 1, 20 December 2026): stored table data after
 * compression, before Silo's replicas and backups. The sum over every table in the organisation's
 * database of each tablet's data size, in object storage and on local disk; read as the administrator.
 * The engine's own summaries (SHOW DATA, information_schema.tables) still read 0 when this is exact
 * (checked on 4.2.0, 20 December 2026), so they are not used.
 */
export async function billableBytes(admin: DorisAdapter, ref: DorisRef): Promise<bigint> {
  let total = 0n;
  for (const t of (await admin.run(listTables(ref))).rows) {
    for (const tablet of (await admin.run(showTablets(ref, String(t['name'])))).rows) {
      total += BigInt(String(tablet['RemoteDataSize'] ?? 0)) + BigInt(String(tablet['LocalDataSize'] ?? 0));
    }
  }
  return total;
}

// ----------------------------------------------------------------------------- the store

export function dataSiloStore(doris: DorisAdapter, ref: DataSiloRef, options: DataSiloStoreOptions = {}): WarehouseStore {
  const run = (s: Parameters<DorisAdapter['run']>[0]) => doris.run(s);
  const known = new Map<string, Map<string, ColumnType | undefined>>();
  const bulkRows = Math.max(1, options.bulkRows ?? BULK_ROWS);
  const rowsPerLoad = Math.max(1, options.rowsPerLoad ?? ROWS_PER_LOAD);
  const bulk = (rows: readonly unknown[]): boolean => doris.load !== undefined && rows.length >= bulkRows;

  /** Rows loaded into a table, a load per piece. */
  async function load(table: string, columns: readonly Column[], rows: readonly WarehouseRow[]): Promise<void> {
    const names = columns.map((c) => c.name);
    for (const piece of pieces(rows, rowsPerLoad)) {
      await doris.load!({ database: ref.database, table, columns: names, lines: loadLines(columns, piece), rows: piece.length });
    }
  }

  /** The vault the engine put a table in: the organisation's, or the table goes. */
  async function checkVault(table: string): Promise<void> {
    // The engine answers with two columns, the table's name and its text.
    const shown = (await run(showCreateTable(ref, table))).rows[0];
    const text = String(Object.values(shown ?? {})[1] ?? '');
    if (vaultOf(text) !== ref.vault) {
      await run(dropTable(ref, table));
      throw new AppError('integrity', 'the Data Silo made a table outside the organisation\'s storage vault, and removed it', {
        code: 'data_silo.wrong_vault', details: { table },
      });
    }
  }

  /** Rows loaded into a staging table, then merged by the statement given its name; the stage dropped after. */
  async function staged(columns: readonly Column[], rows: readonly WarehouseRow[], merge: (stage: string) => Parameters<DorisAdapter['run']>[0]): Promise<number> {
    const stage = `${STAGE_PREFIX}${randomBytes(8).toString('hex')}`;
    await run(createStage(ref, stage, columns));
    try {
      await checkVault(stage);
      await load(stage, columns, rows);
      const deadline = Date.now() + STAGE_VISIBLE_MS;
      for (;;) {
        const seen = Number((await run(countRows(ref, stage))).rows[0]?.['n'] ?? 0);
        if (seen === rows.length) break;
        if (seen > rows.length || Date.now() > deadline) {
          throw new AppError('integrity', 'the Data Silo staged a different number of rows than it loaded', {
            code: 'data_silo.stage_count', details: { loaded: rows.length, seen },
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return (await run(merge(stage))).affectedRows;
    } finally {
      // A stage left behind by a failed drop holds no one else's rows and goes with the next purge.
      await run(dropTable(ref, stage)).catch(() => undefined);
    }
  }

  async function columnsOf(table: string): Promise<Map<string, ColumnType | undefined> | undefined> {
    const had = known.get(table);
    if (had !== undefined) return had;
    const rows = (await run(tableColumns(ref, table))).rows;
    if (rows.length === 0) return undefined;
    const found = new Map(rows.map((r) => [String(r['name']), columnTypeOf(r['comment'])]));
    known.set(table, found);
    return found;
  }
  async function typesOf(table: string): Promise<Map<string, ColumnType | undefined>> {
    const found = await columnsOf(table);
    if (found === undefined) throw new AppError('not_found', `the Data Silo has no table ${table}`, { code: 'warehouse.table_missing', details: { table } });
    return found;
  }

  /** Each value column of a row read back, as JSON text; the id as it is. */
  const rendered = (row: Record<string, unknown>, types: Map<string, ColumnType | undefined>, names: readonly string[]): WarehouseRow =>
    Object.fromEntries(names.map((n) => [n, n === ID_COLUMN.name ? row[n] : jsonOf(row[n], types.get(n))]));

  async function append(table: string, columns: readonly Column[], rows: readonly WarehouseRow[], batch = rowsPer(columns.length)): Promise<void> {
    if (bulk(rows)) return load(table, columns, rows);
    for (const piece of pieces(rows, Math.min(batch, rowsPer(columns.length)))) await run(insertRows(ref, table, columns, piece));
  }

  return {
    kept: false,

    columns: (table) => columnsOf(table),

    async createTable(table, columns) {
      await run(createTable(ref, table, columns));
      known.delete(table);
      await checkVault(table);
    },

    async addColumns(table, columns) {
      const had = await typesOf(table);
      const missing = columns.filter((c) => !had.has(c.name));
      if (missing.length === 0) return;
      await run(addColumns(ref, table, missing));
      known.delete(table);
    },

    async dropColumns(table, names) {
      const had = await columnsOf(table);
      const going = names.filter((n) => had?.has(n) === true);
      if (going.length === 0) return;
      await run(dropColumns(ref, table, going));
      known.delete(table);
    },

    async mergeCurrent(table, columns, rows) {
      if (bulk(rows)) {
        await staged(columns, rows, (stage) => mergeCurrentFrom(ref, table, columns, stage));
        return 0;
      }
      for (const piece of pieces(rows, rowsPer(columns.length))) await run(mergeCurrent(ref, table, columns, piece));
      return 0;
    },

    async insertHistory(table, rows) {
      if (rows.length > 0) await append(table, HISTORY_COLUMNS, rows);
      return 0;
    },

    async replaceLinks(table, rows, batchRows) {
      await run(truncateTable(ref, table));
      if (rows.length > 0) await append(table, LINK_COLUMNS, rows, batchRows);
    },

    async truncate(table) {
      const n = Number((await run(countRows(ref, table))).rows[0]?.['n'] ?? 0);
      await run(truncateTable(ref, table));
      return n;
    },

    async readCurrent(table, valueColumns, ids) {
      const types = await typesOf(table);
      const names = [ID_COLUMN.name, HASHES_COLUMN.name, ...valueColumns];
      const out: WarehouseRow[] = [];
      for (const piece of pieces(ids, IDS_PER_LIST)) {
        for (const row of (await run(readCurrent(ref, table, valueColumns, piece))).rows) out.push(rendered(row, types, names));
      }
      return { rows: out, bytes: 0 };
    },

    async countRows(table) {
      return { n: Number((await run(countRows(ref, table))).rows[0]?.['n'] ?? 0), bytes: 0 };
    },

    async presentKeys(table, ids) {
      const found = new Set<string>();
      for (const piece of pieces(ids, IDS_PER_LIST)) {
        for (const row of (await run(presentKeys(ref, table, piece))).rows) found.add(String(row[ID_COLUMN.name]));
      }
      return found;
    },

    async deleteHistoryBefore(table, before) {
      // The engine reports no count for a delete on an appended table: counted first.
      const n = Number((await run(countHistoryBefore(ref, table, before))).rows[0]?.['n'] ?? 0);
      if (n > 0) await run(deleteHistoryBefore(ref, table, before));
      return n;
    },

    async mergeLedger(rows) {
      if (bulk(rows)) return staged(LEDGER_COLUMNS, rows, (stage) => mergeLedgerFrom(ref, stage));
      let added = 0;
      for (const piece of pieces(rows, rowsPer(LEDGER_COLUMNS.length))) added += (await run(mergeLedger(ref, piece))).affectedRows;
      return added;
    },

    async clearLedgerValues(column, receiptIds) {
      let cleared = 0;
      for (const piece of pieces(receiptIds, IDS_PER_LIST)) cleared += (await run(clearLedgerValues(ref, column, piece))).affectedRows;
      return cleared;
    },

    async readAsOfCurrent(table, columns, asOf, limit) {
      const types = await typesOf(table);
      return (await run(readAsOfCurrent(ref, table, columns, asOf, limit))).rows.map((row) => Object.fromEntries([
        [ID_COLUMN.name, row[ID_COLUMN.name]],
        ...columns.flatMap((c) => [[c, jsonOf(row[c], types.get(c))], [`${c}__disputed`, flag(row[`${c}__disputed`])]]),
      ]));
    },

    async changesAfter(historyTable, properties, asOf, ids) {
      if (properties.length === 0 || ids.length === 0) return [];
      const out: WarehouseRow[] = [];
      try {
        for (const piece of pieces(ids, IDS_PER_LIST)) {
          for (const props of pieces(properties, IDS_PER_LIST)) {
            for (const row of (await run(changesAfter(ref, historyTable, props, asOf, piece))).rows) {
              out.push({ [ID_COLUMN.name]: row[ID_COLUMN.name], property: row['property'], previous_value: jsonOf(row['previous_value'], 'JSON') });
            }
          }
        }
      } catch (error) {
        if (tooMany(error)) return undefined;
        throw error;
      }
      return out;
    },

    async changesBetween(historyTable, properties, from, to, ids, limit) {
      if (properties.length === 0 || ids.length === 0) return [];
      const out: Record<string, unknown>[] = [];
      // Each piece reads at most limit rows in order; together, the first limit.
      for (const piece of pieces(ids, IDS_PER_LIST)) {
        for (const props of pieces(properties, IDS_PER_LIST)) out.push(...(await run(changesBetween(ref, historyTable, props, from, to, piece, limit))).rows);
      }
      const at = (r: Record<string, unknown>) => isoTimestamp(r['observed_at']);
      return out.sort((a, b) => byText(a[ID_COLUMN.name], b[ID_COLUMN.name]) || byText(a['property'], b['property']) || byText(at(a), at(b)))
        .slice(0, limit).map((row) => ({
          [ID_COLUMN.name]: row[ID_COLUMN.name], property: row['property'], observed_at: at(row),
          previous_value: jsonOf(row['previous_value'], 'JSON'), new_value: jsonOf(row['new_value'], 'JSON'),
        }));
    },

    async aggregateCurrent(table, input, across) {
      const types = await typesOf(table);
      const targetTypes = across === undefined ? undefined : await typesOf(across.targetTable);
      const typeOf = (c: string) => types.get(c);
      let rows: Record<string, unknown>[];
      try {
        rows = (await run(aggregateCurrent(ref, table, { ...input, typeOf },
          across === undefined ? undefined : { ...across, typeOf: (c) => targetTypes!.get(c) }))).rows;
      } catch (error) {
        if (tooMany(error)) return undefined;
        throw error;
      }
      const out = rows.map((row): WarehouseRow => {
        const state = String(row['_state']);
        const o: WarehouseRow = { _state: state, _rows: Number(row['_rows'] ?? 0) };
        input.groupBy.forEach((c, i) => { o[`_k${i}`] = state === 'ok' ? jsonOf(row[`_k${i}`], typeOf(c), true) : 'null'; });
        input.measures.forEach((m, i) => {
          if (m.column === null) return;
          o[`_m${i}_n`] = Number(row[`_m${i}_n`] ?? 0);
          if (m.fn === 'count') return;
          o[`_m${i}`] = m.fn === 'count_distinct' ? Number(row[`_m${i}`] ?? 0) : jsonOf(row[`_m${i}`], typeOf(m.column));
        });
        input.counted.forEach((_, i) => { o[`_v${i}`] = Number(row[`_v${i}`] ?? 0); o[`_w${i}`] = Number(row[`_w${i}`] ?? 0); });
        across?.measures.forEach((m, i) => {
          if (m.column === null) { o[`_l${i}`] = row[`_l${i}`] === null || row[`_l${i}`] === undefined ? null : Number(row[`_l${i}`]); return; }
          const all = row[`_l${i}_all`];
          o[`_l${i}_all`] = all === null || all === undefined ? null : Number(all);
          o[`_l${i}_n`] = row[`_l${i}_n`] === null || row[`_l${i}_n`] === undefined ? null : Number(row[`_l${i}_n`]);
          if (m.fn === 'count') return;
          const value = row[`_l${i}`];
          o[`_l${i}`] = m.fn === 'count_distinct' ? (value === null || value === undefined ? null : Number(value)) : jsonOf(value, targetTypes!.get(m.column));
        });
        return o;
      });
      // BigQuery's order: state, then each key's JSON text.
      return out.sort((a, b) => byText(a['_state'], b['_state'])
        || input.groupBy.reduce((d, _, i) => d || byText(a[`_k${i}`], b[`_k${i}`]), 0));
    },

    async dropAll() {
      const tables = (await run(listTables(ref))).rows.map((r) => String(r['name']));
      for (const t of tables) await run(dropTable(ref, t));
      known.clear();
      return tables.length;
    },
  };
}

const byText = (a: unknown, b: unknown): number => {
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

