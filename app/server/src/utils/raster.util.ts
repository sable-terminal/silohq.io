// Rasters (D316): imagery and elevation read into one shape. GeoTIFF (and BigTIFF) through geotiff.js
// (any compression it decodes: none, LZW, Deflate, PackBits, JPEG and others), its georeference from
// its GeoKeys (an EPSG code Silo converts: WGS84, Web Mercator, British National Grid, UTM). NITF 2.1
// and NSIF 1.0 (MIL-STD-2500C) read here: the file header, each image subheader, blocked data in each
// of its modes (by block, pixel, row or band), uncompressed or JPEG 2000 (IC C8, decoded by OpenJPEG
// as WebAssembly); its georeference from IGEOLO's four corners (geographic, decimal degrees or UTM).
//
// Elevation is a single band read where it lies: at a point by bilinear interpolation of the four
// nearest samples (none where any is nodata), and along a line sampled evenly by distance on the
// ground (the WGS84 geodesic), with its lowest and highest points and the climb and descent between.

import { createRequire } from 'node:module';
import { fromWgs84, fromUtm, toWgs84, type LonLat } from './crs.util.ts';

export const RASTER_FORMATS = ['geotiff', 'nitf'] as const;
export type RasterFormat = (typeof RASTER_FORMATS)[number];

/** Pixels one raster may hold (width x height), past which it is refused. */
export const MAX_PIXELS = 64_000_000;

type Samples = ArrayLike<number>;
/** A band being filled. */
type Writable = { [i: number]: number; length: number };

export type Georef =
  /** World x, y in an EPSG code's CRS at a pixel's centre: x = a + b (col + 0.5) + c (row + 0.5); y = d + e (col + 0.5) + f (row + 0.5). */
  | { kind: 'affine'; epsg: number; transform: [number, number, number, number, number, number] }
  /** The four corner pixels' centres as longitude and latitude: first row first column, first row last, last row last, last row first. */
  | { kind: 'corners'; corners: [LonLat, LonLat, LonLat, LonLat] };

export interface Raster {
  format: RasterFormat;
  width: number;
  height: number;
  /** One array a band, row by row. */
  bands: Samples[];
  /** Integer (unsigned or signed) or floating point samples, and their bits. */
  sampleKind: 'uint' | 'int' | 'float';
  bits: number;
  nodata: number | null;
  georef: Georef | null;
  /** RGB where three bands are colour (photometric RGB, or NITF IREP RGB). */
  rgb: boolean;
}

export class RasterError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason: string, message: string): never => { throw new RasterError(reason, message); };

export function sniffRaster(bytes: Buffer): RasterFormat | undefined {
  const head = bytes.subarray(0, 9).toString('latin1');
  if (head.startsWith('II*\0') || head.startsWith('MM\0*') || head.startsWith('II+\0') || head.startsWith('MM\0+')) return 'geotiff';
  if (head.startsWith('NITF02.10') || head.startsWith('NSIF01.00')) return 'nitf';
  return undefined;
}

// ----------------------------------------------------------------------------- GeoTIFF

