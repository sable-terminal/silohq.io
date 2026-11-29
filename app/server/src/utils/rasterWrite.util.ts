// Rasters written (D354): a raster as read by raster.util.ts, written as an uncompressed GeoTIFF
// or NITF 2.1, each read back by raster.util.ts as any such file is. Pure: no I/O.
//
// - GeoTIFF: little-endian, one strip, pixels interleaved, samples as the raster holds them (8,
//   16, 32 or 64 bits; unsigned, signed or floating point), its nodata as GDAL_NODATA. Placed by its
//   affine georeference in its EPSG code: north-up as ModelPixelScale and ModelTiepoint, otherwise as
//   a ModelTransformation, with the GeoKeys naming the code (PixelIsArea). A raster placed by its four
//   corners (a NITF) is given the affine transform those corners make, in WGS84.
// - NITF 2.1: one uncompressed image segment, its samples big-endian, interleaved by pixel where it
//   has more than one band, its four corners in decimal degrees (ICORDS D), from its corners or
//   from its affine georeference converted to WGS84. Unclassified, as Silo cannot know otherwise:
//   the markings of the file it came from travel with the file in Silo, not in its header.

import { toWgs84, type LonLat } from './crs.util.ts';
import type { Raster } from './raster.util.ts';

type Transform = [number, number, number, number, number, number];

/** The affine transform (pixel corner origin) and its EPSG code, from the raster's georeference. */
function affineOf(r: Raster): { epsg: number; t: Transform } | null {
  const g = r.georef;
  if (g === null) return null;
  if (g.kind === 'affine') return { epsg: g.epsg, t: g.transform };
  const [c0, c1, , c3] = g.corners;
  const w = Math.max(1, r.width - 1);
  const h = Math.max(1, r.height - 1);
  const b = (c1.lon - c0.lon) / w;
  const c = (c3.lon - c0.lon) / h;
  const e = (c1.lat - c0.lat) / w;
  const f = (c3.lat - c0.lat) / h;
  return { epsg: 4326, t: [c0.lon - 0.5 * b - 0.5 * c, b, c, c0.lat - 0.5 * e - 0.5 * f, e, f] };
}

const bytesPer = (r: Raster) => Math.max(1, Math.ceil(r.bits / 8));

/** One sample written at an offset, as its kind and width are. */
function put(view: DataView, at: number, r: Raster, value: number, little: boolean): void {
  const n = bytesPer(r);
  if (r.sampleKind === 'float') {
    if (n === 8) view.setFloat64(at, value, little);
    else view.setFloat32(at, value, little);
    return;
  }
  switch (n) {
    case 1: if (r.sampleKind === 'int') view.setInt8(at, value); else view.setUint8(at, value); return;
    case 2: if (r.sampleKind === 'int') view.setInt16(at, value, little); else view.setUint16(at, value, little); return;
    default: if (r.sampleKind === 'int') view.setInt32(at, value, little); else view.setUint32(at, value, little);
  }
}

/** Pixels interleaved: each pixel's bands together, row by row. */
function interleaved(r: Raster, little: boolean): Buffer {
  const n = bytesPer(r);
  const bands = r.bands.length;
  const out = Buffer.alloc(r.width * r.height * bands * n);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < r.width * r.height; i++) for (let b = 0; b < bands; b++) put(view, (i * bands + b) * n, r, r.bands[b]![i]!, little);
  return out;
}

// ----------------------------------------------------------------------------- GeoTIFF

type Entry = { tag: number; type: 2 | 3 | 4 | 12; values: number[] | string };

