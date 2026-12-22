// warehouse-access: files loaded into the organisation's own tables in its Data Silo (ENG-688; Data Silo 13.2,
// docs/siloDataSilo.doc.md).
//
// - A file comes from the page (uploaded with the request, kept in object storage until it is loaded), from Files (as
//   the person may open it), or from a bucket connection the person may read (a key, or a prefix ending * for every
//   file under it), through connect-runtime: the credential service places the login, so no key reaches the engine,
//   and the engine never reaches outside the cell (ENG-696). A marked file or connection is refused: its marking could
//   not be kept in the organisation's databases until 13.7.
// - A preview reads the first rows: CSV (RFC 4180, its separator found where not given), JSON (a line each, or an
//   array), Parquet (its footer and first rows, read in ranges); each column's type is the one its values all fit.
// - The load is a background job in the person's session, as their own engine user, so the engine enforces their
//   write access: every file streamed into a staging table like the target (strict: a value the engine cannot read as
//   its column's type rejects the row), then the staged rows into the target in one transaction. A load lands whole or
//   not at all: beyond the share of rows the person allowed to be rejected (none by default), nothing reaches the
//   table, a table the load made goes again, and the engine's reasons are kept for the person, quoting each line.
// - A file's bytes and rows are record values in flight: never logged, never in an error.

import { readConnectionBucket, type BucketOperation } from '../../contracts/connect-runtime/connectionBucket.contract.ts';
import { downloadFile, getFile } from '../../contracts/files/file.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import type {
  DataSiloLoadView, LoadFormat, LoadPreview, LoadSource,
} from '../../contracts/warehouse/dataSilo.contract.ts';
import { DATA_SILO_LOAD_JOB, LOAD_UPLOAD_MAX_BYTES } from '../../contracts/warehouse/dataSilo.contract.ts';
import type { DorisFileLoad } from '../../infra/doris.infra.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { objectKey, type ObjectKey } from '../../infra/objectStorage.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { DataSiloLoad } from '../../models/siloes/index.model.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { dataSiloDatabaseAccessRepo, dataSiloDatabaseRepo, dataSiloLoadRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { parseDelimitedRecords, type Delimiter } from '../../utils/delimited.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { cancelMyJob, enqueueJob, type JobHandler, type JobRun } from '../jobs/jobs.service.ts';
import {
  createLoadedTable, createLoadStage, dropOwnTable, insertFromStage, KEYABLE_TYPES, listOwnColumns, listOwnTables, type LoadedType,
} from '../warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { availability, bringIntoLine, ensurePersonUser, mustBeAvailable, mustBeEngineTables, person } from './dataSilo.service.ts';
import { mustHaveCompute, recordComputeUsed } from './dataSiloCompute.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** What a preview reads of a text file; the rows shown. */
const PREVIEW_BYTES = 256 * 1024;
const PREVIEW_ROWS = 20;
/** A bucket prefix names at most this many files. */
const PREFIX_FILES = 1_000;
/** Each read of a bucket's file: under connect-runtime's part. */
const READ_PART = 16 * 1024 * 1024;

// ----------------------------------------------------------------------------- a source's files

/** One file of a load's source: its name, its size, and its bytes in ranges. */
interface SourceFile {
  name: string;
  bytes: number;
  read(start: number, end: number): Promise<Buffer>;
}

const fromBuffer = (name: string, bytes: Buffer): SourceFile => ({ name, bytes: bytes.length, read: async (start, end) => bytes.subarray(start, end + 1) });

const stagedKey = (organisationId: string, loadId: string): ObjectKey => objectKey.organisation(organisationId, 'data-silo-loads', loadId);

function needStore(deps: AccessDeps): NonNullable<AccessDeps['store']> {
  if (deps.store === undefined) throw new AppError('configuration', 'an uploaded file is kept in object storage until it is loaded', { code: 'config.data_silo_load_storage' });
  return deps.store;
}

/** A marking on what is loaded could not be kept in the organisation's databases: refused, saying so. */
const marked = () => new AppError('forbidden', 'marked data cannot be loaded into your own databases: its marking could not be kept there', { code: 'data_silo.load_marked' });

/**
 * The connection, as the person may read it, unmarked. absent: for a person who is not here (a stream's owner, before
 * each batch), decided as their access is now without a session (ENG-688, D-1).
 */
