// Columnar files imported (D317): an Avro container file, a Parquet file, or an Iceberg table (its
// folder zipped: metadata/ and data/) read as a table (utils/avro.util.ts, utils/columnar.util.ts)
// and loaded through a definition like any tabular file: each field from the column of its name.
// The file carries its own types, so a draft takes them as they are; a value is converted to the
// field's type as a CSV cell would be, and one that is not of it names its row and field, never the
// value.

import { AppError } from '../../utils/errors.util.ts';
import { AvroError } from '../../utils/avro.util.ts';
import { ColumnarError, readAvroColumnar, readIceberg, readParquet, zipTableFiles, type Columnar } from '../../utils/columnar.util.ts';
import { fieldNameOf, IDENTIFYING } from './tabular.service.ts';

export const COLUMNAR_TYPES = {
  avro: 'application/avro',
  parquet: 'application/vnd.apache.parquet',
  iceberg: 'application/vnd.apache.iceberg+zip',
} as const;
export type ColumnarContentType = (typeof COLUMNAR_TYPES)[keyof typeof COLUMNAR_TYPES];

/** What a file is by its bytes: Avro (Obj 1), Parquet (PAR1 at both ends), an Iceberg table zipped (its metadata files in it). */
export function columnarType(bytes: Buffer): ColumnarContentType | undefined {
  if (bytes.length >= 4 && bytes.toString('latin1', 0, 3) === 'Obj' && bytes[3] === 1) return COLUMNAR_TYPES.avro;
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'PAR1' && bytes.toString('latin1', bytes.length - 4) === 'PAR1') return COLUMNAR_TYPES.parquet;
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04 && /metadata\/[^/]*\.metadata\.json/.test(bytes.toString('latin1'))) return COLUMNAR_TYPES.iceberg;
  return undefined;
}

export const isColumnar = (contentType: string): contentType is ColumnarContentType => (Object.values(COLUMNAR_TYPES) as string[]).includes(contentType);

/** A columnar file as a table; a refusal names what is wrong, never a value. */
export async function columnarTable(bytes: Buffer, contentType: ColumnarContentType): Promise<Columnar> {
  try {
    if (contentType === COLUMNAR_TYPES.avro) return readAvroColumnar(bytes);
    if (contentType === COLUMNAR_TYPES.parquet) return await readParquet(bytes);
    return await readIceberg(await zipTableFiles(bytes));
  } catch (error) {
    if (error instanceof AvroError || error instanceof ColumnarError) {
      throw new AppError('validation', error.message, { code: 'import.columnar_unreadable', details: { reason: error.reason } });
    }
    throw error;
  }
}

type FieldType = 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp' | 'json';
const LOADABLE_DECIMAL = /^-?\d{1,29}(\.\d{1,9})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A column's value as a field's type, as the loader takes it (integers and decimals as text); undefined where it is not of it. */
export function columnValue(v: unknown, type: FieldType): unknown {
  if (v === null || v === undefined) return null;
  switch (type) {
    case 'json': return v;
    case 'string': return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
    case 'integer': {
      const t = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : undefined) : typeof v === 'string' && /^-?\d{1,19}$/.test(v) ? v : undefined;
      return t;
    }
    // As the loader holds a decimal: 29 digits before the point, 9 after, no exponent (a double past that is not loadable).
    case 'decimal': {
      if (typeof v === 'string') return LOADABLE_DECIMAL.test(v) ? v : undefined;
      if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) >= 1e29) return undefined;
      const text = /e/i.test(String(v)) ? v.toFixed(9).replace(/\.?0+$/, '') : String(v);
      const fixed = LOADABLE_DECIMAL.test(text) ? text : v.toFixed(9).replace(/\.?0+$/, '');
      return LOADABLE_DECIMAL.test(fixed) ? fixed : undefined;
    }
    case 'boolean': return typeof v === 'boolean' ? v : undefined;
    case 'date': return typeof v === 'string' && DATE.test(v) ? v : typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString().slice(0, 10) : undefined;
    // Microseconds kept where the file has them.
    case 'timestamp': return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? (/[zZ]|[+-]\d{2}:\d{2}$/.test(v) ? v : `${v}Z`) : undefined;
  }
}

/** A definition object drafted from a columnar table: a field a column, its type the file's own. */
export function draftColumnar(name: string, table: Columnar) {
  const taken = new Set<string>(['row_ref', 'received_at']);
  const fields = table.columns.map((c) => ({ name: fieldNameOf(c.name, taken), type: c.type as FieldType, extraction: { kind: 'column' as const, column: c.name } }));
  const identifier = fields.find((f) => IDENTIFYING.test(f.name) && (f.type === 'string' || f.type === 'integer') && (() => {
    const values = table.rows.map((r) => r[f.extraction.column]);
    return values.every((v) => v !== null && v !== undefined && v !== '') && new Set(values.map(String)).size === values.length;
  })());
  return { name, ...(identifier === undefined ? {} : { identifier: identifier.name }), fields };
}