async function readGeoTiff(bytes: Buffer, maxPixels: number): Promise<Raster> {
  const require = createRequire(import.meta.url);
  const geotiff = require('geotiff') as typeof import('geotiff');
  const tiff = await geotiff.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const image = await tiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();
  if (width * height > maxPixels) refuse('bounds', `the raster has ${width * height} pixels, more than ${maxPixels}`);
  const rasters = await image.readRasters({ interleave: false }) as unknown as Samples[];
  // geotiff.js 3 keeps tags behind getValue (some read lazily, so only those already in hand are asked for).
  const dir = image.getFileDirectory() as unknown as { getValue(tag: string): unknown; hasTag(tag: string): boolean };
  const tag = (name: string): unknown => { try { return dir.hasTag(name) ? dir.getValue(name) : undefined; } catch { return undefined; } };
  // A tag's first value, whether the library hands back a number, an array or a typed array.
  const first = (v: unknown): number | undefined => (typeof v === 'number' ? v : v !== null && typeof v === 'object' && 'length' in v ? (v as ArrayLike<number>)[0] : undefined);
  const format = first(image.getSampleFormat(0)) ?? 1;
  const bits = first(image.getBitsPerSample(0)) ?? 8;
  const nodataRaw = image.getGDALNoData();
  let georef: Georef | null = null;
  const keys = (image.getGeoKeys() ?? {}) as Record<string, number | undefined>;
  const epsg = keys['ProjectedCSTypeGeoKey'] ?? (keys['GTModelTypeGeoKey'] === 2 ? keys['GeographicTypeGeoKey'] ?? 4326 : undefined);
  try {
    if (epsg !== undefined && epsg !== 32767) {
      const point = keys['GTRasterTypeGeoKey'] === 2;
      const transformation = tag('ModelTransformation') as number[] | undefined;
      if (transformation !== undefined && transformation.length >= 8) {
        // A 4 x 4 model transformation: x = m0 col + m1 row + m3, y = m4 col + m5 row + m7 (at the pixel's corner, or its centre for PixelIsPoint).
        const [m0, m1, , m3, m4, m5, , m7] = transformation as [number, number, number, number, number, number, number, number];
        const s = point ? -0.5 : 0;
        georef = { kind: 'affine', epsg, transform: [m3 + (m0 + m1) * s, m0, m1, m7 + (m4 + m5) * s, m4, m5] };
      } else {
        const [ox, oy] = image.getOrigin();
        const [rx, ry] = image.getResolution();
        const s = point ? -0.5 : 0;
        georef = { kind: 'affine', epsg, transform: [ox! + rx! * s, rx!, 0, oy! + ry! * s, 0, ry!] };
      }
    }
  } catch {
    georef = null;
  }
  return {
    format: 'geotiff', width, height, bands: rasters, sampleKind: format === 3 ? 'float' : format === 2 ? 'int' : 'uint', bits,
    nodata: nodataRaw === null || nodataRaw === undefined || Number.isNaN(nodataRaw) ? null : nodataRaw, georef,
    rgb: rasters.length >= 3 && first(tag('PhotometricInterpretation')) === 2,
  };
}

// ----------------------------------------------------------------------------- NITF

/** Fixed-width fields read in order. */
class Fields {
  at: number;
  private readonly b: Buffer;
  constructor(b: Buffer, start: number) { this.b = b; this.at = start; }
  text(n: number): string {
    if (this.at + n > this.b.length) refuse('unreadable', 'the NITF file ends inside a header');
    const s = this.b.toString('latin1', this.at, this.at + n);
    this.at += n;
    return s;
  }
  num(n: number): number {
    const s = this.text(n).trim();
    const v = s === '' ? 0 : Number(s);
    if (!Number.isFinite(v)) refuse('unreadable', 'a NITF header field is not a number');
    return v;
  }
  skip(n: number): void { this.at += n; }
}

/** Degrees, minutes, seconds and hemisphere (ddmmssN, dddmmssE). */
const dms = (s: string, degreeDigits: 2 | 3) => {
  const d = Number(s.slice(0, degreeDigits));
  const m = Number(s.slice(degreeDigits, degreeDigits + 2));
  const sec = Number(s.slice(degreeDigits + 2, degreeDigits + 4));
  const sign = /[SW]/.test(s.slice(-1)) ? -1 : 1;
  return sign * (d + m / 60 + sec / 3600);
};