export async function mayReadConnection(deps: AccessDeps, ctx: Context, connectionId: string, absent = false): Promise<void> {
  const answer = await deps.services.call(resolveAccess, {
    body: { connections: [connectionId], ...(absent ? { asMembershipId: ctx.request.membershipId! } : {}) },
  }, { request: absent ? { organisationId: ctx.request.organisationId! } : ctx.request, correlationId: ctx.correlationId });
  const access = answer.decision === 'allow' ? answer.connections.find((c) => c.id === connectionId)?.access ?? 'none' : 'none';
  if (access === 'none') throw new AppError('not_found', 'no such connection, or you have not been given access to it', { code: 'data_silo.load_connection' });
  const markings = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => resourceMarkingRepo.markingsFor(db, 'connection', [connectionId]), { readOnly: true });
  if (markings.length > 0) throw marked();
}

/** A bucket path: one file's key, or a prefix ending * for every file under it. */
async function bucketFiles(deps: AccessDeps, ctx: Context, connectionId: string, path: string): Promise<SourceFile[]> {
  const call = (operation: BucketOperation) => deps.services.call(readConnectionBucket,
    { params: { connectionId }, body: { operation } }, { request: ctx.request, correlationId: ctx.correlationId });
  const reader = (name: string, bytes: number): SourceFile => ({
    name, bytes,
    async read(start, end) {
      const answer = await call({ op: 'get_range', path: name, start, end });
      if (answer.op !== 'get_range') throw new AppError('upstream', 'the bucket answered a read with something else', { code: 'data_silo.load_bucket' });
      return Buffer.from(answer.contentBase64, 'base64');
    },
  });
  if (path.endsWith('*')) {
    const answer = await call({ op: 'list', prefix: path.slice(0, -1), limit: PREFIX_FILES });
    if (answer.op !== 'list') throw new AppError('upstream', 'the bucket answered a listing with something else', { code: 'data_silo.load_bucket' });
    // Folders' own entries hold nothing.
    return answer.files.filter((f) => !f.path.endsWith('/') && f.bytes > 0).map((f) => reader(f.path, f.bytes));
  }
  const answer = await call({ op: 'head', path });
  if (answer.op !== 'head' || answer.bytes === null) throw new AppError('not_found', 'there is no file at that path in the bucket', { code: 'data_silo.load_no_file' });
  return [reader(path, answer.bytes)];
}

/** The files a source names, read as the person may read them. */
async function filesOf(deps: AccessDeps, ctx: Context, source: LoadSource | StoredSource): Promise<SourceFile[]> {
  switch (source.kind) {
    case 'upload': {
      if ('contentBase64' in source) {
        const bytes = Buffer.from(source.contentBase64, 'base64');
        if (bytes.length > LOAD_UPLOAD_MAX_BYTES) throw new AppError('validation', 'a file uploaded here is at most 48 MiB: load a larger one from a bucket', { code: 'data_silo.load_too_large' });
        return [fromBuffer(source.name, bytes)];
      }
      return [fromBuffer(source.name, await needStore(deps).get('files', source.stagedKey as ObjectKey))];
    }
    case 'file': {
      const call = { request: ctx.request, correlationId: ctx.correlationId };
      const file = await deps.services.call(getFile, { params: { fileId: source.fileId } }, call);
      if (file.markings.length > 0) throw marked();
      const content = await deps.services.call(downloadFile, { params: { fileId: source.fileId } }, call);
      return [fromBuffer(content.name, Buffer.from(content.content, 'base64'))];
    }
    case 'bucket': {
      await mayReadConnection(deps, ctx, source.connectionId);
      const files = await bucketFiles(deps, ctx, source.connectionId, source.path);
      if (files.length === 0) throw new AppError('not_found', 'there are no files under that prefix in the bucket', { code: 'data_silo.load_no_file' });
      return files;
    }
  }
}

/** A source as a load keeps it: an upload by where its bytes wait. */
type StoredSource = { kind: 'upload'; name: string; stagedKey: string } | { kind: 'file'; fileId: string } | { kind: 'bucket'; connectionId: string; path: string };

// ----------------------------------------------------------------------------- reading a file's first rows

/** The format a file is in: as asked, or from its name, then its first bytes. */
export function formatOf(name: string, head: Buffer, asked?: LoadFormat): LoadFormat {
  if (asked !== undefined) return asked;
  const lower = name.toLowerCase();
  if (lower.endsWith('.parquet') || head.subarray(0, 4).toString('latin1') === 'PAR1') return { format: 'parquet' };
  const text = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return { format: 'json', layout: 'lines' };
  if (lower.endsWith('.json') || text.startsWith('{') || text.startsWith('[')) return { format: 'json', layout: text.startsWith('[') ? 'array' : 'lines' };
  return { format: 'csv', separator: separatorOf(text), header: true };
}

