// D326: an Import Silo kept in the organisation's own database (docs/siloCapabilityProgramme.doc.md,
// "D326: copies where the customer keeps them"). The store is a Postgres connection reached through
// the Silo Agent (a fake agent running each statement in a throwaway database, as the write-back
// tests do), actions signs each call's grant, and connect-runtime refuses a call whose grant does not
// cover exactly its statements. The Import loader writes the Silo's rows there; the Silo's source
// reads them back from there.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { checkSiloStore, runSiloStore } from '../../src/contracts/connect-runtime/siloStore.contract.ts';
import { registerSiloSource } from '../../src/contracts/connect-registry/siloSource.contract.ts';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { confirmImportValues, dropImportDataset, keptTableOf, loadImportRows, purgeImportFile } from '../../src/contracts/import-loader/load.contract.ts';
import { checkSiloStores, createImportSilo, createSource, listFiles, publishDefinition, uploadFile } from '../../src/contracts/siloes/import.contract.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { siloManifestOf } from '../../src/services/siloes-import/source.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { createWritebackCell, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
const bq = createFakeBigQuery();
const SCHEMA = 'silo_copies';

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
const customerTables = async () => (await wb.customer.query(
  'select table_name from information_schema.tables where table_schema = $1 order by table_name', [SCHEMA])).rows.map((r) => r.table_name as string);

before(async () => {
  wb = await createWritebackCell({
    // actions before connect-runtime, which asks it for each call's grant.
    early: [{ definition: createActionsService({ sweep: false }), name: 'actions' }],
    start: async (cell) => {
      const env = {
        BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', IMPORT_LOADER_MAX_ROWS: '100', SILOES_IMPORT_PROCESS_SECONDS: '1',
        OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
        SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02',
      };
      await cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
      await cell.start(createSiloesImportService({ store: createMemoryStore() }), 'siloes-import', 'test_app', env);
    },
  });
  await wb.customer.query(`create schema ${SCHEMA}`);
  // Siloes are off until a super admin switches them on (spec 66.6).
  await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
});

after(async () => {
  await wb?.close();
});

describe('a Silo kept in the organisation\'s own database (D326)', () => {
  const siloId = uuidv7();
  const fileId = uuidv7();
  const receivedAt = '2026-12-14T10:00:00.000000Z';
  const fields = [
    { name: 'supplier_name', type: 'string' as const, extracted: false },
    { name: 'amount', type: 'decimal' as const, extracted: true },
    { name: 'invoiced', type: 'date' as const, extracted: false },
  ];
  const body = (rows: { rowRef: string; values: Record<string, string | number | null>; extraction?: Record<string, { method: 'near' | 'inferred'; extractionId: string }> }[],
    definitionVersion = 1) => ({
    siloId, fileId, definitionVersion, receivedAt, object: 'Invoices', fields, markingIds: [],
    rows: rows.map((r) => ({ ...r, extraction: r.extraction ?? {} })),
  });
  const table = keptTableOf(siloId, 'obj__invoices');
  const rowsThere = async () => (await wb.customer.query(
    `select "_row_ref" as ref, "supplier_name" as name, "amount"::text as amount, "invoiced"::text as invoiced, "amount__method" as method,
            "_definition_version" as version
       from ${SCHEMA}.${table} order by "_row_ref"`)).rows;

  test('the check makes, writes, reads back, removes and drops a scratch table, and leaves nothing', async () => {
    const siloes = wb.cell.client('siloes-import');
    // A connection that has not earned writes is refused at its first step.
    const refused = await siloes.call(checkSiloStore, { body: { connectionId: wb.sqlConnection, schema: SCHEMA } }, wb.cell.as(wb.root));
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.steps.map((s) => [s.step, s.ok, s.code]), [['connection', false, 'write.not_enabled']]);

    await wb.enableWrites(wb.sqlConnection);
    const checked = await siloes.call(checkSiloStore, { body: { connectionId: wb.sqlConnection, schema: SCHEMA } }, wb.cell.as(wb.root));
    assert.equal(checked.ok, true, JSON.stringify(checked.steps));
    assert.equal(checked.dialect, 'postgres');
    assert.deepEqual(checked.steps.map((s) => s.step), ['connection', 'create_table', 'write_row', 'read_back', 'remove_row', 'drop_table']);
    assert.deepEqual(await customerTables(), [], 'nothing left behind');

    // Someone who may not switch Siloes on gets no grant for the check's writes: nothing is made.
    const member = await wb.cell.member('member@acme.example', 'Member');
    const unsigned = await siloes.call(checkSiloStore, { body: { connectionId: wb.sqlConnection, schema: SCHEMA } }, wb.cell.as(member));
    assert.equal(unsigned.ok, false);
    assert.deepEqual(unsigned.steps.map((s) => [s.step, s.ok, s.code]), [['connection', true, null], ['create_table', false, 'silo_store.check_not_permitted']]);
    assert.deepEqual(await customerTables(), []);

    // A schema that is not there fails where the table is made, said in words.
    const missing = await siloes.call(checkSiloStore, { body: { connectionId: wb.sqlConnection, schema: 'no_such_schema' } }, wb.cell.as(wb.root));
    assert.equal(missing.ok, false);
    const failed = missing.steps.at(-1)!;
    assert.deepEqual([failed.step, failed.ok, failed.code], ['create_table', false, 'sqlstate.3F000']);
    assert.equal(failed.problem, 'there is no such schema in that database');
  });

  test('loads write the Silo\'s rows into its own table there, each value typed, a file loaded again replacing its rows', async () => {
    await sql(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by,
                                          rows_connection_id, rows_schema, rows_dialect, store_acknowledged_by, store_acknowledged_at)
               values ($1, $2, 'import', 'Invoices kept at home', 'Invoices', 365, 'europe-west2', 'provisioning', $3, $4, $5, $3, 'postgres', $4, now())`,
    [siloId, wb.cell.org, SCHEMA, wb.root.membershipId, wb.sqlConnection]);
    const sourceId = uuidv7();
    await sql(`insert into siloes.silo_sources (id, organisation_id, silo_id, kind, location, created_by) values ($1, $2, $3, 'upload', $4, $5)`,
      [sourceId, wb.cell.org, siloId, `silo/${siloId}/drop/${sourceId}/`, wb.root.membershipId]);
    await sql(`insert into siloes.silo_files (id, organisation_id, silo_id, source_id, object_store_key, filename, size_bytes, content_type,
                                              content_class, received_at)
               values ($1, $2, $3, $4, $5, 'invoices.pdf', 100, 'application/pdf', 'structured', $6)`,
    [fileId, wb.cell.org, siloId, sourceId, `silo/${siloId}/files/${fileId}`, receivedAt]);

    const loader = wb.cell.client('siloes-import');
    const extractionId = uuidv7();
    const loaded = await loader.call(loadImportRows, {
      body: body([
        { rowRef: 'r1', values: { supplier_name: 'Acme Ltd', amount: '120.50', invoiced: '2026-10-01' } },
        { rowRef: 'r2', values: { supplier_name: 'Brill plc', amount: 99, invoiced: null }, extraction: { amount: { method: 'inferred', extractionId } } },
        { rowRef: 'r3', values: { supplier_name: 'Cobalt', amount: null, invoiced: '2026-10-03' } },
      ]),
    }, { ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });
    assert.deepEqual([loaded.dataset, loaded.table, loaded.rowsLoaded], [SCHEMA, table, 3]);
    assert.equal(bq.datasets.size, 0, 'nothing in Silo\'s own BigQuery');
    assert.deepEqual(await customerTables(), [table]);
    assert.deepEqual(await rowsThere(), [
      { ref: 'r1', name: 'Acme Ltd', amount: '120.500000000', invoiced: '2026-10-01', method: 'certain', version: '1' },
      { ref: 'r2', name: 'Brill plc', amount: '99.000000000', invoiced: null, method: 'inferred', version: '1' },
      { ref: 'r3', name: 'Cobalt', amount: null, invoiced: '2026-10-03', method: 'certain', version: '1' },
    ]);
    const recorded = (await sql('select table_name, jsonb_array_length(columns) as columns from siloes.store_tables where silo_id = $1 and dropped_at is null', [siloId])).rows;
    assert.deepEqual(recorded, [{ table_name: table, columns: 12 }]);

    // Another part of the file keeps the first; a new definition version replaces the file's rows.
    await loader.call(loadImportRows, { body: body([{ rowRef: 'r4', values: { supplier_name: 'Delta' } }]) }, { ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });
    assert.deepEqual((await rowsThere()).map((r) => r.ref), ['r1', 'r2', 'r3', 'r4']);
    await loader.call(loadImportRows, {
      body: body([{ rowRef: 'r1', values: { supplier_name: 'Acme Ltd', amount: '121' }, extraction: { amount: { method: 'near', extractionId: uuidv7() } } }], 2),
    }, { ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });
    assert.deepEqual((await rowsThere()).map((r) => [r.ref, r.version, r.method]), [['r1', '2', 'near']]);
  });

  test('the Silo\'s source reads its rows from there, as any connection is read', async () => {
    const manifest = siloManifestOf({ id: siloId, name: 'Invoices kept at home', storeRef: SCHEMA, keptIn: { connectionId: wb.sqlConnection, schema: SCHEMA, dialect: 'postgres' } }, {
      objects: [{ name: 'Invoices', identifier: null, fields: fields.map((f) => ({ name: f.name, type: f.type, extraction: { kind: 'column', column: f.name } })) }],
    } as never);
    const source = await wb.cell.client('siloes-import').call(registerSiloSource, {
      params: { siloId }, body: { name: 'Invoices kept at home', document: manifest as never, markingIds: [] },
    }, wb.cell.as(wb.root));
    const read = await wb.cell.client('executor').call(readObject, {
      body: { connectionId: source.connectionId, reason: 'query', step: { object: 'invoices', fields: ['row_ref', 'supplier_name', 'amount', 'received_at'] } },
    }, wb.cell.as(wb.root));
    assert.deepEqual(read.rows.map((r) => [r['row_ref'], r['supplier_name'], r['amount'], r['received_at']]), [['r1', 'Acme Ltd', 121, '2026-12-14T10:00:00.000Z']]);
  });

  test('a confirmed value becomes certain; purging the file and the Silo remove what Silo wrote, and the schema stays', async () => {
    const loader = wb.cell.client('siloes-import');
    const confirmed = await loader.call(confirmImportValues, {
      body: { siloId, fileId, receivedAt, object: 'Invoices', confirmations: [{ rowRef: 'r1', field: 'amount' }] },
    }, wb.cell.as(wb.root));
    assert.equal(confirmed.rowsUpdated, 1);
    assert.equal((await rowsThere())[0]!.method, 'certain');
    await assert.rejects(loader.call(confirmImportValues, {
      body: { siloId, fileId, receivedAt, object: 'Invoices', confirmations: [{ rowRef: 'r1', field: 'supplier_name' }] },
    }, wb.cell.as(wb.root)), { code: 'import.not_extracted' });

    const purged = await loader.call(purgeImportFile, { params: { fileId }, body: { siloId, receivedAt } }, wb.cell.as(wb.root));
    assert.deepEqual(purged, { tables: 1, rowsDeleted: 1 });
    assert.deepEqual(await rowsThere(), []);
    const dropped = await loader.call(dropImportDataset, { body: { siloId } }, wb.cell.as(wb.root));
    assert.deepEqual(dropped, { dataset: SCHEMA, dropped: true });
    assert.deepEqual(await customerTables(), []);
    assert.equal((await wb.customer.query('select 1 from information_schema.schemata where schema_name = $1', [SCHEMA])).rowCount, 1, 'the schema is theirs');
    assert.equal((await sql('select count(*)::int as n from siloes.store_tables where silo_id = $1 and dropped_at is null', [siloId])).rows[0]!.n, 0);
  });

  test('only the Silo\'s own store is written, and only by the loader', async () => {
    // A Silo kept in Silo's own storage has no store to run on.
    const own = uuidv7();
    await sql(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by)
               values ($1, $2, 'import', 'Kept by Silo', 'x', 30, 'europe-west2', 'provisioning', 'imp_x', $3)`, [own, wb.cell.org, wb.root.membershipId]);
    await assert.rejects(wb.cell.client('import-loader').call(runSiloStore, {
      params: { siloId: own }, body: { operations: [{ op: 'drop_table', table: 'anything' }] },
    }, wb.cell.as(wb.root)), { code: 'silo_store.not_kept' });
    // connect-runtime takes these calls from the loader alone.
    await assert.rejects(wb.cell.client('executor').call(runSiloStore, {
      params: { siloId }, body: { operations: [{ op: 'drop_table', table: 'anything' }] },
    }, wb.cell.as(wb.root)));
  });
});