function cornersOf(icords: string, igeolo: string): [LonLat, LonLat, LonLat, LonLat] | null {
  const four = [0, 1, 2, 3].map((i) => igeolo.slice(i * 15, i * 15 + 15));
  try {
    if (icords === 'G') return four.map((c) => ({ lat: dms(c.slice(0, 7), 2), lon: dms(c.slice(7, 15), 3) })) as [LonLat, LonLat, LonLat, LonLat];
    if (icords === 'D') return four.map((c) => ({ lat: Number(c.slice(0, 7)), lon: Number(c.slice(7, 15)) })) as [LonLat, LonLat, LonLat, LonLat];
    if (icords === 'N' || icords === 'S') {
      return four.map((c) => fromUtm({ zone: Number(c.slice(0, 2)), easting: Number(c.slice(2, 8)), northing: Number(c.slice(8, 15)), hemisphere: icords })) as [LonLat, LonLat, LonLat, LonLat];
    }
  } catch {
    return null;
  }
  return null;
}

type J2K = { J2KDecoder: new () => { getEncodedBuffer(n: number): Uint8Array; decode(): void; getDecodedBuffer(): Uint8Array; getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean }; delete(): void } };
let openjpeg: Promise<J2K> | undefined;

async function decodeJ2K(codestream: Buffer): Promise<{ width: number; height: number; bits: number; signed: boolean; components: number; data: Samples[] }> {
  openjpeg ??= (async () => {
    const require = createRequire(import.meta.url);
    const factory = require('@cornerstonejs/codec-openjpeg/decodewasmjs') as (o: Record<string, unknown>) => Promise<J2K>;
    // OpenJPEG's own messages are not written to the process's output.
    return factory({ print: () => undefined, printErr: () => undefined });
  })();
  const lib = await openjpeg;
  const decoder = new lib.J2KDecoder();
  try {
    decoder.getEncodedBuffer(codestream.length).set(codestream);
    try {
      decoder.decode();
    } catch {
      return refuse('unreadable', 'the JPEG 2000 image does not decode');
    }
    const info = decoder.getFrameInfo();
    const raw = decoder.getDecodedBuffer();
    const bytes = info.bitsPerSample > 8 ? 2 : 1;
    const n = info.width * info.height;
    const data: Samples[] = [];
    // Interleaved by pixel, as OpenJPEG hands it back.
    for (let c = 0; c < info.componentCount; c++) {
      const band: Writable = bytes === 1 ? new Uint8Array(n) : info.isSigned ? new Int16Array(n) : new Uint16Array(n);
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let i = 0; i < n; i++) {
        const at = (i * info.componentCount + c) * bytes;
        band[i] = bytes === 1 ? raw[at]! : info.isSigned ? view.getInt16(at, true) : view.getUint16(at, true);
      }
      data.push(band);
    }
    return { width: info.width, height: info.height, bits: info.bitsPerSample, signed: info.isSigned, components: info.componentCount, data };
  } finally {
    decoder.delete();
  }
}