/** The separator of a CSV: the one of , tab ; | its first line holds most of, outside quotes. */
export function separatorOf(text: string): Delimiter {
  const line = (text.split(/\r?\n/, 1)[0] ?? '').replace(/"[^"]*"/g, '');
  const counts = ([',', '\t', ';', '|'] as const).map((d) => [d, line.split(d).length - 1] as const);
  const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] === 0 ? ',' : best[0];
}

/** The type every value of a column fits: the narrowest that holds them all; text where none does. */
export function typeOfValues(values: readonly (string | null)[]): LoadedType {
  const seen = values.filter((v): v is string => v !== null && v !== '');
  if (seen.length === 0) return 'string';
  const all = (pattern: RegExp) => seen.every((v) => pattern.test(v));
  if (all(/^-?\d{1,18}$/)) return 'integer';
  // A decimal holds 29 whole digits and 9 after the point (the type a new table gives it: DECIMAL(38, 9)).
  if (all(/^-?\d{1,29}(?:\.\d{1,9})?$/)) return 'decimal';
  if (all(/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/)) return 'double';
  if (all(/^(?:true|false)$/i)) return 'boolean';
  if (all(/^\d{4}-\d{2}-\d{2}$/)) return 'date';
  if (all(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/)) return 'timestamp';
  if (all(/^\s*[[{]/)) return 'json';
  return 'string';
}

interface Read {
  columns: { name: string; type: LoadedType }[];
  rows: (string | null)[][];
}

/** The file's first rows: CSV and JSON from its first bytes, Parquet from its footer and first row group. */
async function firstRows(file: SourceFile, format: LoadFormat): Promise<Read> {
  if (format.format === 'parquet') return parquetRows(file);
  const head = await file.read(0, Math.min(file.bytes, PREVIEW_BYTES) - 1);
  let text = head.toString('utf8').replace(/^\uFEFF/, '');
  // A cut line is left out.
  if (file.bytes > head.length) text = text.slice(0, Math.max(0, text.lastIndexOf('\n')));
  if (format.format === 'csv') {
    const records = parseDelimitedRecords(text, format.separator ?? separatorOf(text));
    const header = format.header === false ? (records[0] ?? []).map((_, i) => `c${i + 1}`) : records[0] ?? [];
    const body = (format.header === false ? records : records.slice(1)).slice(0, PREVIEW_ROWS);
    const width = Math.max(header.length, ...body.map((r) => r.length));
    const names = Array.from({ length: width }, (_, i) => header[i]?.trim() || `c${i + 1}`);
    const rows = body.map((r) => names.map((_, i) => r[i] ?? null));
    return { columns: names.map((name, i) => ({ name, type: typeOfValues(rows.map((r) => r[i] ?? null)) })), rows };
  }
  let objects: Record<string, unknown>[];
  if ((format.layout ?? 'lines') === 'array') {
    if (file.bytes > PREVIEW_BYTES) {
      throw new AppError('validation', 'a JSON array this large is not previewed: save it a line per object (JSON lines) to see its first rows', { code: 'data_silo.load_preview_json' });
    }
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) throw new AppError('validation', 'the JSON is not an array of objects', { code: 'data_silo.load_json' });
    objects = parsed.slice(0, PREVIEW_ROWS) as Record<string, unknown>[];
  } else {
    objects = text.split('\n').map((l) => l.trim()).filter((l) => l !== '').slice(0, PREVIEW_ROWS).map((l) => JSON.parse(l) as Record<string, unknown>);
  }
  if (objects.some((o) => o === null || typeof o !== 'object' || Array.isArray(o))) {
    throw new AppError('validation', 'each JSON row must be an object of named values', { code: 'data_silo.load_json' });
  }
  const names = [...new Set(objects.flatMap((o) => Object.keys(o)))];
  const textOf = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const rows = objects.map((o) => names.map((n) => textOf(o[n])));
  return { columns: names.map((name, i) => ({ name, type: typeOfValues(rows.map((r) => r[i] ?? null)) })), rows };
}

/** A Parquet column's type, from its physical and logical types. */
function parquetType(element: { type?: string; converted_type?: string; logical_type?: { type?: string } }): LoadedType {
  const logical = element.logical_type?.type ?? element.converted_type;
  if (logical === 'DECIMAL') return 'decimal';
  if (logical === 'DATE') return 'date';
  if (logical === 'TIMESTAMP' || logical === 'TIMESTAMP_MILLIS' || logical === 'TIMESTAMP_MICROS') return 'timestamp';
  if (logical === 'JSON') return 'json';
  switch (element.type) {
    case 'INT32': case 'INT64': return 'integer';
    case 'FLOAT': case 'DOUBLE': return 'double';
    case 'BOOLEAN': return 'boolean';
    default: return 'string';
  }
}

async function parquetRows(file: SourceFile): Promise<Read> {
  const { parquetMetadataAsync, parquetReadObjects, parquetSchema } = await import('hyparquet');
  const asyncBuffer = {
    byteLength: file.bytes,
    slice: async (start: number, end?: number) => {
      const bytes = await file.read(start, (end ?? file.bytes) - 1);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer;
    },
  };
  const metadata = await parquetMetadataAsync(asyncBuffer);
  const schema = parquetSchema(metadata);
  const columns = schema.children.map((c) => ({ name: c.element.name, type: parquetType(c.element as never) }));
  const objects = await parquetReadObjects({ file: asyncBuffer, metadata, rowStart: 0, rowEnd: Math.min(PREVIEW_ROWS, Number(metadata.num_rows)) });
  const textOf = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString()
    : typeof v === 'bigint' ? v.toString() : typeof v === 'object' ? JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)) : String(v));
  return { columns, rows: objects.map((o) => columns.map((c) => textOf((o as Record<string, unknown>)[c.name]))) };
}

