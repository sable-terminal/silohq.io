// Reading files for Import (spec 68.2): what a file is, judged from its bytes and never from
// the client's header, and the rows of a tabular file. Pure: no I/O.
//
// Tabular: CSV and TSV (RFC 4180 quoting; the delimiter is whichever of tab or comma the
// header line holds more of), fixed-width records (fixedWidth.service.ts), and Excel workbooks
// (read in workbook.service.ts), and (D352) X12 and EDIFACT interchanges. A structured or prose document is a PDF, plain text or an image; which of the two
// it is follows from the definition its source uses. A DXF drawing (D355) is a site plan. An IFC
// model (D356) reads as a table, a row an element.

import { AppError } from '../../utils/errors.util.ts';
import { parseDelimited } from '../../utils/delimited.util.ts';
import { decoded, fixedWidthSpans, type Encoding } from './fixedWidth.service.ts';
import { geographicType, type GeoContentType } from './geographic.service.ts';
import { columnarType, type ColumnarContentType } from './columnar.service.ts';
import { ediRows, EdiError, ediStandardOf, parseEdi } from '../../utils/edi.util.ts';
import { isDxf } from '../../utils/dxf.util.ts';
import { dwgVersionOf } from '../../utils/dwg.util.ts';
import { IfcError, ifcTable, isIfc, readIfc } from '../../utils/ifc.util.ts';
export { parseDelimited };

export type Sniffed =
  | { kind: 'tabular'; contentType: 'text/csv' | 'text/tab-separated-values' }
  /** Records in columns at fixed positions (fixedWidth.service.ts). */
  | { kind: 'fixed_width'; contentType: 'text/plain'; encoding: Encoding }
  | { kind: 'document'; contentType: 'application/pdf' | 'text/plain' | 'image/png' | 'image/jpeg' | typeof WORD_DOCUMENT }
  | { kind: 'workbook'; contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
  | { kind: 'other'; contentType: 'application/octet-stream' }
  /** GeoJSON, KML, KMZ, GPX, a zipped Shapefile or a GeoPackage, read as a table (geographic.service.ts, D310). */
  | { kind: 'geographic'; contentType: GeoContentType }
  /** Avro, Parquet, or an Iceberg table zipped, read as a table (columnar.service.ts, D317). */
  | { kind: 'columnar'; contentType: ColumnarContentType }
  /** An X12 or EDIFACT interchange (D352), read as a table: a row a transaction, its fields by position. */
  | { kind: 'edi'; contentType: 'application/EDI-X12' | 'application/EDIFACT' }
  /** A DXF (D355) or DWG (D360) drawing: a site plan, registered for the canvas. */
  | { kind: 'drawing'; contentType: 'image/vnd.dxf' | 'image/vnd.dwg' }
  /** An IFC building model (D356), read as a table: a row an element, its properties as columns. */
  | { kind: 'building'; contentType: 'application/x-step' };

const starts = (bytes: Buffer, magic: number[]) => magic.every((b, i) => bytes[i] === b);

/** A Word document's media type. */
export const WORD_DOCUMENT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function sniff(bytes: Buffer, filename: string): Sniffed {
  // Columnar first: an Iceberg table is a zip too, and its metadata says what it is.
  const columnar = columnarType(bytes);
  if (columnar !== undefined) return { kind: 'columnar', contentType: columnar };
  const geographic = geographicType(bytes, filename);
  if (geographic !== undefined) return { kind: 'geographic', contentType: geographic };
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46])) return { kind: 'document', contentType: 'application/pdf' };
  if (isDxf(bytes)) return { kind: 'drawing', contentType: 'image/vnd.dxf' };
  if (dwgVersionOf(bytes) !== undefined) return { kind: 'drawing', contentType: 'image/vnd.dwg' };
  if (isIfc(bytes)) return { kind: 'building', contentType: 'application/x-step' };
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'document', contentType: 'image/png' };
  if (starts(bytes, [0xff, 0xd8, 0xff])) return { kind: 'document', contentType: 'image/jpeg' };
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    if (/\.xlsx$/i.test(filename)) return { kind: 'workbook', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    // A Word document: its text is what Silo's AI reads (documentForModel).
    if (/\.docx$/i.test(filename)) return { kind: 'document', contentType: WORD_DOCUMENT };
    return { kind: 'other', contentType: 'application/octet-stream' };
  }
  const text = bytes.subarray(0, 64 * 1024).toString('utf8');
  if (text.includes('�') || /[\u0000-\u0008\u000E-\u001F]/.test(text)) {
    // Not UTF-8: an older system's Windows-1252 export is still records, when its columns show.
    const legacy = decoded(bytes.subarray(0, 64 * 1024), 'windows-1252');
    if (legacy !== undefined && fixedWidthSpans(legacy.split(/\r?\n/).slice(0, 500)) !== undefined) {
      return { kind: 'fixed_width', contentType: 'text/plain', encoding: 'windows-1252' };
    }
    return { kind: 'other', contentType: 'application/octet-stream' };
  }
  // D352: an interchange begins with its envelope.
  const standard = ediStandardOf(text);
  if (standard !== undefined) return { kind: 'edi', contentType: standard === 'x12' ? 'application/EDI-X12' : 'application/EDIFACT' };
  const header = text.split(/\r?\n/, 1)[0] ?? '';
  const tabs = header.split('\t').length - 1;
  const commas = header.split(',').length - 1;
  if (tabs > 0 && tabs >= commas) return { kind: 'tabular', contentType: 'text/tab-separated-values' };
  // Columns blank on every line, splitting fields that nearly every line reaches: fixed-width records.
  if (fixedWidthSpans(text.split(/\r?\n/).slice(0, 500)) !== undefined) return { kind: 'fixed_width', contentType: 'text/plain', encoding: 'utf-8' };
  if (commas > 0 && /\.(csv|txt)$/i.test(filename)) return { kind: 'tabular', contentType: 'text/csv' };
  if (commas > 0 && text.split(/\r?\n/).slice(0, 5).every((l) => l.length === 0 || l.split(',').length === commas + 1)) {
    return { kind: 'tabular', contentType: 'text/csv' };
  }
  return { kind: 'document', contentType: 'text/plain' };
}

