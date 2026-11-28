// Avro, Parquet and Iceberg (D317), against files independent writers made (tests/fixtures/columnar:
// fastavro for Avro, each codec; pyarrow for Parquet; pyiceberg for an Iceberg table of three
// snapshots, the last a delete), so the readers are checked against the formats as others write them.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { AvroError, avroColumns, readAvro, snappyDecompress } from '../../src/utils/avro.util.ts';
import { ColumnarError, readIceberg, readParquet, zipTableFiles } from '../../src/utils/columnar.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/columnar/${name}`, import.meta.url));
const refusedAvro = (reason: string) => (e: unknown) => e instanceof AvroError && e.reason === reason;
const refusedColumnar = (reason: string) => (e: unknown) => e instanceof ColumnarError && e.reason === reason;

describe('Avro', () => {
  test('every codec gives the same rows: each type and logical type as JSON a row holds', () => {
    const files = ['null', 'deflate', 'snappy', 'zstandard'].map((c) => readAvro(fixture(`readings-${c}.avro`)));
    assert.deepEqual(files.map((f) => f.codec), ['null', 'deflate', 'snappy', 'zstandard']);
    for (const f of files.slice(1)) assert.deepEqual(f.rows, files[0]!.rows);
    const [first, second, third] = files[0]!.rows;
    assert.deepEqual(first, {
      id: 1, name: 'Pump 1', active: true, score: 2.5, ratio: 0.5, count: -3, tags: ['north', 'hot'], attrs: { bar: 4, rpm: 1500 }, kind: 'PUMP', note: null,
      born: '2020-02-29', seen: '2026-11-28T09:30:00.123Z', seen_us: '2026-11-28T09:30:00.123456Z', amount: '1234.56', uid: '12345678-1234-5678-1234-567812345678',
      where: { site: 'Leeds', level: 2 }, blob: Buffer.from([0, 1, 255]).toString('base64'), code: Buffer.from('ABCD').toString('base64'),
    });
    assert.deepEqual([second!['id'], second!['count'], second!['born'], second!['seen'], second!['seen_us'], second!['amount'], second!['name']],
      [-9007199254740991, 2147483647, '1969-12-31', '1970-01-01T00:00:00.000Z', '1999-12-31T23:59:59.999999Z', '-0.05', 'Valve ünïcode']);
    assert.deepEqual([third!['score'], third!['amount'], third!['note']], [1e300, '9999999.99', '']);
  });

  test('a file of many blocks, each ended by the sync marker; columns typed for an import', () => {
    const many = readAvro(fixture('many-blocks.avro'));
    assert.equal(many.rows.length, 1000);
    assert.deepEqual(many.rows[999], { i: 999, s: 'row 999' });
    const cols = avroColumns(readAvro(fixture('readings-null.avro')).schema);
    assert.deepEqual(Object.fromEntries(cols.map((c) => [c.name, c.type])), {
      id: 'integer', name: 'string', active: 'boolean', score: 'decimal', ratio: 'decimal', count: 'integer', tags: 'json', attrs: 'json', kind: 'string', note: 'string',
      born: 'date', seen: 'timestamp', seen_us: 'timestamp', amount: 'decimal', uid: 'string', where: 'json', blob: 'json', code: 'json',
    });
  });

  test('a snappy block failing its checksum, a broken sync marker and a file that is not Avro are refused', () => {
    const snappy = Buffer.from(fixture('readings-snappy.avro'));
    snappy[snappy.length - 20] = snappy[snappy.length - 20]! ^ 0xff;
    assert.throws(() => readAvro(snappy), (e) => e instanceof AvroError && (e.reason === 'corrupt' || e.reason === 'unreadable'));
    const sync = Buffer.from(fixture('readings-null.avro'));
    sync[sync.length - 1] = sync[sync.length - 1]! ^ 0xff;
    assert.throws(() => readAvro(sync), refusedAvro('corrupt'));
    assert.throws(() => readAvro(Buffer.from('not avro')), refusedAvro('format'));
    assert.throws(() => readAvro(fixture('many-blocks.avro'), { maxRows: 100 }), refusedAvro('bounds'));
  });

  test('snappy: literals and copies, overlapping copies too', () => {
    // "aaaaaaaaaa": length 10, a literal "a", then a copy of 9 at offset 1 (2-byte offset form).
    assert.equal(snappyDecompress(Buffer.from([10, 0x00, 0x61, (9 - 1) << 2 | 2, 1, 0])).toString(), 'aaaaaaaaaa');
  });
});

describe('Parquet', () => {
  test('each column typed for an import; int64, decimals at their scale, dates, timestamps to the microsecond, lists, maps and structs', async () => {
    const p = await readParquet(fixture('assets.parquet'));
    assert.deepEqual(p.columns.map((c) => [c.name, c.type]), [
      ['id', 'integer'], ['name', 'string'], ['price', 'decimal'], ['ok', 'boolean'], ['day', 'date'], ['at', 'timestamp'], ['tags', 'json'], ['attrs', 'json'], ['where', 'json'],
    ]);
    assert.deepEqual(p.rows[0], {
      id: 1, name: 'Pump 1', price: '12.50', ok: true, day: '2026-11-28', at: '2026-11-28T09:30:00.123456Z', tags: ['a', 'b'], attrs: { bar: '4', rpm: '1500' }, where: { site: 'Leeds', level: 2 },
    });
    assert.deepEqual(p.rows[1], { id: 2, name: null, price: '-0.01', ok: false, day: '1970-01-01', at: null, tags: [], attrs: {}, where: null });
    await assert.rejects(readParquet(Buffer.from('PAR1 nope PAR1')), refusedColumnar('unreadable'));
    await assert.rejects(readParquet(Buffer.from('not parquet at all')), refusedColumnar('format'));
  });
});

describe('Iceberg', () => {
  test('the current snapshot through its manifest list and manifests: deleted entries left out, every live data file read', async () => {
    const t = await readIceberg(await zipTableFiles(fixture('assets.iceberg.zip')));
    assert.deepEqual([t.formatVersion, t.dataFiles], [2, 3]);
    assert.match(t.snapshotId!, /^\d{18,19}$/, 'its 64-bit id exactly');
    assert.deepEqual(t.columns.map((c) => [c.name, c.type]), [
      ['id', 'integer'], ['name', 'string'], ['region', 'string'], ['price', 'decimal'], ['attrs', 'json'], ['created', 'timestamp'], ['tags', 'json'], ['day', 'date'],
    ]);
    const rows = [...t.rows].sort((a, b) => Number(a['id']) - Number(b['id']));
    assert.deepEqual(rows.map((r) => r['id']), [1, 3, 4, 5], 'row 2 was deleted in the last snapshot');
    assert.deepEqual(rows[2], { id: 4, name: 'Pump 4', region: 'south', price: '99.99', attrs: { rpm: '1500', kw: '7.5' }, created: '2026-11-03T08:00:00.000000Z', tags: ['new', 'b'], day: '2026-11-03' });
  });

  test('row-level deletes are refused, never read with the deleted rows in', async () => {
    await assert.rejects(async () => readIceberg(await zipTableFiles(fixture('deletes.iceberg.zip'))), refusedColumnar('deletes'));
  });
});
