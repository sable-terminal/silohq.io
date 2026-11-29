// Apache Avro object container files written (D353): one block of records, uncompressed (codec
// null), the schema and any further metadata in the header, a sync marker after it. The types
// needed to carry a table and Iceberg's manifests: null, boolean, int, long, double, string,
// records (with Iceberg's field-id kept on each field) and unions, a value taking the first
// branch it fits (null where it is null). Read back by avro.util.ts. Pure: no I/O.

import { randomBytes } from 'node:crypto';

export type AvroPrimitive = 'null' | 'boolean' | 'int' | 'long' | 'double' | 'string';
export interface AvroField { name: string; type: AvroType; doc?: string; 'field-id'?: number; default?: null }
export interface AvroRecord { type: 'record'; name: string; fields: AvroField[] }
export type AvroType = AvroPrimitive | AvroRecord | AvroType[];

/** A long as Avro's zig-zag variable-length bytes. */
function long(value: bigint, out: number[]): void {
  let n = (value << 1n) ^ (value >> 63n);
  n = BigInt.asUintN(64, n);
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) byte |= 0x80;
    out.push(byte);
  } while (n !== 0n);
}

function bytes(b: Buffer, out: number[]): void {
  long(BigInt(b.length), out);
  for (const x of b) out.push(x);
}

const fits = (type: AvroType, value: unknown): boolean => {
  if (value === null || value === undefined) return type === 'null';
  if (Array.isArray(type)) return type.some((t) => fits(t, value));
  if (typeof type === 'object') return typeof value === 'object';
  switch (type) {
    case 'boolean': return typeof value === 'boolean';
    case 'int': case 'long': return typeof value === 'bigint' || (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && /^-?\d+$/.test(value));
    case 'double': return typeof value === 'number';
    case 'string': return true;
    default: return false;
  }
};

function encode(type: AvroType, value: unknown, out: number[]): void {
  if (Array.isArray(type)) {
    const branch = type.findIndex((t) => fits(t, value));
    if (branch < 0) throw new Error(`a value fits no branch of its union: ${JSON.stringify(type)}`);
    long(BigInt(branch), out);
    encode(type[branch]!, value, out);
    return;
  }
  if (typeof type === 'object') {
    const record = (value ?? {}) as Record<string, unknown>;
    for (const field of type.fields) encode(field.type, record[field.name] ?? null, out);
    return;
  }
  switch (type) {
    case 'null': return;
    case 'boolean': out.push(value === true ? 1 : 0); return;
    case 'int': case 'long': long(BigInt(value as number | bigint | string), out); return;
    case 'double': {
      const b = Buffer.alloc(8);
      b.writeDoubleLE(value as number);
      for (const x of b) out.push(x);
      return;
    }
    case 'string': bytes(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8'), out); return;
  }
}

/** An object container file of the records, with the schema and metadata in its header. */
export function writeAvro(schema: AvroType, records: readonly unknown[], metadata: Readonly<Record<string, string>> = {}): Buffer {
  const header: number[] = [];
  const meta: [string, string][] = [['avro.schema', JSON.stringify(schema)], ['avro.codec', 'null'], ...Object.entries(metadata)];
  long(BigInt(meta.length), header);
  for (const [k, v] of meta) {
    bytes(Buffer.from(k, 'utf8'), header);
    bytes(Buffer.from(v, 'utf8'), header);
  }
  long(0n, header);
  const sync = randomBytes(16);
  const body: number[] = [];
  for (const r of records) encode(schema, r, body);
  const block: number[] = [];
  long(BigInt(records.length), block);
  long(BigInt(body.length), block);
  return Buffer.concat([Buffer.from('Obj\u0001', 'latin1'), Buffer.from(header), sync, ...(records.length === 0 ? [] : [Buffer.from(block), Buffer.from(body), sync])]);
}

/** A name Avro takes: letters, digits and underscores, not beginning with a digit; distinct within its record. */
export function avroName(name: string, taken: Set<string>): string {
  let base = name.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(base)) base = `_${base}`;
  let out = base;
  for (let n = 2; taken.has(out); n++) out = `${base}_${n}`;
  taken.add(out);
  return out;
}
