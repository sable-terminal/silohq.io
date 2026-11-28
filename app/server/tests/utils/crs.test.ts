// Coordinates between reference systems (D310): the Ordnance Survey's own worked example of the
// National Grid's projection to the millimetre, WGS84 to the grid by Helmert within its stated
// 5 m, UTM and MGRS, Web Mercator, grid references, round trips.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CrsError, fromBng, fromGridReference, fromMgrs, fromUtm, fromWebMercator, fromWgs84, gridToOsgb36, osgb36ToGrid, toBng, toGridReference, toMgrs, toUtm,
  toWebMercator, toWgs84, utmZone,
} from '../../src/utils/crs.util.ts';

const dms = (d: number, m: number, s: number) => d + m / 60 + s / 3600;
const near = (actual: number, expected: number, within: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);

describe('the National Grid (D310)', () => {
  test('the projection: the Ordnance Survey\'s worked example (Caister water tower), to the millimetre, and back', () => {
    const grid = osgb36ToGrid({ lat: dms(52, 39, 27.2531), lon: dms(1, 43, 4.5177) });
    near(grid.easting, 651409.903, 0.001, 'easting');
    near(grid.northing, 313177.270, 0.001, 'northing');
    const back = gridToOsgb36(grid);
    near(back.lat, dms(52, 39, 27.2531), 1e-9, 'latitude');
    near(back.lon, dms(1, 43, 4.5177), 1e-9, 'longitude');
  });

  test('WGS84 to the grid by Helmert, within its 5 m of the definitive OSTN15, and back', () => {
    // The same tower's ETRS89 (WGS84) position, and its grid coordinates by OSTN15.
    const grid = toBng({ lat: dms(52, 39, 28.8282), lon: dms(1, 42, 57.8663) });
    near(grid.easting, 651409.804, 5, 'easting');
    near(grid.northing, 313177.450, 5, 'northing');
    const back = fromBng(grid);
    near(back.lat, dms(52, 39, 28.8282), 1e-6, 'latitude');
    near(back.lon, dms(1, 42, 57.8663), 1e-6, 'longitude');
  });

  test('grid references at every precision, read to the south-west corner of their square', () => {
    assert.deepEqual(fromGridReference('TG 51409 13177'), { easting: 651409, northing: 313177 });
    assert.deepEqual(fromGridReference('TQ3016380078'), { easting: 530163, northing: 180078 });
    assert.deepEqual(fromGridReference('NT 27 72'), { easting: 327000, northing: 672000 });
    assert.deepEqual(fromGridReference('SV'), { easting: 0, northing: 0 });
    assert.equal(toGridReference({ easting: 651409.903, northing: 313177.27 }), 'TG 51409 13177');
    assert.equal(toGridReference({ easting: 530163, northing: 180078 }, 3), 'TQ 301 800');
    assert.throws(() => fromGridReference('TQ 123 45'), CrsError);
    assert.throws(() => fromGridReference('ZZ 1 1'), CrsError);
  });
});

describe('UTM, MGRS and Web Mercator (D310)', () => {
  test('a zone\'s central meridian on the equator is 500,000 m east, 0 north; Norway and Svalbard keep their zones', () => {
    const u = toUtm({ lat: 0, lon: 3 });
    assert.deepEqual([u.zone, u.hemisphere], [31, 'N']);
    near(u.easting, 500_000, 1e-6, 'easting');
    near(u.northing, 0, 1e-6, 'northing');
    assert.equal(utmZone({ lat: 60, lon: 5 }), 32);
    assert.equal(utmZone({ lat: 78, lon: 15 }), 33);
    assert.equal(toUtm({ lat: -33.86, lon: 151.21 }).hemisphere, 'S');
    assert.throws(() => toUtm({ lat: 85, lon: 0 }), CrsError);
  });

  test('UTM and MGRS round trips to a millimetre, the world over', () => {
    for (const p of [{ lat: 51.5007, lon: -0.1246 }, { lat: -33.8568, lon: 151.2153 }, { lat: 40.6892, lon: -74.0445 }, { lat: 1.2834, lon: 103.8607 },
      { lat: 64.1466, lon: -21.9426 }, { lat: -54.8019, lon: -68.303 }, { lat: 83.5, lon: 30.1 }, { lat: 0.0001, lon: 179.99 }]) {
      const back = fromUtm(toUtm(p));
      near(back.lat, p.lat, 1e-8, 'utm latitude');
      near(back.lon, p.lon, 1e-8, 'utm longitude');
      const grid = fromMgrs(toMgrs(p));
      // MGRS at 1 m reads to its square's south-west corner: within 1.5 m.
      near(grid.lat, p.lat, 1.5 / 111_000, `mgrs latitude ${toMgrs(p)}`);
    }
    assert.equal(toMgrs({ lat: 0, lon: 3 }), '31NEA0000000000');
    assert.equal(toMgrs({ lat: 0, lon: 3 }, 2), '31NEA0000');
    assert.throws(() => fromMgrs('31NIA00'), CrsError);
  });

  test('Web Mercator, and conversions by EPSG code', () => {
    const m = toWebMercator({ lon: 180, lat: 0 });
    near(m.easting, 20037508.342789244, 1e-6, 'the antimeridian');
    const back = fromWebMercator(toWebMercator({ lon: -0.1246, lat: 51.5007 }));
    near(back.lat, 51.5007, 1e-9, 'latitude');
    const [x, y] = fromWgs84(27700, { lon: -0.1246, lat: 51.5007 });
    near(toWgs84(27700, x, y).lat, 51.5007, 1e-6, 'BNG by code');
    const [ux, uy] = fromWgs84(32630, { lon: -0.1246, lat: 51.5007 });
    near(toWgs84(32630, ux, uy).lon, -0.1246, 1e-8, 'UTM 30N by code');
    assert.throws(() => toWgs84(2154, 0, 0), { reason: 'crs_unsupported' });
  });
});
