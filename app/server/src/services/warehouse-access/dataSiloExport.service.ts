// warehouse-access: exports from the organisation's Data Silo (ENG-703; Tommy, 22 December 2026, D-16: "we can't risk
// fronting the bill at this stage but still allow the user to export their data at any stage").
//
// - What is exported: one of the organisation's own databases the person may read, read as their own engine user so the
//   engine holds their access; or the Warehouse, for a person who manages its Silo (silo.manage, as the BigQuery
//   Warehouse's export), read as the organisation's engine user. A Warehouse table holding marked data is left out and
//   named, as the organisation export leaves out what it may not carry: an object type with a marking on it, its
//   properties or its connections, and the link tables wherever any marking is held (or all of it, where the Silo
//   itself is marked). Views are not exported: their rows are their tables'. A materialised view keeps rows of its own
//   and is exported with them.
// - How: a background job in the person's session. Silo reads each table's rows in batches and writes them as Parquet
//   parts of at most EXPORT_PART_ROWS rows to Silo's own object storage, with schema.json beside them (each column's
//   engine type, rows and parts). The engine reaches nothing and holds no key. Whole numbers, floating point and
//   booleans are written as such; everything else as the engine's own text, exact.
// - Never refused by the compute allowance and not counted against it: it calls neither mustHaveCompute nor
//   recordComputeUsed.
// - The person who asked downloads each file in pieces through the gateway, checked against its SHA-256. The files are
//   kept for DATA_SILO_EXPORT_KEPT_DAYS, then removed by the sweep; the export's row stays and says so.
// - Rows are record values in flight: never logged, never in an error.

