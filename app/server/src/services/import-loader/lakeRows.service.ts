// D326, stage 3: an Import Silo's rows kept in the customer's lake (docs/siloCapabilityProgramme.doc.md,
// "D326: copies where the customer keeps them"). The lake is the Silo's files store (a bucket, an SFTP
// server or a file share of theirs); each source file's rows of one object are one Parquet file there,
//
//   rows/<object's table>/<received, ms since the epoch, 13 digits>_<file id>.parquet
//
// each column typed as its field is, so their own tools read it as it is (utils/parquet.util.ts). Silo
// reads them back itself (connect-runtime's SQL engine, protocols/sql/lake.protocol.ts).
//
// - A load replaces the file's earlier rows as in a table: under another definition version they all
//   go; under the same version, rows with the same row refs, so a file loaded in parts keeps its others.
// - Purging a file, the retention sweep, purging an object and purging the Silo remove whole Parquet
//   files, their rows counted first so a receipt says what went; the time in a name finds those past
//   retention without reading them.
// Values are record values in flight: never logged, never in an error.

import { runSiloFiles, SILO_FILE_REPLY_BYTES, type SiloFileAnswer, type SiloFileOperation } from '../../contracts/connect-runtime/siloFiles.contract.ts';
import type { ImportFieldType } from '../../contracts/import-loader/load.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { Silo } from '../../models/siloes/index.model.ts';
import { readParquet } from '../../utils/columnar.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { typedRowsToParquet, type TypedColumn } from '../../utils/parquet.util.ts';
import type { KeptLoad } from './keptRows.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId' | 'idempotencyKey'>;

export interface LakeDeps {
  services: ServiceClient;
}

const PARQUET = 'application/vnd.apache.parquet';
/** Files one listing returns; a purge lists again until none are left. */
const LIST_LIMIT = 10_000;

/** The system columns of every kept row, typed. */
const SYSTEM: readonly TypedColumn[] = [
  { name: '_row_ref', type: 'string' }, { name: '_file_id', type: 'string' }, { name: '_silo_id', type: 'string' },
  { name: '_definition_version', type: 'integer' }, { name: '_received_at', type: 'timestamp' }, { name: '_loaded_at', type: 'timestamp' },
  { name: '_marking_ids', type: 'json' },
];

/** A file's rows of one object in the lake: its received time first, so a listing is in order and retention reads names only. */
export const lakeFileOf = (objectTable: string, receivedAt: string, fileId: string): string =>
  `rows/${objectTable}/${String(Date.parse(receivedAt)).padStart(13, '0')}_${fileId}.parquet`;

const LAKE_NAME = /^rows\/(obj__[a-z0-9_]{1,59})\/(\d{13})_([0-9a-f-]{36})\.parquet$/;

/** A lake file's object, received time and file, from its path; undefined for anything else. */
export function parseLakeFile(path: string): { objectTable: string; receivedMs: number; fileId: string } | undefined {
  const m = LAKE_NAME.exec(path);
  return m === null ? undefined : { objectTable: m[1]!, receivedMs: Number(m[2]), fileId: m[3]! };
}

async function run<K extends SiloFileAnswer['op']>(deps: LakeDeps, ctx: Context, silo: Silo, operation: SiloFileOperation & { op: K }): Promise<Extract<SiloFileAnswer, { op: K }>> {
  const out = await deps.services.call(runSiloFiles, { params: { siloId: silo.id }, body: { operation } },
    { request: ctx.request, correlationId: ctx.correlationId, maxResponseBytes: SILO_FILE_REPLY_BYTES });
  if (out.op !== operation.op) throw new AppError('integrity', 'the store answered another operation', { code: 'silo_files.answer_mismatch' });
  return out as Extract<SiloFileAnswer, { op: K }>;
}

/** A lake file's rows and columns; none where it is not there. */
async function readLake(deps: LakeDeps, ctx: Context, silo: Silo, path: string): Promise<{ rows: Record<string, unknown>[]; columns: TypedColumn[] } | undefined> {
  let bytes: Buffer;
  try {
    bytes = Buffer.from((await run(deps, ctx, silo, { op: 'get', path })).contentBase64, 'base64');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'storage.not_found') return undefined;
    throw error;
  }
  const read = await readParquet(bytes);
  const typeOf = (t: string): TypedColumn['type'] => (t === 'integer' || t === 'boolean' || t === 'timestamp' || t === 'json' || t === 'date' || t === 'decimal' ? t : 'string');
  return { rows: read.rows, columns: read.columns.map((c) => ({ name: c.name, type: typeOf(c.type) })) };
}

async function writeLake(deps: LakeDeps, ctx: Context, silo: Silo, path: string, columns: TypedColumn[], rows: Record<string, unknown>[]): Promise<void> {
  await run(deps, ctx, silo, { op: 'put', path, contentType: PARQUET, contentBase64: typedRowsToParquet(columns, rows).toString('base64') });
}

