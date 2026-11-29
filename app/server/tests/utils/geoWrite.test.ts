// Geographic files written (D354): each format read back by Silo's own reader as any such file is,
// and a GeoPackage opened by SQLite itself where the machine has the sqlite3 tool.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { readGeoFile } from '../../src/utils/geoFiles.util.ts';
import { writeGeo, type GeoExport } from '../../src/utils/geoWrite.util.ts';

const hasSqlite = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

const x: GeoExport = {
  name: 'Depot assets', meta: JSON.stringify({ name: 'Depot assets', markings: ['OFFICIAL'] }),
  features: [
    { geometry: { type: 'Point', coordinates: [-1.5491, 53.8008] }, properties: { name: 'Pump 1', capacity: 120.5, live: true } },
    { geometry: { type: 'LineString', coordinates: [[-1.55, 53.80], [-1.54, 53.81], [-1.53, 53.81]] }, properties: { name: 'Main 4', capacity: null, live: false },
      times: ['2026-12-01T09:00:00Z', '2026-12-01T09:05:00Z', null] },
    { geometry: { type: 'Polygon', coordinates: [[[-1.56, 53.79], [-1.52, 53.79], [-1.52, 53.82], [-1.56, 53.82], [-1.56, 53.79]], [[-1.55, 53.80], [-1.54, 53.80], [-1.54, 53.81], [-1.55, 53.81], [-1.55, 53.80]]] },
      properties: { name: 'Depot, north', capacity: 3, live: true } },
  ],
};
const at = new Date('2026-12-01T09:30:00Z');

const shapes = (features: { geometry: { type: string } }[]) => features.map((f) => f.geometry.type).sort();

describe('geographic files written (D354)', () => {
  test('GeoJSON, KML and KMZ: every feature back, with its geometry and properties', async () => {
    for (const [format, file] of [['geojson', 'x.geojson'], ['kml', 'x.kml'], ['kmz', 'x.kmz']] as const) {
      const back = await readGeoFile(writeGeo(format, x, at).bytes, file);
      assert.deepEqual(shapes(back.features), ['LineString', 'Point', 'Polygon'], format);
      const pump = back.features.find((f) => f.geometry.type === 'Point')!;
      assert.deepEqual((pump.geometry as { coordinates: number[] }).coordinates, [-1.5491, 53.8008], format);
      assert.equal(String(pump.properties['name']), 'Pump 1', format);
      const depot = back.features.find((f) => f.geometry.type === 'Polygon')!;
      assert.equal((depot.geometry as { coordinates: unknown[] }).coordinates.length, 2, `${format}: the hole kept`);
    }
  });

  test('GPX: points and lines, a track\'s times; an area left out and said so', async () => {
    const written = writeGeo('gpx', x, at);
    assert.match(written.note ?? '', /1 areas left out/);
    const back = await readGeoFile(written.bytes, 'x.gpx');
    assert.deepEqual(shapes(back.features), ['LineString', 'Point']);
    assert.equal(back.features.find((f) => f.geometry.type === 'LineString')!.times?.[1], '2026-12-01T09:05:00Z');
  });

  test('Shapefile: a set of files a geometry type in one zip, attributes in the .dbf, rings as the format has them', async () => {
    const back = await readGeoFile(writeGeo('shapefile', x, at).bytes, 'x.zip');
    assert.deepEqual(shapes(back.features), ['LineString', 'Point', 'Polygon']);
    const depot = back.features.find((f) => f.geometry.type === 'Polygon')!;
    assert.deepEqual([depot.properties['name'], depot.properties['capacity'], depot.properties['live']], ['Depot, north', 3, true]);
    assert.equal((depot.geometry as { coordinates: unknown[] }).coordinates.length, 2, 'the hole given to its ring');
  });

  test('GeoPackage: its tables as the standard has them, read back by Silo, opened by SQLite', async () => {
    const bytes = writeGeo('geopackage', x, at).bytes;
    const back = await readGeoFile(bytes, 'x.gpkg');
    assert.deepEqual(shapes(back.features), ['LineString', 'Point', 'Polygon']);
    assert.equal(back.features.find((f) => f.geometry.type === 'Point')!.properties['capacity'], 120.5);
    if (!hasSqlite) return;
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-gpkg-'));
    try {
      const file = path.join(dir, 'x.gpkg');
      writeFileSync(file, bytes);
      const run = (sql: string) => execFileSync('sqlite3', [file, sql], { encoding: 'utf8' }).trim();
      assert.equal(run('PRAGMA integrity_check;'), 'ok');
      assert.equal(run("SELECT table_name, data_type, srs_id FROM gpkg_contents;"), 'depot_assets|features|4326');
      assert.equal(run('SELECT count(*), sum(live) FROM depot_assets;'), '3|2');
      assert.equal(run("SELECT hex(substr(geom, 1, 2)) FROM depot_assets WHERE name = 'Pump 1';"), '4750', 'GeoPackage binary begins GP');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
