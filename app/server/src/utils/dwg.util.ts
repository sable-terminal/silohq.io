// DWG drawings read (D360): Silo's own reader of AutoCAD's binary drawing format, written from the
// Open Design Alliance's published specification (no other DWG library is used), for the
// files AutoCAD 2004 to 2018 save (AC1018, AC1024, AC1027, AC1032). It reads the file into the
// same drawing a DXF is read into (dxf.util.ts), so a DWG becomes a site plan like any other, and
// is written out as DXF. Pure: no I/O.
//
// The file: its header, the 2004 file header data decrypted from its fixed pseudo-random sequence,
// the section page map and section map (system pages, compressed with the 2004 LZ77 variant), and
// each data section rebuilt from its pages (each page's header decrypted, its data decompressed).
// Then the object map (handle to offset), and each object in AcDb:AcDbObjects read from its bit
// stream: its type, its handle, its extended data, the data every entity or object shares, its own
// data, and its handles from the handle stream; for 2007 and later its text from the string stream.
//
// Read: layers (name, colour, off, frozen), block headers (name, base point), and the entities a
// plan draws: LINE, POINT, CIRCLE, ARC, LWPOLYLINE, 2D and 3D POLYLINE with their VERTEX records,
// TEXT, ATTRIB, MTEXT, INSERT and MINSERT (attributes, scale, rotation, rows and columns), DIMENSION
// (drawn from its block), ELLIPSE, SPLINE, SOLID, TRACE and 3DFACE. Everything else is counted by
// type and not drawn, as with DXF; an object Silo cannot read is counted too, never guessed at.
// Not read: the header variables (a DWG's units are left unitless), and AutoCAD 2000 and 2007
// files, whose layouts differ (D361).

import type { Drawing, DxfAttribute, DxfBlock, DxfEntity, DxfLayer, Point3 } from './dxf.util.ts';
import { textValue, unitsOf } from './dxf.util.ts';

export class DwgError extends Error {}

const VERSIONS: Readonly<Record<string, string>> = {
  AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004', AC1021: 'AutoCAD 2007', AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013', AC1032: 'AutoCAD 2018',
};
const READ = new Set(['AC1018', 'AC1024', 'AC1027', 'AC1032']);

/** Whether the bytes are a DWG drawing, and which version. */
export function dwgVersionOf(bytes: Buffer): string | undefined {
  const head = bytes.subarray(0, 6).toString('latin1');
  return /^AC1\d{3}$/.test(head) ? head : undefined;
}

// ----------------------------------------------------------------------------- the 2004 container

/** The 2004 LZ77 variant (ODA specification 4.7): literal runs and back references, ending at opcode 0x11. */
export function decompress2004(src: Buffer, size: number): Buffer {
  const out = Buffer.alloc(size);
  let o = 0;
  let i = 0;
  const byte = () => { if (i >= src.length) throw new DwgError('compressed data ends early'); return src[i++]!; };
  let opcode = 0;
  const literalLength = (): number => {
    // Reading a literal length clears the pending opcode; a byte of 0x10 or more is the next opcode.
    opcode = 0;
    const b = byte();
    if (b >= 0x01 && b <= 0x0f) return b + 3;
    if (b === 0) {
      let total = 0x0f;
      let n: number;
      while ((n = byte()) === 0) total += 0xff;
      return total + n + 3;
    }
    opcode = b;
    return 0;
  };
  const longOffset = (): number => {
    let total = 0;
    let n = byte();
    if (n === 0) { total = 0xff; while ((n = byte()) === 0) total += 0xff; }
    return total + n;
  };
  let literal = 0;
  const twoByteOffset = (): number => {
    const b1 = byte();
    const b2 = byte();
    literal = b1 & 0x03;
    return (b1 >> 2) | (b2 << 6);
  };
  const copyLiteral = (n: number) => {
    if (i + n > src.length || o + n > size) throw new DwgError('a literal run overruns the page');
    src.copy(out, o, i, i + n);
    i += n;
    o += n;
  };
  copyLiteral(literalLength());
  while (i < src.length) {
    if (opcode === 0) opcode = byte();
    let count: number;
    let offset: number;
    if (opcode >= 0x40) {
      count = ((opcode & 0xf0) >> 4) - 1;
      const op2 = byte();
      offset = (op2 << 2) | ((opcode & 0x0c) >> 2);
      literal = opcode & 0x03;
    } else if (opcode >= 0x21) {
      count = opcode - 0x1e;
      offset = twoByteOffset();
    } else if (opcode === 0x20) {
      count = longOffset() + 0x21;
      offset = twoByteOffset();
    } else if (opcode >= 0x12) {
      count = (opcode & 0x0f) + 2;
      offset = twoByteOffset() + 0x3fff;
    } else if (opcode === 0x10) {
      count = longOffset() + 9;
      offset = twoByteOffset() + 0x3fff;
    } else if (opcode === 0x11) {
      break;
    } else {
      throw new DwgError(`an unknown compression opcode ${opcode}`);
    }
    const from = o - offset - 1;
    if (from < 0 || o + count > size) throw new DwgError('a back reference falls outside the page');
    for (let k = 0; k < count; k++) out[o + k] = out[from + k]!;
    o += count;
    if (literal === 0) literal = literalLength(); else opcode = 0;
    copyLiteral(literal);
  }
  return out.subarray(0, o);
}

