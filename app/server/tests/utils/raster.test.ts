// Rasters (D316): GeoTIFF and NITF read as GDAL wrote them (tests/fixtures/rasters: a float DEM in
// British National Grid, deflate and tiled; RGB in WGS84, LZW; NITF uncompressed and JPEG 2000),
// elevation at a point and along a line, and tiles written as a PMTiles archive and read back by the
// pmtiles library itself, so the archive is checked by a reader Silo did not write.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { fromBng, toBng } from '../../src/utils/crs.util.ts';
import { locator, profileAlong, RasterError, readRaster, valueAt } from '../../src/utils/raster.util.ts';
import { encodePng, tileArchive, tileOf, tilePixelLonLat, writePmtiles, type Tile } from '../../src/utils/rasterTiles.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/rasters/${name}`, import.meta.url));
const refused = (reason: string) => (e: unknown) => e instanceof RasterError && e.reason === reason;
/** The DEM as made: z = 100 + 0.05 (E - 400000) + 0.02 (N - 300000). */
const demAt = (e: number, n: number) => 100 + 0.05 * (e - 400000) + 0.02 * (n - 300000);

/** A PNG of ours back to RGBA (filter 0 rows). */
function decodePng(png: Buffer): { width: number; height: number; rgba: Uint8Array } {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) raw.copy(rgba as unknown as Buffer, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  return { width, height, rgba };
}

/** The pmtiles library reading an archive held in memory. */
async function archiveReader(archive: Buffer) {
  const require = createRequire(import.meta.url);
  const { PMTiles } = require('pmtiles') as { PMTiles: new (s: unknown) => { getHeader(): Promise<{ minZoom: number; maxZoom: number; tileType: number; numAddressedTiles: number }>; getZxy(z: number, x: number, y: number): Promise<{ data: ArrayBuffer } | undefined> } };
  return new PMTiles({ getKey: () => 'memory', getBytes: async (offset: number, length: number) => ({ data: archive.buffer.slice(archive.byteOffset + offset, archive.byteOffset + offset + length) }) });
}

describe('GeoTIFF', () => {
  test('a float DEM in British National Grid: its georeference, nodata, and the value at a point by bilinear interpolation', async () => {
    const dem = await readRaster(fixture('dem-bng.tif'));
    assert.deepEqual([dem.format, dem.width, dem.height, dem.bands.length, dem.sampleKind, dem.bits, dem.nodata], ['geotiff', 200, 150, 1, 'float', 32, -9999]);
    assert.deepEqual(dem.georef, { kind: 'affine', epsg: 27700, transform: [400000, 10, 0, 301500, 0, -10] });
    for (const [e, n] of [[400005, 301495], [400733.3, 300811.7], [401500, 300250]] as const) {
      const v = valueAt(dem, fromBng({ easting: e, northing: n }))!;
      assert.ok(Math.abs(v - demAt(e, n)) < 0.01, `${e}, ${n}: ${v} against ${demAt(e, n)}`);
    }
    // The nodata patch (columns and rows 10 to 19), and outside the raster.
    assert.equal(valueAt(dem, fromBng({ easting: 400150, northing: 301350 })), null);
    assert.equal(valueAt(dem, fromBng({ easting: 399000, northing: 301000 })), null);
    const back = toBng(locator(dem).toLonLat(0, 0));
    assert.ok(Math.abs(back.easting - 400005) < 0.01 && Math.abs(back.northing - 301495) < 0.01, 'pixel (0, 0) is its centre');
  });

  test('RGB in WGS84, LZW and striped: three colour bands as written', async () => {
    const rgb = await readRaster(fixture('rgb-4326.tif'));
    assert.deepEqual([rgb.width, rgb.height, rgb.bands.length, rgb.rgb], [128, 96, 3, true]);
    const at = 10 * 128 + 20;
    assert.deepEqual([rgb.bands[0]![at], rgb.bands[1]![at], rgb.bands[2]![at]], [40, 20, 128]);
  });
});

describe('NITF', () => {
  test('uncompressed: its pixels exactly, its corners from IGEOLO in degrees, minutes and seconds', async () => {
    const r = await readRaster(fixture('image-nc.ntf'));
    assert.deepEqual([r.format, r.width, r.height, r.bands.length], ['nitf', 64, 48, 1]);
    for (const [row, col] of [[0, 0], [5, 7], [47, 63]] as const) assert.equal(r.bands[0]![row * 64 + col], (row * 4 + col) % 256);
    const ul = locator(r).toLonLat(0, 0);
    assert.ok(Math.abs(ul.lon - 10.0005) < 0.0003 && Math.abs(ul.lat - 50.0475) < 0.0003, JSON.stringify(ul));
  });

  test('JPEG 2000 (C8) by OpenJPEG: every pixel as GDAL decodes it', async () => {
    const r = await readRaster(fixture('image-c8.ntf'));
    assert.deepEqual([r.width, r.height], [64, 48]);
    const gdal = fixture('image-c8.gdal.bin');
    assert.deepEqual(Buffer.from(Uint8Array.from(r.bands[0]!)), gdal);
  });

  test('a compression Silo does not read is refused by name; a file that is neither is refused', async () => {
    const other = Buffer.from(fixture('image-c8.ntf'));
    const at = other.indexOf('C8', 300);
    other.write('C3', at, 'latin1');
    await assert.rejects(readRaster(other), refused('compression'));
    await assert.rejects(readRaster(Buffer.from('not a raster')), refused('format'));
  });
});