/** Rows of a delimited file: the header names, and each row's cells by header. */
const INTEGER = /^-?\d{1,19}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** A date written without separators (20261125), as older systems' exports write them: a real calendar date only. */
function compactDate(t: string): string | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (m === null) return undefined;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : undefined;
}

/** A cell as its field's type; an empty cell is null; undefined when it is not of the type. */
export function cellValue(text: string, type: 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp' | 'json'): unknown {
  const t = text.trim();
  if (t.length === 0) return null;
  switch (type) {
    case 'string': return text;
    case 'integer': return INTEGER.test(t) ? t : undefined;
    case 'decimal': return DECIMAL.test(t.replaceAll(',', '')) ? t.replaceAll(',', '') : undefined;
    case 'boolean': return /^(true|yes|y|1)$/i.test(t) ? true : /^(false|no|n|0)$/i.test(t) ? false : undefined;
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : compactDate(t);
    // ISO 8601 only: Date.parse alone reads "A-1" as a date.
    case 'timestamp': return !TIMESTAMP.test(t) || Number.isNaN(Date.parse(t)) ? undefined : new Date(t).toISOString();
    case 'json':
      try {
        return JSON.parse(t) as unknown;
      } catch {
        return undefined;
      }
  }
}

// ----------------------------------------------------------------------------- drafting a definition (68.3)

type ImportType = 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp';

/** A header as a field name: lower snake case, starting with a letter, no double underscore. */
/** The fields Silo adds to every imported row. */
const OWN_FIELDS: ReadonlySet<string> = new Set(['row_ref', 'received_at']);