export function writeGeoTiff(r: Raster): Buffer {
  const placed = affineOf(r);
  const bands = r.bands.length;
  const pixels = interleaved(r, true);
  const entries: Entry[] = [
    { tag: 256, type: 4, values: [r.width] }, { tag: 257, type: 4, values: [r.height] },
    { tag: 258, type: 3, values: Array.from({ length: bands }, () => bytesPer(r) * 8) }, { tag: 259, type: 3, values: [1] },
    { tag: 262, type: 3, values: [r.rgb && bands >= 3 ? 2 : 1] }, { tag: 273, type: 4, values: [0] },
    { tag: 277, type: 3, values: [bands] }, { tag: 278, type: 4, values: [r.height] }, { tag: 279, type: 4, values: [pixels.length] },
    { tag: 284, type: 3, values: [1] },
    ...(bands > 3 || (bands > 1 && !(r.rgb && bands >= 3)) ? [{ tag: 338, type: 3 as const, values: Array.from({ length: r.rgb ? bands - 3 : bands - 1 }, () => 0) }] : []),
    { tag: 339, type: 3, values: Array.from({ length: bands }, () => (r.sampleKind === 'float' ? 3 : r.sampleKind === 'int' ? 2 : 1)) },
  ];
  if (placed !== null) {
    const [a, b, c, d, e, f] = placed.t;
    if (c === 0 && e === 0) {
      entries.push({ tag: 33550, type: 12, values: [b, -f, 0] }, { tag: 33922, type: 12, values: [0, 0, 0, a, d, 0] });
    } else {
      entries.push({ tag: 34264, type: 12, values: [b, c, 0, a, e, f, 0, d, 0, 0, 0, 0, 0, 0, 0, 1] });
    }
    const geographic = placed.epsg === 4326;
    const keys = [[1024, 0, 1, geographic ? 2 : 1], [1025, 0, 1, 1], geographic ? [2048, 0, 1, 4326] : [3072, 0, 1, placed.epsg]];
    entries.push({ tag: 34735, type: 3, values: [1, 1, 0, keys.length, ...keys.flat()] });
  }
  if (r.nodata !== null) entries.push({ tag: 42113, type: 2, values: `${r.nodata}\u0000` });
  entries.sort((x, y) => x.tag - y.tag);
  const size = (e: Entry) => (typeof e.values === 'string' ? e.values.length : e.values.length * (e.type === 3 ? 2 : e.type === 12 ? 8 : 4));
  const ifdSize = 2 + entries.length * 12 + 4;
  let extra = 8 + ifdSize;
  const extras: Buffer[] = [];
  const ifd = Buffer.alloc(ifdSize);
  ifd.writeUInt16LE(entries.length, 0);
  const extraOffsets = new Map<number, number>();
  for (const e of entries) {
    if (size(e) > 4) {
      extraOffsets.set(e.tag, extra);
      extra += size(e) + (size(e) % 2);
    }
  }
  const dataOffset = extra;
  entries.forEach((e, i) => {
    const at = 2 + i * 12;
    ifd.writeUInt16LE(e.tag, at);
    ifd.writeUInt16LE(e.type, at + 2);
    ifd.writeUInt32LE(typeof e.values === 'string' ? e.values.length : e.values.length, at + 4);
    const bytes = Buffer.alloc(Math.max(4, size(e)));
    if (typeof e.values === 'string') bytes.write(e.values, 0, 'latin1');
    else e.values.forEach((v, j) => {
      const value = e.tag === 273 ? dataOffset : v;
      if (e.type === 3) bytes.writeUInt16LE(value, j * 2);
      else if (e.type === 12) bytes.writeDoubleLE(value, j * 8);
      else bytes.writeUInt32LE(value, j * 4);
    });
    if (size(e) > 4) {
      ifd.writeUInt32LE(extraOffsets.get(e.tag)!, at + 8);
      extras.push(bytes, Buffer.alloc(size(e) % 2));
    } else {
      bytes.copy(ifd, at + 8, 0, 4);
    }
  });
  const header = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  return Buffer.concat([header, ifd, ...extras, pixels]);
}

// ----------------------------------------------------------------------------- NITF 2.1

const field = (value: string | number, width: number, pad: 'right' | 'left' = 'right'): string => {
  const text = String(value);
  if (text.length > width) throw new Error(`a NITF field holds ${width} characters`);
  return pad === 'right' ? text.padEnd(width, ' ') : text.padStart(width, '0');
};

