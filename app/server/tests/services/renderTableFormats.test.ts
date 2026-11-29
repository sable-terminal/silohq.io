// Exports in every format a table is read in (D353): each carries the export's head (its name,
// markings and coverage), and each columnar format is read back by Silo's own readers, as another
// system would read it. Pure: no cell.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parquetMetadata } from 'hyparquet';
import type { ExportDocument } from '../../src/services/render/document.service.ts';
import { renderAvro, renderFixedWidth, renderIceberg, renderJson, renderMap, renderNdjson, renderParquet, renderTsv, renderXml } from '../../src/services/render/formats.service.ts';
import { readGeoFile } from '../../src/utils/geoFiles.util.ts';
import { readAvro } from '../../src/utils/avro.util.ts';
import { readIceberg, readParquet, zipTableFiles } from '../../src/utils/columnar.util.ts';

const doc: ExportDocument = {
  name: 'Overdue invoices', markings: ['OFFICIAL-SENSITIVE'],
  head: [['Silo export', 'Overdue invoices'], ['Markings', 'OFFICIAL-SENSITIVE'], ['Computed at', '2026-12-01T09:30:00.000Z'], ['Objects', 2], ['Coverage', 'complete']],
  header: ['Invoice', 'Amount (£)', 'Paid', 'Count', 'Supplier'],
  rows: [['INV-1', 120.5, false, 3, 'Acme, Ltd'], ['INV-2', 99, true, 1, '[omitted]']],
};

describe('exports in every format (D353)', () => {
  test('TSV and fixed-width: the head first, then the table', () => {
    const tsv = renderTsv(doc).toString('utf8').split('\r\n');
    assert.deepEqual(tsv.slice(0, 2), ['Silo export\tOverdue invoices', 'Markings\tOFFICIAL-SENSITIVE']);
    assert.ok(tsv.includes('Invoice\tAmount (£)\tPaid\tCount\tSupplier') && tsv.includes('INV-2\t99\ttrue\t1\t[omitted]'));
    const fixed = renderFixedWidth(doc).toString('utf8').split('\r\n');
    assert.equal(fixed[1], 'Markings: OFFICIAL-SENSITIVE');
    const header = fixed.find((l) => l.startsWith('Invoice'))!;
    const first = fixed[fixed.indexOf(header) + 1]!;
    assert.equal(first.indexOf('120.5'), header.indexOf('Amount (£)'), 'each column at its own position');
  });

  test('JSON, NDJSON and XML carry the markings and head beside the rows', () => {
    const json = JSON.parse(renderJson(doc).toString('utf8'));
    assert.deepEqual([json.markings, json.head['Coverage'], json.rows[1]['Supplier'], json.rows[0]['Amount (£)']], [['OFFICIAL-SENSITIVE'], 'complete', '[omitted]', 120.5]);
    const lines = renderNdjson(doc).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual([lines[0]['silo.export'].markings, lines.length, lines[2].Invoice], [['OFFICIAL-SENSITIVE'], 3, 'INV-2']);
    const xml = renderXml(doc).toString('utf8');
    assert.match(xml, /<marking>OFFICIAL-SENSITIVE<\/marking>/);
    assert.match(xml, /<cell column="Supplier">Acme, Ltd<\/cell>/);
    assert.match(xml, /<cell column="Amount \(£\)">120.5<\/cell>/);
  });

  test('Parquet: typed columns read back as written; the head in its key-value metadata', async () => {
    const bytes = renderParquet(doc);
    const back = await readParquet(bytes);
    assert.deepEqual(back.columns.map((c) => c.name), doc.header);
    assert.deepEqual(back.rows.map((r) => [r['Invoice'], r['Amount (£)'], r['Paid'], r['Count']]), [['INV-1', 120.5, false, 3], ['INV-2', 99, true, 1]]);
    const kv = parquetMetadata(new Uint8Array(bytes).buffer).key_value_metadata ?? [];
    assert.deepEqual(JSON.parse(kv.find((k) => k.key === 'silo.export')!.value!).markings, ['OFFICIAL-SENSITIVE']);
  });

  test('Avro: a record a row, names made Avro\'s with the original kept, the head in its header', () => {
    const file = readAvro(renderAvro(doc));
    assert.deepEqual(file.rows.map((r) => [r['Invoice'], r['Amount____'], r['Paid'], r['Count']]), [['INV-1', 120.5, false, 3], ['INV-2', 99, true, 1]]);
    assert.deepEqual(JSON.parse(file.meta['silo.export']!).head['Coverage'], 'complete');
  });

  test('maps (D354): an answer with a location column as features, its other columns as properties; one with none refused', async () => {
    const mapped: ExportDocument = {
      ...doc, header: ['Site', 'Location', 'Open'],
      rows: [['North', { lat: 53.8, lon: -1.55 }, true], ['South', 'POINT(-1.5 53.7)', false], ['Nowhere', null, true]],
    };
    const { bytes, leftOut } = renderMap(mapped, 'geopackage', new Date('2026-12-01T09:30:00Z'));
    assert.equal(leftOut, 1, 'a row with no location is left out and counted');
    const back = await readGeoFile(bytes, 'x.gpkg');
    assert.deepEqual(back.features.map((f) => [f.properties['Site'], (f.geometry as { coordinates: number[] }).coordinates]), [['North', [-1.55, 53.8]], ['South', [-1.5, 53.7]]]);
    assert.throws(() => renderMap(doc, 'geojson', new Date()), { code: 'render.no_geometry' });
  });

  test('Iceberg: a table Silo\'s own reader reads through its metadata, snapshot, manifest list and manifest to its rows', async () => {
    const table = await readIceberg(await zipTableFiles(renderIceberg(doc, new Date('2026-12-01T09:30:00Z'))));
    assert.equal(table.formatVersion, 2);
    assert.equal(table.dataFiles, 1);
    assert.deepEqual(table.rows.map((r) => [r['Invoice'], r['Count'], r['Paid']]), [['INV-1', 3, false], ['INV-2', 1, true]]);
  });
});
