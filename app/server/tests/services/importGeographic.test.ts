// Geographic files for Import (D310): GeoJSON, KML, GPX, a zipped Shapefile or a GeoPackage
// sniffed from its bytes and read as a table, each feature a row: its geometry as GeoJSON in
// WGS84, its layer where the file has more than one, its properties as columns, and a track's
// times; drafted into a definition as a CSV is. A file Silo cannot read is refused with why.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { geographicTable } from '../../src/services/siloes-import/geographic.service.ts';
import { draftTabular, sniff } from '../../src/services/siloes-import/tabular.service.ts';

const collection = Buffer.from(JSON.stringify({
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-0.1246, 51.5007] }, properties: { pump_id: 'P1', rating: 7.5 } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-0.1195, 51.5033] }, properties: { pump_id: 'P2', rating: 6, status: 'down' } },
  ],
}));

const gpx = Buffer.from(`<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Van 7</name><trkseg>
    <trkpt lat="51.5007" lon="-0.1246"><time>2026-11-28T09:00:00Z</time></trkpt>
    <trkpt lat="51.5033" lon="-0.1195"><time>2026-11-28T09:05:00Z</time></trkpt>
  </trkseg></trk>
</gpx>`);

describe('geographic files into an Import Silo (D310)', () => {
  test('sniffed from the bytes, whatever the name says', () => {
    assert.deepEqual(sniff(collection, 'pumps.json'), { kind: 'geographic', contentType: 'application/geo+json' });
    assert.deepEqual(sniff(gpx, 'van.xml'), { kind: 'geographic', contentType: 'application/gpx+xml' });
    assert.equal(sniff(Buffer.from('id,name\n1,a\n'), 'x.csv').kind, 'tabular');
  });

  test('each feature a row: its geometry as GeoJSON and its properties as columns, drafted as a CSV is', async () => {
    const table = await geographicTable(collection, 'pumps.json');
    assert.deepEqual(table.header, ['geometry', 'pump_id', 'rating', 'status']);
    assert.deepEqual(table.rows[1], { geometry: '{"type":"Point","coordinates":[-0.1195,51.5033]}', pump_id: 'P2', rating: '6', status: 'down' });
    assert.equal(table.rows[0]!['status'], '', 'a property a feature lacks is empty');
    const draft = draftTabular('pumps', table.header, table.rows, (text: string) => text);
    assert.deepEqual(draft.fields.map((f) => f.name), ['geometry', 'pump_id', 'rating', 'status']);
  });

  test('a track keeps its times, one per position of its line', async () => {
    const table = await geographicTable(gpx, 'van.gpx');
    assert.ok(table.header.includes('times'));
    const track = table.rows.find((r) => r['times'] !== '')!;
    assert.deepEqual(JSON.parse(track['geometry']!).type, 'LineString');
    assert.deepEqual(JSON.parse(track['times']!), ['2026-11-28T09:00:00Z', '2026-11-28T09:05:00Z']);
  });

  test('a file that is not what it seems is refused with why', async () => {
    await assert.rejects(geographicTable(Buffer.from('{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":["a"]}}]}'), 'x.geojson'),
      (e: { reason?: string }) => typeof e.reason === 'string');
  });
});
