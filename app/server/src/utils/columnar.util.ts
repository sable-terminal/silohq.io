// Columnar data (D317): Apache Parquet files read through hyparquet, and Apache Iceberg tables read
// through their metadata: the table's latest metadata file, its current snapshot's manifest list,
// each manifest's live entries (added or existing, never deleted), and each data file (Parquet, or
// Avro) read as its rows. Values as JSON a row can hold, as avro.util.ts gives them: an int64 beyond
// 2^53 a decimal string, a timestamp an ISO instant to the microsecond, a date YYYY-MM-DD, a decimal
// a string at its scale, binary base64, lists, maps and structs as JSON.
//
// Said exactly: Parquet decimals pass through a double in hyparquet, so they are exact to fifteen
// significant digits; LZ4 and LZO pages are refused; an Iceberg table with row-level deletes (position or equality delete files,
// merge-on-read) is refused rather than read with deleted rows in it; ORC data files are refused.

import { createRequire } from 'node:module';
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from 'node:zlib';
import { readAvro, type AvroSchema, type ColumnType, columnTypeOf } from './avro.util.ts';
import { zipContents, zipEntries } from './zip.util.ts';

export const MAX_ROWS = 5_000_000;

export class ColumnarError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason: string, message: string): never => { throw new ColumnarError(reason, message); };