import { createHash } from 'node:crypto';
import type { DataSiloExportView } from '../../contracts/warehouse/dataSilo.contract.ts';
import { DATA_SILO_EXPORT_JOB, EXPORT_PIECE_BYTES } from '../../contracts/warehouse/dataSilo.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { objectKey, type ObjectKey, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { DataSiloExport } from '../../models/siloes/index.model.ts';
import {
  dataSiloDatabaseAccessRepo, dataSiloDatabaseRepo, dataSiloExportRepo, siloObjectTypeRepo, warehouseProjectRepo, warehouseTableRepo,
} from '../../repos/siloes/index.repo.ts';
import type { ExportEnd, ExportedFile } from '../../repos/siloes/dataSiloExport.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { engineRowsToParquet, type ExportedKind } from '../../utils/parquet.util.ts';
import { cancelMyJob, enqueueJob, type JobHandler, type JobRun } from '../jobs/jobs.service.ts';
import { exportRows, exportSession, listOwnColumns, listOwnTables } from '../warehouse-schema/generator/doris.generator.ts';
import { placeOf } from '../warehouse-schema/store.service.ts';
import { dataSiloOf, demand, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { availability, bringIntoLine, ensurePersonUser, mustBeAvailable, person } from './dataSilo.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** Rows in one Parquet part. */
export const EXPORT_PART_ROWS = 100_000;
/** How long one table may be read for. */
const READ_SECONDS = 6 * 3_600;
const PARQUET = 'application/vnd.apache.parquet';

/** How an engine column type is written: whole numbers up to 64 bits, floating point, booleans; the rest as exact text. */
export function exportedKindOf(columnType: string): ExportedKind {
  const t = columnType.toLowerCase().trim();
  if (/^(tinyint|smallint|int|integer|bigint)(\(\d+\))?$/.test(t)) return t.startsWith('tinyint(1)') ? 'boolean' : 'int64';
  if (/^(float|double)(\(.*\))?$/.test(t)) return 'double';
  if (t === 'boolean' || t === 'bool') return 'boolean';
  return 'string';
}

/** A file's name in the export: the table, then its part. */
const fileName = (f: Pick<ExportedFile, 'table' | 'part'>): string => `${f.table}-part-${String(f.part).padStart(5, '0')}.parquet`;

export const exportView = (e: DataSiloExport): DataSiloExportView => {
  const files = (e.files as unknown as ExportedFile[]) ?? [];
  return {
    id: e.id, databaseId: e.databaseId, status: e.status as DataSiloExportView['status'], jobId: e.backgroundJobId,
    files: e.removedAt !== null ? [] : files.map((f, index) => ({ index, table: f.table, part: f.part, name: fileName(f), rows: f.rows, bytes: f.bytes })),
    schema: e.schemaKey !== null && e.removedAt === null,
    leftOut: (e.leftOut as { table: string; reason: string }[]) ?? [],
    tables: e.tablesExported, rows: e.rowsExported === null ? null : Number(e.rowsExported), bytes: e.bytesExported === null ? null : Number(e.bytesExported),
    failureCode: e.failureCode, failureMessage: e.failureMessage, queuedAt: e.queuedAt, startedAt: e.startedAt, finishedAt: e.finishedAt,
    expiresAt: e.expiresAt, removedAt: e.removedAt,
  };
};

const needStore = (deps: AccessDeps): ObjectStore => {
  if (deps.store === undefined) throw new AppError('configuration', 'exports need object storage', { code: 'config.data_silo_export_storage' });
  return deps.store;
};

// ----------------------------------------------------------------------------- asking

export async function startExport(deps: AccessDeps, ctx: Context, input: { databaseId?: string | undefined }): Promise<DataSiloExportView> {
  const membershipId = person(ctx);
  needStore(deps);
  // The Warehouse: as its BigQuery export, for a person who manages its Silo.
  if (input.databaseId === undefined) await demand(deps, ctx, 'silo.manage', 'data_silo.export_not_permitted');
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    if (input.databaseId !== undefined) {
      const database = await dataSiloDatabaseRepo.findById(db, input.databaseId);
      const level = (await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).find((a) => a.databaseId === input.databaseId)?.level;
      if (database === undefined || database.status !== 'active' || level === undefined) {
        throw new AppError('not_found', 'no such database, or you have not been given access to it', { code: 'data_silo.database_not_found' });
      }
    } else if (placeOf(project) !== 'data_silo') {
      throw new AppError('conflict', 'the Warehouse is not kept in a Data Silo', { code: 'data_silo.export_not_here' });
    }
    // D-16: no compute check. An export is never refused by the allowance.
    const id = uuidv7();
    const job = await enqueueJob(db, ctx.request, { kind: DATA_SILO_EXPORT_JOB, service: 'warehouse-access', subject: { exportId: id } });
    const made = await dataSiloExportRepo.insert(db, {
      id, organisationId: ctx.request.organisationId!, membershipId, databaseId: input.databaseId ?? null, backgroundJobId: job.id,
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_export_started', resource: { type: 'data_silo_export', id },
      detail: { ...(input.databaseId === undefined ? {} : { database_id: input.databaseId }), warehouse: input.databaseId === undefined }, service: 'warehouse-access',
    });
    return made;
  });
  return exportView(row);
}

/** The person's own export: anyone else is told there is no such export. */
async function ownExport(deps: AccessDeps, ctx: Context, exportId: string): Promise<DataSiloExport> {
  const membershipId = person(ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloExportRepo.findById(db, exportId), { readOnly: true });
  if (row === undefined || row.membershipId !== membershipId) throw new AppError('not_found', 'no such export', { code: 'data_silo.export_not_found' });
  return row;
}

export async function listExports(deps: AccessDeps, ctx: Context, limit = 25): Promise<DataSiloExportView[]> {
  const membershipId = person(ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
    (await dataSiloExportRepo.listForMember(db, membershipId, limit)).map(exportView), { readOnly: true });
}

export async function readExport(deps: AccessDeps, ctx: Context, exportId: string): Promise<DataSiloExportView> {
  return exportView(await ownExport(deps, ctx, exportId));
}

export async function cancelExport(deps: AccessDeps, ctx: Context, exportId: string): Promise<DataSiloExportView> {
  const row = await ownExport(deps, ctx, exportId);
  if (row.finishedAt !== null) return exportView(row);
  if (row.backgroundJobId !== null) await cancelMyJob(deps, ctx, row.backgroundJobId);
  const now = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const found = await dataSiloExportRepo.findById(db, exportId);
    return found?.status === 'queued' ? dataSiloExportRepo.finish(db, exportId, { status: 'cancelled' }, 0) : found;
  });
  return exportView(now ?? row);
}

