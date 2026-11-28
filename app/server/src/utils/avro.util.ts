// Apache Avro (D317): object container files read whole, their schema from their header and every
// block decoded, codecs null, deflate, snappy (with its CRC-32 checked) and zstandard; every type
// (null, boolean, int, long, float, double, bytes, string, record, enum, array, map, fixed, unions)
// and the logical types (date, time and timestamp in milliseconds and microseconds, local timestamps,
// decimal on bytes or fixed, uuid, duration) as JSON a row can hold:
//
//   long beyond 2^53     a decimal string, never a rounded number
//   bytes, fixed         base64
//   date                 YYYY-MM-DD
//   timestamp            an ISO instant in UTC, to the microsecond where the file has it
//   local timestamp      an ISO date and time with no zone
//   decimal              a decimal string at its scale ("1234.56")
//   NaN and infinities   null (JSON has neither)
//
// Bounded: at most MAX_ROWS rows and a block may not claim more bytes than the file holds. Iceberg's
// manifests are Avro too (iceberg.util.ts).

import { crc32, inflateRawSync, zstdDecompressSync } from 'node:zlib';

export const MAX_ROWS = 5_000_000;

export class AvroError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason: string, message: string): never => { throw new AvroError(reason, message); };

export type AvroSchema =
  | string
  | AvroSchema[]
  | { type: string; name?: string; namespace?: string; fields?: { name: string; type: AvroSchema; default?: unknown }[]; symbols?: string[]; items?: AvroSchema; values?: AvroSchema; size?: number; logicalType?: string; precision?: number; scale?: number };

/** Bytes read in order. */
class Reader {
  at = 0;
  readonly b: Buffer;
  constructor(b: Buffer) { this.b = b; }
  ensure(n: number): void { if (this.at + n > this.b.length) refuse('unreadable', 'the Avro data ends early'); }
  byte(): number { this.ensure(1); return this.b[this.at++]!; }
  /** A zigzag varint, as a number where it is safe, else a bigint. */
  long(): number | bigint {
    let shift = 0;
    let result = 0;
    let big: bigint | undefined;
    for (;;) {
      const b = this.byte();
      if (big !== undefined) big |= BigInt(b & 0x7f) << BigInt(shift);
      else if (shift < 49) result += (b & 0x7f) * 2 ** shift;
      else { big = BigInt(result) | (BigInt(b & 0x7f) << BigInt(shift)); }
      shift += 7;
      if ((b & 0x80) === 0) break;
      if (shift > 70) refuse('unreadable', 'an Avro number is too long');
    }
    if (big === undefined) {
      // Zigzag: n >> 1 ^ -(n & 1), done in floating point while it is exact.
      const half = Math.floor(result / 2);
      return result % 2 === 0 ? half : -half - 1;
    }
    return (big >> 1n) ^ -(big & 1n);
  }
  int(): number { const v = this.long(); return typeof v === 'bigint' ? Number(v) : v; }
  bytes(): Buffer { const n = this.int(); if (n < 0) refuse('unreadable', 'an Avro length is negative'); this.ensure(n); const out = this.b.subarray(this.at, this.at + n); this.at += n; return out; }
  fixed(n: number): Buffer { this.ensure(n); const out = this.b.subarray(this.at, this.at + n); this.at += n; return out; }
  float(): number { this.ensure(4); const v = this.b.readFloatLE(this.at); this.at += 4; return v; }
  double(): number { this.ensure(8); const v = this.b.readDoubleLE(this.at); this.at += 8; return v; }
}

const safe = (v: number | bigint): number | string => (typeof v === 'bigint' ? (v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString()) : v);
const finite = (v: number): number | null => (Number.isFinite(v) ? v : null);
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** A two's-complement big-endian integer as a decimal string at a scale. */
function decimalOf(bytes: Buffer, scale: number): string {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  if (bytes.length > 0 && (bytes[0]! & 0x80) !== 0) v -= 1n << BigInt(bytes.length * 8);
  const negative = v < 0n;
  const digits = (negative ? -v : v).toString().padStart(scale + 1, '0');
  const whole = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return negative ? `-${whole}` : whole;
}

/** An instant from a count since the epoch: to the millisecond, or the microsecond kept in the text. */
function instantOf(value: number | bigint, perSecond: 1000 | 1_000_000, zone: boolean): string {
  const big = BigInt(value);
  const per = BigInt(perSecond);
  let seconds = big / per;
  let fraction = big % per;
  if (fraction < 0n) { fraction += per; seconds -= 1n; }
  const iso = new Date(Number(seconds) * 1000).toISOString().slice(0, 19);
  const frac = perSecond === 1000 ? fraction.toString().padStart(3, '0') : fraction.toString().padStart(6, '0');
  return `${iso}.${frac}${zone ? 'Z' : ''}`;
}