async function readNitf(bytes: Buffer, maxPixels: number): Promise<Raster> {
  const h = new Fields(bytes, 0);
  const fhdr = h.text(9);
  if (fhdr !== 'NITF02.10' && fhdr !== 'NSIF01.00') refuse('unreadable', 'Silo reads NITF 2.1 and NSIF 1.0');
  // CLEVEL to FSCOP: fixed widths to the security block's end, then the originator, lengths and segment counts.
  h.skip(2 + 4 + 10 + 14 + 80);
  h.skip(1 + 2 + 11 + 2 + 20 + 2 + 8 + 4 + 1 + 8 + 43 + 1 + 40 + 1 + 8 + 15); // FSCLAS to FSCTLN
  h.skip(5 + 5 + 1 + 3 + 24 + 18); // FSCOP, FSCPYS, ENCRYP, FBKGC, ONAME, OPHONE
  h.num(12); // FL
  const hl = h.num(6);
  const numi = h.num(3);
  if (numi < 1) refuse('empty', 'the NITF file holds no image');
  const lish = h.num(6);
  const li = h.num(10);
  // The first image segment: its subheader at the header's end.
  const s = new Fields(bytes, hl);
  if (s.text(2) !== 'IM') refuse('unreadable', 'a NITF image segment starts IM');
  s.skip(10 + 14 + 17 + 80); // IID1, IDATIM, TGTID, IID2
  s.skip(1 + 2 + 11 + 2 + 20 + 2 + 8 + 4 + 1 + 8 + 43 + 1 + 40 + 1 + 8 + 15); // ISCLAS to ISCTLN
  s.skip(1 + 42); // ENCRYP, ISORCE
  const rows = s.num(8);
  const cols = s.num(8);
  const pvtype = s.text(3).trim();
  const irep = s.text(8).trim();
  s.skip(8); // ICAT
  s.num(2); // ABPP
  s.skip(1); // PJUST
  const icords = s.text(1);
  const igeolo = icords.trim() === '' ? '' : s.text(60);
  const nicom = s.num(1);
  s.skip(nicom * 80);
  const ic = s.text(2);
  if (ic !== 'NC' && ic !== 'C8') refuse('compression', `NITF compression ${ic} is not one Silo reads (uncompressed and JPEG 2000 are)`);
  if (ic !== 'NC' && ic !== 'NM') s.skip(4); // COMRAT
  let nbands = s.num(1);
  if (nbands === 0) nbands = s.num(5);
  for (let b = 0; b < nbands; b++) {
    s.skip(2 + 6 + 1 + 3); // IREPBAND, ISUBCAT, IFC, IMFLT
    const nluts = s.num(1);
    if (nluts > 0) { const nelut = s.num(5); s.skip(nluts * nelut); }
  }
  s.skip(1); // ISYNC
  const imode = s.text(1);
  const nbpr = s.num(4);
  const nbpc = s.num(4);
  const nppbh = s.num(4) || cols;
  const nppbv = s.num(4) || rows;
  const nbpp = s.num(2);
  s.skip(3 + 3 + 10 + 4); // IDLVL, IALVL, ILOC, IMAG
  const udidl = s.num(5);
  if (udidl > 0) s.skip(udidl);
  const ixshdl = s.num(5);
  if (ixshdl > 0) s.skip(ixshdl);
  const dataStart = hl + lish;
  if (s.at !== dataStart) refuse('unreadable', 'the NITF image subheader is not the length its file header says');
  if (rows * cols > maxPixels) refuse('bounds', `the raster has ${rows * cols} pixels, more than ${maxPixels}`);
  const data = bytes.subarray(dataStart, dataStart + li);
  const corners = cornersOf(icords, igeolo);
  const georef: Georef | null = corners === null ? null : { kind: 'corners', corners };
  const kind: Raster['sampleKind'] = pvtype === 'R' ? 'float' : pvtype === 'SI' ? 'int' : 'uint';

  if (ic === 'C8') {
    const j = await decodeJ2K(Buffer.from(data));
    if (j.width < cols || j.height < rows) refuse('unreadable', 'the JPEG 2000 image is smaller than its subheader says');
    const crop = j.data.map((band) => {
      if (j.width === cols && j.height === rows) return band;
      const out = new (band.constructor as Uint8ArrayConstructor)(rows * cols) as unknown as Writable;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[r * cols + c] = band[r * j.width + c]!;
      return out as Samples;
    });
    return { format: 'nitf', width: cols, height: rows, bands: crop, sampleKind: j.signed ? 'int' : 'uint', bits: j.bits, nodata: null, georef, rgb: irep === 'RGB' && crop.length >= 3 };
  }

  // Uncompressed, blocked: blocks in row-major order; within a block by mode.
  const bytesPer = Math.ceil(nbpp / 8);
  if (nbpp % 8 !== 0) refuse('unreadable', `${nbpp}-bit NITF samples are not ones Silo reads`);
  const bands: Writable[] = Array.from({ length: nbands }, (): Writable => (kind === 'float' ? (bytesPer === 8 ? new Float64Array(rows * cols) : new Float32Array(rows * cols))
    : bytesPer === 1 ? (kind === 'int' ? new Int8Array(rows * cols) : new Uint8Array(rows * cols)) : bytesPer === 2 ? (kind === 'int' ? new Int16Array(rows * cols) : new Uint16Array(rows * cols))
      : (kind === 'int' ? new Int32Array(rows * cols) : new Uint32Array(rows * cols))));
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const read = (at: number): number => {
    if (at + bytesPer > data.length) refuse('unreadable', 'the NITF image data ends early');
    if (kind === 'float') return bytesPer === 8 ? view.getFloat64(at) : view.getFloat32(at);
    switch (bytesPer) {
      case 1: return kind === 'int' ? view.getInt8(at) : view.getUint8(at);
      case 2: return kind === 'int' ? view.getInt16(at) : view.getUint16(at);
      default: return kind === 'int' ? view.getInt32(at) : view.getUint32(at);
    }
  };
  const blockPixels = nppbh * nppbv;
  const blockBytes = blockPixels * nbands * bytesPer;
  const bandBytes = blockPixels * bytesPer;
  for (let br = 0; br < nbpc; br++) for (let bc = 0; bc < nbpr; bc++) {
    for (let b = 0; b < nbands; b++) for (let y = 0; y < nppbv; y++) for (let x = 0; x < nppbh; x++) {
      const row = br * nppbv + y;
      const col = bc * nppbh + x;
      if (row >= rows || col >= cols) continue;
      const block = br * nbpr + bc;
      // B: each block band after band; P: pixel by pixel, bands together; R: row by row, bands in turn; S: band after band, each all its blocks.
      const at = imode === 'S' ? (b * nbpr * nbpc + block) * bandBytes + (y * nppbh + x) * bytesPer
        : imode === 'P' ? block * blockBytes + ((y * nppbh + x) * nbands + b) * bytesPer
          : imode === 'R' ? block * blockBytes + ((y * nbands + b) * nppbh + x) * bytesPer
            : block * blockBytes + b * bandBytes + (y * nppbh + x) * bytesPer;
      bands[b]![row * cols + col] = read(at);
    }
  }
  return { format: 'nitf', width: cols, height: rows, bands, sampleKind: kind, bits: nbpp, nodata: null, georef, rgb: irep === 'RGB' && nbands >= 3 };
}

