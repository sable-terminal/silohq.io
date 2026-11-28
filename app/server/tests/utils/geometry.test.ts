// Geometry (D310): read from GeoJSON, WKT, EWKT, WKB, EWKB and GeoPackage blobs, converted from
// other reference systems; distances on the ellipsoid against known geodesics; containment,
// intersection and distance where a source cannot test them.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  bboxOf, checkWgs84, distanceMetres, distanceToMetres, fromGeoJson, fromGeoPackage, fromWkb, fromWkt, GeometryError, inBBox, intersects, readGeometry, toWkt,
  within, withinDistance, type Geometry,
} from '../../src/utils/geometry.util.ts';

const near = (actual: number, expected: number, within: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);

const square: Geometry = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };

describe('reading geometry (D310)', () => {
  test('GeoJSON, a Feature\'s, and its text; malformed is refused', () => {
    assert.deepEqual(fromGeoJson({ type: 'Point', coordinates: [-0.1246, 51.5007, 12] }), { type: 'Point', coordinates: [-0.1246, 51.5007] });
    assert.deepEqual(fromGeoJson('{"type":"Feature","geometry":{"type":"LineString","coordinates":[[0,0],[1,1]]}}').type, 'LineString');
    assert.throws(() => fromGeoJson({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] }), (e: GeometryError) => e.reason === 'ring_open');
    assert.throws(() => fromGeoJson({ type: 'Point', coordinates: ['a', 1] }), GeometryError);
  });

  test('WKT and EWKT, with Z and M, and from British National Grid', () => {
    assert.deepEqual(fromWkt('POINT Z (1 2 3)').geometry, { type: 'Point', coordinates: [1, 2] });
    assert.deepEqual(fromWkt('MULTIPOINT ((1 2), (3 4))').geometry.type, 'MultiPoint');
    assert.deepEqual(fromWkt('MULTIPOINT (1 2, 3 4)').geometry, { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] });
    const poly = fromWkt('POLYGON ((0 0, 10 0, 10 10, 0 10, 0 0), (4 4, 6 4, 6 6, 4 6, 4 4))').geometry;
    assert.deepEqual(poly, square);
    assert.equal(fromWkt(toWkt(poly)).geometry.type, 'Polygon');
    // Big Ben, in grid square TQ 302 796.
    const bng = fromWkt('SRID=27700;POINT(530272 179644)');
    assert.equal(bng.srid, 27700);
    const [lon, lat] = (bng.geometry as { coordinates: [number, number] }).coordinates;
    near(lat, 51.50073, 0.0001, 'latitude of Big Ben');
    near(lon, -0.12457, 0.0001, 'longitude of Big Ben');
    assert.throws(() => fromWkt('POINT EMPTY'), (e: GeometryError) => e.reason === 'empty');
    assert.throws(() => fromWkt('CIRCLE (1 2)'), GeometryError);
    assert.throws(() => fromWkt('SRID=2154;POINT(1 2)'), (e: GeometryError) => e.reason === 'crs_unsupported');
  });

  test('WKB and EWKB in either byte order, as bytes or hex; a GeoPackage blob', () => {
    // POINT(1 2), little-endian.
    const le = Buffer.from('0101000000000000000000f03f0000000000000040', 'hex');
    assert.deepEqual(fromWkb(le).geometry, { type: 'Point', coordinates: [1, 2] });
    // Big-endian.
    assert.deepEqual(fromWkb('00000000013ff00000000000004000000000000000').geometry, { type: 'Point', coordinates: [1, 2] });
    // EWKB with SRID 4326 and Z, as PostGIS prints it.
    const ewkb = '01010000a0e6100000000000000000f03f00000000000000400000000000000840';
    assert.deepEqual(fromWkb(ewkb), { geometry: { type: 'Point', coordinates: [1, 2] }, srid: 4326 });
    // ISO WKB LineString Z (1002).
    const line = Buffer.alloc(1 + 4 + 4 + 2 * 24);
    line.writeUInt8(1, 0); line.writeUInt32LE(1002, 1); line.writeUInt32LE(2, 5);
    [0, 0, 5, 1, 1, 6].forEach((v, i) => line.writeDoubleLE(v, 9 + i * 8));
    assert.deepEqual(fromWkb(line).geometry, { type: 'LineString', coordinates: [[0, 0], [1, 1]] });
    // A GeoPackage blob: GP, version, flags (little-endian, no envelope), srs id 4326, then WKB.
    const gp = Buffer.concat([Buffer.from([0x47, 0x50, 0, 1]), Buffer.from([0xe6, 0x10, 0, 0]), le]);
    assert.deepEqual(fromGeoPackage(gp), { geometry: { type: 'Point', coordinates: [1, 2] }, srid: 4326 });
    assert.deepEqual(readGeometry(gp), { type: 'Point', coordinates: [1, 2] });
    assert.throws(() => fromWkb(le.subarray(0, 12)), (e: GeometryError) => e.reason === 'wkb');
  });

  test('anything by its look; the range checked, and a shape across the antimeridian refused', () => {
    assert.equal(readGeometry('{"type":"Point","coordinates":[1,2]}').type, 'Point');
    assert.equal(readGeometry('0101000000000000000000f03f0000000000000040').type, 'Point');
    assert.equal(readGeometry('LINESTRING (0 0, 1 1)').type, 'LineString');
    assert.throws(() => checkWgs84({ type: 'Point', coordinates: [181, 0] }), (e: GeometryError) => e.reason === 'range');
    assert.throws(() => checkWgs84({ type: 'LineString', coordinates: [[-179, 0], [179, 0]] }), (e: GeometryError) => e.reason === 'antimeridian');
    assert.deepEqual(bboxOf(square), [0, 0, 10, 10]);
  });
});