interface Section { name: string; data: Buffer }

/** The 2004 file header data at 0x80: 0x6C bytes XORed with a pseudo-random sequence seeded 1. */
function header2004(bytes: Buffer): Buffer {
  const out = Buffer.alloc(0x6c);
  let seed = 1;
  for (let k = 0; k < 0x6c; k++) {
    seed = (Math.imul(seed, 0x343fd) + 0x269ec3) >>> 0;
    out[k] = bytes[0x80 + k]! ^ ((seed >>> 16) & 0xff);
  }
  if (out.toString('latin1', 0, 11) !== 'AcFssFcAJMB') throw new DwgError('the file header data does not decrypt as a DWG\'s does');
  return out;
}

function systemPage(bytes: Buffer, address: number, type: number): Buffer {
  if (address + 20 > bytes.length) throw new DwgError('a system page lies outside the file');
  if (bytes.readUInt32LE(address) !== type) throw new DwgError('a system page is not the kind expected');
  const size = bytes.readUInt32LE(address + 4);
  const compressed = bytes.readUInt32LE(address + 8);
  const kind = bytes.readUInt32LE(address + 12);
  const data = bytes.subarray(address + 20, address + 20 + compressed);
  return kind === 2 ? decompress2004(data, size) : Buffer.from(data);
}

export function sections2004(bytes: Buffer): Map<string, Buffer> {
  const h = header2004(bytes);
  const pageMapAddress = Number(h.readBigUInt64LE(0x54)) + 0x100;
  const sectionMapId = h.readUInt32LE(0x5c);
  // Page map: (page number, size) pairs from 0x100; a negative number is a gap with four more words.
  const pageMap = systemPage(bytes, pageMapAddress, 0x41630e3b);
  const pages = new Map<number, number>();
  let address = 0x100;
  for (let p = 0; p + 8 <= pageMap.length;) {
    const id = pageMap.readInt32LE(p);
    const size = pageMap.readInt32LE(p + 4);
    p += 8;
    if (id < 0) p += 16; else pages.set(id, address);
    address += size;
  }
  const mapAddress = pages.get(sectionMapId);
  if (mapAddress === undefined) throw new DwgError('the section map\'s page is not in the page map');
  const map = systemPage(bytes, mapAddress, 0x4163003b);
  const count = map.readUInt32LE(0);
  const out = new Map<string, Buffer>();
  let p = 20;
  for (let s = 0; s < count && p + 96 <= map.length; s++) {
    const total = Number(map.readBigUInt64LE(p));
    const pageCount = map.readUInt32LE(p + 8);
    const maxSize = map.readUInt32LE(p + 12);
    const compressed = map.readUInt32LE(p + 20) === 2;
    const name = map.toString('latin1', p + 32, p + 96).replace(/\0.*$/s, '');
    p += 96;
    const data = Buffer.alloc(total);
    for (let k = 0; k < pageCount; k++) {
      const pageNumber = map.readUInt32LE(p);
      const dataSize = map.readUInt32LE(p + 4);
      const start = Number(map.readBigUInt64LE(p + 8));
      p += 16;
      const at = pages.get(pageNumber);
      if (at === undefined || total === 0) continue;
      // Each data page's 32-byte header is XORed with 0x4164536B ^ its address.
      const mask = (0x4164536b ^ at) >>> 0;
      const compressedSize = (bytes.readUInt32LE(at + 8) ^ mask) >>> 0;
      const body = bytes.subarray(at + 32, at + 32 + (compressed ? compressedSize : dataSize));
      const page = compressed ? decompress2004(body, maxSize) : body;
      page.copy(data, start, 0, Math.min(page.length, total - start));
    }
    if (name !== '') out.set(name, data);
  }
  return out;
}

// ----------------------------------------------------------------------------- the bit stream

