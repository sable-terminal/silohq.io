// Point clouds (D315): scans read into one shape, whatever wrote them. PLY (ASCII and binary, either
// byte order), XYZ and PTS (text: x y z, with intensity and colour where the columns say), LAS 1.0 to
// 1.4 (point formats 0 to 10, scale and offset applied), LAZ (LASzip-compressed LAS, decoded by
// laz-perf, the PDAL project's WebAssembly LASzip) and E57 (ASTM E2807: its pages checked, its XML
// read, each scan's points unpacked from their bit-packed byte streams, Float, Integer and
// ScaledInteger, cartesian or spherical, invalid points left out, each scan's pose applied).
//
// Coordinates are kept as 64-bit floats in the file's own frame (a survey's eastings stay exact);
// intensity as 0 to 1 and colour as 0 to 255. Bounded: a cloud of more than MAX_POINTS points is
// thinned evenly (every nth point kept, the whole extent still covered) and says so; nothing is
// cut silently.

import { createRequire } from 'node:module';
import { XMLParser } from 'fast-xml-parser';

export const CLOUD_FORMATS = ['ply', 'xyz', 'pts', 'las', 'laz', 'e57'] as const;
export type CloudFormat = (typeof CLOUD_FORMATS)[number];

export const MAX_POINTS = 5_000_000;

export interface PointCloud {
  format: CloudFormat;
  /** Points kept (after thinning). */
  count: number;
  /** Points the file holds, valid ones. */
  total: number;
  /** Every nth point was kept: 1 where all were. */
  thinnedBy: number;
  /** x, y, z of each point in turn. */
  positions: Float64Array;
  /** 0 to 1, where the file has intensity. */
  intensity: Float32Array | null;
  /** r, g, b of each point in turn, 0 to 255, where the file has colour. */
  colors: Uint8Array | null;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  /** E57: how many scans were merged. */
  scans: number;
}

export class PointCloudError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason: string, message: string): never => { throw new PointCloudError(reason, message); };

/** What a file is, by its bytes first and its name after. */
export function sniffCloud(bytes: Buffer, filename: string): CloudFormat | undefined {
  const ext = filename.split('.').at(-1)?.toLowerCase() ?? '';
  const head = bytes.subarray(0, 8).toString('latin1');
  if (head.startsWith('ply\n') || head.startsWith('ply\r\n')) return 'ply';
  if (head === 'ASTM-E57') return 'e57';
  if (head.startsWith('LASF')) return bytes.length > 104 && (bytes[104]! & 0x80) !== 0 ? 'laz' : ext === 'laz' ? 'laz' : 'las';
  if (ext === 'xyz' || ext === 'pts' || ext === 'txt' || ext === 'csv') {
    const first = bytes.subarray(0, 4096).toString('latin1').split(/\r?\n/).find((l) => l.trim() !== '' && !l.startsWith('#') && !l.startsWith('//'));
    if (first !== undefined && /^\s*-?[\d.]+([\s,;]+-?[\d.eE+-]+){2,}\s*$/.test(first)) return ext === 'pts' ? 'pts' : 'xyz';
    if (ext === 'pts' && first !== undefined && /^\s*\d+\s*$/.test(first)) return 'pts';
  }
  return undefined;
}