describe('elevation along a line', () => {
  test('sampled evenly on the ground, with the lowest and highest points and the climb', async () => {
    const dem = await readRaster(fixture('dem-bng.tif'));
    const a = { easting: 400300, northing: 301200 };
    const b = { easting: 401800, northing: 300600 };
    const p = profileAlong(dem, [fromBng(a), fromBng(b)], 51);
    assert.equal(p.points.length, 51);
    // On the grid 1615.55 m; the grid's scale here is 0.99960 (British National Grid's on its central meridian), so 1616.2 m on the ground.
    assert.ok(Math.abs(p.length - Math.hypot(1500, 600) / 0.9996013) < 0.5, `length ${p.length} on the ground`);
    assert.ok(Math.abs(p.points[0]!.elevation! - demAt(a.easting, a.northing)) < 0.01);
    assert.ok(Math.abs(p.points[50]!.elevation! - demAt(b.easting, b.northing)) < 0.01);
    assert.ok(Math.abs(p.climb - (demAt(b.easting, b.northing) - demAt(a.easting, a.northing))) < 0.05, 'a plane rising east: all climb');
    assert.ok(p.descent < 0.05);
  });
});

describe('tiles for the map', () => {
  test('RGB imagery drawn into tiles at its zooms, each tile pixel the sample under it; read back by the pmtiles library', async () => {
    const rgb = await readRaster(fixture('rgb-4326.tif'));
    const out = tileArchive(rgb);
    assert.equal(out.maxZoom, 11, '0.001° of longitude is 68 m here: zoom 11 has 47 m tile pixels, the nearest finer');
    const reader = await archiveReader(out.archive);
    const header = await reader.getHeader();
    assert.deepEqual([header.minZoom, header.maxZoom, header.tileType], [out.minZoom, out.maxZoom, 2]);
    // A point well inside, at the highest zoom: the tile pixel holding it shows the source pixel's colour.
    const point = { lon: -1.4795, lat: 52.5855 };
    const { x, y } = tileOf(out.maxZoom, point.lon, point.lat);
    const tile = await reader.getZxy(out.maxZoom, x, y);
    assert.ok(tile !== undefined);
    const { rgba } = decodePng(Buffer.from(tile.data));
    let px = 0; let py = 0; let best = Infinity;
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const c = tilePixelLonLat(out.maxZoom, x, y, i, j);
      const d = Math.hypot(c.lon - point.lon, c.lat - point.lat);
      if (d < best) { best = d; px = i; py = j; }
    }
    const src = locator(rgb).toPixel(tilePixelLonLat(out.maxZoom, x, y, px, py));
    const k = Math.round(src.row) * 128 + Math.round(src.col);
    assert.deepEqual([...rgba.subarray((py * 256 + px) * 4, (py * 256 + px) * 4 + 4)], [rgb.bands[0]![k], rgb.bands[1]![k], rgb.bands[2]![k], 255]);
  });

  test('elevation drawn through its ramp, nodata transparent', async () => {
    const dem = await readRaster(fixture('dem-bng.tif'));
    const out = tileArchive(dem);
    const reader = await archiveReader(out.archive);
    const hole = fromBng({ easting: 400150, northing: 301350 });
    const { x, y } = tileOf(out.maxZoom, hole.lon, hole.lat);
    const { rgba } = decodePng(Buffer.from((await reader.getZxy(out.maxZoom, x, y))!.data));
    let transparent = 0;
    let opaque = 0;
    for (let i = 3; i < rgba.length; i += 4) { if (rgba[i] === 0) transparent++; else opaque++; }
    assert.ok(transparent > 0 && opaque > 0);
  });

  test('more tiles than the root holds: leaf directories, every tile still found', async () => {
    const tiles: Tile[] = [];
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
      const rgba = new Uint8Array(4 * 4 * 4);
      rgba.fill(255); rgba[0] = x; rgba[1] = y; rgba[2] = (x * 7 + y * 13) % 256;
      tiles.push({ z: 8, x, y, png: encodePng(4, 4, rgba) });
    }
    // A root limit of 200 bytes stands for a root too large for 16 KiB (gzip makes a clustered root of thousands of tiles small).
    const archive = writePmtiles(tiles, { minZoom: 8, maxZoom: 8, bounds: [-180, -85, 180, 85] }, { rootLimit: 200 });
    assert.ok(archive.readBigUInt64LE(48) > 0n, 'leaf directories written');
    const reader = await archiveReader(archive);
    for (const [x, y] of [[0, 0], [37, 41], [63, 63], [60, 3]] as const) {
      const { rgba } = decodePng(Buffer.from((await reader.getZxy(8, x, y))!.data));
      assert.deepEqual([rgba[0], rgba[1]], [x, y]);
    }
    assert.equal((await reader.getHeader()).numAddressedTiles, 64 * 64);
  });
});