class Bits {
  pos: number;
  readonly buf: Buffer;
  readonly end: number;
  constructor(buf: Buffer, startBit = 0, endBit = buf.length * 8) { this.buf = buf; this.pos = startBit; this.end = endBit; }
  b(): number {
    if (this.pos >= this.buf.length * 8) throw new DwgError('an object ends early');
    const v = (this.buf[this.pos >> 3]! >> (7 - (this.pos & 7))) & 1;
    this.pos += 1;
    return v;
  }
  bits(n: number): number { let v = 0; for (let k = 0; k < n; k++) v = v * 2 + this.b(); return v; }
  rc(): number {
    const shift = this.pos & 7;
    const at = this.pos >> 3;
    if (at >= this.buf.length || (shift > 0 && at + 1 >= this.buf.length && shift > 0 && at + 1 > this.buf.length)) throw new DwgError('an object ends early');
    this.pos += 8;
    if (shift === 0) return this.buf[at]!;
    return ((this.buf[at]! << shift) | ((this.buf[at + 1] ?? 0) >> (8 - shift))) & 0xff;
  }
  bytes(n: number): Buffer { const out = Buffer.alloc(n); for (let k = 0; k < n; k++) out[k] = this.rc(); return out; }
  rs(): number { const lo = this.rc(); return lo | (this.rc() << 8); }
  rl(): number { const lo = this.rs(); return (lo | (this.rs() << 16)) >>> 0; }
  rd(): number { return this.bytes(8).readDoubleLE(0); }
  bb(): number { return this.bits(2); }
  /** BS: a short by its two-bit code. */
  bs(): number { const c = this.bb(); return c === 0 ? this.rs() : c === 1 ? this.rc() : c === 2 ? 0 : 256; }
  bsSigned(): number { const v = this.bs(); return v >= 0x8000 ? v - 0x10000 : v; }
  /** BL: a long by its two-bit code. */
  bl(): number { const c = this.bb(); return c === 0 ? this.rl() | 0 : c === 1 ? this.rc() : 0; }
  bll(): number { const n = this.bits(3); let v = 0; for (let k = 0; k < n; k++) v += this.rc() * 2 ** (8 * k); return v; }
  bd(): number { const c = this.bb(); return c === 0 ? this.rd() : c === 1 ? 1 : 0; }
  /** DD: a double by its default, patched or replaced. */
  dd(def: number): number {
    const c = this.bb();
    if (c === 0) return def;
    if (c === 3) return this.rd();
    const b = Buffer.alloc(8);
    b.writeDoubleLE(def, 0);
    if (c === 1) { this.bytes(4).copy(b, 0); return b.readDoubleLE(0); }
    const two = this.bytes(2);
    two.copy(b, 4);
    this.bytes(4).copy(b, 0);
    return b.readDoubleLE(0);
  }
  bt(): number { return this.b() === 1 ? 0 : this.bd(); }
  be(): Point3 { return this.b() === 1 ? [0, 0, 1] : [this.bd(), this.bd(), this.bd()]; }
  p2(): [number, number] { return [this.rd(), this.rd()]; }
  p3(): Point3 { return [this.bd(), this.bd(), this.bd()]; }
  /** A handle reference: its code, and its value made absolute against the object's own handle. */
  h(own = 0): { code: number; value: number } {
    const code = this.bits(4);
    const counter = this.bits(4);
    let v = 0;
    for (let k = 0; k < counter; k++) v = v * 256 + this.rc();
    const value = code === 6 ? own + 1 : code === 8 ? own - 1 : code === 0xa ? own + v : code === 0xc ? own - v : v;
    return { code, value };
  }
  /** TV: a byte string of the file's code page. */
  tv(): string { const n = this.bs(); return this.bytes(n).toString('latin1').replace(/\0+$/, ''); }
  /** TU: a UTF-16 string (2007 and later, read from the string stream). */
  tu(): string { const n = this.bs(); const b = this.bytes(n * 2); return b.toString('utf16le').replace(/\0+$/, ''); }
}

const modularChar = (buf: Buffer, at: number, signed: boolean): { value: number; next: number } => {
  let value = 0;
  let shift = 0;
  let i = at;
  for (;;) {
    const b = buf[i++];
    if (b === undefined) throw new DwgError('a modular number runs off the end');
    if ((b & 0x80) === 0) {
      if (signed) {
        const negative = (b & 0x40) !== 0;
        value += (b & 0x3f) * 2 ** shift;
        return { value: negative ? -value : value, next: i };
      }
      value += (b & 0x7f) * 2 ** shift;
      return { value, next: i };
    }
    value += (b & 0x7f) * 2 ** shift;
    shift += 7;
  }
};
const modularShort = (buf: Buffer, at: number): { value: number; next: number } => {
  let value = 0;
  let shift = 0;
  let i = at;
  for (;;) {
    const w = buf.readUInt16LE(i);
    i += 2;
    value += (w & 0x7fff) * 2 ** shift;
    if ((w & 0x8000) === 0) return { value, next: i };
    shift += 15;
  }
};