/** Collects points as they are read, thinning evenly past the bound. */
class Collector {
  private pos: Float64Array;
  private int: Float32Array | null;
  /** As read: 8-bit or 16-bit, told apart at the end by the largest value. */
  private col: Uint16Array | null;
  private seen = 0;
  count = 0;
  readonly stride: number;
  private readonly bound: number;
  constructor(expected: number, hasIntensity: boolean, hasColor: boolean, bound: number) {
    this.bound = bound;
    this.stride = Math.max(1, Math.ceil(expected / this.bound));
    const room = Math.max(1, Math.ceil(expected / this.stride));
    this.pos = new Float64Array(room * 3);
    this.int = hasIntensity ? new Float32Array(room) : null;
    this.col = hasColor ? new Uint16Array(room * 3) : null;
  }
  add(x: number, y: number, z: number, intensity?: number, r?: number, g?: number, b?: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const keep = this.seen % this.stride === 0;
    this.seen += 1;
    if (!keep) return;
    if (this.count * 3 >= this.pos.length) this.grow();
    const i = this.count;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    if (this.int !== null) this.int[i] = Math.min(1, Math.max(0, intensity ?? 0));
    if (this.col !== null) { this.col[i * 3] = r ?? 0; this.col[i * 3 + 1] = g ?? 0; this.col[i * 3 + 2] = b ?? 0; }
    this.count += 1;
  }
  private grow(): void {
    const room = Math.min(this.bound + 1, Math.max(1024, Math.ceil((this.pos.length / 3) * 1.5)));
    if (room <= this.count) refuse('bounds', 'the cloud holds more points than it said');
    const pos = new Float64Array(room * 3); pos.set(this.pos); this.pos = pos;
    if (this.int !== null) { const a = new Float32Array(room); a.set(this.int); this.int = a; }
    if (this.col !== null) { const a = new Uint16Array(room * 3); a.set(this.col); this.col = a; }
  }
  finish(format: CloudFormat, scans = 1): PointCloud {
    if (this.count === 0) refuse('empty', 'the file holds no points');
    const positions = this.pos.subarray(0, this.count * 3);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.count; i++) for (let k = 0; k < 3; k++) {
      const v = positions[i * 3 + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
    // Colour written as 16 bits (LAS's 0 to 65535) is brought to 8; 8-bit colour, even in a 16-bit field, is kept.
    let colors: Uint8Array | null = null;
    if (this.col !== null) {
      const raw = this.col.subarray(0, this.count * 3);
      const wide = raw.some((v) => v > 255);
      colors = Uint8Array.from(raw, (v) => (wide ? v >> 8 : v));
    }
    return {
      format, count: this.count, total: this.seen, thinnedBy: this.stride, positions,
      intensity: this.int === null ? null : this.int.subarray(0, this.count), colors,
      bounds: { min, max }, scans,
    };
  }
}

// ----------------------------------------------------------------------------- PLY

const PLY_TYPES: Record<string, { size: number; read: (v: DataView, at: number, le: boolean) => number }> = {
  char: { size: 1, read: (v, at) => v.getInt8(at) }, int8: { size: 1, read: (v, at) => v.getInt8(at) },
  uchar: { size: 1, read: (v, at) => v.getUint8(at) }, uint8: { size: 1, read: (v, at) => v.getUint8(at) },
  short: { size: 2, read: (v, at, le) => v.getInt16(at, le) }, int16: { size: 2, read: (v, at, le) => v.getInt16(at, le) },
  ushort: { size: 2, read: (v, at, le) => v.getUint16(at, le) }, uint16: { size: 2, read: (v, at, le) => v.getUint16(at, le) },
  int: { size: 4, read: (v, at, le) => v.getInt32(at, le) }, int32: { size: 4, read: (v, at, le) => v.getInt32(at, le) },
  uint: { size: 4, read: (v, at, le) => v.getUint32(at, le) }, uint32: { size: 4, read: (v, at, le) => v.getUint32(at, le) },
  float: { size: 4, read: (v, at, le) => v.getFloat32(at, le) }, float32: { size: 4, read: (v, at, le) => v.getFloat32(at, le) },
  double: { size: 8, read: (v, at, le) => v.getFloat64(at, le) }, float64: { size: 8, read: (v, at, le) => v.getFloat64(at, le) },
};

interface PlyProperty { name: string; type: string; list?: { count: string } }
interface PlyElement { name: string; count: number; properties: PlyProperty[] }

function readPly(bytes: Buffer, bound: number): PointCloud {
  const end = bytes.indexOf('end_header');
  if (end < 0) refuse('unreadable', 'a PLY file has a header ending end_header');
  const headerEnd = bytes.indexOf(0x0a, end) + 1;
  const lines = bytes.subarray(0, headerEnd).toString('latin1').split(/\r?\n/).map((l) => l.trim());
  const format = lines.find((l) => l.startsWith('format '))?.split(/\s+/)[1];
  if (format !== 'ascii' && format !== 'binary_little_endian' && format !== 'binary_big_endian') return refuse('unreadable', 'the PLY format is not one Silo reads');
  const elements: PlyElement[] = [];
  for (const l of lines) {
    const w = l.split(/\s+/);
    if (w[0] === 'element') elements.push({ name: w[1]!, count: Number(w[2]), properties: [] });
    else if (w[0] === 'property' && elements.length > 0) {
      if (w[1] === 'list') elements.at(-1)!.properties.push({ name: w[4]!, type: w[3]!, list: { count: w[2]! } });
      else elements.at(-1)!.properties.push({ name: w[2]!, type: w[1]! });
    }
  }
  const vertex = elements.find((e) => e.name === 'vertex');
  if (vertex === undefined || !Number.isInteger(vertex.count)) return refuse('unreadable', 'a PLY file has a vertex element');
  const idx = (names: string[]) => vertex.properties.findIndex((p) => names.includes(p.name.toLowerCase()));
  const [ix, iy, iz] = [idx(['x']), idx(['y']), idx(['z'])];
  if (ix < 0 || iy < 0 || iz < 0) refuse('unreadable', 'the PLY vertices have no x, y and z');
  const [ir, ig, ib] = [idx(['red', 'r', 'diffuse_red']), idx(['green', 'g', 'diffuse_green']), idx(['blue', 'b', 'diffuse_blue'])];
  const ii = idx(['intensity', 'scalar_intensity', 'reflectance', 'scalar_reflectance']);
  const color = ir >= 0 && ig >= 0 && ib >= 0;
  const colorScale = color && (vertex.properties[ir]!.type === 'float' || vertex.properties[ir]!.type === 'float32') ? 255 : 1;
  const out = new Collector(vertex.count, ii >= 0, color, bound);
  // Intensity: as written where 0 to 1, else scaled by its type's range (an integer) or left (a float above 1 is clamped).
  const intensityScale = ii < 0 ? 1 : ({ uchar: 255, uint8: 255, ushort: 65535, uint16: 65535 } as Record<string, number>)[vertex.properties[ii]!.type] ?? 1;
  const take = (v: number[]) => out.add(v[ix]!, v[iy]!, v[iz]!, ii >= 0 ? v[ii]! / intensityScale : undefined,
    color ? v[ir]! * colorScale : undefined, color ? v[ig]! * colorScale : undefined, color ? v[ib]! * colorScale : undefined);
  if (format === 'ascii') {
    const body = bytes.subarray(headerEnd).toString('latin1').split(/\r?\n/);
    let line = 0;
    for (const e of elements) {
      for (let n = 0; n < e.count; n++, line++) {
        if (e !== vertex) continue;
        const v = (body[line] ?? '').trim().split(/\s+/).map(Number);
        if (v.length >= vertex.properties.length) take(v);
      }
      if (e === vertex) break;
    }
    return out.finish('ply');
  }
  const le = format === 'binary_little_endian';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = headerEnd;
  for (const e of elements) {
    const fixed = e.properties.every((p) => p.list === undefined) ? e.properties.reduce((s, p) => s + (PLY_TYPES[p.type]?.size ?? NaN), 0) : undefined;
    if (e !== vertex && fixed !== undefined) { at += fixed * e.count; continue; }
    const values: number[] = new Array(e.properties.length);
    for (let n = 0; n < e.count; n++) {
      e.properties.forEach((p, k) => {
        if (p.list !== undefined) {
          const ct = PLY_TYPES[p.list.count]!;
          const items = ct.read(view, at, le);
          at += ct.size + items * PLY_TYPES[p.type]!.size;
          values[k] = NaN;
          return;
        }
        const t = PLY_TYPES[p.type] ?? refuse('unreadable', `the PLY type ${p.type} is not one Silo reads`);
        if (at + t.size > bytes.length) refuse('unreadable', 'the PLY file ends before its vertices do');
        values[k] = t.read(view, at, le);
        at += t.size;
      });
      if (e === vertex) take(values);
    }
    if (e === vertex) break;
  }
  return out.finish('ply');
}

// ----------------------------------------------------------------------------- XYZ and PTS

function readText(bytes: Buffer, format: 'xyz' | 'pts', bound: number): PointCloud {
  const lines = bytes.toString('latin1').split(/\r?\n/);
  let start = 0;
  // PTS starts with its point count on a line of its own.
  if (format === 'pts' && /^\s*\d+\s*$/.test(lines[0] ?? '')) start = 1;
  const rows = lines.slice(start).filter((l) => l.trim() !== '' && !l.startsWith('#') && !l.startsWith('//'));
  const columns = rows[0]?.trim().split(/[\s,;]+/).length ?? 0;
  if (columns < 3) refuse('unreadable', 'each line gives x, y and z');
  // 4: intensity; 6: colour; 7: intensity then colour (as PTS writes them).
  const hasIntensity = columns === 4 || columns >= 7;
  const hasColor = columns >= 6;
  const values = rows.map((r) => r.trim().split(/[\s,;]+/).map(Number));
  // PTS intensity is -2048 to 2047; XYZ's 0 to 1 or 0 to 255 or 65535, read by its largest value.
  const largest = hasIntensity ? values.reduce((m, v) => Math.max(m, Math.abs(v[3] ?? 0)), 0) : 0;
  const intensityOf = (v: number) => (format === 'pts' && largest > 1 ? (v + 2048) / 4095 : largest <= 1 ? v : largest <= 255 ? v / 255 : v / 65535);
  const out = new Collector(values.length, hasIntensity, hasColor, bound);
  const c = columns >= 7 ? 4 : 3;
  for (const v of values) {
    if (v.length < columns) continue;
    out.add(v[0]!, v[1]!, v[2]!, hasIntensity ? intensityOf(v[3]!) : undefined, hasColor ? v[c] : undefined, hasColor ? v[c + 1] : undefined, hasColor ? v[c + 2] : undefined);
  }
  return out.finish(format);
}

// ----------------------------------------------------------------------------- LAS and LAZ

/** Where a point format keeps its colour, and its record's least length. */
const LAS_RGB: Record<number, number | null> = { 0: null, 1: null, 2: 20, 3: 28, 4: null, 5: 28, 6: null, 7: 30, 8: 30, 9: null, 10: 30 };

interface LasHeader { format: number; length: number; count: number; dataOffset: number; scale: number[]; offset: number[] }

function lasHeader(bytes: Buffer): LasHeader {
  if (bytes.length < 227 || bytes.subarray(0, 4).toString('latin1') !== 'LASF') return refuse('unreadable', 'a LAS file starts LASF');
  const minor = bytes[25]!;
  const format = bytes[104]! & 0x3f;
  if (!(format in LAS_RGB)) return refuse('unreadable', `LAS point format ${format} is not one Silo reads`);
  const legacy = bytes.readUInt32LE(107);
  const count = minor >= 4 && bytes.length >= 255 ? Number(bytes.readBigUInt64LE(247)) || legacy : legacy;
  return {
    format, length: bytes.readUInt16LE(105), count, dataOffset: bytes.readUInt32LE(96),
    scale: [bytes.readDoubleLE(131), bytes.readDoubleLE(139), bytes.readDoubleLE(147)], offset: [bytes.readDoubleLE(155), bytes.readDoubleLE(163), bytes.readDoubleLE(171)],
  };
}

/** Points from uncompressed records, one after another. */
function lasPoints(h: LasHeader, records: (n: number) => Buffer, format: 'las' | 'laz', bound: number): PointCloud {
  const rgb = LAS_RGB[h.format]!;
  // Each record read once, in order (a LAZ file decodes no other way).
  const out = new Collector(h.count, true, rgb !== null, bound);
  for (let n = 0; n < h.count; n++) {
    const r = records(n);
    const c = (k: number) => (rgb === null ? undefined : r.readUInt16LE(rgb + k));
    out.add(r.readInt32LE(0) * h.scale[0]! + h.offset[0]!, r.readInt32LE(4) * h.scale[1]! + h.offset[1]!, r.readInt32LE(8) * h.scale[2]! + h.offset[2]!,
      r.readUInt16LE(12) / 65535, c(0), c(2), c(4));
  }
  return out.finish(format);
}

function readLas(bytes: Buffer, bound: number): PointCloud {
  const h = lasHeader(bytes);
  if (h.dataOffset + h.count * h.length > bytes.length) refuse('unreadable', 'the LAS file ends before its points do');
  return lasPoints(h, (n) => bytes.subarray(h.dataOffset + n * h.length, h.dataOffset + (n + 1) * h.length), 'las', bound);
}

type LazModule = {
  _malloc(n: number): number; _free(p: number): void; HEAPU8: Uint8Array;
  LASZip: new () => { open(p: number, n: number): void; getPoint(p: number): void; getCount(): number; getPointLength(): number; getPointFormat(): number; delete(): void };
};
let laz: Promise<LazModule> | undefined;

async function readLaz(bytes: Buffer, bound: number): Promise<PointCloud> {
  const h = lasHeader(bytes);
  laz ??= (async () => {
    const require = createRequire(import.meta.url);
    const { createLazPerf } = require('laz-perf') as { createLazPerf: () => Promise<LazModule> };
    return createLazPerf();
  })();
  const lib = await laz;
  const file = lib._malloc(bytes.length);
  const reader = new lib.LASZip();
  let point = 0;
  try {
    lib.HEAPU8.set(bytes, file);
    try {
      reader.open(file, bytes.length);
    } catch {
      return refuse('unreadable', 'the LAZ file does not decompress');
    }
    const length = reader.getPointLength();
    const count = reader.getCount();
    point = lib._malloc(length);
    const record = Buffer.alloc(length);
    let next = 0;
    return lasPoints({ ...h, length, count, format: reader.getPointFormat() & 0x3f }, (n) => {
      if (n !== next) refuse('internal', 'LAZ points are read in order');
      reader.getPoint(point);
      record.set(lib.HEAPU8.subarray(point, point + length));
      next += 1;
      return record;
    }, 'laz', bound);
  } finally {
    reader.delete();
    lib._free(file);
    if (point !== 0) lib._free(point);
  }
}

// ----------------------------------------------------------------------------- E57

/** CRC-32C (Castagnoli), as E57 checks each page. */
const CRC32C = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; t[i] = c >>> 0; }
  return t;
})();
function crc32c(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC32C[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

type XmlNode = { tag: string; attrs: Record<string, string>; text: string; children: XmlNode[] };

function xmlTree(xml: string): XmlNode {
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, cdataPropName: '#cdata', processEntities: false, allowBooleanAttributes: true });
  if (/<!DOCTYPE/i.test(xml)) refuse('unreadable', 'an E57 file declares no document type');
  // E57 names a compressed vector's fields "prototype", which the parser refuses as a name (it guards
  // against prototype pollution): read under another name.
  xml = xml.replace(/(<\/?)(prototype|constructor|__proto__)(?=[\s>/])/g, '$1e57_$2');
  type Raw = Record<string, unknown> & { ':@'?: Record<string, string> };
  const build = (raw: Raw): XmlNode | undefined => {
    const tag = Object.keys(raw).find((k) => k !== ':@');
    if (tag === undefined || tag === '#text' || tag === '#cdata' || tag === '?xml') return undefined;
    const kids = (raw[tag] as Raw[]) ?? [];
    const text = kids.map((k) => (typeof k['#text'] === 'string' || typeof k['#text'] === 'number' ? String(k['#text'])
      : Array.isArray(k['#cdata']) ? (k['#cdata'] as Raw[]).map((c) => String(c['#text'] ?? '')).join('') : '')).join('');
    return { tag, attrs: raw[':@'] ?? {}, text, children: kids.map(build).filter((n): n is XmlNode => n !== undefined) };
  };
  const roots = (parser.parse(xml) as Raw[]).map(build).filter((n): n is XmlNode => n !== undefined);
  return roots.find((r) => r.tag === 'e57Root') ?? refuse('unreadable', 'an E57 file has an e57Root');
}
const child = (n: XmlNode | undefined, tag: string) => n?.children.find((c) => c.tag === tag);
const num = (n: XmlNode | undefined, fallback = 0) => (n === undefined || n.text.trim() === '' ? fallback : Number(n.text));

