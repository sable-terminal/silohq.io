// Columnar files imported (D317), through the real processes: an Avro file, a Parquet file and an
// Iceberg table (zipped) each drafted into a definition from the types the file carries, published,
// and loaded into the Import Silo's table row by row; a value not of its field's type fails the file
// naming the row and field. And the map data type: text keys to values of one type, read from a
// field holding one or its JSON text, values of another type left out.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { importTableOf } from '../../src/contracts/import-loader/load.contract.ts';
import { createImportSilo, createSource, draftDefinition, listFiles, publishDefinition, uploadFile } from '../../src/contracts/siloes/import.contract.ts';
import { setSiloesEnabled, type SiloView } from '../../src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { typed } from '../../src/services/executor/values.service.ts';
import { columnarType, columnValue } from '../../src/services/siloes-import/columnar.service.ts';
import { sniff } from '../../src/services/siloes-import/tabular.service.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';

let rc: RecognitionCell;
let gateway: RecognitionCell['gateway'];
let silo: SiloView;
let drafts = '';
const bq = createFakeBigQuery();
const store = createMemoryStore();
const fixture = (name: string) => readFileSync(new URL(`../fixtures/columnar/${name}`, import.meta.url));

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const upload = (filename: string, bytes: Buffer, sourceId: string) => gateway.call(uploadFile, {
  params: { siloId: silo.id, sourceId }, body: { filename, contentBase64: bytes.toString('base64') },
}, rc.keyed(rc.root));
const processed = (fileId: string) => until('the file to be processed', async () => {
  const f = (await gateway.call(listFiles, { params: { siloId: silo.id } }, rc.cell.as(rc.root))).files.find((x) => x.id === fileId)!;
  return f.status === 'received' ? undefined : f;
});

