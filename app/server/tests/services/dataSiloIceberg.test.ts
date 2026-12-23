// ENG-690 (Tommy, 22 December 2026, D-10, D-11, D-12 and D-23): Iceberg databases in the organisation's own Iceberg
// catalog (Apache Polaris, kept in the cell's Postgres), through the cell's services on the real engine and catalog
// (npm run datasilo:up) with the vault on the stores; skipped when the engine or the catalog is not running. A database
// is made as Iceberg or as the engine's own; Iceberg tables are read as they were at an earlier time only when named in
// full, and never beside one of the engine's own tables; they are cloned as branches and tags; access is the same read
// and write roles; what is not built for them yet is refused in plain words; a table's deleted rows leave the store.
//
// ENG-708 (Tommy, 23 December 2026, D-27): each night the deleted rows' bytes go once seven days old, the history since
// kept; "remove now" takes them at once with the table's history, as background work for a person who manages the Data
// Silo, and is refused to anyone else, for the engine's own tables and for a table the database does not hold.
//
// ENG-712: the sweep removes what no table names any more (a removal cut short leaves such files), under a live table
// and where no table is, once a day old; a live table's metadata files and every file it names stay.
import assert from 'node:assert/strict';
import { createConnection as tcp } from 'node:net';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import {
  createDataSiloDatabase, createDataSiloFunction, dropDataSiloDatabase, grantDataSiloAccess, readDataSilo, readDataSiloDatabase, readDataSiloStatement,
  runDataSiloStatement, startDataSiloLoad, removeDataSiloDeletedRows, type DataSiloStatementView,
} from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { createWarehouse, getWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import { purgeWarehouse } from '../../src/contracts/warehouse/access.contract.ts';
import { createDorisAdapter, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import { createObjectStore, objectKey } from '../../src/infra/objectStorage.infra.ts';
import { createPolarisAdapter } from '../../src/infra/polaris.infra.ts';
import type { CallOptions } from '../../src/infra/serviceClient.infra.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { createWarehouseAccessService } from '../../src/routes/warehouse-access/index.route.ts';
import { createWarehouseProvisionerService } from '../../src/routes/warehouse-provisioner/index.route.ts';
import { createWarehouseReconcileService } from '../../src/routes/warehouse-reconcile/index.route.ts';
import { createWarehouseSchemaService } from '../../src/routes/warehouse-schema/index.route.ts';
import { createWarehouseSyncService } from '../../src/routes/warehouse-sync/index.route.ts';
import {
  cleanIcebergTables, ICEBERG_HISTORY_DAYS, removeDeletedRowsBytes, sweepUnreferencedFiles,
} from '../../src/services/warehouse-access/dataSiloIceberg.service.ts';
import type { AccessDeps } from '../../src/services/warehouse-access/access.service.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import type { Signed } from './connect.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
const VAULT_S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';
const VAULT_BUCKET = 'silo-data-silo-test';

const open = (port: number) => new Promise<boolean>((resolve) => {
  const socket = tcp({ host: HOST, port }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});
const engineUp = await open(PORT);
const storesUp = await fetch(`${VAULT_S3}/`, { signal: AbortSignal.timeout(2_000) }).then(() => true, () => false);
const catalogUp = await fetch('http://127.0.0.1:58182/q/health/ready', { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);
const skip = !engineUp ? `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` : !storesUp ? 'the stores are not running: npm run stores:up'
  : !catalogUp ? 'no Iceberg catalog on 127.0.0.1:58181 (npm run datasilo:up)' : false;

const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: VAULT_BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
  // D-27: where Silo itself reaches the vault, to delete the files of deleted rows; the engine reaches it as s3:8333.
  DATA_SILO_VAULT_SILO_ENDPOINT: VAULT_S3,
  // The cell's Iceberg catalog: Silo reaches it here, the engine inside the cell's network.
  DATA_SILO_CATALOG_URI: 'http://127.0.0.1:58181', DATA_SILO_CATALOG_ENGINE_URI: 'http://datasilo-catalog:8181', DATA_SILO_CATALOG_CLIENT_SECRET: 'local-polaris-root-secret',
};

let wb: WritebackCell;
let doris: DorisAdapter;
const warehouses: WarehouseView[] = [];
let member: Signed;
let lake: { id: string; engineName: string };
let sales: { id: string; engineName: string };

const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const asAcme = (who: Signed = wb.root, extra: Partial<CallOptions> = {}) => ({ ...wb.cell.as(who), ...extra });
const keyed = (options: CallOptions) => ({ ...options, idempotencyKey: uuidv7() });

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
async function run(options: CallOptions, text: string, databaseId?: string) {
  const started = await wb.gateway.call(runDataSiloStatement, { body: { sql: text, ...(databaseId === undefined ? {} : { databaseId }) } }, keyed(options));
  return until(`the statement "${text.slice(0, 40)}"`, async () => {
    const read = await wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, options);
    return FINISHED.has(read.statement.status) ? read : undefined;
  }, 60_000);
}
const failure = (s: DataSiloStatementView) => [s.status, s.failureCode];

async function warehouseFor(options: CallOptions): Promise<WarehouseView> {
  await wb.gateway.call(createWarehouse, { body: { purpose: 'Their history', retentionDays: 365, dataSilo: true } }, keyed(options));
  let last = '';
  const ready = await until('the Warehouse to be ready', async () => {
    const w = await wb.gateway.call(getWarehouse, {}, options);
    last = JSON.stringify({ status: w.status, step: (w as { provisioningStep?: unknown }).provisioningStep, failed: w.failedStep });
    if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}`);
    // Its Data Silo is usable once its tables are made: backfilling is enough here.
    return w.status === 'active' || w.status === 'backfilling' ? w : undefined;
  }).catch((error: Error) => { throw new Error(`${error.message}: ${last}`); });
  warehouses.push(ready);
  return ready;
}

describe('Iceberg databases in the organisation\'s own catalog (ENG-690, D-10 to D-12, D-23)', { skip }, () => {
  before(async () => {
    await fetch(`${VAULT_S3}/${VAULT_BUCKET}`, { method: 'PUT' });
    doris = createDorisAdapter({ host: HOST, port: PORT, user: 'root', password: '' });
    wb = await createWritebackCell({
      early: [{ definition: createActionsService({ sweep: false }), name: 'actions' }],
      start: async (cell) => {
        await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
        await cell.start(resolutionService, 'resolution', 'test_app');
        const schemaPort = await freePort();
        await cell.start(plannerService, 'planner', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
        await cell.start(executorService, 'executor', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
        const env = { WAREHOUSE_BATCH_ROWS: '4', ...DATA_SILO };
        await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app', { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', ...DATA_SILO });
        await cell.start(createWarehouseSchemaService(), 'warehouse-schema', 'test_app', { ...env, HTTP_PORT: String(schemaPort) });
        await cell.start(createWarehouseSyncService({ schedule: false }), 'warehouse-sync', 'test_app', env);
        await cell.start(createWarehouseReconcileService({ schedule: false }), 'warehouse-reconcile', 'test_app', env);
        await cell.start(createWarehouseAccessService({ schedule: false, streams: false, store: createMemoryStore(), filesBucket: 'silo-test-files' }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
      },
    });
    member = await wb.cell.member('analyst@acme.example', 'Member');
    await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]));
    await warehouseFor(asAcme());
    const s = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales' } }, keyed(asAcme()));
    sales = { id: s.id, engineName: s.engineName };
    assert.equal((await run(asAcme(), 'create table targets (region varchar(20), target int) distributed by hash(region) buckets 1', sales.id)).statement.status, 'succeeded');
  });

  after(async () => {
    // ENG-693: each person's own views of the Warehouse.
    for (const v of (wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await doris.run({ text: `drop database if exists ${v.engine_name} force`, values: [] }).catch(() => undefined);
    const users = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    const databases = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_databases').catch(() => ({ rows: [] }))).rows as { engine_name: string }[];
    for (const d of databases) await engine(`drop database if exists ${d.engine_name} force`).catch(() => undefined);
    // The organisation's Iceberg catalog: in the engine, then in Polaris (its namespaces gone above).
    await engine('drop catalog if exists ice_acme').catch(() => undefined);
    await createPolarisAdapter({ uri: 'http://127.0.0.1:58181', realm: 'POLARIS', clientId: 'root', clientSecret: 'local-polaris-root-secret' })
      .removeOrganisationCatalog('ice_acme').catch(() => undefined);
    for (const w of warehouses) {
      await engine(`drop database if exists \`${w.dataset}\` force`).catch(() => undefined);
      await engine(`drop user if exists '${w.dataset}'@'%'`).catch(() => undefined);
      await engine(`drop workload group if exists ${w.dataset} for default_compute_group`).catch(() => undefined);
    }
    await engine('drop workload group if exists ds_plan_business for default_compute_group').catch(() => undefined);
    await engine('drop workload group if exists ds_plan_pilot for default_compute_group').catch(() => undefined);
    await doris?.close();
    await wb?.close();
  });

  test('a database made as Iceberg is a namespace in the organisation\'s own catalog, made on its first; the engine\'s own stays the default', async () => {
    assert.equal(sales.engineName, 'acme_sales');
    const made = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'lake', format: 'iceberg' } }, keyed(asAcme()));
    lake = { id: made.id, engineName: made.engineName };
    assert.deepEqual([made.format, made.engineName], ['iceberg', 'ice_acme.lake']);
    const kept = (await wb.cell.migrate.query('select iceberg_catalog from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0].iceberg_catalog;
    assert.equal(kept, 'ice_acme');
    const second = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'archive', format: 'iceberg' } }, keyed(asAcme()));
    assert.equal(second.engineName, 'ice_acme.archive', 'the same catalog');
    assert.deepEqual((await engine('show databases from ice_acme')).map((r) => String(r['Database'])).filter((d) => d !== 'information_schema' && d !== 'mysql').sort(), ['archive', 'lake']);
  });

  test('Iceberg tables are made, written and read as anyone\'s; read as they were at an earlier time only when named in full, and never beside the engine\'s own', async () => {
    for (const text of ['create table orders (id int, region string)', 'insert into orders values (1, \'North\')']) {
      const r = await run(asAcme(), text, lake.id);
      assert.equal(r.statement.status, 'succeeded', `${text}: ${r.statement.failureMessage ?? ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    assert.equal((await run(asAcme(), 'insert into orders values (2, \'South\')', lake.id)).statement.status, 'succeeded');
    const snaps = (await run(asAcme(), 'select snapshot_id from orders$snapshots order by committed_at', lake.id)).result!.rows.map((r) => r[0]!);
    assert.equal(snaps.length, 2);
    const first = await run(asAcme(), `select count(*) from ice_acme.lake.orders for version as of ${snaps[0]}`, lake.id);
    assert.equal(first.statement.status, 'succeeded', first.statement.failureMessage ?? '');
    assert.deepEqual(first.result!.rows, [['1']], 'that version\'s rows');
    const bare = await run(asAcme(), `select count(*) from orders for version as of ${snaps[0]}`, lake.id);
    assert.deepEqual(failure(bare.statement), ['failed', 'data_silo.sql.point_in_time']);
    assert.match(bare.statement.failureMessage ?? '', /named in full/);
    const own = await run(asAcme(), `select count(*) from acme_sales.targets for time as of '2026-01-01 00:00:00'`, sales.id);
    assert.deepEqual(failure(own.statement), ['failed', 'data_silo.sql.point_in_time']);
    const mixed = await run(asAcme(), `select o.region, t.target from ice_acme.lake.orders for version as of ${snaps[0]} o left join internal.acme_sales.targets t on t.region = o.region`, lake.id);
    assert.deepEqual(failure(mixed.statement), ['failed', 'data_silo.sql.point_in_time_mixed']);
    const detail = await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: lake.id } }, asAcme());
    assert.deepEqual(detail.tables.map((t) => [t.name, t.columns.map((c) => c.name)]), [['orders', ['id', 'region']]]);
  });

  test('a clone is a branch or a tag: written apart from the table, or read as it was', async () => {
    for (const text of ['alter table orders create branch trial', 'insert into orders@branch(trial) values (3, \'East\')', 'alter table orders create tag before_east']) {
      const r = await run(asAcme(), text, lake.id);
      assert.equal(r.statement.status, 'succeeded', `${text}: ${r.statement.failureMessage ?? ''}`);
    }
    assert.deepEqual((await run(asAcme(), 'select count(*) from orders@branch(trial)', lake.id)).result!.rows, [['3']]);
    assert.deepEqual((await run(asAcme(), 'select count(*) from orders', lake.id)).result!.rows, [['2']], 'the table itself unchanged');
    assert.equal((await run(asAcme(), 'insert into orders values (4, \'West\')', lake.id)).statement.status, 'succeeded');
    assert.deepEqual((await run(asAcme(), 'select count(*) from orders@tag(before_east)', lake.id)).result!.rows, [['2']], 'the tag as it was');
  });

  test('access is the same read and write roles; what is not built for Iceberg yet is refused in plain words', async () => {
    // Without access to it, the database is not theirs to run in.
    await assert.rejects(run(asAcme(member), 'select count(*) from orders', lake.id), { code: 'data_silo.database_not_found' });
    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: lake.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'read' } }, keyed(asAcme()));
    assert.deepEqual((await run(asAcme(member), 'select count(*) from orders', lake.id)).result!.rows, [['3']]);
    assert.equal(failure((await run(asAcme(member), 'insert into orders values (9, \'X\')', lake.id)).statement)[0], 'failed');
    await assert.rejects(wb.gateway.call(startDataSiloLoad, { body: {
      databaseId: lake.id, table: { kind: 'existing', name: 'orders' }, source: { kind: 'upload', name: 'o.csv', contentBase64: Buffer.from('id,region\n5,N\n').toString('base64') },
      format: { format: 'csv', separator: ',', header: true }, mapping: [{ source: 'id', target: 'id' }],
    } }, keyed(asAcme())), { code: 'data_silo.iceberg_not_yet' });
    await assert.rejects(wb.gateway.call(createDataSiloFunction, { params: { databaseId: lake.id }, body: { name: 'plus_one', parameters: [{ name: 'x', type: 'integer' }], body: 'abs(x)' } }, keyed(asAcme())),
      { code: 'data_silo.iceberg_not_yet' });
  });

  test('a table\'s deleted rows leave the store: rewritten, its history expired, and the files it no longer names deleted by Silo', async (t) => {
    const ran = async (text: string) => {
      const r = await run(asAcme(), text, lake.id);
      assert.equal(r.statement.status, 'succeeded', `${text}: ${r.statement.failureMessage ?? ''}`);
    };
    const dataFiles = async () => new Set((await engine('select file_path from ice_acme.lake.`gone$files`')).map((r) => String(r['file_path'])));
    await ran('create table gone (id int, note string)');
    await ran('insert into gone values (1, \'kept\')');
    const first = await dataFiles();
    await ran('insert into gone values (2, \'secret\')');
    const secret = [...await dataFiles()].filter((f) => !first.has(f));
    assert.equal(secret.length, 1, 'the deleted row\'s own file');
    await ran('insert into gone values (3, \'kept\')');
    await ran('delete from gone where id = 2');

    const vault = String((await wb.cell.migrate.query('select data_silo_vault from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0].data_silo_vault);
    const within = `${CELL_ID}/${vault}/iceberg`;
    const store = await createObjectStore({ provider: 's3', filesBucket: VAULT_BUCKET, s3Endpoint: VAULT_S3, s3Region: 'eu-west-2', s3ForcePathStyle: true, s3AccessKeyId: 'local', s3SecretAccessKey: 'local' });
    const keyOf = (address: string) => objectKey.icebergFile(within, address.replace(`s3://${VAULT_BUCKET}/`, ''));
    assert.notEqual(await store.head('files', keyOf(secret[0]!)), undefined, 'in the store before');

    const done = await removeDeletedRowsBytes({ engine: doris, store, bucket: 'files', vaultBucket: VAULT_BUCKET, within }, 'ice_acme.lake.gone');
    t.diagnostic(`${done.removed} files removed in ${done.ms} ms`);
    assert.ok(done.removed >= 5, `the three data files, the delete file and the old manifests at least: ${done.removed}`);
    assert.equal(await store.head('files', keyOf(secret[0]!)), undefined, 'the deleted row\'s file is gone from the store');
    assert.deepEqual((await run(asAcme(), 'select id, note from gone order by id', lake.id)).result!.rows, [['1', 'kept'], ['3', 'kept']]);
    assert.deepEqual((await engine('select count(*) n from ice_acme.lake.`gone$snapshots`')).map((r) => String(r['n'])), ['1'], 'its history before now gone');

    // Everything left under the table is what it names now, or its metadata files (which hold no rows).
    const named = new Set<string>();
    for (const r of await engine('select file_path from ice_acme.lake.`gone$all_files`')) named.add(String(r['file_path']));
    for (const r of await engine('select path from ice_acme.lake.`gone$all_manifests`')) named.add(String(r['path']));
    for (const r of await engine('select manifest_list from ice_acme.lake.`gone$snapshots`')) named.add(String(r['manifest_list']));
    const tableKey = keyOf(secret[0]!).split('/data/')[0]!;
    const left = await store.list('files', objectKey.icebergFile(within, tableKey), 1_000);
    assert.deepEqual(left.filter((k) => !named.has(`s3://${VAULT_BUCKET}/${k}`) && !k.endsWith('.metadata.json')), [], 'nothing unnamed left behind');
    assert.ok(left.some((k) => k.endsWith('.parquet')), 'the rewritten file is there');
  });

  test('each night a deleted row\'s bytes go once seven days old, the history since kept (D-27)', async () => {
    const ran = async (text: string) => {
      const r = await run(asAcme(), text, lake.id);
      assert.equal(r.statement.status, 'succeeded', `${text}: ${r.statement.failureMessage ?? ''}`);
    };
    const dataFiles = async () => new Set((await engine('select file_path from ice_acme.lake.`nightly$files`')).map((r) => String(r['file_path'])));
    await ran('create table nightly (id int, note string)');
    await ran('insert into nightly values (1, \'kept\')');
    const first = await dataFiles();
    await ran('insert into nightly values (2, \'secret\')');
    const secret = [...await dataFiles()].find((f) => !first.has(f))!;
    await ran('delete from nightly where id = 2');

    const vault = String((await wb.cell.migrate.query('select data_silo_vault from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0].data_silo_vault);
    const within = `${CELL_ID}/${vault}/iceberg`;
    const store = await createObjectStore({ provider: 's3', filesBucket: VAULT_BUCKET, s3Endpoint: VAULT_S3, s3Region: 'eu-west-2', s3ForcePathStyle: true, s3AccessKeyId: 'local', s3SecretAccessKey: 'local' });
    const keyOf = (address: string) => objectKey.icebergFile(within, address.replace(`s3://${VAULT_BUCKET}/`, ''));
    const pool = new pg.Pool({ connectionString: wb.cell.h.url('test_app'), max: 2 });
    const failures: unknown[] = [];
    const deps = {
      databases: { pool: () => pool }, services: wb.cell.client('warehouse-access'),
      logger: { info: () => undefined, warn: () => undefined, failure: (_m: string, error: unknown) => failures.push(error) },
      dataSilo: { admin: doris }, iceberg: { cellId: CELL_ID, vault: { bucket: VAULT_BUCKET }, vaultStore: store },
    } as unknown as AccessDeps;
    const ours = async () => (await engine('select count(*) n from ice_acme.lake.`nightly$snapshots`')).map((r) => Number(r['n']))[0]!;
    try {
      // Tonight: the deleted row is rewritten out of the table as it is now, and its earlier versions, days old at most, kept.
      await cleanIcebergTables(deps, new Date());
      assert.deepEqual((await engine('select count(*) n from ice_acme.lake.`nightly$files` where content <> 0')).map((r) => String(r['n'])), ['0'], 'no delete file left');
      assert.notEqual(await store.head('files', keyOf(secret)), undefined, 'its earlier versions still hold it, seven days at most');
      assert.ok(await ours() > 1, 'its history kept');
      assert.deepEqual((await run(asAcme(), 'select id, note from nightly order by id', lake.id)).result!.rows, [['1', 'kept']]);
      // Eight days on, the versions that held it are older than seven days: they go, and the deleted row's bytes with them.
      await cleanIcebergTables(deps, new Date(Date.now() + (ICEBERG_HISTORY_DAYS + 1) * 86_400_000));
      assert.equal(await store.head('files', keyOf(secret)), undefined, 'the deleted row\'s file is gone from the store');
      assert.equal(await ours(), 1, 'only the table as it is now');
      assert.deepEqual((await run(asAcme(), 'select id, note from nightly order by id', lake.id)).result!.rows, [['1', 'kept']]);
      const { rows } = await wb.cell.migrate.query(
        `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'data_silo_deleted_rows_removed' and payload->'detail'->>'table' = 'nightly'`, [wb.cell.org]);
      assert.ok(rows.some((r) => r.detail.nightly === true && r.detail.history_days === ICEBERG_HISTORY_DAYS && r.detail.files_removed > 0), 'recorded in the audit log');
    } finally {
      await pool.end();
    }
  });

  test('remove now: a manager\'s erasure request takes a table\'s deleted rows from the store at once, as background work (D-27)', async () => {
    const ran = async (text: string) => {
      const r = await run(asAcme(), text, lake.id);
      assert.equal(r.statement.status, 'succeeded', `${text}: ${r.statement.failureMessage ?? ''}`);
    };
    const dataFiles = async () => new Set((await engine('select file_path from ice_acme.lake.`erase$files`')).map((r) => String(r['file_path'])));
    await ran('create table erase (id int, note string)');
    await ran('insert into erase values (1, \'kept\')');
    const first = await dataFiles();
    await ran('insert into erase values (2, \'erase me\')');
    const erased = [...await dataFiles()].find((f) => !first.has(f))!;
    await ran('delete from erase where id = 2');
    const vault = String((await wb.cell.migrate.query('select data_silo_vault from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0].data_silo_vault);
    const store = await createObjectStore({ provider: 's3', filesBucket: VAULT_BUCKET, s3Endpoint: VAULT_S3, s3Region: 'eu-west-2', s3ForcePathStyle: true, s3AccessKeyId: 'local', s3SecretAccessKey: 'local' });
    const key = objectKey.icebergFile(`${CELL_ID}/${vault}/iceberg`, erased.replace(`s3://${VAULT_BUCKET}/`, ''));

    // Only a person who manages the Data Silo; only an Iceberg table the database holds.
    await assert.rejects(wb.gateway.call(removeDataSiloDeletedRows, { params: { databaseId: lake.id, table: 'erase' } }, asAcme(member)), { code: 'data_silo.not_permitted' });
    await assert.rejects(wb.gateway.call(removeDataSiloDeletedRows, { params: { databaseId: lake.id, table: 'nowhere' } }, asAcme()), { code: 'data_silo.table_not_found' });
    await assert.rejects(wb.gateway.call(removeDataSiloDeletedRows, { params: { databaseId: sales.id, table: 'targets' } }, asAcme()), { code: 'data_silo.not_iceberg' });

    const { jobId } = await wb.gateway.call(removeDataSiloDeletedRows, { params: { databaseId: lake.id, table: 'erase' } }, asAcme());
    const job = await until('the removal to finish', async () => {
      const { rows } = await wb.cell.migrate.query('select status, result, failure_code from platform.background_jobs where id = $1', [jobId]);
      return ['succeeded', 'failed', 'interrupted', 'cancelled'].includes(rows[0]?.status) ? rows[0] : undefined;
    }, 120_000);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.ok(Number(job.result.filesRemoved) > 0, JSON.stringify(job.result));
    assert.equal(await store.head('files', key), undefined, 'the erased row\'s file is gone from the store');
    assert.deepEqual((await engine('select count(*) n from ice_acme.lake.`erase$snapshots`')).map((r) => String(r['n'])), ['1'], 'its history gone with it');
    assert.deepEqual((await run(asAcme(), 'select id, note from erase order by id', lake.id)).result!.rows, [['1', 'kept']]);
    const { rows } = await wb.cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->'detail'->>'table' = 'erase' and payload->>'event' like 'data_silo_deleted_rows%' order by id`, [wb.cell.org]);
    assert.deepEqual(rows.map((r) => r.event), ['data_silo_deleted_rows_removal_started', 'data_silo_deleted_rows_removed']);
  });

  test('the sweep removes the files no table names once a day old, under a live table and where none is; a live table keeps all it names (ENG-712)', async () => {
    const vault = String((await wb.cell.migrate.query('select data_silo_vault from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0].data_silo_vault);
    const within = `${CELL_ID}/${vault}/iceberg`;
    const store = await createObjectStore({ provider: 's3', filesBucket: VAULT_BUCKET, s3Endpoint: VAULT_S3, s3Region: 'eu-west-2', s3ForcePathStyle: true, s3AccessKeyId: 'local', s3SecretAccessKey: 'local' });
    const pool = new pg.Pool({ connectionString: wb.cell.h.url('test_app'), max: 2 });
    const deps = {
      databases: { pool: () => pool }, services: wb.cell.client('warehouse-access'),
      logger: { info: () => undefined, warn: () => undefined, failure: () => undefined },
      dataSilo: { admin: doris }, iceberg: { cellId: CELL_ID, vault: { bucket: VAULT_BUCKET }, vaultStore: store },
    } as unknown as AccessDeps;
    const keyOf = (address: string) => objectKey.icebergFile(within, address.replace(`s3://${VAULT_BUCKET}/`, ''));
    try {
      const metadata = String((await engine('select file from ice_acme.lake.`erase$metadata_log_entries`'))[0]!['file']);
      const location = keyOf(metadata).split('/metadata/')[0]!;
      const named = (await engine('select file_path from ice_acme.lake.`erase$all_files`')).map((r) => keyOf(String(r['file_path'])));
      // What a removal cut short leaves: a data file no version names, under the live table; and a table's folder with no table.
      const leftover = objectKey.icebergFile(within, `${location}/data/00000-0-left-by-a-run-cut-short.parquet`);
      const ghostData = objectKey.icebergFile(within, `${within}/lake/ghost/data/00000-0-ghost.parquet`);
      const ghostMetadata = objectKey.icebergFile(within, `${within}/lake/ghost/metadata/00000-ghost.metadata.json`);
      // A metadata file of the live table no version names: it holds no rows, and stays.
      const oldMetadata = objectKey.icebergFile(within, `${location}/metadata/00000-old.metadata.json`);
      for (const key of [leftover, ghostData, ghostMetadata, oldMetadata]) await store.put('files', key, Buffer.from('a row that was deleted'), 'application/octet-stream');

      assert.deepEqual(await sweepUnreferencedFiles(deps, wb.cell.org, new Date()), { removed: 0 }, 'nothing under a day old is touched');
      for (const key of [leftover, ghostData, ghostMetadata, oldMetadata]) assert.notEqual(await store.head('files', key), undefined, key);

      const tomorrow = new Date(Date.now() + 25 * 3_600_000);
      const swept = await sweepUnreferencedFiles(deps, wb.cell.org, tomorrow);
      assert.ok(swept.removed >= 3, `the leftover and the ghost table's two files at least: ${swept.removed}`);
      for (const key of [leftover, ghostData, ghostMetadata]) assert.equal(await store.head('files', key), undefined, `${key} is gone`);
      assert.notEqual(await store.head('files', oldMetadata), undefined, 'the live table\'s metadata files stay');
      for (const key of named) assert.notEqual(await store.head('files', key), undefined, `${key}, which the table names, stays`);
      assert.deepEqual((await run(asAcme(), 'select id, note from erase order by id', lake.id)).result!.rows, [['1', 'kept']]);
      assert.deepEqual((await run(asAcme(), 'select id, note from nightly order by id', lake.id)).result!.rows, [['1', 'kept']]);
      await store.purge('files', oldMetadata);
    } finally {
      await pool.end();
    }
  });

  test('an Iceberg database dropped takes its tables with it', async () => {
    const archive = (await wb.gateway.call(readDataSilo, {}, asAcme())).databases.find((d) => d.name === 'archive')!;
    assert.equal((await run(asAcme(), 'create table notes (id int)', archive.id)).statement.status, 'succeeded');
    await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: archive.id }, body: { confirmName: 'archive' } }, keyed(asAcme()));
    assert.deepEqual((await engine('show databases from ice_acme')).map((r) => String(r['Database'])).filter((d) => d === 'archive'), []);
  });
  test('the organisation\'s catalog goes with its Data Silo: the Warehouse purged and its last database dropped, it is gone from the engine and Polaris', async () => {
    const polaris = 'http://127.0.0.1:58181';
    const token = String(((await (await fetch(`${polaris}/api/catalog/v1/oauth/tokens`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'root', client_secret: 'local-polaris-root-secret', scope: 'PRINCIPAL_ROLE:ALL' }),
    })).json()) as { access_token: string }).access_token);
    const status = async (path: string) => (await fetch(`${polaris}/api/management/v1${path}`, { headers: { authorization: `Bearer ${token}`, 'Polaris-Realm': 'POLARIS' } })).status;
    assert.equal(await status('/catalogs/ice_acme'), 200, 'there before');
    await wb.cell.client('siloes-capture').call(purgeWarehouse, { params: { warehouseId: warehouses[0]!.id } }, wb.cell.as(wb.root));
    // Its own databases outlive the Warehouse, and with them the catalog.
    assert.equal(await status('/catalogs/ice_acme'), 200, 'kept while its databases are');
    for (const d of (await wb.gateway.call(readDataSilo, {}, asAcme())).databases) {
      await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: d.id }, body: { confirmName: d.name } }, keyed(asAcme()));
    }
    assert.deepEqual((await engine('show catalogs')).map((r) => String(r['CatalogName'])).filter((c) => c === 'ice_acme'), []);
    assert.equal(await status('/catalogs/ice_acme'), 404);
    assert.equal(await status('/principals/ice_acme'), 404);
    assert.equal(await status('/principal-roles/ice_acme'), 404);
    const kept = (await wb.cell.migrate.query('select iceberg_catalog from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0];
    assert.equal(kept.iceberg_catalog, null);
  });
});