interface Field { name: string; type: 'Float' | 'Integer' | 'ScaledInteger'; single: boolean; min: number; max: number; scale: number; offset: number; bits: number }

const fieldOf = (n: XmlNode): Field => {
  const a = n.attrs;
  const type = a['type'] as Field['type'];
  if (type === 'Float') return { name: n.tag, type, single: a['precision'] === 'single', min: 0, max: 0, scale: 1, offset: 0, bits: a['precision'] === 'single' ? 32 : 64 };
  if (type !== 'Integer' && type !== 'ScaledInteger') return refuse('unreadable', `an E57 point field of type ${a['type']} is not one Silo reads`);
  const min = Number(a['minimum'] ?? '-9223372036854775808');
  const max = Number(a['maximum'] ?? '9223372036854775807');
  const range = max - min;
  return { name: n.tag, type, single: false, min, max, scale: Number(a['scale'] ?? 1), offset: Number(a['offset'] ?? 0), bits: range <= 0 ? 0 : Math.ceil(Math.log2(range + 1)) };
};

/** A field's values from its whole byte stream (every packet's buffers in turn): bit-packed, least significant bit first. */
function unpack(f: Field, stream: Buffer, count: number): Float64Array {
  const out = new Float64Array(count);
  if (f.type === 'Float') {
    const size = f.single ? 4 : 8;
    if (stream.length < count * size) refuse('unreadable', `the E57 field ${f.name} ends early`);
    for (let i = 0; i < count; i++) out[i] = f.single ? stream.readFloatLE(i * 4) : stream.readDoubleLE(i * 8);
    return out;
  }
  const w = f.bits;
  const value = (raw: number) => (f.type === 'ScaledInteger' ? (raw + f.min) * f.scale + f.offset : raw + f.min);
  if (w === 0) { out.fill(value(0)); return out; }
  if (stream.length * 8 < count * w) refuse('unreadable', `the E57 field ${f.name} ends early`);
  if (w > 48) {
    for (let i = 0; i < count; i++) {
      let raw = 0n;
      for (let b = 0; b < w; b++) { const bit = i * w + b; raw |= BigInt((stream[bit >> 3]! >> (bit & 7)) & 1) << BigInt(b); }
      out[i] = value(Number(raw));
    }
    return out;
  }
  for (let i = 0; i < count; i++) {
    const bit = i * w;
    let raw = 0;
    let got = 0;
    let at = bit >> 3;
    let shift = bit & 7;
    while (got < w) {
      const take = Math.min(8 - shift, w - got);
      raw += ((stream[at]! >> shift) & ((1 << take) - 1)) * 2 ** got;
      got += take;
      at += 1;
      shift = 0;
    }
    out[i] = value(raw);
  }
  return out;
}