/** A piece of one of the export's files, or of schema.json, for the person who asked. */
export async function downloadExport(deps: AccessDeps, ctx: Context, exportId: string, query: { file: 'schema' | number; offset: number; length: number })
  : Promise<{ name: string; contentType: string; totalBytes: number; sha256: string; offset: number; content: string }> {
  const row = await ownExport(deps, ctx, exportId);
  if (row.status !== 'succeeded') throw new AppError('conflict', 'the export has not been made', { code: 'data_silo.export_not_made' });
  if (row.removedAt !== null) throw new AppError('conflict', 'the export\'s files were removed when its keeping ended: make it again', { code: 'data_silo.export_removed' });
  const store = needStore(deps);
  let key: ObjectKey;
  let name: string;
  let contentType: string;
  let totalBytes: number;
  let sha256: string;
  if (query.file === 'schema') {
    key = row.schemaKey! as ObjectKey;
    const head = await store.head('files', key);
    if (head === undefined) throw new AppError('not_found', 'the export\'s schema is missing', { code: 'data_silo.export_file_missing' });
    name = 'schema.json';
    contentType = 'application/json';
    totalBytes = head.bytes;
    sha256 = createHash('sha256').update(await store.get('files', key)).digest('hex');
  } else {
    const f = (row.files as unknown as ExportedFile[])[query.file];
    if (f === undefined) throw new AppError('not_found', 'the export has no such file', { code: 'data_silo.export_file_not_found' });
    key = f.key as ObjectKey;
    name = fileName(f);
    contentType = PARQUET;
    totalBytes = f.bytes;
    sha256 = f.sha256;
  }
  if (query.offset > totalBytes) throw new AppError('validation', 'the offset is past the end of the file', { code: 'data_silo.export_offset' });
  const end = Math.min(totalBytes, query.offset + Math.min(query.length, EXPORT_PIECE_BYTES));
  const content = end === query.offset ? Buffer.alloc(0) : await store.getRange('files', key, query.offset, end - 1);
  return { name, contentType, totalBytes, sha256, offset: query.offset, content: content.toString('base64') };
}

// ----------------------------------------------------------------------------- the job

export function exportJob(deps: AccessDeps): JobHandler {
  return {
    kind: DATA_SILO_EXPORT_JOB,
    // Its outcome shows on the page; the person who asked is told when it ends.
    run: (run) => runExport(deps, run),
    async ended(job, end, ctx) {
      const exportId = (job.subject as Record<string, unknown> | null)?.['exportId'];
      if (typeof exportId !== 'string') return;
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        const e = await dataSiloExportRepo.findById(db, exportId);
        if (e === undefined || e.finishedAt !== null) return;
        await dataSiloExportRepo.finish(db, exportId, end === 'cancelled' ? { status: 'cancelled' }
          : { status: 'failed', failureCode: 'data_silo.export_interrupted', failureMessage: 'The export was interrupted before it finished. Start it again.' }, 0);
      });
    },
  };
}

interface Source {
  user: string;
  password: string;
  database: string;
  /** The tables to export, and those left out with why. */
  tables: string[];
  leftOut: { table: string; reason: string }[];
}

