// Rasters written (D354): a GeoTIFF and a NITF 2.1 each read back by Silo's own reader with their
// samples and their place on the ground.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { locator, readRaster, type Raster } from '../../src/utils/raster.util.ts';
import { writeGeoTiff, writeNitf } from '../../src/utils/rasterWrite.util.ts';

const elevation: Raster = {
  format: 'geotiff', width: 4, height: 3, bands: [Float32Array.from([10, 11, 12, 13, 20, 21, 22, 23, 30, 31, 32, -9999])], sampleKind: 'float', bits: 32,
  nodata: -9999, georef: { kind: 'affine', epsg: 4326, transform: [-1.6, 0.01, 0, 53.9, 0, -0.01] }, rgb: false,
};
const photo: Raster = {
  format: 'nitf', width: 3, height: 2, bands: [Uint8Array.from([1, 2, 3, 4, 5, 6]), Uint8Array.from([10, 20, 30, 40, 50, 60]), Uint8Array.from([100, 110, 120, 130, 140, 150])],
  sampleKind: 'uint', bits: 8, nodata: null, rgb: true,
  georef: { kind: 'corners', corners: [{ lon: -1.5, lat: 53.8 }, { lon: -1.48, lat: 53.8 }, { lon: -1.48, lat: 53.79 }, { lon: -1.5, lat: 53.79 }] },
};

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;

describe('rasters written (D354)', () => {
  test('GeoTIFF: float samples, nodata and the affine place back as written; RGB bytes from corners', async () => {
    const back = await readRaster(writeGeoTiff(elevation));
    assert.deepEqual([back.format, back.width, back.height, back.sampleKind, back.bits, back.nodata], ['geotiff', 4, 3, 'float', 32, -9999]);
    assert.deepEqual(Array.from(back.bands[0]!), Array.from(elevation.bands[0]!));
    const p = locator(back).toLonLat(0, 0);
    assert.ok(near(p.lon, -1.595, 1e-9) && near(p.lat, 53.895, 1e-9), JSON.stringify(p));
    const rgb = await readRaster(writeGeoTiff(photo));
    assert.equal(rgb.rgb, true);
    assert.deepEqual(Array.from(rgb.bands[2]!), [100, 110, 120, 130, 140, 150]);
    const corner = locator(rgb).toLonLat(2, 1);
    assert.ok(near(corner.lon, -1.48, 1e-9) && near(corner.lat, 53.79, 1e-9), JSON.stringify(corner));
  });

  test('NITF 2.1: bands interleaved by pixel, big-endian floats, corners in decimal degrees', async () => {
    const back = await readRaster(writeNitf(photo, new Date('2026-12-01T09:30:00Z'), 'Depot north'));
    assert.deepEqual([back.format, back.width, back.height, back.rgb], ['nitf', 3, 2, true]);
    assert.deepEqual(back.bands.map((b) => Array.from(b)), photo.bands.map((b) => Array.from(b)));
    const elev = await readRaster(writeNitf(elevation, new Date('2026-12-01T09:30:00Z'), 'Elevation'));
    assert.deepEqual(Array.from(elev.bands[0]!), Array.from(elevation.bands[0]!));
    assert.equal(elev.georef?.kind, 'corners');
    const first = (elev.georef as { corners: { lon: number; lat: number }[] }).corners[0]!;
    assert.ok(near(first.lon, -1.595, 0.0005) && near(first.lat, 53.895, 0.0005), 'to the three decimals NITF holds');
  });
});