// ----------------------------------------------------------------------------- reading, and where a pixel lies

export async function readRaster(bytes: Buffer, options: { maxPixels?: number } = {}): Promise<Raster> {
  const maxPixels = Math.min(MAX_PIXELS, options.maxPixels ?? MAX_PIXELS);
  const format = sniffRaster(bytes);
  if (format === 'geotiff') {
    try {
      return await readGeoTiff(bytes, maxPixels);
    } catch (error) {
      if (error instanceof RasterError) throw error;
      return refuse('unreadable', `the GeoTIFF does not read: ${(error as Error).message}`);
    }
  }
  if (format === 'nitf') return readNitf(bytes, maxPixels);
  return refuse('format', 'Silo reads rasters from GeoTIFF and NITF files');
}

/** Least squares affine from points: v = p0 + p1 a + p2 b. */
function affineFit(samples: { a: number; b: number; v: number }[]): [number, number, number] {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const r = [0, 0, 0];
  for (const s of samples) {
    const row = [1, s.a, s.b];
    for (let i = 0; i < 3; i++) { r[i]! += row[i]! * s.v; for (let j = 0; j < 3; j++) m[i]![j]! += row[i]! * row[j]!; }
  }
  // Cramer's rule on the 3 x 3 normal equations.
  const det = (x: number[][]) => x[0]![0]! * (x[1]![1]! * x[2]![2]! - x[1]![2]! * x[2]![1]!) - x[0]![1]! * (x[1]![0]! * x[2]![2]! - x[1]![2]! * x[2]![0]!) + x[0]![2]! * (x[1]![0]! * x[2]![1]! - x[1]![1]! * x[2]![0]!);
  const d = det(m);
  if (Math.abs(d) < 1e-30) refuse('georeference', 'the raster\'s corners do not make a georeference');
  return [0, 1, 2].map((k) => det(m.map((row, i) => row.map((v, j) => (j === k ? r[i]! : v))))  / d) as [number, number, number];
}