/** The Warehouse's tables as the organisation's engine user reads them, less those holding marked data. */
async function warehouseSource(deps: AccessDeps, ctx: Context, project: NonNullable<Awaited<ReturnType<typeof warehouseProjectRepo.findByOrganisationId>>>): Promise<Source> {
  const engine = dataSiloOf(deps);
  const { tables, markings } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    tables: (await warehouseTableRepo.listForProject(db, project.id)).filter((t) => t.droppedAt === null),
    markings: await siloObjectTypeRepo.markingsOnHeld(db, project.siloId),
  }), { readOnly: true });
  const wholeSilo = markings.some((m) => m.objectTypeId === null);
  const markedTypes = new Set(markings.flatMap((m) => m.objectTypeId ?? []));
  const out: Source = { user: project.dataSiloDatabase!, password: engine.passwordOf(project.dataSiloDatabase!), database: project.dataSiloDatabase!, tables: [], leftOut: [] };
  for (const t of tables) {
    const marked = wholeSilo || (t.objectTypeId !== null && markedTypes.has(t.objectTypeId)) || (t.objectTypeId === null && markings.length > 0);
    if (marked) out.leftOut.push({ table: t.tableName, reason: 'It holds marked data, which an export does not carry.' });
    else out.tables.push(t.tableName);
  }
  return out;
}