export function fieldNameOf(header: string, taken: Set<string>): string {
  let base = header.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_{2,}/g, '_');
  if (!/^[a-z]/.test(base)) base = `f_${base}`.replace(/_{2,}/g, '_').replace(/_+$/, '');
  base = base.slice(0, 60) || 'field';
  // A column named as one of Silo's own fields (row_ref, received_at: when the file came in) is the file's own: said so.
  let name = OWN_FIELDS.has(base) ? `${base}_in_file` : base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`.slice(0, 63);
  taken.add(name);
  return name;
}

/** The narrowest type every non-empty value of a column reads as; a column with no value is text. */
export function inferType(values: readonly string[], typed: (text: string, type: ImportType) => unknown = cellValue): ImportType {
  const present = values.filter((v) => v.trim().length > 0);
  if (present.length === 0) return 'string';
  for (const type of ['integer', 'decimal', 'boolean', 'date', 'timestamp'] as const) {
    // A column of 0s and 1s is a number, not a flag; a number is no timestamp.
    if (type === 'boolean' && present.every((v) => /^[01]$/.test(v.trim()))) continue;
    if (type === 'timestamp' && present.every((v) => /^-?\d+(\.\d+)?$/.test(v.trim()))) continue;
    if (present.every((v) => typed(v, type) !== undefined)) return type;
  }
  return 'string';
}

/** A field name that reads like a key (an id, a reference, a number, a code). */
export const IDENTIFYING = /(^id$|_id$|^ref$|_ref$|reference|_no$|^no$|number$|^code$|_code$|^key$)/;

/**
 * A draft object for a tabular file: a field per column (named from its header, typed by its
 * values, read by column, certain) and, where a column looks like and behaves as a key (named
 * like one, never empty, never repeated), that column as its identifier. Structure only: the
 * draft holds header names and types, never a value.
 */
export function draftTabular(name: string, header: readonly string[], rows: readonly Record<string, string>[],
  typed?: (text: string, type: ImportType) => unknown) {
  const taken = new Set<string>(['row_ref', 'received_at']);
  const fields = header.filter((h) => h.length > 0).map((column) => ({
    name: fieldNameOf(column, taken), type: inferType(rows.map((r) => r[column] ?? ''), typed), extraction: { kind: 'column' as const, column },
  }));
  const identifier = fields.find((f) => IDENTIFYING.test(f.name) && (() => {
    const values = rows.map((r) => (r[f.extraction.column] ?? '').trim());
    return values.every((v) => v.length > 0) && new Set(values).size === values.length;
  })());
  return { name, ...(identifier === undefined ? {} : { identifier: identifier.name }), fields };
}

/**
 * D352: an interchange as a table: a row a transaction (message), its fields by position (BEG03,
 * N1[ST]02, NAD[SU]02-1) and the interchange's sender, receiver and control beside them; the
 * header every field any transaction has, in the order they first appear. One that does not hold
 * together is refused, never guessed past.
 */
/** An IFC model's elements as a table (D356): a row an element, its property sets and quantities as columns. */
export function buildingTable(bytes: Buffer): { header: string[]; rows: Record<string, string>[] } {
  try {
    return ifcTable(readIfc(bytes).model);
  } catch (error) {
    if (error instanceof IfcError) throw new AppError('validation', `the IFC model cannot be read: ${error.message}`, { code: 'import.ifc_invalid' });
    throw error;
  }
}

export function ediTable(bytes: Buffer): { header: string[]; rows: Record<string, string>[] } {
  let rows: Record<string, string>[];
  try {
    rows = ediRows(parseEdi(bytes.toString('latin1')));
  } catch (error) {
    if (error instanceof EdiError) throw new AppError('validation', `the interchange does not hold together: ${error.message}`, { code: 'import.edi_invalid' });
    throw error;
  }
  const header: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) if (!seen.has(key)) { seen.add(key); header.push(key); }
  return { header, rows };
}
