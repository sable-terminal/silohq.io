// Raster tiles (D316): a raster drawn into the map's tiles (Web Mercator, 256 pixels, z/x/y), each
// tile pixel taking the sample its centre falls on (nearest: imagery is never smoothed), nodata and
// outside transparent; colour as it is (RGB, or one 8-bit band as grey), anything else (elevation,
// 16-bit, floating point) stretched over its range through a terrain ramp. Zooms from the one
// nearest the raster's own resolution down until it fits a tile (ten levels at most). Written as one
// PMTiles v3 archive (PNG tiles; tile ids by the pmtiles library's own Hilbert order; directories
// gzipped; leaf directories where the root would not fit its 16 KiB), which the map reads like the
// basemap. Bounded: at most MAX_TILES tiles, the least zooms dropped first.

import { createRequire } from 'node:module';
import { deflateSync, gzipSync } from 'node:zlib';
import { boundsOf, locator, type Raster } from './raster.util.ts';

export const TILE = 256;
export const MAX_TILES = 20_000;
const MAX_LEVELS = 10;

const zxyToTileId = (() => {
  const require = createRequire(import.meta.url);
  return (require('pmtiles') as { zxyToTileId: (z: number, x: number, y: number) => number }).zxyToTileId;
})();

/** A Web Mercator tile pixel's centre as longitude and latitude. */
export function tilePixelLonLat(z: number, x: number, y: number, px: number, py: number): { lon: number; lat: number } {
  const size = TILE * 2 ** z;
  const gx = x * TILE + px + 0.5;
  const gy = y * TILE + py + 0.5;
  return { lon: (gx / size) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / size))) * 180) / Math.PI };
}

/** The tile x and y a longitude and latitude fall in at a zoom. */
export function tileOf(z: number, lon: number, lat: number): { x: number; y: number } {
  const n = 2 ** z;
  const clampLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const r = (clampLat * Math.PI) / 180;
  return { x: Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n))), y: Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n))) };
}

/** The zoom nearest the raster's own resolution (its pixel's ground size at its centre), and the least before it fits one tile. */
export function zoomsOf(raster: Raster): { minZoom: number; maxZoom: number; bounds: [number, number, number, number] } {
  const l = locator(raster);
  const cx = raster.width / 2;
  const cy = raster.height / 2;
  const a = l.toLonLat(cx, cy);
  const bx = l.toLonLat(cx + 1, cy);
  const by = l.toLonLat(cx, cy + 1);
  const metres = (p: { lon: number; lat: number }, q: { lon: number; lat: number }) => {
    const k = Math.PI / 180;
    const x = (q.lon - p.lon) * k * Math.cos(((p.lat + q.lat) / 2) * k);
    const y = (q.lat - p.lat) * k;
    return Math.hypot(x, y) * 6_371_008.8;
  };
  const res = Math.max(1e-6, Math.min(metres(a, bx), metres(a, by)));
  const maxZoom = Math.max(0, Math.min(22, Math.ceil(Math.log2((40_075_016.686 * Math.cos((a.lat * Math.PI) / 180)) / (TILE * res)))));
  const bounds = boundsOf(raster);
  let minZoom = maxZoom;
  while (minZoom > 0 && maxZoom - minZoom < MAX_LEVELS) {
    const lo = tileOf(minZoom, bounds[0], bounds[3]);
    const hi = tileOf(minZoom, bounds[2], bounds[1]);
    if (lo.x === hi.x && lo.y === hi.y) break;
    minZoom -= 1;
  }
  return { minZoom, maxZoom, bounds };
}

/** A terrain ramp: low green through yellow and brown to white. */
const RAMP: [number, [number, number, number]][] = [[0, [42, 110, 63]], [0.3, [132, 170, 89]], [0.55, [225, 205, 120]], [0.8, [150, 105, 70]], [1, [245, 245, 245]]];
function ramp(t: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, t));
  for (let i = 1; i < RAMP.length; i++) {
    const [t1, c1] = RAMP[i]!;
    const [t0, c0] = RAMP[i - 1]!;
    if (v <= t1) { const f = (v - t0) / (t1 - t0); return [0, 1, 2].map((k) => Math.round(c0[k]! + (c1[k]! - c0[k]!) * f)) as [number, number, number]; }
  }
  return RAMP.at(-1)![1];
}