// ----------------------------------------------------------------------------- preview

export async function previewLoad(deps: AccessDeps, ctx: Context, source: LoadSource, asked?: LoadFormat): Promise<LoadPreview> {
  person(ctx);
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!)), { readOnly: true });
  const files = await filesOf(deps, ctx, source);
  const first = files[0]!;
  const format = formatOf(first.name, await first.read(0, Math.min(first.bytes, 4_096) - 1), asked);
  try {
    const read = await firstRows(first, format);
    return {
      format, columns: read.columns, rows: read.rows,
      files: source.kind === 'bucket' && source.path.endsWith('*') ? files.map((f) => ({ path: f.name, bytes: f.bytes })) : [],
      bytes: files.reduce((n, f) => n + f.bytes, 0),
    };
  } catch (error) {
    if (isAppError(error)) throw error;
    throw new AppError('validation', `the file could not be read as ${format.format.toUpperCase()}`, { code: 'data_silo.load_unreadable' });
  }
}

// ----------------------------------------------------------------------------- starting a load

/** The organisation's database the person may write, and its table's columns as their own engine user sees them. */
export async function writable(deps: AccessDeps, ctx: Context, membershipId: string, databaseId: string) {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    const database = await dataSiloDatabaseRepo.findById(db, databaseId);
    const level = (await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).find((a) => a.databaseId === databaseId)?.level;
    if (database === undefined || database.status !== 'active' || level === undefined) {
      throw new AppError('not_found', 'no such database, or you have not been given access to it', { code: 'data_silo.database_not_found' });
    }
    if (level !== 'write') throw new AppError('forbidden', 'you can read this database but not load into it: ask someone who manages the Data Silo for write access', { code: 'data_silo.load_write_denied' });
    return { project, database };
  }, { readOnly: true });
}

/** A table's columns, as the person's own engine user sees them; undefined where there is no such table. */
async function tableColumns(deps: AccessDeps, user: string, database: string, table: string): Promise<string[] | undefined> {
  const engine = dataSiloOf(deps);
  const [tables, columns] = await engine.runAs({ user, password: engine.passwordOf(user) }, [listOwnTables(database), listOwnColumns(database)]);
  const found = tables!.rows.find((t) => String(t['table_name']).toLowerCase() === table.toLowerCase());
  if (found === undefined) return undefined;
  const name = String(found['table_name']);
  return columns!.rows.filter((c) => String(c['table_name']) === name).map((c) => String(c['column_name']));
}

export interface StartInput {
  databaseId: string;
  table: { kind: 'existing' | 'new'; name: string };
  source: LoadSource;
  format: LoadFormat;
  mapping: { source: string; target: string; type?: LoadedType | undefined }[];
  maxRejectedPercent?: number | undefined;
  /** A new table's columns that identify a row (ENG-694, D-13): its unique key. */
  key?: string[] | undefined;
}

/**
 * The columns that identify a row of a new table (ENG-694, D-13), as the person chose them: each a column of the new
 * table, once, of a type the engine can key on. Refused in plain words otherwise.
 */
