// Exports in every format a table is read in (D353): TSV, fixed-width text, JSON, NDJSON, XML,
// Parquet, Avro and an Iceberg table (zipped), beside CSV, Excel and PDF. Pure: the export's
// document in (document.service.ts: its head and its table), bytes out.
//
// What must travel with the figures travels in every one (invariants 7 and 10): the export's
// name, its markings, when it was computed, its coverage and what this reader may not see. Text
// formats print the head first (TSV and fixed-width as label and value lines above the table,
// JSON as head beside rows, NDJSON as its first line, XML as its head element); the columnar
// formats keep it in their own metadata: Parquet's key-value metadata, Avro's header, an Iceberg
// table's properties, each as "silo.export", a JSON object of the head and the markings. An
// omitted, masked or disputed value is written as document.service.ts states it, never as a gap.
//
// Columns keep their names where the format allows; Avro and Iceberg need names of letters,
// digits and underscores, so a column is renamed to one (its own name kept as its doc, and in the
// Iceberg table's name mapping). A column's type is the narrowest every value fits: boolean, a
// whole number (long), a number (double), else text, an object or list as JSON.

import { randomUUID } from 'node:crypto';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { avroName, writeAvro, type AvroField } from '../../utils/avroWrite.util.ts';
import type { ExportDocument } from './document.service.ts';
import { zip } from './xlsx.service.ts';
import { toGeometry } from '../../utils/geometry.util.ts';
import { writeGeo, type GeoWriteFormat, type WriteFeature } from '../../utils/geoWrite.util.ts';
import { AppError } from '../../utils/errors.util.ts';

type Kind = 'boolean' | 'long' | 'double' | 'string';

const headOf = (doc: ExportDocument): Record<string, string | number> => Object.fromEntries(doc.head);
const exportMeta = (doc: ExportDocument): string => JSON.stringify({ name: doc.name, markings: doc.markings, head: headOf(doc) });

/** A cell as text: JSON for an object or list. */
const asText = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

/** The narrowest type every present value of a column fits. */
function kindOf(values: readonly unknown[]): Kind {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (present.length === 0) return 'string';
  if (present.every((v) => typeof v === 'boolean')) return 'boolean';
  if (present.every((v) => typeof v === 'number' && Number.isInteger(v) && Number.isSafeInteger(v))) return 'long';
  if (present.every((v) => typeof v === 'number' && Number.isFinite(v))) return 'double';
  return 'string';
}

interface Column { name: string; safe: string; kind: Kind; values: unknown[] }

function columnsOf(doc: ExportDocument): Column[] {
  const taken = new Set<string>();
  return doc.header.map((name, i) => {
    const values = doc.rows.map((r) => r[i] ?? null);
    return { name, safe: avroName(name, taken), kind: kindOf(values), values };
  });
}

/** A column's value as its type stores it. */
function stored(kind: Kind, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (kind === 'long') return BigInt(value as number);
  if (kind === 'string') return asText(value);
  return value;
}

// ----------------------------------------------------------------------------- text

/** TSV: the head as label and value lines, a blank line, then the table; a tab or line break in a value made a space. */
export function renderTsv(doc: ExportDocument): Buffer {
  const cell = (v: unknown) => asText(v).replace(/[\t\r\n]+/g, ' ');
  const line = (cells: readonly unknown[]) => `${cells.map(cell).join('\t')}\r\n`;
  return Buffer.from(`${doc.head.map(line).join('')}\r\n${line(doc.header)}${doc.rows.map(line).join('')}`, 'utf8');
}

/** Fixed-width: the head as lines, a blank line, then each column as wide as its widest value, padded with spaces. */
export function renderFixedWidth(doc: ExportDocument): Buffer {
  const cell = (v: unknown) => asText(v).replace(/[\r\n]+/g, ' ');
  const widths = doc.header.map((h, i) => Math.max(h.length, ...doc.rows.map((r) => cell(r[i]).length)));
  const line = (cells: readonly unknown[]) => `${cells.map((c, i) => cell(c).padEnd(widths[i]!, ' ')).join(' ').trimEnd()}\r\n`;
  const head = doc.head.map(([label, value]) => `${label}: ${asText(value)}\r\n`).join('');
  return Buffer.from(`${head}\r\n${line(doc.header)}${doc.rows.map(line).join('')}`, 'utf8');
}