/** Where a raster's pixels lie: pixel (column, row, at the pixel's centre for whole numbers) to longitude and latitude, and back. */
export function locator(raster: Raster): { toLonLat(col: number, row: number): LonLat; toPixel(p: LonLat): { col: number; row: number } } {
  const g = raster.georef ?? refuse('georeference', 'the raster has no georeference');
  if (g.kind === 'affine') {
    const [a, b, c, d, e, f] = g.transform;
    const det = b * f - c * e;
    if (det === 0) refuse('georeference', 'the raster\'s transform is singular');
    return {
      toLonLat: (col, row) => toWgs84(g.epsg, a + b * (col + 0.5) + c * (row + 0.5), d + e * (col + 0.5) + f * (row + 0.5)),
      toPixel: (p) => {
        const [x, y] = fromWgs84(g.epsg, p);
        const dx = x - a;
        const dy = y - d;
        return { col: (f * dx - c * dy) / det - 0.5, row: (-e * dx + b * dy) / det - 0.5 };
      },
    };
  }
  // Corners: affine both ways from the four corner pixels' centres (exact for a parallelogram; a small scene is one to well within a pixel).
  const w = raster.width - 1;
  const h = raster.height - 1;
  const at: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  const lon = affineFit(g.corners.map((p, i) => ({ a: at[i]![0], b: at[i]![1], v: p.lon })));
  const lat = affineFit(g.corners.map((p, i) => ({ a: at[i]![0], b: at[i]![1], v: p.lat })));
  const col = affineFit(g.corners.map((p, i) => ({ a: p.lon, b: p.lat, v: at[i]![0] })));
  const row = affineFit(g.corners.map((p, i) => ({ a: p.lon, b: p.lat, v: at[i]![1] })));
  return {
    toLonLat: (c, r) => ({ lon: lon[0] + lon[1] * c + lon[2] * r, lat: lat[0] + lat[1] * c + lat[2] * r }),
    toPixel: (p) => ({ col: col[0] + col[1] * p.lon + col[2] * p.lat, row: row[0] + row[1] * p.lon + row[2] * p.lat }),
  };
}

/** The raster's footprint: the longitude and latitude bounds of its corners. */
export function boundsOf(raster: Raster): [number, number, number, number] {
  const l = locator(raster);
  const corners = [l.toLonLat(-0.5, -0.5), l.toLonLat(raster.width - 0.5, -0.5), l.toLonLat(raster.width - 0.5, raster.height - 0.5), l.toLonLat(-0.5, raster.height - 0.5)];
  return [Math.min(...corners.map((c) => c.lon)), Math.min(...corners.map((c) => c.lat)), Math.max(...corners.map((c) => c.lon)), Math.max(...corners.map((c) => c.lat))];
}

// ----------------------------------------------------------------------------- elevation

/** A band's value at a point: bilinear between the four nearest samples; null outside the raster or where any of them is nodata. */
export function valueAt(raster: Raster, p: LonLat, band = 0): number | null {
  const at = locator(raster).toPixel(p);
  // Between an edge pixel's centre and the raster's edge, the edge sample (and a hair's rounding past a centre is that centre).
  const edge = (v: number, n: number) => (v < 0 && v >= -0.5 - 1e-9 ? 0 : v > n - 1 && v <= n - 0.5 + 1e-9 ? n - 1 : v);
  const col = edge(at.col, raster.width);
  const row = edge(at.row, raster.height);
  const c0 = Math.floor(col);
  const r0 = Math.floor(row);
  // At the very edge a sample stands alone.
  const c1 = Math.min(c0 + 1, raster.width - 1);
  const r1 = Math.min(r0 + 1, raster.height - 1);
  if (c0 < 0 || r0 < 0 || c0 >= raster.width || r0 >= raster.height) return null;
  const data = raster.bands[band] ?? refuse('band', `the raster has no band ${band + 1}`);
  const v = [data[r0 * raster.width + c0]!, data[r0 * raster.width + c1]!, data[r1 * raster.width + c0]!, data[r1 * raster.width + c1]!];
  if (v.some((x) => !Number.isFinite(x) || (raster.nodata !== null && x === raster.nodata))) return null;
  const tc = col - c0;
  const tr = row - r0;
  return (v[0]! * (1 - tc) + v[1]! * tc) * (1 - tr) + (v[2]! * (1 - tc) + v[3]! * tc) * tr;
}