/** The object map: each handle's offset in AcDb:AcDbObjects. */
function objectMap(data: Buffer): Map<number, number> {
  const out = new Map<number, number>();
  let p = 0;
  while (p + 2 <= data.length) {
    const start = p;
    const size = data.readUInt16BE(p);
    p += 2;
    if (size <= 2) break;
    let handle = 0;
    let offset = 0;
    while (p - start < size) {
      const h = modularChar(data, p, false);
      const o = modularChar(data, h.next, true);
      p = o.next;
      handle += h.value;
      offset += o.value;
      out.set(handle, offset);
    }
    p = start + size + 2;
  }
  return out;
}

// ----------------------------------------------------------------------------- objects

type Version = { code: string; r2007: boolean; r2010: boolean; r2013: boolean };

const TYPE_NAMES: Readonly<Record<number, string>> = {
  1: 'TEXT', 2: 'ATTRIB', 3: 'ATTDEF', 4: 'BLOCK', 5: 'ENDBLK', 6: 'SEQEND', 7: 'INSERT', 8: 'MINSERT', 10: 'VERTEX', 11: 'VERTEX', 12: 'VERTEX', 13: 'VERTEX', 14: 'VERTEX',
  15: 'POLYLINE', 16: 'POLYLINE', 17: 'ARC', 18: 'CIRCLE', 19: 'LINE', 20: 'DIMENSION', 21: 'DIMENSION', 22: 'DIMENSION', 23: 'DIMENSION', 24: 'DIMENSION', 25: 'DIMENSION', 26: 'DIMENSION',
  27: 'POINT', 28: '3DFACE', 29: 'POLYFACE MESH', 30: 'POLYGON MESH', 31: 'SOLID', 32: 'TRACE', 33: 'SHAPE', 34: 'VIEWPORT', 35: 'ELLIPSE', 36: 'SPLINE', 37: 'REGION',
  38: '3DSOLID', 39: 'BODY', 40: 'RAY', 41: 'XLINE', 44: 'MTEXT', 45: 'LEADER', 46: 'TOLERANCE', 47: 'MLINE', 77: 'LWPOLYLINE', 78: 'HATCH', 74: 'OLE2FRAME', 43: 'OLEFRAME',
};
const ENTITY_TYPES = new Set([...Object.keys(TYPE_NAMES).map(Number)]);

interface Read {
  type: number; handle: number;
  entity: { entmode: number; owner: number | null; layer: number | null; colour: number; trueColour: number | null; handles: number[] } | null;
  bits: Bits; strings: Bits | null; handleBits: Bits;
}

/** An object's header and the data every entity or object shares, its own data and handles left to read. */
function openObject(objects: Buffer, offset: number, v: Version): Read {
  const ms = modularShort(objects, offset);
  const size = ms.value;
  let dataStart = ms.next;
  let handleBits = 0;
  if (v.r2010) {
    const mc = modularChar(objects, dataStart, false);
    handleBits = mc.value;
    dataStart = mc.next;
  }
  const bits = new Bits(objects, dataStart * 8, (dataStart + size) * 8);
  let type: number;
  if (v.r2010) {
    const code = bits.bb();
    type = code === 0 ? bits.rc() : code === 1 ? bits.rc() + 0x1f0 : bits.rs();
  } else {
    type = bits.bs();
  }
  // From 2010 the handle stream starts its size in bits before the end of the object's data, counted from after the MC.
  const dataEnd = v.r2010 ? dataStart * 8 + size * 8 - handleBits : dataStart * 8 + bits.rl();
  const handle = bits.h().value;
  // Extended data: skipped.
  for (let size = bits.bs(); size !== 0; size = bits.bs()) { bits.h(); bits.pos += size * 8; }
  // Strings, from 2007: a stream ending just before the handles, its presence flagged in its last bit.
  let strings: Bits | null = null;
  if (v.r2007) {
    let at = dataEnd - 1;
    const flag = new Bits(objects, at).b();
    if (flag === 1) {
      at -= 16;
      let length = new Bits(objects, at).rs();
      if ((length & 0x8000) !== 0) {
        at -= 16;
        const hi = new Bits(objects, at).rs();
        length = (length & 0x7fff) | (hi << 15);
      }
      strings = new Bits(objects, at - length, at);
    }
  }
  const handleStream = new Bits(objects, dataEnd);
  const entity = ENTITY_TYPES.has(type) ? entityCommon(bits, handleStream, handle, v) : objectCommon(bits, handleStream, handle, v);
  return { type, handle, entity, bits, strings, handleBits: handleStream };
}