export function mustBeKey(input: Pick<StartInput, 'table' | 'mapping' | 'key'>): string[] {
  const key = input.key ?? [];
  if (key.length === 0) return [];
  if (input.table.kind !== 'new') {
    throw new AppError('validation', 'columns that identify a row are chosen when a load makes a new table: a table that exists keeps the key it was made with', { code: 'data_silo.load_key_existing' });
  }
  const seen = new Set<string>();
  for (const k of key) {
    const m = input.mapping.find((x) => x.target === k);
    if (m === undefined) throw new AppError('validation', `${k} is not one of the new table's columns`, { code: 'data_silo.load_key' });
    if (seen.has(k)) throw new AppError('validation', `${k} is chosen twice to identify a row`, { code: 'data_silo.load_key' });
    if (!KEYABLE_TYPES.has(m.type ?? 'string')) {
      throw new AppError('validation', `${k} is ${m.type === 'json' ? 'JSON' : 'a floating-point number'}, which cannot identify a row: choose other columns, or make it a decimal`, { code: 'data_silo.load_key_type' });
    }
    seen.add(k);
  }
  return key;
}

export async function startLoad(deps: AccessDeps, ctx: Context, input: StartInput): Promise<DataSiloLoadView> {
  const membershipId = person(ctx);
  const key = mustBeKey(input);
  const { project, database } = await writable(deps, ctx, membershipId, input.databaseId);
  mustBeEngineTables(database, 'Loading a file into');
  // D-16: none once the organisation's compute allowance is used.
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => mustHaveCompute(deps, db), { readOnly: true });
  if (deps.dataSilo?.loadFileAs === undefined) throw new AppError('configuration', 'loads need the Data Silo engine\'s HTTP port (DATA_SILO_HTTP_PORT)', { code: 'config.data_silo_load_port' });
  // The source as the person may read it, and its columns as the load will read them.
  const files = await filesOf(deps, ctx, input.source);
  const read = await firstRows(files[0]!, input.format);
  const names = read.columns.map((c) => c.name);
  const targets = new Set<string>();
  const sources = new Set<string>();
  for (const m of input.mapping) {
    if (!names.includes(m.source)) throw new AppError('validation', `the file has no column ${m.source}`, { code: 'data_silo.load_mapping' });
    if (targets.has(m.target.toLowerCase())) throw new AppError('validation', `${m.target} is filled twice`, { code: 'data_silo.load_mapping' });
    if (sources.has(m.source)) throw new AppError('validation', `the file's column ${m.source} fills one column at most`, { code: 'data_silo.load_mapping' });
    // JSON and Parquet are read by name: a name the engine's load can carry.
    if (input.format.format !== 'csv' && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(m.source)) {
      throw new AppError('validation', `the file's column "${m.source}" is read by its name, which must be letters, digits and underscores: rename it in the file, or save the file as CSV`, { code: 'data_silo.load_source_name' });
    }
    targets.add(m.target.toLowerCase());
    sources.add(m.source);
  }
  const user = await ensurePersonUser(deps, ctx, project, membershipId);
  await bringIntoLine(deps, ctx, membershipId, user);
  const existing = await tableColumns(deps, user, database.engineName, input.table.name);
  if (input.table.kind === 'new') {
    if (existing !== undefined) throw new AppError('conflict', 'that table already exists: load into it, or choose another name', { code: 'data_silo.load_table_exists' });
    if (input.mapping.some((m) => m.type === undefined)) throw new AppError('validation', 'a new table\'s columns each need a type', { code: 'data_silo.load_mapping' });
  } else {
    if (existing === undefined) throw new AppError('not_found', 'there is no such table in that database', { code: 'data_silo.load_no_table' });
    const lower = new Map(existing.map((c) => [c.toLowerCase(), c]));
    for (const m of input.mapping) {
      const column = lower.get(m.target.toLowerCase());
      if (column === undefined) throw new AppError('validation', `the table has no column ${m.target}`, { code: 'data_silo.load_mapping' });
      m.target = column;
    }
  }
  const id = uuidv7();
  const stored: StoredSource = input.source.kind === 'upload'
    ? { kind: 'upload', name: input.source.name, stagedKey: stagedKey(ctx.request.organisationId!, id) }
    : input.source;
  if (input.source.kind === 'upload') await needStore(deps).put('files', stagedKey(ctx.request.organisationId!, id), Buffer.from(input.source.contentBase64, 'base64'), 'application/octet-stream');
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const job = await enqueueJob(db, ctx.request, { kind: DATA_SILO_LOAD_JOB, service: 'warehouse-access', subject: { loadId: id } });
    const row = await dataSiloLoadRepo.insert(db, {
      id, organisationId: ctx.request.organisationId!, membershipId, databaseId: database.id, tableName: input.table.name, newTable: input.table.kind === 'new',
      sourceKind: stored.kind, fileId: stored.kind === 'file' ? stored.fileId : null, connectionId: stored.kind === 'bucket' ? stored.connectionId : null,
      sourcePath: stored.kind === 'bucket' ? stored.path : stored.kind === 'upload' ? stored.name : null,
      stagedKey: stored.kind === 'upload' ? stored.stagedKey : null,
      format: input.format.format, options: { ...input.format } as never,
      // CSV is read by position: each source named by its column's place in the file.
      mapping: input.mapping.map((m) => ({ source: m.source, position: names.indexOf(m.source) + 1, target: m.target, ...(m.type === undefined ? {} : { type: m.type }) })) as never,
      maxRejectedPercent: input.maxRejectedPercent ?? 0, keyColumns: key, backgroundJobId: job.id,
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_load_started', resource: { type: 'data_silo_load', id },
      detail: { database_id: database.id, table: input.table.name, source: stored.kind, format: input.format.format, new_table: input.table.kind === 'new' }, service: 'warehouse-access',
    });
    return row;
  });
  return loadView(row);
}

