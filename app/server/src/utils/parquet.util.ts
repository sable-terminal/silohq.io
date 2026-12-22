// Rows as an Apache Parquet file (spec 2.6: Siloes contents "in their original formats plus
// Parquet"), through hyparquet-writer. A column is BOOLEAN, DOUBLE or STRING by its values;
// an object or array is written as JSON text, so nothing is lost. Columns are the union of
// the rows' keys, in the order first seen.

import { parquetWriteBuffer } from 'hyparquet-writer';

type Row = Readonly<Record<string, unknown>>;

export function rowsToParquet(rows: readonly Row[]): Buffer {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const name of Object.keys(row)) {
      if (!seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
  }
  if (names.length === 0) names.push('empty');
  const columnData = names.map((name) => {
    const values = rows.map((row) => row[name] ?? null);
    const present = values.filter((v) => v !== null);
    if (present.length > 0 && present.every((v) => typeof v === 'boolean')) return { name, data: values as (boolean | null)[], type: 'BOOLEAN' as const };
    if (present.length > 0 && present.every((v) => typeof v === 'number')) return { name, data: values as (number | null)[], type: 'DOUBLE' as const };
    return {
      name, type: 'STRING' as const,
      data: values.map((v) => (v === null ? null : typeof v === 'string' ? v : JSON.stringify(v))),
    };
  });
  return Buffer.from(parquetWriteBuffer({ columnData }));
}

/** D326: the column types a Silo's rows are kept in, as Parquet keeps them. */
export type TypedColumn = { name: string; type: 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp' | 'json' };

/**
 * D326: rows as a Parquet file with each column typed as its field is, for a Silo's rows kept in the
 * customer's lake, so their own tools read them as they are: text, 64-bit whole numbers, booleans,
 * instants (to the millisecond) and JSON. A decimal is kept as its text, exact; a date as its ISO text.
 * A value missing from a row is null.
 */
export function typedRowsToParquet(columns: readonly TypedColumn[], rows: readonly Row[]): Buffer {
  const columnData = (columns.length === 0 ? [{ name: 'empty', type: 'string' as const }] : columns).map((c) => {
    const values = rows.map((row) => row[c.name] ?? null);
    switch (c.type) {
      case 'integer':
        return { name: c.name, type: 'INT64' as const, data: values.map((v) => (v === null ? null : BigInt(v as string | number))) };
      case 'boolean':
        return { name: c.name, type: 'BOOLEAN' as const, data: values as (boolean | null)[] };
      case 'timestamp':
        return { name: c.name, type: 'TIMESTAMP' as const, data: values.map((v) => (v === null ? null : new Date(String(v)))) };
      case 'json':
        return { name: c.name, type: 'JSON' as const, data: values };
      default:
        return { name: c.name, type: 'STRING' as const, data: values.map((v) => (v === null ? null : typeof v === 'string' ? v : String(v))) };
    }
  });
  return Buffer.from(parquetWriteBuffer({ columnData: columnData as never }));
}

/** ENG-703: how a column of the Data Silo is written to Parquet: whole numbers, floating point, booleans, or text kept exact. */
export type ExportedKind = 'int64' | 'double' | 'boolean' | 'string';

/**
 * ENG-703: rows exactly as the Data Silo's engine gave them (values as text), as Parquet with each column written as its
 * kind. Text stays exact: decimals, dates, times, JSON and integers too large for 64 bits are written as the engine's
 * own text, and schema.json beside the files names each column's engine type.
 */
export function engineRowsToParquet(columns: readonly { name: string; kind: ExportedKind }[], rows: readonly (readonly (string | null)[])[]): Buffer {
  const columnData = columns.map((c, i) => {
    const values = rows.map((row) => row[i] ?? null);
    switch (c.kind) {
      case 'int64':
        return { name: c.name, type: 'INT64' as const, data: values.map((v) => (v === null ? null : BigInt(v))) };
      case 'double':
        return { name: c.name, type: 'DOUBLE' as const, data: values.map((v) => (v === null ? null : Number(v))) };
      case 'boolean':
        return { name: c.name, type: 'BOOLEAN' as const, data: values.map((v) => (v === null ? null : v === '1' || v.toLowerCase() === 'true')) };
      default:
        return { name: c.name, type: 'STRING' as const, data: values };
    }
  });
  return Buffer.from(parquetWriteBuffer({ columnData: columnData as never }));
}