function objectCommon(bits: Bits, handles: Bits, own: number, v: Version): null {
  const reactors = bits.bl();
  const xdicMissing = bits.b() === 1;
  if (v.r2013) bits.b();
  handles.h(own);
  for (let k = 0; k < reactors; k++) handles.h(own);
  if (!xdicMissing) handles.h(own);
  return null;
}

function entityCommon(bits: Bits, handles: Bits, own: number, v: Version): NonNullable<Read['entity']> {
  if (bits.b() === 1) { const size = v.r2010 ? bits.bll() : bits.rl(); bits.pos += size * 8; }
  const entmode = bits.bb();
  const reactors = bits.bl();
  const xdicMissing = bits.b() === 1;
  if (v.r2013) bits.b();
  const colourWord = bits.bs();
  const flags = colourWord >> 8;
  const colour = colourWord & 0x1ff;
  const rgb = (flags & 0x80) !== 0 ? bits.bl() & 0xffffff : null;
  if ((flags & 0x20) !== 0) bits.bl();
  bits.bd();
  const ltypeFlags = bits.bb();
  const plotFlags = bits.bb();
  let materialFlags = 0;
  if (v.r2007) { materialFlags = bits.bb(); bits.rc(); }
  let visualStyles = 0;
  if (v.r2010) { visualStyles = bits.b() + bits.b() + bits.b(); }
  bits.bs();
  bits.rc();
  const owner = entmode === 0 ? handles.h(own).value : null;
  for (let k = 0; k < reactors; k++) handles.h(own);
  if (!xdicMissing) handles.h(own);
  if ((flags & 0x40) !== 0) handles.h(own);
  const layer = handles.h(own).value;
  if (ltypeFlags === 3) handles.h(own);
  if (v.r2007 && materialFlags === 3) handles.h(own);
  if (plotFlags === 3) handles.h(own);
  for (let k = 0; k < visualStyles; k++) handles.h(own);
  return { entmode, owner, layer, colour, trueColour: rgb, handles: [] };
}

const text = (r: Read, v: Version) => (v.r2007 ? (r.strings ?? r.bits).tu() : r.bits.tv());

/** A table record's xref flags after its name: before 2007 B, BS, B; from 2007 the BS alone. */
function tableFlags(r: Read, v: Version): void {
  if (!v.r2007) r.bits.b();
  r.bits.bs();
  if (!v.r2007) r.bits.b();
}

// ----------------------------------------------------------------------------- the drawing