export interface Columnar {
  columns: { name: string; type: ColumnType }[];
  rows: Record<string, unknown>[];
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
/** An instant from a count of units since the epoch, to the microsecond. */
function instant(value: bigint, perSecond: bigint): string {
  let seconds = value / perSecond;
  let fraction = value % perSecond;
  if (fraction < 0n) { fraction += perSecond; seconds -= 1n; }
  const micros = perSecond === 1000n ? fraction * 1000n : perSecond === 1_000_000n ? fraction : fraction / 1000n;
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 19)}.${micros.toString().padStart(6, '0')}Z`;
}
const dateOf = (days: number) => { const d = new Date(days * 86_400_000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

/** A value hyparquet hands back, as JSON. */
function json(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === 'bigint') return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('base64');
  if (Array.isArray(v)) return v.map(json);
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, json(x)]));
  return v;
}

type ParquetElement = { name: string; type?: string; num_children?: number; scale?: number; converted_type?: string; logical_type?: { type: string } };
type Hyparquet = {
  parquetMetadata(ab: ArrayBuffer): { num_rows: bigint; schema: ParquetElement[] };
  parquetReadObjects(o: { file: ArrayBuffer; parsers?: Record<string, (x: never) => unknown>; compressors?: Record<string, (input: Uint8Array, outputLength: number) => Uint8Array> }): Promise<Record<string, unknown>[]>;
};
let hyparquet: Promise<Hyparquet> | undefined;
const loadHyparquet = (): Promise<Hyparquet> => {
  hyparquet ??= (async () => {
    const require = createRequire(import.meta.url);
    return await import(require.resolve('hyparquet')) as Hyparquet;
  })();
  return hyparquet;
};

/** A Parquet schema's top-level columns, with their import types and decimal scales. */
function parquetColumns(schema: ParquetElement[]): { name: string; type: ColumnType; scale: number | undefined }[] {
  const out: { name: string; type: ColumnType; scale: number | undefined }[] = [];
  let i = 1;
  // Walk the tree: the root's children, each skipping its own subtree.
  const skip = (at: number): number => { let n = schema[at]!.num_children ?? 0; let next = at + 1; while (n-- > 0) next = skip(next); return next; };
  while (i < schema.length) {
    const e = schema[i]!;
    const lt = e.logical_type?.type;
    const ct = e.converted_type;
    let type: ColumnType;
    if ((e.num_children ?? 0) > 0) type = 'json';
    else if (lt === 'DECIMAL' || ct === 'DECIMAL') type = 'decimal';
    else if (lt === 'DATE' || ct === 'DATE') type = 'date';
    else if (lt === 'TIMESTAMP' || ct === 'TIMESTAMP_MILLIS' || ct === 'TIMESTAMP_MICROS' || e.type === 'INT96') type = 'timestamp';
    else if (lt === 'STRING' || lt === 'ENUM' || lt === 'UUID' || ct === 'UTF8' || ct === 'ENUM') type = 'string';
    else if (lt === 'JSON' || ct === 'JSON') type = 'json';
    else if (e.type === 'BOOLEAN') type = 'boolean';
    else if (e.type === 'INT32' || e.type === 'INT64') type = 'integer';
    else if (e.type === 'FLOAT' || e.type === 'DOUBLE') type = 'decimal';
    else type = 'string';
    out.push({ name: e.name, type, scale: type === 'decimal' && e.scale !== undefined ? e.scale : undefined });
    i = skip(i);
  }
  return out;
}

/** A Parquet file's rows. */
export async function readParquet(bytes: Buffer, options: { maxRows?: number } = {}): Promise<Columnar> {
  const max = Math.min(MAX_ROWS, options.maxRows ?? MAX_ROWS);
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'PAR1' || bytes.toString('latin1', bytes.length - 4) !== 'PAR1') refuse('format', 'a Parquet file starts and ends PAR1');
  const lib = await loadHyparquet();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let meta: ReturnType<Hyparquet['parquetMetadata']>;
  try {
    meta = lib.parquetMetadata(ab);
  } catch {
    return refuse('unreadable', 'the Parquet footer does not read');
  }
  if (Number(meta.num_rows) > max) refuse('bounds', `the Parquet file holds more than ${max} rows`);
  const columns = parquetColumns(meta.schema);
  let raw: Record<string, unknown>[];
  try {
    raw = await lib.parquetReadObjects({
      file: ab,
      // Besides hyparquet's own (snappy, uncompressed): Node's zstd, gzip and brotli.
      compressors: {
        ZSTD: (input) => zstdDecompressSync(input), GZIP: (input) => gunzipSync(input), BROTLI: (input) => brotliDecompressSync(input),
      },
      parsers: {
        timestampFromMilliseconds: ((v: bigint) => instant(v, 1000n)) as never,
        timestampFromMicroseconds: ((v: bigint) => instant(v, 1_000_000n)) as never,
        timestampFromNanoseconds: ((v: bigint) => instant(v, 1_000_000_000n)) as never,
        dateFromDays: ((d: number) => dateOf(d)) as never,
      },
    });
  } catch (error) {
    return refuse('unreadable', `the Parquet data does not read: ${(error as Error).message}`);
  }
  const scales = new Map(columns.filter((c) => c.scale !== undefined).map((c) => [c.name, c.scale!]));
  const rows = raw.map((r) => Object.fromEntries(columns.map((c) => {
    const v = r[c.name];
    // A decimal at its scale, as text (its double is exact to fifteen significant digits).
    if (c.type === 'decimal' && typeof v === 'number' && scales.has(c.name)) return [c.name, v.toFixed(scales.get(c.name))];
    return [c.name, json(v)];
  })));
  return { columns: columns.map(({ name, type }) => ({ name, type })), rows };
}

// ----------------------------------------------------------------------------- Iceberg

/** A table's files, by their paths relative to the table's location. */
export interface TableFiles {
  list(): string[];
  read(path: string): Promise<Buffer>;
}

type IcebergType = string | { type: 'struct' | 'list' | 'map'; [k: string]: unknown };
interface IcebergSchema { 'schema-id'?: number; fields: { id: number; name: string; required: boolean; type: IcebergType }[] }

function icebergColumnType(t: IcebergType): ColumnType {
  if (typeof t !== 'string') return 'json';
  if (t === 'boolean') return 'boolean';
  if (t === 'int' || t === 'long') return 'integer';
  if (t === 'float' || t === 'double' || t.startsWith('decimal')) return 'decimal';
  if (t === 'date') return 'date';
  if (t.startsWith('timestamp')) return 'timestamp';
  if (t === 'string' || t === 'uuid' || t === 'time') return 'string';
  return 'json';
}

/** The latest metadata file: by version-hint.text where there is one, else the highest version number, else the latest update. */
async function latestMetadata(files: TableFiles): Promise<Record<string, unknown>> {
  const all = files.list();
  const candidates = all.filter((p) => /^metadata\/.*\.metadata\.json(\.gz)?$/.test(p));
  if (candidates.length === 0) refuse('format', 'an Iceberg table has metadata/*.metadata.json');
  const parse = async (p: string) => {
    const raw = await files.read(p);
    // Snapshot and sequence ids are 64-bit: kept as text, never rounded by JSON's numbers.
    const text = (p.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')
      .replace(/"(current-snapshot-id|snapshot-id|parent-snapshot-id|sequence-number|last-sequence-number)"\s*:\s*(-?\d+)/g, '"$1":"$2"');
    return JSON.parse(text) as Record<string, unknown>;
  };
  if (all.includes('metadata/version-hint.text')) {
    const v = (await files.read('metadata/version-hint.text')).toString('utf8').trim();
    const hinted = candidates.find((p) => p === `metadata/v${v}.metadata.json` || p === `metadata/v${v}.metadata.json.gz`);
    if (hinted !== undefined) return parse(hinted);
  }
  const numbered = candidates.map((p) => ({ p, n: Number(/^metadata\/v?(\d+)[-.]/.exec(p)?.[1] ?? Number.NaN) }));
  if (numbered.every((c) => Number.isFinite(c.n))) return parse(numbered.sort((a, b) => b.n - a.n)[0]!.p);
  const parsed = await Promise.all(candidates.map(parse));
  return parsed.sort((a, b) => Number(b['last-updated-ms'] ?? 0) - Number(a['last-updated-ms'] ?? 0))[0]!;
}

export interface IcebergTable extends Columnar {
  formatVersion: number;
  snapshotId: string | null;
  dataFiles: number;
}

/** An Iceberg table's current snapshot, every live data file's rows. */
export async function readIceberg(files: TableFiles, options: { maxRows?: number } = {}): Promise<IcebergTable> {
  const max = Math.min(MAX_ROWS, options.maxRows ?? MAX_ROWS);
  const meta = await latestMetadata(files);
  const formatVersion = Number(meta['format-version'] ?? 1);
  if (formatVersion < 1 || formatVersion > 2) refuse('format', `Iceberg format version ${formatVersion} is not one Silo reads`);
  const location = String(meta['location'] ?? '').replace(/\/+$/, '');
  const schemas = (meta['schemas'] as IcebergSchema[] | undefined) ?? (meta['schema'] !== undefined ? [meta['schema'] as IcebergSchema] : []);
  const schema = schemas.find((s) => s['schema-id'] === meta['current-schema-id']) ?? schemas.at(-1) ?? refuse('format', 'the Iceberg metadata has no schema');
  const columns = schema.fields.map((f) => ({ name: f.name, type: icebergColumnType(f.type) }));
  const current = meta['current-snapshot-id'];
  const snapshot = (meta['snapshots'] as { 'snapshot-id': number | string; 'manifest-list'?: string; manifests?: string[] }[] | undefined ?? [])
    .find((s) => String(s['snapshot-id']) === String(current));
  if (current === null || current === undefined || String(current) === '-1' || snapshot === undefined) return { columns, rows: [], formatVersion, snapshotId: null, dataFiles: 0 };
  // A path in the table, relative to its location (a file:, s3: or gs: URI, or a plain path).
  const relative = (uri: string) => {
    const clean = uri.replace(/^file:\/\/(?=\/)/, '');
    const base = location.replace(/^file:\/\/(?=\/)/, '');
    if (!clean.startsWith(`${base}/`)) refuse('format', 'a file of the Iceberg table lies outside the table\'s location');
    return clean.slice(base.length + 1);
  };
  const manifests: string[] = [];
  if (snapshot['manifest-list'] !== undefined) {
    for (const m of readAvro(await files.read(relative(snapshot['manifest-list']))).rows) {
      // v2: 0 data manifests, 1 delete manifests.
      if (Number(m['content'] ?? 0) !== 0) refuse('deletes', 'the Iceberg table has row-level deletes, which Silo does not read yet');
      manifests.push(String(m['manifest_path']));
    }
  } else {
    manifests.push(...(snapshot.manifests ?? []));
  }
  const dataFiles: { path: string; format: string }[] = [];
  for (const path of manifests) {
    for (const entry of readAvro(await files.read(relative(path))).rows) {
      if (Number(entry['status']) === 2) continue; // deleted
      const file = entry['data_file'] as Record<string, unknown>;
      if (Number(file['content'] ?? 0) !== 0) refuse('deletes', 'the Iceberg table has row-level deletes, which Silo does not read yet');
      dataFiles.push({ path: String(file['file_path']), format: String(file['file_format']).toUpperCase() });
    }
  }
  const rows: Record<string, unknown>[] = [];
  for (const f of dataFiles) {
    const bytes = await files.read(relative(f.path));
    let read: Record<string, unknown>[];
    if (f.format === 'PARQUET') read = (await readParquet(bytes, { maxRows: max - rows.length })).rows;
    else if (f.format === 'AVRO') read = readAvro(bytes, { maxRows: max - rows.length }).rows;
    else return refuse('format', `Iceberg ${f.format} data files are not ones Silo reads`);
    // The table's columns, in its schema's order (a column a file lacks, added later, is empty there).
    for (const r of read) rows.push(Object.fromEntries(columns.map((c) => [c.name, r[c.name] ?? null])));
    if (rows.length > max) refuse('bounds', `the Iceberg table holds more than ${max} rows`);
  }
  return { columns, rows, formatVersion, snapshotId: String(current), dataFiles: dataFiles.length };
}

/** A table's files from a zip of its folder (paths relative to its location). */
export async function zipTableFiles(zip: Buffer): Promise<TableFiles> {
  const source = { size: zip.length, read: async (start: number, end: number) => zip.subarray(start, end) };
  const archive = await zipEntries(source);
  const contents = new Map<string, Buffer>();
  for await (const { entry, body } of zipContents(source, archive)) {
    // A zip may hold the folder itself at its root: paths are taken from metadata/ or data/ down.
    const at = entry.name.search(/(^|\/)(metadata|data)\//);
    if (at < 0) continue;
    contents.set(entry.name.slice(entry.name[at] === '/' ? at + 1 : at), body);
  }
  return {
    list: () => [...contents.keys()],
    read: async (path) => contents.get(path) ?? refuse('format', `the Iceberg table's ${path} is not in the zip`),
  };
}

/** An Avro file's rows as columnar data. */
export function readAvroColumnar(bytes: Buffer, options: { maxRows?: number } = {}): Columnar {
  const f = readAvro(bytes, options);
  const schema = f.schema as AvroSchema;
  const columns = typeof schema === 'object' && !Array.isArray(schema) && schema.type === 'record'
    ? (schema.fields ?? []).map((fl) => ({ name: fl.name, type: columnTypeOf(fl.type) }))
    : [{ name: 'value', type: columnTypeOf(schema) }];
  return { columns, rows: f.rows };
}