/** The file's rows of the object in the lake: its earlier rows replaced as in a table, the new ones added. */
export async function loadLake(deps: LakeDeps, ctx: Context, silo: Silo, input: KeptLoad)
  : Promise<{ dataset: string; table: string; jobId: string; rowsLoaded: number; replayed: boolean; addedColumns: string[] }> {
  const columns: TypedColumn[] = [
    ...SYSTEM,
    ...input.fields.flatMap((f): TypedColumn[] => [
      { name: f.name, type: f.type as ImportFieldType },
      ...(f.extracted ? [{ name: `${f.name}__method`, type: 'string' as const }, { name: `${f.name}__extraction_id`, type: 'string' as const }] : []),
    ]),
  ];
  const path = lakeFileOf(input.objectTable, input.receivedAt, input.fileId);
  const earlier = await readLake(deps, ctx, silo, path);
  const replaced = new Set(input.rows.map((r) => String(r['_row_ref'])));
  const kept = (earlier?.rows ?? []).filter((r) => Number(r['_definition_version']) === input.definitionVersion && !replaced.has(String(r['_row_ref'])));
  // A column the earlier rows have and this load does not declare is kept, as a table keeps its columns.
  const named = new Set(columns.map((c) => c.name));
  const all = [...columns, ...(earlier?.columns ?? []).filter((c) => !named.has(c.name))];
  await writeLake(deps, ctx, silo, path, all, [...kept, ...input.rows]);
  return { dataset: silo.filesFolder!, table: input.objectTable, jobId: `silo_lake_${input.fileId}`, rowsLoaded: input.rows.length, replayed: false, addedColumns: [] };
}

/** Every lake file of the Silo under a prefix of rows/, listed until none are left unlisted. */
async function lakeFiles(deps: LakeDeps, ctx: Context, silo: Silo, prefix: string) {
  const paths = (await run(deps, ctx, silo, { op: 'list', prefix, limit: LIST_LIMIT })).paths;
  return paths.flatMap((path) => {
    const parsed = parseLakeFile(path);
    return parsed === undefined ? [] : [{ path, ...parsed }];
  });
}

/** Lake files removed, their rows counted first. */
async function removeFiles(deps: LakeDeps, ctx: Context, silo: Silo, paths: string[]): Promise<number> {
  let rows = 0;
  for (const path of paths) {
    rows += (await readLake(deps, ctx, silo, path))?.rows.length ?? 0;
    await run(deps, ctx, silo, { op: 'delete', path });
  }
  return rows;
}

/** Purging a file: its rows leave every object. */
export async function purgeFileLake(deps: LakeDeps, ctx: Context, silo: Silo, fileId: string): Promise<{ tables: number; rowsDeleted: number }> {
  const files = (await lakeFiles(deps, ctx, silo, 'rows')).filter((f) => f.fileId === fileId);
  return { tables: files.length, rowsDeleted: await removeFiles(deps, ctx, silo, files.map((f) => f.path)) };
}

/** The retention sweep (70.1): files received before the cutoff leave, found by the time in their names. */
export async function dropExpiredLake(deps: LakeDeps, ctx: Context, silo: Silo, before: string): Promise<{ tables: number; rowsDeleted: number }> {
  const cutoff = Date.parse(before);
  const files = (await lakeFiles(deps, ctx, silo, 'rows')).filter((f) => f.receivedMs < cutoff);
  return { tables: new Set(files.map((f) => f.objectTable)).size, rowsDeleted: await removeFiles(deps, ctx, silo, files.map((f) => f.path)) };
}

/** Confirmed values (68.4): their method becomes certain. A field without a method column is refused. */
export async function confirmLake(deps: LakeDeps, ctx: Context, silo: Silo, input: {
  objectTable: string; fileId: string; receivedAt: string; byField: Map<string, string[]>;
}): Promise<{ rowsUpdated: number }> {
  const path = lakeFileOf(input.objectTable, input.receivedAt, input.fileId);
  const held = await readLake(deps, ctx, silo, path);
  for (const field of input.byField.keys()) {
    if (held === undefined || !held.columns.some((c) => c.name === `${field}__method`)) {
      throw new AppError('validation', `${field} carries no extraction method to confirm`, { code: 'import.not_extracted', details: { field } });
    }
  }
  let rowsUpdated = 0;
  const rows = held!.rows.map((row) => {
    const changed = { ...row };
    for (const [field, refs] of input.byField) {
      if (refs.includes(String(row['_row_ref'])) && changed[`${field}__method`] !== 'certain') {
        changed[`${field}__method`] = 'certain';
        rowsUpdated += 1;
      }
    }
    return changed;
  });
  if (rowsUpdated > 0) await writeLake(deps, ctx, silo, path, held!.columns, rows);
  return { rowsUpdated };
}

/** Purge object (70.2): every file of an imported object within the Silo. */
export async function purgeObjectLake(deps: LakeDeps, ctx: Context, silo: Silo, objectTable: string): Promise<{ table: string; rowsDeleted: number; dropped: boolean }> {
  let rowsDeleted = 0;
  let dropped = false;
  for (;;) {
    const files = await lakeFiles(deps, ctx, silo, `rows/${objectTable}`);
    if (files.length === 0) break;
    dropped = true;
    rowsDeleted += await removeFiles(deps, ctx, silo, files.map((f) => f.path));
  }
  return { table: objectTable, rowsDeleted, dropped };
}

/** Purging the Silo: every row file it wrote goes. The folder is theirs, and stays. */
export async function dropAllLake(deps: LakeDeps, ctx: Context, silo: Silo): Promise<{ dataset: string; dropped: boolean }> {
  let dropped = false;
  for (;;) {
    const files = await lakeFiles(deps, ctx, silo, 'rows');
    if (files.length === 0) break;
    dropped = true;
    for (const f of files) await run(deps, ctx, silo, { op: 'delete', path: f.path });
  }
  return { dataset: silo.filesFolder!, dropped };
}