export function readDwg(bytes: Buffer): Drawing {
  const code = dwgVersionOf(bytes);
  if (code === undefined) throw new DwgError('not a DWG file: it does not begin with a version');
  if (!READ.has(code)) throw new DwgError(`a ${VERSIONS[code] ?? code} drawing (${code}) is not one Silo reads yet: save it as AutoCAD 2004 to 2018, or as DXF`);
  const v: Version = { code, r2007: code >= 'AC1021', r2010: code >= 'AC1024', r2013: code >= 'AC1027' };
  const sections = sections2004(bytes);
  const objects = sections.get('AcDb:AcDbObjects');
  const handlesSection = sections.get('AcDb:Handles');
  if (objects === undefined || handlesSection === undefined) throw new DwgError('the drawing has no objects section');
  const map = objectMap(handlesSection);

  const layers = new Map<number, DxfLayer>();
  const blockHeaders = new Map<number, { name: string; base: Point3 }>();
  type Pending = { handle: number; entmode: number; owner: number | null; entity: DxfEntity | null; children: number[]; kind: string };
  const pending: Pending[] = [];
  const skipped: Record<string, number> = {};
  const skip = (name: string) => { skipped[name] = (skipped[name] ?? 0) + 1; };
  const vertices = new Map<number, { owner: number; x: number; y: number; z: number; bulge: number; handle: number }[]>();
  const attributes = new Map<number, (DxfAttribute & { order: number })[]>();
  const layerName = (h: number | null) => (h === null ? '0' : layers.get(h)?.name ?? '0');

  const sortedHandles = [...map.keys()].sort((a, b) => a - b);
  // Layers and block headers first, so entities can name them.
  const reads = new Map<number, Read>();
  for (const handle of sortedHandles) {
    try {
      const r = openObject(objects, map.get(handle)!, v);
      reads.set(handle, r);
      if (r.type === 51) {
        const name = text(r, v);
        tableFlags(r, v);
        const flags = r.bits.bs();
        // From 2004 a colour is its index, then its value: the high byte the method (0xC2 true colour, 0xC3 an index).
        const raw = r.bits.bs();
        const value = r.bits.bl() >>> 0;
        const colourFlags = r.bits.rc();
        if ((colourFlags & 1) !== 0) text(r, v);
        if ((colourFlags & 2) !== 0) text(r, v);
        const method = value >>> 24;
        const rgb = method === 0xc2 ? value & 0xffffff : null;
        const index = method === 0xc3 ? value & 0xff : raw >= 1 && raw <= 255 ? raw : raw >= 0x8000 ? raw : 7;
        const signed = index >= 0x8000 ? index - 0x10000 : index;
        layers.set(handle, { name, colour: Math.abs(signed) || 7, trueColour: rgb, visible: (flags & 2) === 0 && signed >= 0, frozen: (flags & 1) === 1, linetype: 'CONTINUOUS' });
      } else if (r.type === 49) {
        const name = text(r, v);
        tableFlags(r, v);
        r.bits.b(); r.bits.b();
        const isXref = r.bits.b() === 1;
        const overlaid = r.bits.b() === 1;
        r.bits.b();
        if (!isXref && !overlaid) r.bits.bl();
        blockHeaders.set(handle, { name, base: r.bits.p3() });
      }
    } catch {
      // An object Silo cannot open is counted where it would have been drawn, below.
    }
  }

  for (const handle of sortedHandles) {
    const r = reads.get(handle);
    if (r === undefined) { skip('UNREADABLE'); continue; }
    if (r.entity === null) continue;
    const e = r.entity;
    const b = r.bits;
    const base = { handle: handle.toString(16).toUpperCase(), layer: layerName(e.layer), colour: e.colour, trueColour: e.trueColour, extrusion: [0, 0, 1] as Point3 };
    try {
      let entity: DxfEntity | null = null;
      const children: number[] = [];
      switch (r.type) {
        case 19: {
          const zero = b.b() === 1;
          const x1 = b.rd(); const x2 = b.dd(x1); const y1 = b.rd(); const y2 = b.dd(y1);
          const [z1, z2] = zero ? [0, 0] : (() => { const z = b.rd(); return [z, b.dd(z)]; })();
          b.bt();
          entity = { ...base, kind: 'line', a: [x1, y1, z1], b: [x2, y2, z2], extrusion: b.be() };
          break;
        }
        case 27: { const at: Point3 = [b.bd(), b.bd(), b.bd()]; b.bt(); entity = { ...base, kind: 'point', at, extrusion: b.be() }; break; }
        case 18: { const centre = b.p3(); const radius = b.bd(); b.bt(); entity = { ...base, kind: 'circle', centre, radius, extrusion: b.be() }; break; }
        case 17: {
          const centre = b.p3(); const radius = b.bd(); b.bt(); const extrusion = b.be();
          const start = (b.bd() * 180) / Math.PI; const end = (b.bd() * 180) / Math.PI;
          entity = { ...base, kind: 'arc', centre, radius, start, end, extrusion };
          break;
        }
        case 1: case 2: case 3: {
          const t = readText(r, v);
          if (r.type === 1) { entity = { ...base, ...t.text, kind: 'text', extrusion: t.extrusion }; break; }
          if (v.r2010) b.rc();
          const tag = text(r, v);
          b.bs();
          const flags = b.rc();
          if (r.type === 3) { skip('ATTDEF'); continue; }
          (attributes.get(e.owner ?? -1) ?? attributes.set(e.owner ?? -1, []).get(e.owner ?? -1)!)
            .push({ ...base, ...t.text, tag, invisible: (flags & 1) === 1, extrusion: t.extrusion, order: handle });
          continue;
        }
        case 44: {
          const at = b.p3(); const extrusion = b.p3(); const direction = b.p3(); const width = b.bd();
          if (v.r2007) b.bd();
          const height = b.bd(); const attachment = b.bs(); b.bs(); b.bd(); b.bd();
          const value = text(r, v);
          const lineSpacing = (() => { try { b.bs(); return b.bd(); } catch { return 1; } })();
          entity = { ...base, kind: 'mtext', at, height, width, attachment, rotation: 0, direction, value, lineSpacing, extrusion };
          break;
        }
        case 7: case 8: {
          const at = b.p3();
          const flag = b.bb();
          let scale: Point3;
          if (flag === 3) scale = [1, 1, 1];
          else if (flag === 1) { scale = [1, b.dd(1), 0]; scale[2] = b.dd(1); }
          else if (flag === 2) { const s = b.rd(); scale = [s, s, s]; }
          else { const x = b.rd(); const y = b.dd(x); scale = [x, y, b.dd(x)]; }
          const rotation = (b.bd() * 180) / Math.PI;
          const extrusion = b.p3();
          const hasAttribs = b.b() === 1;
          const owned = hasAttribs ? b.bl() : 0;
          let columns = 1; let rows = 1; let columnSpacing = 0; let rowSpacing = 0;
          if (r.type === 8) { columns = b.bs(); rows = b.bs(); columnSpacing = b.bd(); rowSpacing = b.bd(); }
          const block = r.handleBits.h(handle).value;
          for (let k = 0; k < owned; k++) children.push(r.handleBits.h(handle).value);
          entity = { ...base, kind: 'insert', block: `#${block}`, at, scale, rotation, columns, rows, columnSpacing, rowSpacing, attributes: [], extrusion };
          break;
        }
        case 20: case 21: case 22: case 23: case 24: case 25: case 26: {
          r.handleBits.h(handle);
          entity = { ...base, kind: 'dimension', block: `#${r.handleBits.h(handle).value}` };
          break;
        }
        case 10: case 11: {
          const flags = b.rc();
          const p = b.p3();
          let bulge = 0;
          if (r.type === 10) { const w = b.bd(); if (w >= 0) b.bd(); bulge = b.bd(); }
          if ((flags & 16) === 0 && e.owner !== null) {
            (vertices.get(e.owner) ?? vertices.set(e.owner, []).get(e.owner)!).push({ owner: e.owner, x: p[0], y: p[1], z: p[2], bulge, handle });
          }
          continue;
        }
        case 15: {
          const flags = b.bs(); b.bs(); b.bd(); b.bd(); b.bt();
          const elevation = b.bd(); const extrusion = b.be(); const owned = b.bl();
          for (let k = 0; k < owned; k++) children.push(r.handleBits.h(handle).value);
          entity = { ...base, kind: 'polyline', vertices: [], closed: (flags & 1) === 1, is3d: false, elevation, extrusion };
          break;
        }
        case 16: {
          b.rc(); const closed = (b.rc() & 1) === 1; const owned = b.bl();
          for (let k = 0; k < owned; k++) children.push(r.handleBits.h(handle).value);
          entity = { ...base, kind: 'polyline', vertices: [], closed, is3d: true, elevation: 0 };
          break;
        }
        case 77: {
          const flags = b.bs();
          if (flags & 4) b.bd();
          const elevation = flags & 8 ? b.bd() : 0;
          if (flags & 2) b.bd();
          const extrusion: Point3 = flags & 1 ? b.p3() : [0, 0, 1];
          const points = b.bl();
          const bulges = flags & 16 ? b.bl() : 0;
          const ids = v.r2010 && flags & 1024 ? b.bl() : 0;
          const widths = flags & 32 ? b.bl() : 0;
          const list: { x: number; y: number; z: number; bulge: number }[] = [];
          for (let k = 0; k < points; k++) {
            if (k === 0) { const [x, y] = b.p2(); list.push({ x, y, z: elevation, bulge: 0 }); } else {
              const prev = list[k - 1]!;
              list.push({ x: b.dd(prev.x), y: b.dd(prev.y), z: elevation, bulge: 0 });
            }
          }
          for (let k = 0; k < bulges; k++) { const bulge = b.bd(); if (list[k]) list[k]!.bulge = bulge; }
          for (let k = 0; k < ids; k++) b.bl();
          for (let k = 0; k < widths; k++) { b.bd(); b.bd(); }
          entity = { ...base, kind: 'polyline', vertices: list, closed: (flags & 512) !== 0, is3d: false, elevation, extrusion };
          break;
        }
        case 35: {
          const centre = b.p3(); const major = b.p3(); const extrusion = b.p3();
          entity = { ...base, kind: 'ellipse', centre, major, ratio: b.bd(), start: b.bd(), end: b.bd(), extrusion };
          break;
        }
        case 36: {
          let scenario = b.bl();
          if (v.r2013) { const flags1 = b.bl(); const knotParam = b.bl(); if (flags1 & 1) scenario = 2; if (knotParam === 15) scenario = 1; }
          const degree = b.bl();
          const control: Point3[] = []; const fit: Point3[] = []; const knots: number[] = []; const weights: number[] = [];
          let closed = false;
          if (scenario === 2) {
            b.bd(); b.p3(); b.p3();
            const n = b.bl();
            for (let k = 0; k < n; k++) fit.push(b.p3());
          } else {
            b.b(); closed = b.b() === 1; b.b(); b.bd(); b.bd();
            const nk = b.bl(); const nc = b.bl(); const weighted = b.b() === 1;
            for (let k = 0; k < nk; k++) knots.push(b.bd());
            for (let k = 0; k < nc; k++) { control.push(b.p3()); if (weighted) weights.push(b.bd()); }
          }
          entity = { ...base, kind: 'spline', degree, closed, knots, weights, control, fit };
          break;
        }
        case 31: case 32: {
          b.bt(); const z = b.bd();
          const corners = [b.p2(), b.p2(), b.p2(), b.p2()].map(([x, y]) => [x, y, z] as Point3);
          // The specification's order: the fourth corner before the third.
          entity = { ...base, kind: 'solid', corners: [corners[0]!, corners[1]!, corners[3]!, corners[2]!], extrusion: b.be() };
          break;
        }
        case 28: {
          const noFlags = b.b() === 1; const zero = b.b() === 1;
          const p1: Point3 = [b.rd(), b.rd(), 0];
          if (!zero) p1[2] = b.rd();
          const p2: Point3 = [b.dd(p1[0]), b.dd(p1[1]), b.dd(p1[2])];
          const p3: Point3 = [b.dd(p2[0]), b.dd(p2[1]), b.dd(p2[2])];
          const p4: Point3 = [b.dd(p3[0]), b.dd(p3[1]), b.dd(p3[2])];
          if (!noFlags) b.bs();
          entity = { ...base, kind: 'face', corners: [p1, p2, p3, p4] };
          break;
        }
        case 4: case 5: case 6: continue;
        default:
          skip(TYPE_NAMES[r.type] ?? `TYPE ${r.type}`);
          continue;
      }
      pending.push({ handle, entmode: e.entmode, owner: e.owner, entity, children, kind: TYPE_NAMES[r.type] ?? '' });
    } catch {
      skip(TYPE_NAMES[r.type] ?? 'UNREADABLE');
    }
  }

  // Polylines take their vertices, inserts their attributes; blocks are named.
  const blockName = (ref: string) => blockHeaders.get(Number(ref.slice(1)))?.name ?? ref;
  for (const p of pending) {
    const e = p.entity;
    if (e === null) continue;
    if (e.kind === 'polyline' && e.vertices.length === 0) {
      const own = (vertices.get(p.handle) ?? []).sort((a, b) => a.handle - b.handle);
      e.vertices = own.map(({ x, y, z, bulge }) => ({ x, y, z, bulge }));
    }
    if (e.kind === 'insert') {
      e.block = blockName(e.block);
      e.attributes = (attributes.get(p.handle) ?? []).sort((a, b) => a.order - b.order).map(({ order: _o, ...a }) => a);
    }
    if (e.kind === 'dimension') e.block = blockName(e.block);
  }
  const blocks = new Map<string, DxfBlock>();
  for (const [h, header] of blockHeaders) {
    if (/^\*(model|paper)_space/i.test(header.name)) continue;
    blocks.set(header.name, { name: header.name, base: header.base, flags: 0, entities: pending.filter((p) => p.owner === h && p.entmode === 0 && p.entity !== null).map((p) => p.entity!) });
  }
  const modelHeader = [...blockHeaders].find(([, b]) => /^\*model_space$/i.test(b.name))?.[0];
  const entities = pending.filter((p) => p.entity !== null && (p.entmode === 2 || (p.entmode === 0 && modelHeader !== undefined && p.owner === modelHeader))).map((p) => p.entity!);
  const paperSpace = pending.filter((p) => p.entmode === 1).length;
  const layerMap = new Map<string, DxfLayer>([...layers.values()].map((l) => [l.name, l]));
  if (!layerMap.has('0')) layerMap.set('0', { name: '0', colour: 7, trueColour: null, visible: true, frozen: false, linetype: 'CONTINUOUS' });
  return { version: code, units: unitsOf(0), layers: layerMap, blocks, entities, paperSpace, skipped };
}