/** Names defined in a schema, so a later field may refer to one. */
function nameIndex(root: AvroSchema): Map<string, AvroSchema> {
  const out = new Map<string, AvroSchema>();
  const visit = (s: AvroSchema, ns: string | undefined) => {
    if (typeof s === 'string') return;
    if (Array.isArray(s)) { s.forEach((b) => visit(b, ns)); return; }
    const space = s.namespace ?? ns;
    if (s.name !== undefined && (s.type === 'record' || s.type === 'enum' || s.type === 'fixed' || s.type === 'error')) {
      out.set(s.name, s);
      if (space !== undefined && !s.name.includes('.')) out.set(`${space}.${s.name}`, s);
    }
    s.fields?.forEach((f) => visit(f.type, space));
    if (s.items !== undefined) visit(s.items, space);
    if (s.values !== undefined) visit(s.values, space);
  };
  visit(root, undefined);
  return out;
}

function decode(r: Reader, schema: AvroSchema, names: Map<string, AvroSchema>): unknown {
  if (Array.isArray(schema)) {
    const branch = r.int();
    if (branch < 0 || branch >= schema.length) refuse('unreadable', 'an Avro union names a branch it does not have');
    return decode(r, schema[branch]!, names);
  }
  if (typeof schema === 'string') {
    switch (schema) {
      case 'null': return null;
      case 'boolean': return r.byte() === 1;
      case 'int': return r.int();
      case 'long': return safe(r.long());
      case 'float': return finite(r.float());
      case 'double': return finite(r.double());
      case 'bytes': return r.bytes().toString('base64');
      case 'string': return r.bytes().toString('utf8');
      default: {
        const s = names.get(schema) ?? refuse('schema', `the Avro schema names ${schema}, which it does not define`);
        return decode(r, s, names);
      }
    }
  }
  const s = schema;
  switch (s.logicalType) {
    case 'date': if (s.type === 'int') { const d = new Date(r.int() * 86_400_000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; } break;
    case 'timestamp-millis': if (s.type === 'long') return instantOf(r.long(), 1000, true); break;
    case 'timestamp-micros': if (s.type === 'long') return instantOf(r.long(), 1_000_000, true); break;
    case 'local-timestamp-millis': if (s.type === 'long') return instantOf(r.long(), 1000, false); break;
    case 'local-timestamp-micros': if (s.type === 'long') return instantOf(r.long(), 1_000_000, false); break;
    case 'time-millis': if (s.type === 'int') { const ms = r.int(); return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`; } break;
    case 'time-micros': if (s.type === 'long') { const us = Number(r.long()); const ms = Math.floor(us / 1000); return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(us % 1_000_000, 6)}`; } break;
    case 'decimal':
      if (s.type === 'bytes') return decimalOf(r.bytes(), s.scale ?? 0);
      if (s.type === 'fixed') return decimalOf(r.fixed(s.size ?? 0), s.scale ?? 0);
      break;
    case 'uuid': if (s.type === 'string') return r.bytes().toString('utf8'); break;
    case 'duration': if (s.type === 'fixed' && s.size === 12) { const b = r.fixed(12); return { months: b.readUInt32LE(0), days: b.readUInt32LE(4), millis: b.readUInt32LE(8) }; } break;
    default: break;
  }
  switch (s.type) {
    case 'record': case 'error': {
      const out: Record<string, unknown> = {};
      for (const f of s.fields ?? []) out[f.name] = decode(r, f.type, names);
      return out;
    }
    case 'enum': {
      const i = r.int();
      return s.symbols?.[i] ?? refuse('unreadable', 'an Avro enum value is past its symbols');
    }
    case 'array': {
      const out: unknown[] = [];
      for (;;) {
        let n = r.int();
        if (n === 0) break;
        if (n < 0) { n = -n; r.long(); }
        for (let i = 0; i < n; i++) out.push(decode(r, s.items!, names));
      }
      return out;
    }
    case 'map': {
      const out: Record<string, unknown> = {};
      for (;;) {
        let n = r.int();
        if (n === 0) break;
        if (n < 0) { n = -n; r.long(); }
        for (let i = 0; i < n; i++) { const k = r.bytes().toString('utf8'); out[k] = decode(r, s.values!, names); }
      }
      return out;
    }
    case 'fixed': return r.fixed(s.size ?? 0).toString('base64');
    default: return decode(r, s.type, names);
  }
}

/** Snappy's raw format (no framing): literals and copies. */
export function snappyDecompress(src: Buffer): Buffer {
  let at = 0;
  let length = 0;
  let shift = 0;
  for (;;) {
    const b = src[at++];
    if (b === undefined) refuse('unreadable', 'a snappy block ends early');
    length |= (b! & 0x7f) << shift;
    if ((b! & 0x80) === 0) break;
    shift += 7;
  }
  const out = Buffer.alloc(length);
  let o = 0;
  while (at < src.length) {
    const tag = src[at++]!;
    const kind = tag & 3;
    if (kind === 0) {
      let len = tag >> 2;
      if (len >= 60) { const n = len - 59; len = 0; for (let i = 0; i < n; i++) len |= src[at++]! << (8 * i); }
      len += 1;
      if (at + len > src.length || o + len > length) refuse('unreadable', 'a snappy literal runs past its block');
      src.copy(out, o, at, at + len); at += len; o += len;
      continue;
    }
    let len: number;
    let offset: number;
    if (kind === 1) { len = ((tag >> 2) & 7) + 4; offset = ((tag >> 5) << 8) | src[at++]!; }
    else if (kind === 2) { len = (tag >> 2) + 1; offset = src.readUInt16LE(at); at += 2; }
    else { len = (tag >> 2) + 1; offset = src.readUInt32LE(at); at += 4; }
    if (offset === 0 || offset > o || o + len > length) refuse('unreadable', 'a snappy copy reaches outside its block');
    for (let i = 0; i < len; i++) out[o + i] = out[o - offset + i]!;
    o += len;
  }
  if (o !== length) refuse('unreadable', 'a snappy block is shorter than it says');
  return out;
}

export interface AvroFile {
  schema: AvroSchema;
  codec: string;
  /** Metadata besides the schema and codec (Iceberg keeps its own here). */
  meta: Record<string, string>;
  rows: Record<string, unknown>[];
}

/** An Avro object container file, every row decoded. */
export function readAvro(bytes: Buffer, options: { maxRows?: number } = {}): AvroFile {
  const max = Math.min(MAX_ROWS, options.maxRows ?? MAX_ROWS);
  if (bytes.length < 4 || bytes.toString('latin1', 0, 3) !== 'Obj' || bytes[3] !== 1) refuse('format', 'an Avro container file starts Obj and version 1');
  const r = new Reader(bytes);
  r.at = 4;
  const meta = decode(r, { type: 'map', values: 'bytes' }, new Map()) as Record<string, string>;
  const decoded = Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, Buffer.from(v, 'base64').toString('utf8')]));
  const sync = r.fixed(16);
  let schema: AvroSchema;
  try {
    schema = JSON.parse(decoded['avro.schema'] ?? refuse('schema', 'the Avro file has no schema')) as AvroSchema;
  } catch (error) {
    if (error instanceof AvroError) throw error;
    return refuse('schema', 'the Avro schema is not JSON');
  }
  const codec = decoded['avro.codec'] ?? 'null';
  if (!['null', 'deflate', 'snappy', 'zstandard'].includes(codec)) refuse('codec', `the Avro codec ${codec} is not one Silo reads`);
  const names = nameIndex(schema);
  const rows: Record<string, unknown>[] = [];
  while (r.at < bytes.length) {
    const count = r.int();
    const size = r.int();
    if (count < 0 || size < 0 || r.at + size > bytes.length) refuse('unreadable', 'an Avro block claims more than the file holds');
    if (rows.length + count > max) refuse('bounds', `the Avro file holds more than ${max} rows`);
    const raw = r.fixed(size);
    let data: Buffer;
    try {
      if (codec === 'deflate') data = inflateRawSync(raw);
      else if (codec === 'zstandard') data = zstdDecompressSync(raw);
      else if (codec === 'snappy') {
        data = snappyDecompress(raw.subarray(0, raw.length - 4));
        if (crc32(data) !== raw.readUInt32BE(raw.length - 4)) refuse('corrupt', 'an Avro block fails its checksum');
      } else data = raw;
    } catch (error) {
      if (error instanceof AvroError) throw error;
      return refuse('unreadable', `an Avro block does not decompress (${codec})`);
    }
    const block = new Reader(data);
    for (let i = 0; i < count; i++) {
      const row = decode(block, schema, names);
      rows.push(row !== null && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : { value: row });
    }
    if (!r.fixed(16).equals(sync)) refuse('corrupt', 'an Avro block does not end with the file\'s sync marker');
  }
  const { 'avro.schema': _s, 'avro.codec': _c, ...rest } = decoded;
  return { schema, codec, meta: rest, rows };
}