// ----------------------------------------------------------------------------- reading, cancelling

export const loadView = (l: DataSiloLoad): DataSiloLoadView => ({
  id: l.id, databaseId: l.databaseId, table: l.tableName, newTable: l.newTable,
  source: { kind: l.sourceKind as DataSiloLoadView['source']['kind'], name: l.sourcePath, fileId: l.fileId, connectionId: l.connectionId },
  format: l.format as DataSiloLoadView['format'], key: l.keyColumns, maxRejectedPercent: l.maxRejectedPercent, status: l.status as DataSiloLoadView['status'], jobId: l.backgroundJobId,
  filesTotal: l.filesTotal, filesLoaded: l.filesLoaded, rowsLoaded: l.rowsLoaded === null ? null : Number(l.rowsLoaded),
  rowsRejected: l.rowsRejected === null ? null : Number(l.rowsRejected), reasons: (l.reasons as string[]) ?? [],
  failureCode: l.failureCode, failureMessage: l.failureMessage, queuedAt: l.queuedAt, startedAt: l.startedAt, finishedAt: l.finishedAt,
});

/** A load as only the person who asked for it reads it: anyone else is told there is no such load. */
async function ownLoad(deps: AccessDeps, ctx: Context, loadId: string): Promise<DataSiloLoad> {
  const membershipId = person(ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloLoadRepo.findById(db, loadId), { readOnly: true });
  if (row === undefined || row.membershipId !== membershipId) throw new AppError('not_found', 'no such load', { code: 'data_silo.load_not_found' });
  return row;
}

export const readLoad = async (deps: AccessDeps, ctx: Context, loadId: string): Promise<DataSiloLoadView> => loadView(await ownLoad(deps, ctx, loadId));

export async function listLoads(deps: AccessDeps, ctx: Context, limit = 25): Promise<DataSiloLoadView[]> {
  const membershipId = person(ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => (await dataSiloLoadRepo.listForMember(db, membershipId, limit)).map(loadView), { readOnly: true });
}

export async function cancelLoad(deps: AccessDeps, ctx: Context, loadId: string): Promise<DataSiloLoadView> {
  const row = await ownLoad(deps, ctx, loadId);
  if (row.finishedAt !== null) return loadView(row);
  if (row.backgroundJobId !== null) await cancelMyJob(deps, ctx, row.backgroundJobId);
  const after = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const now = await dataSiloLoadRepo.findById(db, loadId);
    return now?.status === 'queued' ? dataSiloLoadRepo.finish(db, loadId, { status: 'cancelled' }) : now;
  });
  if (after?.status === 'cancelled') await dropStaged(deps, row);
  return loadView(after ?? row);
}

async function dropStaged(deps: AccessDeps, row: DataSiloLoad): Promise<void> {
  if (row.stagedKey !== null && deps.store !== undefined) await deps.store.purge('files', row.stagedKey as ObjectKey).catch(() => undefined);
}

// ----------------------------------------------------------------------------- the job

export function loadJob(deps: AccessDeps): JobHandler {
  return {
    kind: DATA_SILO_LOAD_JOB,
    // Its outcome shows on the page; the person who asked is told when it ends.
    run: (run) => runLoad(deps, run),
    async ended(job, end, ctx) {
      const loadId = (job.subject as Record<string, unknown> | null)?.['loadId'];
      if (typeof loadId !== 'string') return;
      const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        const l = await dataSiloLoadRepo.findById(db, loadId);
        if (l === undefined || l.finishedAt !== null) return undefined;
        const ended = await dataSiloLoadRepo.finish(db, loadId, end === 'cancelled' ? { status: 'cancelled' } : {
          status: 'failed', failureCode: 'data_silo.load_interrupted', failureMessage: 'The load was interrupted before it finished: nothing reached the table. Start it again.',
          filesLoaded: 0, rowsLoaded: 0, rowsRejected: 0, reasons: [],
        });
        // D-16: the time it ran before it was stopped still counts.
        if (ended !== undefined) await computeUsedBy(db, ctx.correlationId, ended);
        return ended;
      });
      if (row !== undefined) await dropStaged(deps, row);
    },
  };
}