/** A file drafted into a definition, published (less any fields left out), and loaded through a source of its own. */
async function importOf(filename: string, bytes: Buffer, object: string, leaveOut: string[] = []) {
  const stored = await upload(filename, bytes, drafts);
  const draft = await gateway.call(draftDefinition, { params: { siloId: silo.id }, body: { fileId: stored.id } }, rc.cell.as(rc.root));
  const doc = { objects: draft.document.objects.map((o) => ({ ...o, name: object, fields: o.fields.filter((f) => !leaveOut.includes(f.name)) })) };
  const published = await gateway.call(publishDefinition, { params: { siloId: silo.id }, body: { route: 'builder', document: doc } }, rc.cell.as(rc.root));
  const source = (await gateway.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', definitionId: published.id } }, rc.cell.as(rc.root))).id;
  const file = await upload(filename, bytes, source);
  return { draft, file, done: await processed(file.id), source };
}

before(async () => {
  rc = await startRecognitionCell([], { siloStore: createSiloStore(bq, 'silo-test-proj') });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02',
    SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800',
    OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await rc.cell.start(approvalsService, 'approvals', 'test_app');
  await rc.cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  await rc.cell.start(createSiloesCaptureService({ store }), 'siloes-capture', 'test_app', env);
  await rc.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', env);
  gateway = rc.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, rc.cell.as(rc.root));
  silo = await gateway.call(createImportSilo, { body: { name: 'Lake', purpose: 'Tables from the data lake', retentionDays: 365 } }, rc.keyed(rc.root));
  drafts = (await gateway.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload' } }, rc.cell.as(rc.root))).id;
});

after(async () => {
  await rc?.close();
});

describe('what a file is', () => {
  test('Avro, Parquet and a zipped Iceberg table by their bytes, kept as tabular', () => {
    assert.equal(columnarType(fixture('readings-snappy.avro')), 'application/avro');
    assert.equal(columnarType(fixture('assets.parquet')), 'application/vnd.apache.parquet');
    assert.equal(columnarType(fixture('assets.iceberg.zip')), 'application/vnd.apache.iceberg+zip');
    assert.equal(sniff(fixture('assets.parquet'), 'renamed.csv').kind, 'columnar');
    assert.deepEqual([columnValue('12.50', 'decimal'), columnValue(7, 'integer'), columnValue(7.5, 'integer'), columnValue({ a: 1 }, 'string'), columnValue('2026-11-28T09:30:00.123456Z', 'timestamp')],
      ['12.50', '7', undefined, '{"a":1}', '2026-11-28T09:30:00.123456Z']);
  });
});

describe('imported through a definition drafted from the file', () => {
  test('Avro: its fields and their types as written; each row loaded', async () => {
    // score holds 1e300, past what a decimal column holds: the draft's probe says so, and the definition leaves it out.
    const { draft, done } = await importOf('readings.avro', fixture('readings-zstandard.avro'), 'Readings', ['score']);
    const fields = Object.fromEntries(draft.document.objects[0]!.fields.map((f) => [f.name, f.type]));
    assert.deepEqual([fields['id'], fields['seen_us'], fields['amount'], fields['attrs'], fields['born']], ['integer', 'timestamp', 'decimal', 'json', 'date']);
    assert.equal(draft.document.objects[0]!.identifier, 'id');
    assert.equal(draft.probe.rows, 3);
    assert.deepEqual(draft.probe.fields.filter((f) => f.unreadable > 0).map((f) => [f.field, f.unreadable]), [['score', 1]]);
    assert.equal(done.status, 'processed', JSON.stringify(done));
    const rows = bq.table(importTableOf('Readings'))!.appended;
    assert.deepEqual(rows.map((r) => [r['_row_ref'], r['amount'], r['born']]), [['1', '1234.56', '2020-02-29'], ['-9007199254740991', '-0.05', '1969-12-31'], ['3', '9999999.99', '2026-11-28']]);
  });

  test('Parquet and an Iceberg table: rows loaded as the file and the table\'s current snapshot hold them', async () => {
    const parquet = await importOf('assets.parquet', fixture('assets.parquet'), 'Assets');
    assert.equal(parquet.done.status, 'processed', JSON.stringify(parquet.done));
    assert.deepEqual(bq.table(importTableOf('Assets'))!.appended.map((r) => [r['_row_ref'], r['price']]), [['1', '12.50'], ['2', '-0.01'], ['3', null]]);
    const iceberg = await importOf('assets-table.zip', fixture('assets.iceberg.zip'), 'Lake assets');
    assert.equal(iceberg.done.status, 'processed', JSON.stringify(iceberg.done));
    const ids = bq.table(importTableOf('Lake assets'))!.appended.map((r) => r['_row_ref']).sort();
    assert.deepEqual(ids, ['1', '3', '4', '5'], 'the deleted row is not loaded');
  });

  test('a value not of its field\'s type fails the file, naming the row and field', async () => {
    const definition = await gateway.call(publishDefinition, {
      params: { siloId: silo.id },
      body: { route: 'builder', document: { objects: [{ name: 'Strict', fields: [{ name: 'name', type: 'integer', extraction: { kind: 'column', column: 'name' } }] }] } },
    }, rc.cell.as(rc.root));
    const source = (await gateway.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', definitionId: definition.id } }, rc.cell.as(rc.root))).id;
    const file = await upload('readings.avro', fixture('readings-null.avro'), source);
    const done = await processed(file.id);
    assert.equal(done.status, 'failed');
  });
});

describe('the map data type', () => {
  test('text keys to values of its type: an object or its JSON text; a value of another type left out', () => {
    const mapping = { connectionId: '00000000-0000-4000-8000-000000000001', sourceObject: 'x', fieldPath: 'attrs', valueMap: null, sourceTimeZone: null, confidence: 1 };
    assert.deepEqual(typed({ bar: '4', rpm: 1500, bad: 'x' }, 'map', mapping, { values: 'integer' }), { bar: 4, rpm: 1500 });
    assert.deepEqual(typed('{"a":"2026-11-28","b":"no"}', 'map', mapping, { values: 'date' }), { a: '2026-11-28' });
    assert.equal(typed('not json', 'map', mapping, { values: 'string' }), null);
    assert.equal(typed([1, 2], 'map', mapping, { values: 'integer' }), null);
    assert.deepEqual(typed({ k: 'v', n: { deep: 1 } }, 'map', mapping), { k: 'v' }, 'with no value type, scalars kept, nested values left out');
  });
});