/** The lowest and highest valid samples of the first band. */
export function rangeOf(raster: Raster): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  const band = raster.bands[0]!;
  for (let i = 0; i < band.length; i++) {
    const v = band[i]!;
    if (!Number.isFinite(v) || (raster.nodata !== null && v === raster.nodata)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo === Infinity ? null : [lo, hi];
}

/** How a raster's samples become colours. */
function painter(raster: Raster): (i: number) => [number, number, number, number] {
  const valid = (v: number) => Number.isFinite(v) && (raster.nodata === null || v !== raster.nodata);
  const b = raster.bands;
  if (b.length >= 3 && raster.bits <= 8 && raster.sampleKind === 'uint') {
    return (i) => (valid(b[0]![i]!) ? [b[0]![i]!, b[1]![i]!, b[2]![i]!, 255] : [0, 0, 0, 0]);
  }
  if (raster.bits <= 8 && raster.sampleKind === 'uint') return (i) => (valid(b[0]![i]!) ? [b[0]![i]!, b[0]![i]!, b[0]![i]!, 255] : [0, 0, 0, 0]);
  const range = rangeOf(raster) ?? [0, 1];
  const span = range[1] - range[0] || 1;
  return (i) => { const v = b[0]![i]!; return valid(v) ? [...ramp((v - range[0]) / span), 255] : [0, 0, 0, 0]; };
}

/** RGBA pixels as a PNG (8-bit, colour type 6, no filtering). */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(typed));
    return Buffer.concat([len, typed, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export interface Tile { z: number; x: number; y: number; png: Buffer }

/** The raster drawn into every tile it touches at each zoom; tiles with nothing on them are left out. */
export function* rasterTiles(raster: Raster): Generator<Tile, void, undefined> {
  const zooms = zoomsOf(raster);
  const { bounds } = zooms;
  // The least zooms dropped first while the tiles would pass the bound.
  const count = (z: number) => { const lo = tileOf(z, bounds[0], bounds[3]); const hi = tileOf(z, bounds[2], bounds[1]); return (hi.x - lo.x + 1) * (hi.y - lo.y + 1); };
  let minZoom = zooms.minZoom;
  const total = () => { let n = 0; for (let z = minZoom; z <= zooms.maxZoom; z++) n += count(z); return n; };
  while (total() > MAX_TILES && minZoom < zooms.maxZoom) minZoom += 1;
  if (total() > MAX_TILES) throw new RangeError(`the raster needs ${total()} tiles at its own resolution, more than ${MAX_TILES}`);
  const l = locator(raster);
  const paint = painter(raster);
  const rgba = new Uint8Array(TILE * TILE * 4);
  for (let z = minZoom; z <= zooms.maxZoom; z++) {
    const lo = tileOf(z, bounds[0], bounds[3]);
    const hi = tileOf(z, bounds[2], bounds[1]);
    for (let x = lo.x; x <= hi.x; x++) for (let y = lo.y; y <= hi.y; y++) {
      let any = false;
      for (let py = 0; py < TILE; py++) for (let px = 0; px < TILE; px++) {
        const p = l.toPixel(tilePixelLonLat(z, x, y, px, py));
        const c = Math.round(p.col);
        const r = Math.round(p.row);
        const o = (py * TILE + px) * 4;
        if (c < 0 || r < 0 || c >= raster.width || r >= raster.height) { rgba[o + 3] = 0; continue; }
        const [cr, cg, cb, ca] = paint(r * raster.width + c);
        rgba[o] = cr; rgba[o + 1] = cg; rgba[o + 2] = cb; rgba[o + 3] = ca;
        if (ca > 0) any = true;
      }
      if (any) yield { z, x, y, png: encodePng(TILE, TILE, rgba) };
    }
  }
}

// ----------------------------------------------------------------------------- PMTiles v3

const varint = (n: number, out: number[]) => {
  let v = n;
  while (v >= 0x80) { out.push((v % 0x80) | 0x80); v = Math.floor(v / 0x80); }
  out.push(v);
};
interface Entry { tileId: number; offset: number; length: number; runLength: number }

function directory(entries: Entry[]): Buffer {
  const out: number[] = [];
  varint(entries.length, out);
  let last = 0;
  for (const e of entries) { varint(e.tileId - last, out); last = e.tileId; }
  for (const e of entries) varint(e.runLength, out);
  for (const e of entries) varint(e.length, out);
  entries.forEach((e, i) => varint(i > 0 && e.offset === entries[i - 1]!.offset + entries[i - 1]!.length ? 0 : e.offset + 1, out));
  return gzipSync(Buffer.from(out));
}

/** Tiles as one PMTiles v3 archive: PNG, clustered, identical tiles stored once. */
export function writePmtiles(tiles: readonly Tile[], meta: { minZoom: number; maxZoom: number; bounds: [number, number, number, number]; name?: string },
  options: { rootLimit?: number } = {}): Buffer {
  // The header and root must fit the first 16 KiB a reader fetches; a smaller limit (tests) forces leaves.
  const rootLimit = options.rootLimit ?? 16_384;
  const sorted = tiles.map((t) => ({ ...t, id: zxyToTileId(t.z, t.x, t.y) })).sort((a, b) => a.id - b.id);
  const data: Buffer[] = [];
  const seen = new Map<string, { offset: number; length: number }>();
  let size = 0;
  const entries: Entry[] = [];
  for (const t of sorted) {
    const key = t.png.toString('base64');
    let at = seen.get(key);
    if (at === undefined) { at = { offset: size, length: t.png.length }; seen.set(key, at); data.push(t.png); size += t.png.length; }
    const prev = entries.at(-1);
    // Consecutive ids with the same content run together.
    if (prev !== undefined && prev.offset === at.offset && prev.tileId + prev.runLength === t.id) prev.runLength += 1;
    else entries.push({ tileId: t.id, offset: at.offset, length: at.length, runLength: 1 });
  }
  const metadata = gzipSync(Buffer.from(JSON.stringify({ name: meta.name ?? 'raster', format: 'png', type: 'overlay' })));
  // The root, alone if it fits; else leaves of entries, the root pointing at each.
  let root = directory(entries);
  let leaves = Buffer.alloc(0);
  if (127 + root.length > rootLimit) {
    for (let per = Math.min(4096, Math.max(1, Math.ceil(entries.length / 8))); ; per *= 2) {
      const leafBuffers: Buffer[] = [];
      const rootEntries: Entry[] = [];
      let offset = 0;
      for (let i = 0; i < entries.length; i += per) {
        const leaf = directory(entries.slice(i, i + per));
        rootEntries.push({ tileId: entries[i]!.tileId, offset, length: leaf.length, runLength: 0 });
        leafBuffers.push(leaf);
        offset += leaf.length;
      }
      root = directory(rootEntries);
      leaves = Buffer.concat(leafBuffers);
      if (127 + root.length <= rootLimit || per >= entries.length) break;
    }
  }
  const tileData = Buffer.concat(data);
  const header = Buffer.alloc(127);
  header.write('PMTiles', 0, 'latin1');
  header[7] = 3;
  const rootOffset = 127;
  const metaOffset = rootOffset + root.length;
  const leafOffset = metaOffset + metadata.length;
  const dataOffset = leafOffset + leaves.length;
  [rootOffset, root.length, metaOffset, metadata.length, leafOffset, leaves.length, dataOffset, tileData.length, sorted.length, entries.length, seen.size]
    .forEach((v, i) => header.writeBigUInt64LE(BigInt(v), 8 + i * 8));
  header[96] = 1; // clustered
  header[97] = 2; // internal compression: gzip
  header[98] = 1; // tile compression: none (PNG is compressed)
  header[99] = 2; // tile type: PNG
  header[100] = meta.minZoom;
  header[101] = meta.maxZoom;
  const e7 = (v: number) => Math.round(v * 1e7);
  header.writeInt32LE(e7(meta.bounds[0]), 102); header.writeInt32LE(e7(meta.bounds[1]), 106);
  header.writeInt32LE(e7(meta.bounds[2]), 110); header.writeInt32LE(e7(meta.bounds[3]), 114);
  header[118] = meta.maxZoom;
  header.writeInt32LE(e7((meta.bounds[0] + meta.bounds[2]) / 2), 119); header.writeInt32LE(e7((meta.bounds[1] + meta.bounds[3]) / 2), 123);
  return Buffer.concat([header, root, metadata, leaves, tileData]);
}

/** A raster's whole tile archive, with its zooms and bounds. */
export function tileArchive(raster: Raster): { archive: Buffer; minZoom: number; maxZoom: number; bounds: [number, number, number, number]; tiles: number } {
  const tiles = [...rasterTiles(raster)];
  const zooms = zoomsOf(raster);
  const minZoom = Math.min(...tiles.map((t) => t.z), zooms.maxZoom);
  return { archive: writePmtiles(tiles, { minZoom, maxZoom: zooms.maxZoom, bounds: zooms.bounds }), minZoom, maxZoom: zooms.maxZoom, bounds: zooms.bounds, tiles: tiles.length };
}