describe('making a Silo kept in the organisation\'s own database, and importing into it (D326)', () => {
  const gateway = () => wb.cell.client('gateway');
  const keyed = (who = wb.root) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });
  const kept = { name: 'Receipts kept at home', purpose: 'Receipts', retentionDays: 365 };
  const csv = 'Receipt,Supplier,Amount,Date\nREC-1,Acme Ltd,120.50,2026-10-01\nREC-2,Brill plc,99,2026-10-02\nREC-3,Cobalt,,2026-10-03\n';

  test('the store is checked, the disclosure accepted by someone who may switch Siloes on, and both recorded', async () => {
    const checked = await gateway().call(checkSiloStores, { body: { rows: { connectionId: wb.sqlConnection, schema: SCHEMA } } }, wb.cell.as(wb.root));
    assert.equal(checked.ok, true);
    assert.equal(checked.rows?.dialect, 'postgres');
    assert.equal(checked.files, null);
    assert.match(checked.disclosure, /whoever runs that store, and anyone they let in, can read everything it holds there/);
    await assert.rejects(gateway().call(createImportSilo, { body: { ...kept, keptIn: { rows: { connectionId: wb.sqlConnection, schema: SCHEMA } } } }, keyed()));
    const member = await wb.cell.member('importer@acme.example', 'Member');
    await assert.rejects(gateway().call(createImportSilo, {
      body: { ...kept, keptIn: { rows: { connectionId: wb.sqlConnection, schema: SCHEMA } }, storeAcknowledged: true },
    }, keyed(member)), { code: 'import.not_permitted' });
    await assert.rejects(gateway().call(createImportSilo, {
      body: { ...kept, keptIn: { rows: { connectionId: wb.sqlConnection, schema: 'no_such_schema' } }, storeAcknowledged: true },
    }, keyed()), (error: { code: string; details: Record<string, unknown> }) => {
      assert.equal(error.code, 'import.store_check_failed');
      assert.equal(error.details['step'], 'create_table');
      return true;
    });
  });

  test('a CSV imported into it lands in the organisation\'s own table, and the Silo reads it from there', async () => {
    const silo = await gateway().call(createImportSilo, {
      body: { ...kept, keptIn: { rows: { connectionId: wb.sqlConnection, schema: SCHEMA } }, storeAcknowledged: true },
    }, keyed());
    assert.deepEqual(silo.keptIn?.rows, { connectionId: wb.sqlConnection, schema: SCHEMA, dialect: 'postgres' });
    assert.equal(silo.keptIn?.acknowledgedBy, wb.root.membershipId);
    assert.match(silo.disclosure, /rows read from them in your own database or warehouse, in the schema silo_copies/);
    const events = (await sql(`select payload ->> 'event' as event from platform.outbox where organisation_id = $1 and payload -> 'resource' ->> 'id' = $2`,
      [wb.cell.org, silo.id])).rows.map((r) => r.event as string);
    assert.ok(events.includes('silo_created') && events.includes('silo_store_acknowledged'), events.join(', '));

    const published = await gateway().call(publishDefinition, {
      params: { siloId: silo.id },
      body: {
        route: 'builder', document: {
          objects: [{
            name: 'Receipts', identifier: 'receipt_no', fields: [
              { name: 'receipt_no', type: 'string', extraction: { kind: 'column', column: 'Receipt' } },
              { name: 'supplier_name', type: 'string', extraction: { kind: 'column', column: 'Supplier' } },
              { name: 'amount', type: 'decimal', extraction: { kind: 'column', column: 'Amount' } },
              { name: 'paid_on', type: 'date', extraction: { kind: 'column', column: 'Date' } },
            ],
          }],
        },
      },
    }, wb.cell.as(wb.root));
    assert.ok(published.connectionId !== null);
    const source = (await gateway().call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', definitionId: published.id } }, wb.cell.as(wb.root))).id;
    const stored = await gateway().call(uploadFile, {
      params: { siloId: silo.id, sourceId: source }, body: { filename: 'receipts.csv', contentBase64: Buffer.from(csv).toString('base64') },
    }, keyed());
    const end = Date.now() + 30_000;
    for (;;) {
      const file = (await gateway().call(listFiles, { params: { siloId: silo.id } }, wb.cell.as(wb.root))).files.find((f) => f.id === stored.id)!;
      if (file.status !== 'received') {
        assert.equal(file.status, 'processed', file.errorStage ?? '');
        break;
      }
      if (Date.now() > end) throw new Error('timed out waiting for the file to be processed');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const table = keptTableOf(silo.id, 'obj__receipts');
    const there = (await wb.customer.query(`select "receipt_no", "supplier_name", "amount"::text as amount, "paid_on"::text as paid_on
                                              from ${SCHEMA}.${table} order by "receipt_no"`)).rows;
    assert.deepEqual(there, [
      { receipt_no: 'REC-1', supplier_name: 'Acme Ltd', amount: '120.500000000', paid_on: '2026-10-01' },
      { receipt_no: 'REC-2', supplier_name: 'Brill plc', amount: '99.000000000', paid_on: '2026-10-02' },
      { receipt_no: 'REC-3', supplier_name: 'Cobalt', amount: null, paid_on: '2026-10-03' },
    ]);
    const read = await wb.cell.client('executor').call(readObject, {
      body: { connectionId: published.connectionId!, reason: 'query', step: { object: 'receipts', fields: ['receipt_no', 'amount'], filters: [{ field: 'receipt_no', op: 'eq', value: 'REC-2' }] } },
    }, wb.cell.as(wb.root));
    assert.deepEqual(read.rows.map((r) => [r['receipt_no'], r['amount']]), [['REC-2', 99]]);
  });
});