/** TEXT, ATTRIB and ATTDEF's shared data: its data flags saying which fields are present. */
function readText(r: Read, v: Version): { text: Omit<Extract<DxfEntity, { kind: 'text' }>, 'kind' | 'handle' | 'layer' | 'colour' | 'trueColour' | 'extrusion'>; extrusion: Point3 } {
  const b = r.bits;
  const flags = b.rc();
  const elevation = flags & 0x01 ? 0 : b.rd();
  const [x, y] = b.p2();
  const align: Point3 | null = flags & 0x02 ? null : [b.dd(x), b.dd(y), elevation];
  const extrusion = b.be();
  b.bt();
  if (!(flags & 0x04)) b.rd();
  const rotation = flags & 0x08 ? 0 : (b.rd() * 180) / Math.PI;
  const height = b.rd();
  const widthFactor = flags & 0x10 ? 1 : b.rd();
  // The same %% codes as DXF's (degree, diameter, plus-minus), decoded as DXF's are.
  const value = textValue(text(r, v));
  if (!(flags & 0x20)) b.bs();
  const halign = flags & 0x40 ? 0 : b.bs();
  const valign = flags & 0x80 ? 0 : b.bs();
  return { text: { at: [x, y, elevation], align: align ?? (halign !== 0 || valign !== 0 ? [x, y, elevation] : null), height, rotation, widthFactor, value, halign, valign }, extrusion };
}