/** How a field's type loads as an import column. */
export type ColumnType = 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp' | 'json';

export function columnTypeOf(schema: AvroSchema): ColumnType {
  if (Array.isArray(schema)) {
    const branches = schema.filter((b) => b !== 'null');
    return branches.length === 1 ? columnTypeOf(branches[0]!) : 'json';
  }
  if (typeof schema === 'string') {
    return ({ boolean: 'boolean', int: 'integer', long: 'integer', float: 'decimal', double: 'decimal', string: 'string' } as Record<string, ColumnType>)[schema] ?? 'json';
  }
  switch (schema.logicalType) {
    case 'date': return 'date';
    case 'timestamp-millis': case 'timestamp-micros': return 'timestamp';
    case 'decimal': return 'decimal';
    case 'uuid': return 'string';
    default: break;
  }
  if (schema.type === 'enum') return 'string';
  if (['record', 'array', 'map', 'fixed', 'bytes', 'error'].includes(schema.type)) return 'json';
  return columnTypeOf(schema.type);
}

/** A record schema's top-level fields as import columns. */
export function avroColumns(schema: AvroSchema): { name: string; type: ColumnType }[] {
  if (typeof schema === 'string' || Array.isArray(schema) || schema.type !== 'record') return [{ name: 'value', type: columnTypeOf(schema) }];
  return (schema.fields ?? []).map((f) => ({ name: f.name, type: columnTypeOf(f.type) }));
}