async function runExport(deps: AccessDeps, run: JobRun) {
  const exportId = (run.job.subject as Record<string, unknown> | null)?.['exportId'];
  if (typeof exportId !== 'string') throw new AppError('validation', 'the job names no export', { code: 'data_silo.job_subject' });
  const ctx = run.ctx;
  const pool = deps.databases.pool('control');
  const keptDays = deps.config.dataSiloExportKeptDays;
  const { row, project, database } = await inTransaction(pool, ctx.request, async (db) => {
    const row = await dataSiloExportRepo.findById(db, exportId);
    return {
      row, project: await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!),
      database: row?.databaseId == null ? undefined : await dataSiloDatabaseRepo.findById(db, row.databaseId),
    };
  }, { readOnly: true });
  // Run once: a job taken up again after its worker was lost finds its export ended.
  if (row === undefined || row.status !== 'queued') return { exportId };
  const finish = async (end: ExportEnd) => {
    await inTransaction(pool, ctx.request, async (db) => {
      await dataSiloExportRepo.finish(db, exportId, end, keptDays);
      await recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'data_silo_export_finished', resource: { type: 'data_silo_export', id: exportId },
        detail: {
          status: end.status, ...(end.status === 'succeeded' ? { files: end.files.length, rows: end.files.reduce((n, f) => n + f.rows, 0), left_out: end.leftOut.length } : {}),
          ...(end.status === 'failed' ? { failure: end.failureCode } : {}),
        },
        service: 'warehouse-access',
      });
    });
    return { exportId };
  };
  const fail = (failureCode: string, failureMessage: string) => finish({ status: 'failed', failureCode, failureMessage });
  if (availability(deps, project) !== null) return fail('data_silo.unavailable', 'The organisation has no Data Silo to export from.');
  if (row.databaseId !== null && (database === undefined || database.status !== 'active')) return fail('data_silo.database_dropped', 'That database has been dropped.');
  const store = deps.store;
  if (store === undefined) return fail('config.data_silo_export_storage', 'Exports are not available in this Silo.');

  const engine = dataSiloOf(deps);
  let source: Source;
  if (database !== undefined) {
    const level = await inTransaction(pool, ctx.request, async (db) => (await dataSiloDatabaseAccessRepo.accessOf(db, row.membershipId)).find((a) => a.databaseId === database.id)?.level, { readOnly: true });
    if (level === undefined) return fail('data_silo.export_access', 'You no longer have access to that database.');
    const user = await ensurePersonUser(deps, ctx, project!, row.membershipId);
    await bringIntoLine(deps, ctx, row.membershipId, user);
    const [listed] = await engine.runAs({ user, password: engine.passwordOf(user) }, [listOwnTables(database.engineName)]);
    source = {
      user, password: engine.passwordOf(user), database: database.engineName, leftOut: [],
      // Views are not exported: their rows are their tables'.
      tables: listed!.rows.filter((t) => String(t['table_type']) === 'BASE TABLE').map((t) => String(t['table_name'])),
    };
  } else {
    source = await warehouseSource(deps, ctx, project!);
  }
  await inTransaction(pool, ctx.request, (db) => dataSiloExportRepo.start(db, exportId));
  await run.stage('exporting');

  const files: ExportedFile[] = [];
  const schema: Record<string, { columns: { name: string; type: string; nullable: boolean }[]; rows: number; parts: number }> = {};
  const prefix = (...parts: string[]) => objectKey.organisation(ctx.request.organisationId!, 'exports', exportId, 'data-silo', ...parts);
  try {
    const [columnRows] = await engine.runAs({ user: source.user, password: source.password }, [listOwnColumns(source.database)]);
    for (const [position, table] of source.tables.entries()) {
      if (run.signal.aborted) {
        await removeFiles(store, files.map((f) => f.key));
        return finish({ status: 'cancelled' });
      }
      const columns = columnRows!.rows.filter((c) => String(c['table_name']) === table)
        .map((c) => ({ name: String(c['column_name']), type: String(c['column_type']), nullable: String(c['is_nullable']).toUpperCase() === 'YES' }));
      const kinds = columns.map((c) => ({ name: c.name, kind: exportedKindOf(c.type) }));
      let part = 0;
      const write = async (rows: (string | null)[][]) => {
        part += 1;
        const body = engineRowsToParquet(kinds, rows);
        // Keyed by the table's place: a table's name may hold what a key may not.
        const key = prefix(`table-${String(position).padStart(5, '0')}`, `part-${String(part).padStart(5, '0')}.parquet`);
        await store.put('files', key, body, PARQUET);
        files.push({ table, part, key, rows: rows.length, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') });
      };
      const read = await engine.readAs({
        user: source.user, password: source.password, database: source.database, session: exportSession(READ_SECONDS),
        query: exportRows(source.database, table), batchRows: EXPORT_PART_ROWS,
        onBatch: async (_engineColumns, rows) => {
          if (run.signal.aborted) throw new AppError('conflict', 'the export was cancelled', { code: 'data_silo.export_cancelled' });
          await write(rows);
        },
      });
      // An empty table is still in the export, with its columns.
      if (part === 0) await write([]);
      schema[table] = { columns, rows: read.rows, parts: part };
    }
    const schemaKey = prefix('schema.json');
    await store.put('files', schemaKey, Buffer.from(JSON.stringify({
      exportedAt: new Date().toISOString(), what: row.databaseId === null ? 'warehouse' : 'database', tables: schema, leftOut: source.leftOut,
      note: 'Whole numbers, floating point and booleans are written as such; every other value as the Data Silo engine\'s own text, exactly.',
    }, null, 2)), 'application/json');
    return await finish({ status: 'succeeded', files, schemaKey, leftOut: source.leftOut });
  } catch (error) {
    await removeFiles(store, files.map((f) => f.key));
    if (run.signal.aborted || (isAppError(error) && error.code === 'data_silo.export_cancelled')) return finish({ status: 'cancelled' });
    return fail(isAppError(error) && error.code.startsWith('data_silo.') ? error.code : 'data_silo.export_failed',
      'The export could not be finished: nothing was kept. Start it again; if it fails again, tell Silo support.');
  }
}

async function removeFiles(store: ObjectStore, keys: readonly string[]): Promise<void> {
  for (const key of keys) await store.delete('files', key as ObjectKey).catch(() => undefined);
}

// ----------------------------------------------------------------------------- keeping

/** Exports past their keeping: their files removed, their rows kept saying so. How many. */
export async function sweepExports(deps: Pick<AccessDeps, 'databases' | 'store'>, now: Date = new Date()): Promise<number> {
  if (deps.store === undefined) return 0;
  const pool = deps.databases.pool('control');
  const due = await inTransaction(pool, {}, (db) => dataSiloExportRepo.expiredAcross(db, now.toISOString(), 200), { readOnly: true });
  for (const { organisationId, id } of due) {
    const row = await inTransaction(pool, { organisationId }, (db) => dataSiloExportRepo.findById(db, id), { readOnly: true });
    if (row === undefined) continue;
    await removeFiles(deps.store, [...(row.files as unknown as ExportedFile[]).map((f) => f.key), ...(row.schemaKey === null ? [] : [row.schemaKey])]);
    await inTransaction(pool, { organisationId }, (db) => dataSiloExportRepo.markRemoved(db, id));
  }
  return due.length;
}