function readE57(bytes: Buffer, bound: number): PointCloud {
  if (bytes.length < 48 || bytes.subarray(0, 8).toString('latin1') !== 'ASTM-E57') return refuse('unreadable', 'an E57 file starts ASTM-E57');
  const pageSize = Number(bytes.readBigUInt64LE(40));
  if (pageSize !== 1024) refuse('unreadable', 'E57 pages are 1024 bytes');
  const physical = Math.min(bytes.length, Number(bytes.readBigUInt64LE(16)));
  if (physical % 1024 !== 0) refuse('unreadable', 'the E57 file is not whole pages');
  // Every page's checksum, then the logical bytes (each page's first 1020).
  const pages = physical / 1024;
  const logical = Buffer.alloc(pages * 1020);
  for (let p = 0; p < pages; p++) {
    const page = bytes.subarray(p * 1024, p * 1024 + 1020);
    if (crc32c(page) !== bytes.readUInt32BE(p * 1024 + 1020)) refuse('corrupt', `E57 page ${p} fails its checksum`);
    page.copy(logical, p * 1020);
  }
  const toLogical = (phys: number) => Math.floor(phys / 1024) * 1020 + (phys % 1024);
  const xmlOffset = toLogical(Number(bytes.readBigUInt64LE(24)));
  const xmlLength = Number(bytes.readBigUInt64LE(32));
  const root = xmlTree(logical.subarray(xmlOffset, xmlOffset + xmlLength).toString('utf8'));
  const scans = child(root, 'data3D')?.children ?? [];
  if (scans.length === 0) refuse('empty', 'the E57 file holds no scan');

  // Each scan's points, merged; a scan whose coordinates are neither cartesian nor spherical is refused.
  const parts: { x: Float64Array; y: Float64Array; z: Float64Array; ok: Uint8Array; i: Float64Array | null; rgb: Float64Array[] | null; n: number }[] = [];
  let hasIntensity = true;
  let hasColor = true;
  let total = 0;
  for (const scan of scans) {
    const points = child(scan, 'points');
    if (points === undefined || points.attrs['type'] !== 'CompressedVector') { refuse('unreadable', 'an E57 scan keeps its points in a CompressedVector'); }
    const count = Number(points!.attrs['recordCount']);
    const fields = (child(points, 'e57_prototype')?.children ?? []).map(fieldOf);
    const codecs = child(points, 'codecs')?.children ?? [];
    if (codecs.length > 0) refuse('unreadable', 'E57 codecs other than bit packing are not ones Silo reads');
    // The section header, then its data packets: each field's buffers in prototype order, concatenated across packets.
    const section = toLogical(Number(points!.attrs['fileOffset']));
    if (logical[section] !== 1) refuse('unreadable', 'an E57 compressed vector section starts with its identifier');
    const sectionLength = Number(logical.readBigUInt64LE(section + 8));
    let at = toLogical(Number(logical.readBigUInt64LE(section + 16)));
    const end = section + sectionLength;
    const streams: Buffer[][] = fields.map(() => []);
    const need = fields.map((f) => Math.ceil((count * f.bits) / 8));
    const have = fields.map(() => 0);
    while (at < end && have.some((h, k) => h < need[k]!)) {
      const type = logical[at]!;
      const length = logical.readUInt16LE(at + 2) + 1;
      if (type === 1) {
        const streamCount = logical.readUInt16LE(at + 4);
        if (streamCount !== fields.length) refuse('unreadable', 'an E57 data packet has a byte stream for each field');
        let body = at + 6 + streamCount * 2;
        for (let k = 0; k < streamCount; k++) {
          const size = logical.readUInt16LE(at + 6 + k * 2);
          streams[k]!.push(logical.subarray(body, body + size));
          have[k]! += size;
          body += size;
        }
      } else if (type !== 0 && type !== 2) refuse('unreadable', 'an E57 packet is an index, data or empty packet');
      at += length;
    }
    const values = new Map(fields.map((f, k) => [f.name, unpack(f, Buffer.concat(streams[k]!), count)]));
    const get = (n: string) => values.get(n);
    let x: Float64Array; let y: Float64Array; let z: Float64Array;
    const ok = new Uint8Array(count).fill(1);
    if (get('cartesianX') !== undefined && get('cartesianY') !== undefined && get('cartesianZ') !== undefined) {
      [x, y, z] = [get('cartesianX')!, get('cartesianY')!, get('cartesianZ')!];
      const state = get('cartesianInvalidState');
      if (state !== undefined) for (let i = 0; i < count; i++) if (state[i] !== 0) ok[i] = 0;
    } else if (get('sphericalRange') !== undefined && get('sphericalAzimuth') !== undefined && get('sphericalElevation') !== undefined) {
      const [r, az, el] = [get('sphericalRange')!, get('sphericalAzimuth')!, get('sphericalElevation')!];
      x = new Float64Array(count); y = new Float64Array(count); z = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        x[i] = r[i]! * Math.cos(el[i]!) * Math.cos(az[i]!); y[i] = r[i]! * Math.cos(el[i]!) * Math.sin(az[i]!); z[i] = r[i]! * Math.sin(el[i]!);
      }
      const state = get('sphericalInvalidState');
      if (state !== undefined) for (let i = 0; i < count; i++) if (state[i] !== 0) ok[i] = 0;
    } else {
      return refuse('unreadable', 'an E57 scan gives cartesian or spherical coordinates');
    }
    // The scan's pose: rotation (a unit quaternion) then translation, into the file's frame.
    const pose = child(scan, 'pose');
    const q = child(pose, 'rotation');
    const t = child(pose, 'translation');
    const [w, qx, qy, qz] = [num(child(q, 'w'), 1), num(child(q, 'x')), num(child(q, 'y')), num(child(q, 'z'))];
    const [tx, ty, tz] = [num(child(t, 'x')), num(child(t, 'y')), num(child(t, 'z'))];
    const rot = [
      1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - w * qz), 2 * (qx * qz + w * qy),
      2 * (qx * qy + w * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - w * qx),
      2 * (qx * qz - w * qy), 2 * (qy * qz + w * qx), 1 - 2 * (qx * qx + qy * qy),
    ];
    if (pose !== undefined) for (let i = 0; i < count; i++) {
      const [px, py, pz] = [x[i]!, y[i]!, z[i]!];
      x[i] = rot[0]! * px + rot[1]! * py + rot[2]! * pz + tx;
      y[i] = rot[3]! * px + rot[4]! * py + rot[5]! * pz + ty;
      z[i] = rot[6]! * px + rot[7]! * py + rot[8]! * pz + tz;
    }
    // Intensity and colour by their limits (the scan's, else the field's own range).
    const proto = new Map(fields.map((f) => [f.name, f]));
    const norm = (name: string, lo: number | undefined, hi: number | undefined) => {
      const v = get(name);
      if (v === undefined) return null;
      const f = proto.get(name)!;
      const a = lo ?? (f.type === 'Float' ? 0 : f.min * (f.type === 'ScaledInteger' ? f.scale : 1));
      const b = hi ?? (f.type === 'Float' ? 1 : f.max * (f.type === 'ScaledInteger' ? f.scale : 1));
      const span = b - a || 1;
      return v.map((x) => (x - a) / span);
    };
    const il = child(scan, 'intensityLimits');
    const intensity = norm('intensity', il === undefined ? undefined : num(child(il, 'intensityMinimum')), il === undefined ? undefined : num(child(il, 'intensityMaximum'), 1));
    const cl = child(scan, 'colorLimits');
    const colour = (c: 'Red' | 'Green' | 'Blue') => norm(`color${c}`, cl === undefined ? undefined : num(child(cl, `color${c}Minimum`)), cl === undefined ? undefined : num(child(cl, `color${c}Maximum`), 255));
    const rgb = [colour('Red'), colour('Green'), colour('Blue')];
    if (intensity === null) hasIntensity = false;
    if (rgb.some((c) => c === null)) hasColor = false;
    parts.push({ x, y, z, ok, i: intensity, rgb: rgb.every((c) => c !== null) ? rgb as Float64Array[] : null, n: count });
    total += ok.reduce((s, v) => s + v, 0);
  }
  const out = new Collector(total, hasIntensity, hasColor, bound);
  for (const p of parts) for (let i = 0; i < p.n; i++) {
    if (p.ok[i] === 0) continue;
    out.add(p.x[i]!, p.y[i]!, p.z[i]!, hasIntensity ? p.i![i] : undefined,
      hasColor ? Math.round(p.rgb![0]![i]! * 255) : undefined, hasColor ? Math.round(p.rgb![1]![i]! * 255) : undefined, hasColor ? Math.round(p.rgb![2]![i]! * 255) : undefined);
  }
  return out.finish('e57', scans.length);
}

// ----------------------------------------------------------------------------- the reader

/** A scan's points in one shape, whatever wrote them; thinned evenly past maxPoints. */
export async function readPointCloud(bytes: Buffer, filename: string, options: { maxPoints?: number } = {}): Promise<PointCloud> {
  const bound = Math.max(1, Math.min(MAX_POINTS, options.maxPoints ?? MAX_POINTS));
  const format = sniffCloud(bytes, filename);
  switch (format) {
    case 'ply': return readPly(bytes, bound);
    case 'xyz': case 'pts': return readText(bytes, format, bound);
    case 'las': return readLas(bytes, bound);
    case 'laz': return readLaz(bytes, bound);
    case 'e57': return readE57(bytes, bound);
    default: return refuse('format', 'Silo does not read points from this kind of file');
  }
}