type Mapped = { source: string; position: number; target: string; type?: LoadedType };

async function runLoad(deps: AccessDeps, run: JobRun) {
  const loadId = (run.job.subject as Record<string, unknown> | null)?.['loadId'];
  if (typeof loadId !== 'string') throw new AppError('validation', 'the job names no load', { code: 'data_silo.job_subject' });
  const ctx = run.ctx;
  const pool = deps.databases.pool('control');
  const { load, project, database, computeLeft } = await inTransaction(pool, ctx.request, async (db) => {
    const load = await dataSiloLoadRepo.findById(db, loadId);
    return {
      load, project: await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!),
      database: load === undefined ? undefined : await dataSiloDatabaseRepo.findById(db, load.databaseId),
      // D-16: a load still queued when the allowance was used up does not start.
      computeLeft: await mustHaveCompute(deps, db).then(() => undefined, (e: unknown) => {
        if (isAppError(e) && e.code === 'data_silo.compute_used') return e.message;
        throw e;
      }),
    };
  }, { readOnly: true });
  // Run once: a job taken up again after its worker was lost finds its load ended.
  if (load === undefined || load.status !== 'queued') return { loadId };
  const counts = { filesLoaded: 0, rowsLoaded: 0, rowsRejected: 0, reasons: [] as string[] };
  const fail = async (failureCode: string, failureMessage: string) => {
    await finish(deps, ctx, load, { status: 'failed', failureCode, failureMessage, ...counts });
    return { loadId };
  };
  if (availability(deps, project) !== null) return fail('data_silo.unavailable', 'The organisation has no Data Silo to load into.');
  if (database === undefined || database.status !== 'active') return fail('data_silo.database_dropped', 'That database has been dropped.');
  if (computeLeft !== undefined) return fail('data_silo.compute_used', computeLeft);
  const engine = dataSiloOf(deps);
  if (engine.loadFileAs === undefined) return fail('config.data_silo_load_port', 'Loads are not available in this Silo.');
  const level = await inTransaction(pool, ctx.request, async (db) => (await dataSiloDatabaseAccessRepo.accessOf(db, load.membershipId)).find((a) => a.databaseId === database.id)?.level, { readOnly: true });
  if (level !== 'write') return fail('data_silo.load_write_denied', 'You no longer have write access to that database.');

  const source: StoredSource = load.sourceKind === 'upload' ? { kind: 'upload', name: load.sourcePath ?? 'upload', stagedKey: load.stagedKey! }
    : load.sourceKind === 'file' ? { kind: 'file', fileId: load.fileId! } : { kind: 'bucket', connectionId: load.connectionId!, path: load.sourcePath! };
  let files: SourceFile[];
  try {
    files = await filesOf(deps, ctx, source);
  } catch (error) {
    return fail(isAppError(error) ? error.code : 'data_silo.load_source', isAppError(error) ? `${error.message[0]!.toUpperCase()}${error.message.slice(1)}.` : 'The file could not be read.');
  }
  const user = await ensurePersonUser(deps, ctx, project!, load.membershipId);
  await bringIntoLine(deps, ctx, load.membershipId, user);
  const who = { user, password: engine.passwordOf(user) };
  const options = load.options as LoadFormat;
  const mapping = load.mapping as Mapped[];
  const db = database.engineName;
  const stage = `silo_load_${loadId.replaceAll('-', '').slice(-16)}`;
  await inTransaction(pool, ctx.request, (tx) => dataSiloLoadRepo.start(tx, loadId, files.length));
  await run.stage('loading');

  let madeTable = false;
  let staged = false;
  try {
    if (load.newTable) {
      await engine.runAs(who, [createLoadedTable(db, load.tableName, mapping.map((m) => ({ name: m.target, type: m.type ?? 'string' })), load.keyColumns)]);
      madeTable = true;
    }
    // Each filled column staged under the name the load reads it by: s_<n> for CSV and JSON, the file's own for Parquet.
    const pairs = mapping.map((m, i) => ({ staged: options.format === 'parquet' ? m.source : `s_${i + 1}`, target: m.target }));
    await engine.runAs(who, [createLoadStage(db, stage, load.tableName, pairs)]);
    staged = true;
    const width = options.format === 'csv' ? Math.max(...mapping.map((m) => m.position), (await firstRows(files[0]!, options)).columns.length) : 0;
    const columns = options.format === 'csv'
      ? Array.from({ length: width }, (_, p) => { const i = mapping.findIndex((m) => m.position === p + 1); return i < 0 ? `skip_${p + 1}` : pairs[i]!.staged; })
      : pairs.map((pair) => pair.staged);
    for (const file of files) {
      if (run.signal.aborted) break;
      const request: DorisFileLoad = {
        database: db, table: stage, format: options.format,
        ...(options.format === 'csv' ? { csv: { separator: options.separator ?? ',', header: options.header !== false } } : {}),
        ...(options.format === 'json' ? { json: { layout: options.layout ?? 'lines' }, jsonPaths: mapping.map((m) => m.source) } : {}),
        columns,
        maxRejectedShare: load.maxRejectedPercent / 100,
        body: {
          bytes: file.bytes,
          read: async function* () {
            for (let at = 0; at < file.bytes; at += READ_PART) yield await file.read(at, Math.min(at + READ_PART, file.bytes) - 1);
          },
        },
      };
      const outcome = await engine.loadFileAs!(who, request);
      counts.rowsLoaded += Math.max(0, outcome.loaded);
      counts.rowsRejected += outcome.rejected;
      // The engine names the staged column (s_<n>): the person reads the table's own column, and no "Reason:" label.
      const named = (r: string) => r.replace(/^Reason:\s*/i, '').replace(/\bs_(\d+)\b/g, (whole, n: string) => mapping[Number(n) - 1]?.target ?? whole);
      counts.reasons.push(...outcome.reasons.map((r) => (files.length > 1 ? `${file.name}: ${named(r)}` : named(r))));
      counts.reasons = counts.reasons.slice(0, 20);
      if (!outcome.ok) {
        const why = outcome.engineMessage !== null
          ? `${file.name} could not be read: ${outcome.engineMessage}`
          : load.maxRejectedPercent === 0
            ? `${file.name} has rows whose values do not fit their columns: nothing was loaded.`
            : `${file.name} has more rows whose values do not fit their columns than the ${load.maxRejectedPercent}% you allowed: nothing was loaded.`;
        return await failAndClean(why);
      }
      counts.filesLoaded += 1;
    }
    if (run.signal.aborted) {
      await clean();
      await finish(deps, ctx, load, { status: 'cancelled' });
      return { loadId };
    }
    // The staged rows into the table, together.
    await engine.runAs(who, [insertFromStage(db, load.tableName, stage, pairs)]);
    await engine.runAs(who, [dropOwnTable(db, stage)]);
    staged = false;
    await finish(deps, ctx, load, { status: 'succeeded', ...counts });
    return { loadId };
  } catch (error) {
    const words = isAppError(error) && error.code === 'data_silo.denied'
      ? 'The Data Silo refused the load: you may not write that table.'
      : 'The load could not be finished: nothing reached the table.';
    return await failAndClean(words, isAppError(error) ? error.code : 'data_silo.load_failed');
  }

  async function clean(): Promise<void> {
    if (staged) await engine.runAs(who, [dropOwnTable(db, stage)]).catch(() => undefined);
    staged = false;
    if (madeTable) await engine.runAs(who, [dropOwnTable(db, load!.tableName)]).catch(() => undefined);
    madeTable = false;
  }
  async function failAndClean(message: string, code = 'data_silo.load_rejected') {
    await clean();
    return fail(code, message);
  }
}

/** D-16: how long a load ran, to metering, for the organisation's compute allowance. */
const computeUsedBy = (db: Queryable, correlationId: string, l: DataSiloLoad): Promise<void> => recordComputeUsed(db, correlationId, {
  organisationId: l.organisationId, kind: 'load', sourceId: l.id, membershipId: l.membershipId, startedAt: l.startedAt, finishedAt: l.finishedAt,
});

async function finish(deps: AccessDeps, ctx: Context, load: DataSiloLoad, end: Parameters<typeof dataSiloLoadRepo.finish>[2]): Promise<void> {
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const ended = await dataSiloLoadRepo.finish(db, load.id, end);
    if (ended !== undefined) await computeUsedBy(db, ctx.correlationId, ended);
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_load_finished', resource: { type: 'data_silo_load', id: load.id },
      detail: {
        status: end.status, ...(end.status === 'cancelled' ? {} : { files: end.filesLoaded, rows: end.rowsLoaded, rejected: end.rowsRejected }),
        ...(end.status === 'failed' ? { failure: end.failureCode } : {}),
      },
      service: 'warehouse-access',
    });
  });
  await dropStaged(deps, load);
}