/** A corner as ICORDS D writes it: ±dd.ddd±ddd.ddd. */
function decimalCorner(p: LonLat): string {
  const lat = `${p.lat < 0 ? '-' : '+'}${Math.abs(p.lat).toFixed(3).padStart(6, '0')}`;
  const lon = `${p.lon < 0 ? '-' : '+'}${Math.abs(p.lon).toFixed(3).padStart(7, '0')}`;
  return `${lat}${lon}`;
}

/** The four corner pixels' centres in WGS84: first row first column, first row last, last row last, last row first. */
function cornersOf(r: Raster): [LonLat, LonLat, LonLat, LonLat] | null {
  const g = r.georef;
  if (g === null) return null;
  if (g.kind === 'corners') return g.corners;
  const [a, b, c, d, e, f] = g.transform;
  const at = (col: number, row: number) => toWgs84(g.epsg, a + b * (col + 0.5) + c * (row + 0.5), d + e * (col + 0.5) + f * (row + 0.5));
  return [at(0, 0), at(r.width - 1, 0), at(r.width - 1, r.height - 1), at(0, r.height - 1)];
}

/** The security block: unclassified, every other field blank. */
const SECURITY = `U${' '.repeat(2 + 11 + 2 + 20 + 2 + 8 + 4 + 1 + 8 + 43 + 1 + 40 + 1 + 8 + 15)}`;

export function writeNitf(r: Raster, at: Date, title: string): Buffer {
  const bands = r.bands.length;
  const n = bytesPer(r);
  const pixels = interleaved(r, false);
  const corners = cornersOf(r);
  const stamp = at.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const pvtype = r.sampleKind === 'float' ? 'R' : r.sampleKind === 'int' ? 'SI' : 'INT';
  const irep = r.rgb && bands === 3 ? 'RGB' : bands === 1 ? 'MONO' : 'MULTI';
  const bandFields = Array.from({ length: bands }, (_, i) => `${field(irep === 'RGB' ? ['R', 'G', 'B'][i]! : irep === 'MONO' ? 'M' : '', 2)}${' '.repeat(6)}N${' '.repeat(3)}0`).join('');
  const blockH = r.width > 8192 ? 0 : r.width;
  const blockV = r.height > 8192 ? 0 : r.height;
  const subheader = [
    'IM', field('SILO', 10), stamp, ' '.repeat(17), field(title.replace(/[^\x20-\x7e]/g, '?').slice(0, 80), 80), SECURITY, '0', field('Silo', 42),
    field(r.height, 8, 'left'), field(r.width, 8, 'left'), field(pvtype, 3), field(irep, 8), field('VIS', 8), field(r.bits, 2, 'left'), 'R',
    corners === null ? ' ' : `D${corners.map(decimalCorner).join('')}`, '0', 'NC',
    bands <= 9 ? String(bands) : `0${field(bands, 5, 'left')}`, bandFields,
    '0', bands > 1 ? 'P' : 'B', '0001', '0001', field(blockH, 4, 'left'), field(blockV, 4, 'left'), field(n * 8, 2, 'left'),
    '001', '000', '0000000000', '1.0 ', '00000', '00000',
  ].join('');
  const fixed = [
    'NITF02.10', '03', 'BF01', field('SILO', 10), stamp, field(title.replace(/[^\x20-\x7e]/g, '?').slice(0, 80), 80), SECURITY,
    '00000', '00000', '0', '\u0000\u0000\u0000', field('Silo', 24), ' '.repeat(18),
  ].join('');
  // The file header's length: what is fixed, then FL, HL, NUMI, one image's LISH and LI, and the empty counts.
  const hl = fixed.length + 12 + 6 + 3 + 6 + 10 + 3 * 5 + 5 + 5;
  const fl = hl + subheader.length + pixels.length;
  const header = `${fixed}${field(fl, 12, 'left')}${field(hl, 6, 'left')}001${field(subheader.length, 6, 'left')}${field(pixels.length, 10, 'left')}000000000000000${'00000'}${'00000'}`;
  return Buffer.concat([Buffer.from(header, 'latin1'), Buffer.from(subheader, 'latin1'), pixels]);
}