/** JSON: { export, markings, head, columns, rows }, each row an object of column to value. */
export function renderJson(doc: ExportDocument): Buffer {
  const rows = doc.rows.map((r) => Object.fromEntries(doc.header.map((h, i) => [h, r[i] ?? null])));
  return Buffer.from(`${JSON.stringify({ export: doc.name, markings: doc.markings, head: headOf(doc), columns: doc.header, rows }, null, 2)}\n`, 'utf8');
}

/** NDJSON: the head on the first line, as { "silo.export": ... }; then a row an object a line. */
export function renderNdjson(doc: ExportDocument): Buffer {
  const lines = [JSON.stringify({ 'silo.export': JSON.parse(exportMeta(doc)) }),
    ...doc.rows.map((r) => JSON.stringify(Object.fromEntries(doc.header.map((h, i) => [h, r[i] ?? null]))))];
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

const xmlText = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)
  // Characters XML 1.0 cannot hold at all are dropped.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

/** XML: the export's head and markings, then each row's cells named by their columns (as attributes, so any name goes). */
export function renderXml(doc: ExportDocument): Buffer {
  const head = doc.head.map(([label, value]) => `    <item label="${xmlText(label)}">${xmlText(asText(value))}</item>`).join('\n');
  const markings = doc.markings.map((m) => `    <marking>${xmlText(m)}</marking>`).join('\n');
  const rows = doc.rows.map((r) => `    <row>\n${doc.header.map((h, i) => `      <cell column="${xmlText(h)}"${r[i] === null || r[i] === undefined ? ' null="true"/>' : `>${xmlText(asText(r[i]))}</cell>`}`).join('\n')}\n    </row>`).join('\n');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<export name="${xmlText(doc.name)}">\n  <markings>\n${markings}\n  </markings>\n  <head>\n${head}\n  </head>\n  <rows>\n${rows}\n  </rows>\n</export>\n`, 'utf8');
}

// ----------------------------------------------------------------------------- columnar

const PARQUET_TYPES: Readonly<Record<Kind, 'BOOLEAN' | 'INT64' | 'DOUBLE' | 'STRING'>> = { boolean: 'BOOLEAN', long: 'INT64', double: 'DOUBLE', string: 'STRING' };

function parquetOf(columns: readonly Column[], doc: ExportDocument, useSafeNames: boolean): Buffer {
  const columnData = (columns.length === 0 ? [{ name: 'empty', safe: 'empty', kind: 'string' as Kind, values: doc.rows.map(() => null) }] : columns).map((c) => ({
    name: useSafeNames ? c.safe : c.name, type: PARQUET_TYPES[c.kind], data: c.values.map((v) => stored(c.kind, v)) as never,
  }));
  return Buffer.from(parquetWriteBuffer({ columnData, kvMetadata: [{ key: 'silo.export', value: exportMeta(doc) }] }));
}

/** Parquet: a column each, typed; the head in the file's key-value metadata. */
export function renderParquet(doc: ExportDocument): Buffer {
  return parquetOf(columnsOf(doc), doc, false);
}

const AVRO_TYPES: Readonly<Record<Kind, 'boolean' | 'long' | 'double' | 'string'>> = { boolean: 'boolean', long: 'long', double: 'double', string: 'string' };

/** Avro: a record a row, each field nullable and typed; the head in the file's header. */
export function renderAvro(doc: ExportDocument): Buffer {
  const columns = columnsOf(doc);
  const fields: AvroField[] = columns.map((c) => ({ name: c.safe, type: ['null', AVRO_TYPES[c.kind]], default: null, ...(c.safe === c.name ? {} : { doc: c.name }) }));
  const records = doc.rows.map((_, r) => Object.fromEntries(columns.map((c) => [c.safe, stored(c.kind, c.values[r])])));
  return writeAvro({ type: 'record', name: 'row', fields }, records, { 'silo.export': exportMeta(doc) });
}

// Iceberg's manifest list and manifest entry, as its specification has them (format version 2).
const MANIFEST_FILE = {
  type: 'record' as const, name: 'manifest_file', fields: [
    { name: 'manifest_path', type: 'string' as const, 'field-id': 500 }, { name: 'manifest_length', type: 'long' as const, 'field-id': 501 },
    { name: 'partition_spec_id', type: 'int' as const, 'field-id': 502 }, { name: 'content', type: 'int' as const, 'field-id': 517 },
    { name: 'sequence_number', type: 'long' as const, 'field-id': 515 }, { name: 'min_sequence_number', type: 'long' as const, 'field-id': 516 },
    { name: 'added_snapshot_id', type: 'long' as const, 'field-id': 503 }, { name: 'added_files_count', type: 'int' as const, 'field-id': 504 },
    { name: 'existing_files_count', type: 'int' as const, 'field-id': 505 }, { name: 'deleted_files_count', type: 'int' as const, 'field-id': 506 },
    { name: 'added_rows_count', type: 'long' as const, 'field-id': 512 }, { name: 'existing_rows_count', type: 'long' as const, 'field-id': 513 },
    { name: 'deleted_rows_count', type: 'long' as const, 'field-id': 514 },
  ],
};
const MANIFEST_ENTRY = {
  type: 'record' as const, name: 'manifest_entry', fields: [
    { name: 'status', type: 'int' as const, 'field-id': 0 },
    { name: 'snapshot_id', type: ['null', 'long'] as ('null' | 'long')[], 'field-id': 1, default: null },
    { name: 'sequence_number', type: ['null', 'long'] as ('null' | 'long')[], 'field-id': 3, default: null },
    { name: 'file_sequence_number', type: ['null', 'long'] as ('null' | 'long')[], 'field-id': 4, default: null },
    {
      name: 'data_file', 'field-id': 2, type: {
        type: 'record' as const, name: 'r2', fields: [
          { name: 'content', type: 'int' as const, 'field-id': 134 }, { name: 'file_path', type: 'string' as const, 'field-id': 100 },
          { name: 'file_format', type: 'string' as const, 'field-id': 101 },
          { name: 'partition', type: { type: 'record' as const, name: 'r102', fields: [] }, 'field-id': 102 },
          { name: 'record_count', type: 'long' as const, 'field-id': 103 }, { name: 'file_size_in_bytes', type: 'long' as const, 'field-id': 104 },
        ],
      },
    },
  ],
};

/**
 * An Iceberg table (format version 2), zipped: its metadata file (with the head in its properties
 * and a name mapping, so engines that match columns by name read it), the current snapshot's
 * manifest list and its one manifest (Avro), and the rows as one Parquet data file.
 */
export function renderIceberg(doc: ExportDocument, at: Date): Buffer {
  const columns = columnsOf(doc);
  const location = 'file:///silo-export';
  const tableUuid = randomUUID();
  const snapshotId = BigInt(at.getTime()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
  const data = parquetOf(columns, doc, true);
  const dataPath = `${location}/data/00000-0-${randomUUID()}.parquet`;
  const schema = {
    type: 'struct', 'schema-id': 0,
    fields: columns.map((c, i) => ({ id: i + 1, name: c.safe, required: false, type: c.kind, ...(c.safe === c.name ? {} : { doc: c.name }) })),
  };
  const manifest = writeAvro(MANIFEST_ENTRY, [{
    status: 1, snapshot_id: snapshotId, sequence_number: 1n, file_sequence_number: 1n,
    data_file: { content: 0, file_path: dataPath, file_format: 'PARQUET', partition: {}, record_count: BigInt(doc.rows.length), file_size_in_bytes: BigInt(data.length) },
  }], { schema: JSON.stringify(schema), 'partition-spec': '[]', 'partition-spec-id': '0', 'format-version': '2', content: 'data' });
  const manifestPath = `${location}/metadata/${randomUUID()}-m0.avro`;
  const manifestList = writeAvro(MANIFEST_FILE, [{
    manifest_path: manifestPath, manifest_length: BigInt(manifest.length), partition_spec_id: 0, content: 0, sequence_number: 1n, min_sequence_number: 1n,
    added_snapshot_id: snapshotId, added_files_count: 1, existing_files_count: 0, deleted_files_count: 0,
    added_rows_count: BigInt(doc.rows.length), existing_rows_count: 0n, deleted_rows_count: 0n,
  }], { 'snapshot-id': String(snapshotId), 'sequence-number': '1', 'format-version': '2' });
  const listPath = `${location}/metadata/snap-${snapshotId}-1-${randomUUID()}.avro`;
  const metadata = {
    'format-version': 2, 'table-uuid': tableUuid, location, 'last-sequence-number': 1, 'last-updated-ms': at.getTime(), 'last-column-id': columns.length,
    'current-schema-id': 0, schemas: [schema], 'default-spec-id': 0, 'partition-specs': [{ 'spec-id': 0, fields: [] }], 'last-partition-id': 999,
    'default-sort-order-id': 0, 'sort-orders': [{ 'order-id': 0, fields: [] }],
    properties: {
      'silo.export': exportMeta(doc),
      'schema.name-mapping.default': JSON.stringify(columns.map((c, i) => ({ 'field-id': i + 1, names: c.safe === c.name ? [c.safe] : [c.safe, c.name] }))),
    },
    'current-snapshot-id': '__SNAPSHOT__',
    snapshots: [{ 'snapshot-id': '__SNAPSHOT__', 'sequence-number': 1, 'timestamp-ms': at.getTime(), 'manifest-list': listPath, summary: { operation: 'append' }, 'schema-id': 0 }],
    'snapshot-log': [{ 'timestamp-ms': at.getTime(), 'snapshot-id': '__SNAPSHOT__' }],
    'metadata-log': [],
  };
  // A snapshot id is a 64-bit integer: written as a JSON number, exactly.
  const metadataJson = JSON.stringify(metadata, null, 2).replaceAll('"__SNAPSHOT__"', snapshotId.toString());
  const strip = (p: string) => p.slice(location.length + 1);
  return zip([
    ['metadata/v1.metadata.json', Buffer.from(metadataJson, 'utf8')],
    ['metadata/version-hint.text', Buffer.from('1', 'utf8')],
    [strip(listPath), manifestList],
    [strip(manifestPath), manifest],
    [strip(dataPath), data],
  ]);
}

// ----------------------------------------------------------------------------- maps (D354)

const GEOMETRY_TEXT = /^\s*(\{|(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\b)/i;

/** The first column every present value of which is a geometry (GeoJSON, WKT or a latitude and longitude); none, undefined. */
function geometryColumn(doc: ExportDocument): number | undefined {
  const found = doc.header.findIndex((_, i) => {
    const values = doc.rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined && v !== '');
    if (values.length === 0) return false;
    return values.every((v) => {
      if (typeof v === 'string' && !GEOMETRY_TEXT.test(v)) return false;
      if (typeof v !== 'string' && (typeof v !== 'object' || v === null)) return false;
      try {
        toGeometry(v);
        return true;
      } catch {
        return false;
      }
    });
  });
  return found < 0 ? undefined : found;
}

/**
 * The answer as a map (D354): its rows with a geometry as features, the other columns as their
 * properties (an object or list as JSON). A row with no geometry is left out and counted; an answer
 * holding no geometry is refused, never mapped somewhere it is not.
 */
export function renderMap(doc: ExportDocument, format: GeoWriteFormat, at: Date): { bytes: Buffer; leftOut: number } {
  const column = geometryColumn(doc);
  if (column === undefined) {
    throw new AppError('validation', 'the answer holds no geometry to map: export it as a table instead', { code: 'render.no_geometry' });
  }
  const features: WriteFeature[] = [];
  let leftOut = 0;
  for (const row of doc.rows) {
    const value = row[column];
    if (value === null || value === undefined || value === '') { leftOut += 1; continue; }
    const properties: WriteFeature['properties'] = {};
    doc.header.forEach((h, i) => {
      if (i === column) return;
      const v = row[i] ?? null;
      properties[h] = v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : asText(v);
    });
    features.push({ geometry: toGeometry(value), properties });
  }
  const written = writeGeo(format, { name: doc.name, meta: exportMeta(doc), features }, at);
  return { bytes: written.bytes, leftOut };
}