/** Metres between two points on the ground: the geodesic on the WGS84 ellipsoid (Vincenty's inverse formula, to the millimetre). */
export function groundDistance(p: LonLat, q: LonLat): number {
  const a = 6_378_137;
  const f = 1 / 298.257223563;
  const b = a * (1 - f);
  const rad = Math.PI / 180;
  const L = (q.lon - p.lon) * rad;
  const U1 = Math.atan((1 - f) * Math.tan(p.lat * rad));
  const U2 = Math.atan((1 - f) * Math.tan(q.lat * rad));
  const [sinU1, cosU1, sinU2, cosU2] = [Math.sin(U1), Math.cos(U1), Math.sin(U2), Math.cos(U2)];
  let lambda = L;
  let sinSigma = 0; let cosSigma = 1; let sigma = 0; let cos2Alpha = 1; let cos2SigmaM = 0;
  for (let i = 0; i < 200; i++) {
    const sinLambda = Math.sin(lambda);
    const cosLambda = Math.cos(lambda);
    sinSigma = Math.hypot(cosU2 * sinLambda, cosU1 * sinU2 - sinU1 * cosU2 * cosLambda);
    if (sinSigma === 0) return 0;
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinLambda) / sinSigma;
    cos2Alpha = 1 - sinAlpha * sinAlpha;
    cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cos2Alpha;
    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    const next = L + (1 - C) * f * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(next - lambda) < 1e-12) { lambda = next; break; }
    lambda = next;
  }
  const u2 = (cos2Alpha * (a * a - b * b)) / (b * b);
  const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  const dSigma = B * sinSigma * (cos2SigmaM + (B / 4) * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) - (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
  return b * A * (sigma - dSigma);
}

export interface Profile {
  points: { distance: number; lon: number; lat: number; elevation: number | null }[];
  length: number;
  lowest: number | null;
  highest: number | null;
  /** Climb and descent along the line, between samples with values. */
  climb: number;
  descent: number;
}

/** Elevation along a line (two points or more), sampled evenly by distance on the ground. */
export function profileAlong(raster: Raster, line: readonly LonLat[], samples = 200): Profile {
  if (line.length < 2) refuse('line', 'a profile is along two points at least');
  const legs = line.slice(1).map((p, i) => groundDistance(line[i]!, p));
  const length = legs.reduce((s, d) => s + d, 0);
  const n = Math.max(2, Math.min(5_000, samples));
  const points: Profile['points'] = [];
  for (let k = 0; k < n; k++) {
    const target = (length * k) / (n - 1);
    let leg = 0;
    let before = 0;
    while (leg < legs.length - 1 && before + legs[leg]! < target) { before += legs[leg]!; leg += 1; }
    const t = legs[leg]! === 0 ? 0 : Math.min(1, (target - before) / legs[leg]!);
    const a = line[leg]!;
    const b = line[leg + 1]!;
    const p = { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t };
    points.push({ distance: target, ...p, elevation: valueAt(raster, p) });
  }
  const values = points.map((p) => p.elevation).filter((v): v is number => v !== null);
  let climb = 0;
  let descent = 0;
  let last: number | null = null;
  for (const p of points) {
    if (p.elevation === null) continue;
    if (last !== null) { if (p.elevation > last) climb += p.elevation - last; else descent += last - p.elevation; }
    last = p.elevation;
  }
  return { points, length, lowest: values.length === 0 ? null : Math.min(...values), highest: values.length === 0 ? null : Math.max(...values), climb, descent };
}
