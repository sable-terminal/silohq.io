// Geographic files (D310): each format read from bytes built here as their specifications lay
// them out: features, properties, holes, tracks with times, reference systems converted.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { crc32 } from 'node:zlib';
import { GeoFileError, prjEpsg, readGeoFile, sniffGeo } from '../../src/utils/geoFiles.util.ts';

/** A zip of stored entries, as any archiver writes one. */
function zip(files: Record<string, Buffer | string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const nameBytes = Buffer.from(name);
    const crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>Sites</name>
  <Placemark><name>Depot</name><ExtendedData><Data name="site_id"><value>D-7</value></Data></ExtendedData>
    <Point><coordinates>-0.1246,51.5007,0</coordinates></Point></Placemark>
  <Folder><name>Zones</name><Placemark><name>Yard</name><Polygon>
    <outerBoundaryIs><LinearRing><coordinates>0,0 10,0 10,10 0,10 0,0</coordinates></LinearRing></outerBoundaryIs>
    <innerBoundaryIs><LinearRing><coordinates>4,4 6,4 6,6 4,6 4,4</coordinates></LinearRing></innerBoundaryIs>
  </Polygon></Placemark></Folder>
  <Placemark><name>Van 3</name><gx:Track><when>2026-11-27T09:00:00Z</when><when>2026-11-27T09:05:00Z</when>
    <gx:coord>-0.12 51.50 0</gx:coord><gx:coord>-0.11 51.51 0</gx:coord></gx:Track></Placemark>
</Document></kml>`;

describe('geographic files (D310)', () => {
  test('GeoJSON: a collection\'s features and properties; a file that is not geographic is refused', async () => {
    const file = await readGeoFile(Buffer.from(JSON.stringify({
      type: 'FeatureCollection', features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: { name: 'A', count: 3, tags: ['x'] } },
        { type: 'Feature', geometry: null, properties: { name: 'nowhere' } },
      ],
    })), 'sites.geojson');
    assert.equal(file.format, 'geojson');
    assert.deepEqual(file.features, [{ geometry: { type: 'Point', coordinates: [1, 2] }, properties: { name: 'A', count: 3, tags: '["x"]' } }]);
    await assert.rejects(readGeoFile(Buffer.from('a,b\n1,2'), 'x.csv'), (e: GeoFileError) => e.reason === 'not_geographic');
  });

  test('KML and KMZ: placemarks in folders, extended data, a polygon\'s hole, a track with its times; a DTD refused', async () => {
    for (const [bytes, name] of [[Buffer.from(KML), 'sites.kml'], [zip({ 'doc.kml': KML }), 'sites.kmz']] as const) {
      const file = await readGeoFile(bytes, name);
      assert.equal(file.format, name.endsWith('kmz') ? 'kmz' : 'kml');
      const named = (n: string) => file.features.find((f) => f.properties['name'] === n);
      const [depot, yard, van] = [named('Depot'), named('Yard'), named('Van 3')];
      assert.deepEqual(depot, { geometry: { type: 'Point', coordinates: [-0.1246, 51.5007] }, properties: { name: 'Depot', site_id: 'D-7' }, layer: 'Sites' });
      assert.deepEqual([yard!.geometry.type, (yard!.geometry as { coordinates: unknown[] }).coordinates.length, yard!.layer], ['Polygon', 2, 'Zones']);
      assert.deepEqual([van!.geometry.type, van!.times], ['LineString', ['2026-11-27T09:00:00Z', '2026-11-27T09:05:00Z']]);
    }
    await assert.rejects(readGeoFile(Buffer.from('<?xml version="1.0"?><!DOCTYPE kml [<!ENTITY x "y">]><kml></kml>'), 'x.kml'), (e: GeoFileError) => e.reason === 'dtd');
  });

  test('GPX: waypoints, routes, and each track segment with its points\' times', async () => {
    const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
      <wpt lat="51.5" lon="-0.12"><name>Gate</name><ele>12</ele></wpt>
      <rte><name>Delivery</name><rtept lat="51.5" lon="-0.12"/><rtept lat="51.6" lon="-0.13"/></rte>
      <trk><name>Run</name><trkseg><trkpt lat="51.5" lon="-0.12"><time>2026-11-27T09:00:00Z</time></trkpt><trkpt lat="51.51" lon="-0.121"><time>2026-11-27T09:01:00Z</time></trkpt></trkseg></trk>
    </gpx>`;
    const file = await readGeoFile(Buffer.from(gpx), 'run.gpx');
    assert.deepEqual(file.layers, ['waypoints', 'routes', 'tracks']);
    assert.deepEqual(file.features[0]!.properties, { name: 'Gate', ele: '12' });
    assert.deepEqual(file.features[2]!.times, ['2026-11-27T09:00:00Z', '2026-11-27T09:01:00Z']);
    assert.deepEqual(file.features[2]!.geometry, { type: 'LineString', coordinates: [[-0.12, 51.5], [-0.121, 51.51]] });
  });

  test('a zipped Shapefile in British National Grid: points and a polygon with a hole, attributes by type, converted to WGS84', async () => {
    const header = (shapeType: number, length: number) => {
      const h = Buffer.alloc(100);
      h.writeInt32BE(9994, 0); h.writeInt32BE(length / 2, 24); h.writeInt32LE(1000, 28); h.writeInt32LE(shapeType, 32);
      return h;
    };
    const record = (n: number, content: Buffer) => {
      const r = Buffer.alloc(8);
      r.writeInt32BE(n, 0); r.writeInt32BE(content.length / 2, 4);
      return Buffer.concat([r, content]);
    };
    // A polygon: an outer ring clockwise and a hole anticlockwise, in metres east and north.
    const outer = [[530000, 179000], [530000, 180000], [531000, 180000], [531000, 179000], [530000, 179000]];
    const hole = [[530400, 179400], [530600, 179400], [530600, 179600], [530400, 179600], [530400, 179400]];
    const points = [...outer, ...hole];
    const polygon = Buffer.alloc(44 + 2 * 4 + points.length * 16);
    polygon.writeInt32LE(5, 0); polygon.writeInt32LE(2, 36); polygon.writeInt32LE(points.length, 40);
    polygon.writeInt32LE(0, 44); polygon.writeInt32LE(outer.length, 48);
    points.forEach(([x, y], i) => { polygon.writeDoubleLE(x!, 52 + i * 16); polygon.writeDoubleLE(y!, 60 + i * 16); });
    const shpBody = record(1, polygon);
    const shp = Buffer.concat([header(5, 100 + shpBody.length), shpBody]);
    // A .dbf: NAME (C 10), AREA (N 8.0), OPEN (L 1).
    const fields = [['NAME', 'C', 10], ['AREA', 'N', 8], ['OPEN', 'L', 1]] as const;
    const dbfHeader = Buffer.alloc(32 + fields.length * 32 + 1);
    dbfHeader.writeUInt8(3, 0); dbfHeader.writeUInt32LE(1, 4); dbfHeader.writeUInt16LE(dbfHeader.length, 8); dbfHeader.writeUInt16LE(1 + 10 + 8 + 1, 10);
    fields.forEach(([name, type, length], i) => {
      dbfHeader.write(name, 32 + i * 32, 'latin1'); dbfHeader.write(type, 32 + i * 32 + 11, 'latin1'); dbfHeader.writeUInt8(length, 32 + i * 32 + 16);
    });
    dbfHeader.writeUInt8(0x0d, dbfHeader.length - 1);
    const dbf = Buffer.concat([dbfHeader, Buffer.from(' Yard      ', 'latin1'), Buffer.from('  960000', 'latin1'), Buffer.from('T', 'latin1')]);
    const prj = 'PROJCS["British_National_Grid",GEOGCS["GCS_OSGB_1936",DATUM["D_OSGB_1936",SPHEROID["Airy_1830",6377563.396,299.3249646]]],PROJECTION["Transverse_Mercator"]]';
    const file = await readGeoFile(zip({ 'yard.shp': shp, 'yard.dbf': dbf, 'yard.prj': prj }), 'yard.zip');
    assert.equal(file.format, 'shapefile');
    const [yard] = file.features;
    assert.deepEqual(yard!.properties, { NAME: 'Yard', AREA: 960000, OPEN: true });
    assert.equal(yard!.geometry.type, 'Polygon');
    const rings = (yard!.geometry as { coordinates: [number, number][][] }).coordinates;
    assert.equal(rings.length, 2, 'the hole is the outer ring\'s');
    assert.ok(Math.abs(rings[0]![0]![1] - 51.497) < 0.01 && Math.abs(rings[0]![0]![0] + 0.13) < 0.01, `converted to WGS84: ${rings[0]![0]}`);
    assert.equal(prjEpsg('PROJCS["WGS_1984_UTM_Zone_30N",GEOGCS["GCS_WGS_1984"]]'), 32630);
    assert.equal(prjEpsg('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984"]]'), 4326);
    await assert.rejects(readGeoFile(zip({ 'yard.shp': shp, 'yard.prj': 'PROJCS["RGF93_Lambert_93"]' }), 'yard.zip'), (e: GeoFileError) => e.reason === 'crs_unsupported');
  });

  test('a GeoPackage: each feature table by its geometry column, blobs converted from their srs', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gpkg-test-'));
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const file = path.join(dir, 'assets.gpkg');
      const db = new DatabaseSync(file);
      db.exec(`create table gpkg_contents (table_name text primary key, data_type text, identifier text);
        create table gpkg_geometry_columns (table_name text, column_name text, geometry_type_name text, srs_id integer, z integer, m integer);
        create table pumps (fid integer primary key, geom blob, name text, rating real);
        insert into gpkg_contents values ('pumps', 'features', 'pumps');
        insert into gpkg_geometry_columns values ('pumps', 'geom', 'POINT', 27700, 0, 0);`);
      // A point in British National Grid: GP header (little-endian, no envelope, srs 27700), then WKB.
      const header = Buffer.from([0x47, 0x50, 0, 1, 0, 0, 0, 0]);
      header.writeInt32LE(27700, 4);
      const wkb = Buffer.alloc(21);
      wkb.writeUInt8(1, 0); wkb.writeUInt32LE(1, 1); wkb.writeDoubleLE(530272, 5); wkb.writeDoubleLE(179644, 13);
      db.prepare('insert into pumps (geom, name, rating) values (?, ?, ?)').run(Buffer.concat([header, wkb]), 'Pump 3', 7.5);
      db.close();
      const bytes = await readFile(file);
      assert.equal(sniffGeo(bytes, 'assets.gpkg'), 'geopackage');
      const read = await readGeoFile(bytes, 'assets.gpkg');
      assert.deepEqual(read.layers, ['pumps']);
      const [pump] = read.features;
      assert.deepEqual(pump!.properties, { fid: 1, name: 'Pump 3', rating: 7.5 });
      const [lon, lat] = (pump!.geometry as { coordinates: [number, number] }).coordinates;
      assert.ok(Math.abs(lat - 51.50073) < 0.0001 && Math.abs(lon + 0.12457) < 0.0001, `Big Ben: ${lon}, ${lat}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