describe('measuring and testing (D310)', () => {
  test('distances on the ellipsoid: Vincenty\'s own test lines, and a metre in London', () => {
    // Flinders Peak to Buninyong (Vincenty 1975): 54,972.271 m.
    const flinders: [number, number] = [144 + 25 / 60 + 29.52440 / 3600, -(37 + 57 / 60 + 3.72030 / 3600)];
    const buninyong: [number, number] = [143 + 55 / 60 + 35.38390 / 3600, -(37 + 39 / 60 + 10.15610 / 3600)];
    near(distanceMetres(flinders, buninyong), 54972.271, 0.001, 'Flinders Peak to Buninyong');
    near(distanceMetres([0, 0], [1, 0]), 111319.491, 0.001, 'a degree along the equator');
    near(distanceMetres([0, 0], [0, 1]), 110574.389, 0.01, 'a degree north from the equator');
    assert.equal(distanceMetres([1, 2], [1, 2]), 0);
    // Nearly antipodal: answered, within half a percent of half the meridian (20,003,931 m).
    near(distanceMetres([0, 0], [179.5, 0.5]), 19_960_000, 120_000, 'nearly antipodal');
  });

  test('a point in a shape with a hole; on its edge counts as in', () => {
    const at = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] });
    assert.ok(intersects(at(1, 1), square));
    assert.ok(!intersects(at(5, 5), square), 'in the hole');
    assert.ok(intersects(at(0, 5), square), 'on the boundary');
    assert.ok(!intersects(at(11, 5), square));
    assert.ok(within(at(1, 1), square));
    assert.ok(!within(at(5, 5), square));
  });

  test('lines and shapes: crossing, inside, apart; within means no edge leaves', () => {
    const line = (coords: [number, number][]): Geometry => ({ type: 'LineString', coordinates: coords });
    assert.ok(intersects(line([[-1, 1], [1, 1]]), square), 'a line entering');
    assert.ok(intersects(line([[1, 1], [2, 2]]), square), 'a line wholly inside');
    assert.ok(!intersects(line([[11, 1], [12, 2]]), square));
    assert.ok(intersects(line([[-5, 5], [15, 5]]), line([[5, -5], [5, 15]])), 'two lines crossing');
    assert.ok(within(line([[1, 1], [3, 1]]), square));
    assert.ok(!within(line([[1, 5], [9, 5]]), square), 'through the hole');
    assert.ok(!within(line([[1, 1], [11, 1]]), square), 'out of the shape');
    const inner: Geometry = { type: 'Polygon', coordinates: [[[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]] };
    assert.ok(within(inner, square));
    assert.ok(intersects(square, inner) && intersects(inner, square));
  });

  test('within a distance of a point; in a bounding box', () => {
    const depot: [number, number] = [-0.1246, 51.5007];
    const nearby: Geometry = { type: 'Point', coordinates: [-0.1246, 51.5097] };
    near(distanceToMetres(depot, nearby), 1001, 2, 'a hundredth of a degree north');
    assert.ok(withinDistance(nearby, depot, 1_100));
    assert.ok(!withinDistance(nearby, depot, 900));
    const road: Geometry = { type: 'LineString', coordinates: [[-0.2, 51.505], [0, 51.505]] };
    near(distanceToMetres(depot, road), 478, 3, 'to a road passing north');
    assert.equal(distanceToMetres([5, 1], square), 0, 'inside a shape');
    assert.ok(inBBox(nearby, [-0.2, 51.4, 0, 51.6]));
    assert.ok(!inBBox(nearby, [0, 51.4, 0.2, 51.6]));
  });
});
