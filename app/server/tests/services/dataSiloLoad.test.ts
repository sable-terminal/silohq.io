// ENG-688 (Data Silo 13.2): files loaded into the organisation's own tables in its Data Silo, through the cell's
// services, on the real engine (npm run datasilo:up) and a real S3 bucket checking every signature (npm run
// stores:up); skipped when either is not running. A file uploaded on the page, and a bucket's files through a
// connection, so no key ever reaches the engine: previewed (CSV, JSON, Parquet, with each column's type), loaded into
// a table made from them or into one that exists, strict, landing whole or not at all, with rows that do not fit
// their columns counted and their reasons kept for the person within the share they allowed. Read access cannot load;
// a connection the person cannot read, and a marked one, are refused.
import assert from 'node:assert/strict';
import { createConnection as tcp } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { CreateBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { applyMarking, createMarking, grantClearance } from '../../src/contracts/policy/governance.contract.ts';
import {
  createDataSiloDatabase, grantDataSiloAccess, listDataSiloLoads, previewDataSiloLoad, readDataSiloLoad, runDataSiloStatement,
  startDataSiloLoad, type DataSiloLoadView, type LoadSource,
} from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { createWarehouse, getWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import { createDorisAdapter, type DorisAdapter } from '../../src/infra/doris.infra.ts';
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
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { S3_SIGV4 } from '../fixtures/s3SigV4.fixture.ts';
import { doc, type Signed } from './connect.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
const VAULT_S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';
const VAULT_BUCKET = 'silo-data-silo-test';
const S3 = { host: '127.0.0.1:58334', access: 'silo-local-access', secret: 'silo-local-secret-for-tests-only', region: 'eu-west-2' };
const bucket = `silo-loads-${Date.now().toString(36)}`;

const open = (port: number) => new Promise<boolean>((resolve) => {
  const socket = tcp({ host: HOST, port }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});
const engineUp = await open(PORT);
const storesUp = await fetch(`http://${S3.host}/`, { signal: AbortSignal.timeout(2_000) }).then(() => true, () => false);
const skip = !engineUp ? `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` : !storesUp ? 'the stores are not running: npm run stores:up' : false;

const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: VAULT_BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
  DATA_SILO_HTTP_PORT: process.env['DATA_SILO_TEST_HTTP_PORT'] ?? '58030', DATA_SILO_LOAD_REDIRECT: 'public',
};

let wb: WritebackCell;
let doris: DorisAdapter;
let warehouse: WarehouseView;
let member: Signed;
let sales: { id: string; engineName: string };
let lake: string;

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const keyed = (who: Signed = wb.root) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });
const upload = (name: string, text: string | Uint8Array): LoadSource => ({ kind: 'upload', name, contentBase64: Buffer.from(text).toString('base64') });
const count = async (table: string) => Number((await engine(`select count(*) as n from acme_sales.${table}`))[0]!['n']);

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
async function loaded(started: DataSiloLoadView, who: Signed = wb.root): Promise<DataSiloLoadView> {
  return until(`the load into ${started.table}`, async () => {
    const now = await wb.gateway.call(readDataSiloLoad, { params: { loadId: started.id } }, wb.cell.as(who));
    return FINISHED.has(now.status) ? now : undefined;
  }, 90_000);
}

const parquet = () => new Uint8Array(parquetWriteBuffer({ columnData: [
  { name: 'id', data: Int32Array.from([9, 10]), type: 'INT32' },
  { name: 'region', data: ['West', 'East'], type: 'STRING' },
  { name: 'amount', data: [5.5, 6.25], type: 'DOUBLE' },
] }));

async function bucketConnection(name: string): Promise<string> {
  const gateway = wb.gateway;
  const connector = await gateway.call(createConnector, { body: { slug: `lake-${uuidv7().slice(-12)}`, name, provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'S3 bucket', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: `http://${S3.host}` }, protocol: { kind: 'rest' },
    auth: {
      strategy: 'expression', sign: { cel: S3_SIGV4 },
      fields: [{ name: 'access_key_id', kind: 'public', label: 'Access key' }, { name: 'region', kind: 'public', label: 'Region' },
        { name: 'host', kind: 'public', label: 'Host' }, { name: 'secret_access_key', kind: 'secret', label: 'Secret access key' }],
    },
    objects: [{
      name: 'objects', identifier: ['key'],
      fields: [{ name: 'key', type: 'string', nullable: false, path: 'Key' }, { name: 'size', type: 'integer', path: 'Size' }, { name: 'modified', type: 'string', path: 'LastModified' }],
      source: { kind: 'rest', request: { method: 'GET', path: `/${bucket}`, query: { 'list-type': '2' } }, records: { jsonata: '$exists(ListBucketResult.Contents) ? ListBucketResult.Contents[] : []' }, format: 'xml' },
      pushdown: { filters: [{ field: 'key', ops: ['starts_with'], patch: { cel: '{"query": {"prefix": value}}' } }] },
      files: { name: 'key', size: 'size', modifiedAt: 'modified', ranges: true, content: { method: 'GET', path: `/${bucket}/{path}` } },
    }],
  }) } }, keyed());
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name, owningScopeId: wb.cell.scopes['engineering']! } }, keyed());
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { access_key_id: S3.access, region: S3.region, host: S3.host, secret_access_key: S3.secret } } }, wb.cell.as(wb.root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await wb.cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, wb.cell.as(wb.root));
  }
  return connection.id;
}

describe('files loaded into the organisation\'s own tables (ENG-688)', { skip }, () => {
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
        // Uploads wait in object storage until they are loaded: in memory here.
        await cell.start(createWarehouseAccessService({ schedule: false, store: createMemoryStore(), filesBucket: 'silo-test-files' }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
      },
    });
    await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
    member = await wb.cell.member('analyst@acme.example', 'Member');
    const s3 = new S3Client({ endpoint: `http://${S3.host}`, region: S3.region, forcePathStyle: true, credentials: { accessKeyId: S3.access, secretAccessKey: S3.secret } });
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    const put = (Key: string, Body: string | Uint8Array) => s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body }));
    await put('daily/2026-12-01.csv', 'id,region,amount\n101,North,1.10\n102,South,2.20\n');
    await put('daily/2026-12-02.csv', 'id,region,amount\n103,East,3.30\n');
    await put('broken/1-good.csv', 'id,region,amount\n201,North,1.00\n');
    await put('broken/2-bad.csv', 'id,region,amount\n202,North,not a number\n');
    await put('one/orders.parquet', parquet());
    s3.destroy();
    lake = await bucketConnection('Lake');

    await wb.gateway.call(createWarehouse, { body: { purpose: 'Order history', retentionDays: 365, dataSilo: true } }, keyed());
    warehouse = await until('the Warehouse to be ready', async () => {
      const w = await wb.gateway.call(getWarehouse, {}, wb.cell.as(wb.root));
      if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}`);
      return w.status === 'active' ? w : undefined;
    });
    const made = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales' } }, keyed());
    sales = { id: made.id, engineName: made.engineName };
  });

  after(async () => {
    // ENG-693: each person's own views of the Warehouse.
    for (const v of (wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await doris.run({ text: `drop database if exists ${v.engine_name} force`, values: [] }).catch(() => undefined);
    const users = wb === undefined ? [] : (await sql('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    if (sales !== undefined) await engine(`drop database if exists ${sales.engineName} force`).catch(() => undefined);
    if (warehouse !== undefined) await engine(`drop database if exists \`${warehouse.dataset}\` force`).catch(() => undefined);
    // The organisation's own engine user and workload group (ENG-700): this test never purges its Warehouse, and the
    // engine holds only so many groups.
    if (warehouse !== undefined) {
      await engine(`drop user if exists '${warehouse.dataset}'@'%'`).catch(() => undefined);
      await engine(`drop workload group if exists ${warehouse.dataset} for default_compute_group`).catch(() => undefined);
      // D-20: the plan's shared group it ran in, once nobody uses it.
      await engine('drop workload group if exists ds_plan_pilot for default_compute_group').catch(() => undefined);
    }
    await doris?.close();
    await wb?.close();
  });

  test('a preview reads the first rows and each column\'s type: CSV (its separator found), JSON lines, Parquet', async () => {
    const csv = await wb.gateway.call(previewDataSiloLoad, { body: { source: upload('orders.csv', 'id;region;amount;seen\n1;North;12.50;2026-12-01\n2;"South; upper";99999999.99;2026-12-02\n') } }, keyed());
    assert.deepEqual(csv.format, { format: 'csv', separator: ';', header: true });
    assert.deepEqual(csv.columns, [{ name: 'id', type: 'integer' }, { name: 'region', type: 'string' }, { name: 'amount', type: 'decimal' }, { name: 'seen', type: 'date' }]);
    assert.deepEqual(csv.rows, [['1', 'North', '12.50', '2026-12-01'], ['2', 'South; upper', '99999999.99', '2026-12-02']]);
    const json = await wb.gateway.call(previewDataSiloLoad, { body: { source: upload('orders.jsonl', '{"id":7,"region":"N","tags":["a"]}\n{"id":8,"region":"S","tags":[]}\n') } }, keyed());
    assert.deepEqual(json.columns, [{ name: 'id', type: 'integer' }, { name: 'region', type: 'string' }, { name: 'tags', type: 'json' }]);
    const pq = await wb.gateway.call(previewDataSiloLoad, { body: { source: upload('orders.parquet', parquet()) } }, keyed());
    assert.deepEqual([pq.format.format, pq.columns, pq.rows], ['parquet', [{ name: 'id', type: 'integer' }, { name: 'region', type: 'string' }, { name: 'amount', type: 'double' }], [['9', 'West', '5.5'], ['10', 'East', '6.25']]]);
  });

  test('an upload makes a new table from its columns, and its rows land exactly', async () => {
    const started = await wb.gateway.call(startDataSiloLoad, { body: {
      databaseId: sales.id, table: { kind: 'new', name: 'orders' }, source: upload('orders.csv', 'id,region,amount\n1,North,12.50\n2,"South, upper",99999999.99\n3,North,0.01\n'),
      format: { format: 'csv', separator: ',', header: true },
      mapping: [{ source: 'id', target: 'id', type: 'integer' }, { source: 'region', target: 'region', type: 'string' }, { source: 'amount', target: 'amount', type: 'decimal' }],
    } }, keyed());
    const done = await loaded(started);
    assert.equal(done.status, 'succeeded', done.failureMessage ?? '');
    assert.deepEqual([done.filesLoaded, done.rowsLoaded, done.rowsRejected, done.reasons], [1, 3, 0, []]);
    const rows = await engine('select id, region, cast(amount as string) as amount from acme_sales.orders order by id');
    assert.deepEqual(rows.map((r) => [Number(r['id']), r['region'], r['amount']]), [[1, 'North', '12.500000000'], [2, 'South, upper', '99999999.990000000'], [3, 'North', '0.010000000']]);
    assert.equal(String((await engine('show create table acme_sales.orders'))[0]!['Create Table']).includes(`"storage_vault_name" = "${warehouse.dataset}"`), true);
  });

  test('columns that identify a row make the new table\'s unique key (ENG-694, D-13): a row with a key already there replaces it, and the table can be updated', async () => {
    const body = (name: string, text: string, table: { kind: 'new'; name: string } | { kind: 'existing'; name: string }, key?: string[]) => ({
      databaseId: sales.id, table, source: upload(name, text), format: { format: 'csv' as const, separator: ',' as const, header: true },
      mapping: [{ source: 'id', target: 'id', ...(table.kind === 'new' ? { type: 'integer' as const } : {}) },
        { source: 'region', target: 'region', ...(table.kind === 'new' ? { type: 'string' as const } : {}) },
        { source: 'amount', target: 'amount', ...(table.kind === 'new' ? { type: 'double' as const } : {}) }],
      ...(key === undefined ? {} : { key }),
    });
    // A floating-point column cannot identify a row; a table that exists keeps its own key.
    await assert.rejects(wb.gateway.call(startDataSiloLoad, { body: body('k.csv', 'id,region,amount\n1,North,1.5\n', { kind: 'new', name: 'keyed' }, ['amount']) }, keyed()),
      { code: 'data_silo.load_key_type' });
    await assert.rejects(wb.gateway.call(startDataSiloLoad, { body: body('k.csv', 'id,region,amount\n1,North,1.5\n', { kind: 'existing', name: 'orders' }, ['id']) }, keyed()),
      { code: 'data_silo.load_key_existing' });
    const made = await loaded(await wb.gateway.call(startDataSiloLoad, { body: body('k.csv', 'id,region,amount\n1,North,1.5\n2,South,2.5\n', { kind: 'new', name: 'keyed' }, ['region', 'id']) }, keyed()));
    assert.equal(made.status, 'succeeded', made.failureMessage ?? '');
    assert.deepEqual(made.key, ['region', 'id']);
    const text = String((await engine('show create table acme_sales.keyed'))[0]!['Create Table']);
    assert.match(text, /UNIQUE KEY\(`region`, `id`\)/);
    assert.match(text, /\(\s*`region` varchar\(65533\) NULL,\s*`id` bigint NULL,\s*`amount` double NULL/, 'its key first, in order; text in a key as VARCHAR');
    // A row whose key is already there replaces it.
    const again = await loaded(await wb.gateway.call(startDataSiloLoad, { body: body('k2.csv', 'id,region,amount\n1,North,9.5\n', { kind: 'existing', name: 'keyed' }) }, keyed()));
    assert.equal(again.status, 'succeeded', again.failureMessage ?? '');
    const rows = async () => (await engine('select region, id, amount from acme_sales.keyed order by id')).map((r) => [r['region'], Number(r['id']), Number(r['amount'])]);
    assert.deepEqual(await rows(), [['North', 1, 9.5], ['South', 2, 2.5]]);
    // And it can be updated, as a table without a key cannot.
    await engine('update acme_sales.keyed set amount = 3.5 where id = 2');
    assert.deepEqual(await rows(), [['North', 1, 9.5], ['South', 2, 3.5]]);
    await assert.rejects(engine('update acme_sales.orders set amount = 1 where id = 1'));
  });

  test('a row that does not fit stops the load, nothing lands, and why is kept; allowed a share, the rest lands', async () => {
    const bad = upload('more.csv', 'id,region,amount\n4,East,7.00\n5,West,abc\n6,East,1.25\n');
    const body = { databaseId: sales.id, table: { kind: 'existing' as const, name: 'orders' }, source: bad, format: { format: 'csv' as const, separator: ',' as const, header: true },
      mapping: [{ source: 'id', target: 'id' }, { source: 'region', target: 'region' }, { source: 'amount', target: 'amount' }] };
    const stopped = await loaded(await wb.gateway.call(startDataSiloLoad, { body }, keyed()));
    assert.deepEqual([stopped.status, stopped.failureCode, stopped.rowsLoaded, stopped.rowsRejected], ['failed', 'data_silo.load_rejected', 0, 1], 'none loaded: none landed');
    assert.match(stopped.reasons.join('\n'), /amount[\s\S]*abc/, 'the engine\'s reason, quoting the line');
    assert.equal(await count('orders'), 3, 'nothing reached the table');
    const allowed = await loaded(await wb.gateway.call(startDataSiloLoad, { body: { ...body, maxRejectedPercent: 50 } }, keyed()));
    assert.deepEqual([allowed.status, allowed.rowsLoaded, allowed.rowsRejected, allowed.reasons.length], ['succeeded', 2, 1, 1]);
    assert.equal(await count('orders'), 5);
  });

  test('Parquet into an existing table, its columns renamed; JSON lines by name', async () => {
    await engine('create table acme_sales.regions (ident int, area varchar(20), total decimal(12, 2)) duplicate key(ident) distributed by hash(ident) buckets 1');
    const pq = await loaded(await wb.gateway.call(startDataSiloLoad, { body: {
      databaseId: sales.id, table: { kind: 'existing', name: 'regions' }, source: upload('r.parquet', parquet()), format: { format: 'parquet' },
      mapping: [{ source: 'id', target: 'ident' }, { source: 'region', target: 'area' }, { source: 'amount', target: 'total' }],
    } }, keyed()));
    assert.equal(pq.status, 'succeeded', pq.failureMessage ?? '');
    const json = await loaded(await wb.gateway.call(startDataSiloLoad, { body: {
      databaseId: sales.id, table: { kind: 'existing', name: 'regions' }, source: upload('r.jsonl', '{"id":21,"region":"N","amount":"2.20"}\n'), format: { format: 'json', layout: 'lines' },
      mapping: [{ source: 'id', target: 'ident' }, { source: 'region', target: 'area' }, { source: 'amount', target: 'total' }],
    } }, keyed()));
    assert.equal(json.status, 'succeeded', json.failureMessage ?? '');
    const rows = await engine('select ident, area, cast(total as string) as total from acme_sales.regions order by ident');
    assert.deepEqual(rows.map((r) => [Number(r['ident']), r['area'], r['total']]), [[9, 'West', '5.50'], [10, 'East', '6.25'], [21, 'N', '2.20']]);
  });

  test('a bucket\'s files through its connection: a prefix lands together, or not at all; one file by its key', async () => {
    const preview = await wb.gateway.call(previewDataSiloLoad, { body: { source: { kind: 'bucket', connectionId: lake, path: 'daily/*' } } }, keyed());
    assert.deepEqual(preview.files.map((f) => f.path), ['daily/2026-12-01.csv', 'daily/2026-12-02.csv']);
    const mapping = [{ source: 'id', target: 'id' }, { source: 'region', target: 'region' }, { source: 'amount', target: 'amount' }];
    const csv = { format: 'csv' as const, separator: ',' as const, header: true };
    const daily = await loaded(await wb.gateway.call(startDataSiloLoad, { body: { databaseId: sales.id, table: { kind: 'existing', name: 'orders' }, source: { kind: 'bucket', connectionId: lake, path: 'daily/*' }, format: csv, mapping } }, keyed()));
    assert.deepEqual([daily.status, daily.filesTotal, daily.filesLoaded, daily.rowsLoaded], ['succeeded', 2, 2, 3]);
    assert.equal(await count('orders'), 8);
    const broken = await loaded(await wb.gateway.call(startDataSiloLoad, { body: { databaseId: sales.id, table: { kind: 'existing', name: 'orders' }, source: { kind: 'bucket', connectionId: lake, path: 'broken/*' }, format: csv, mapping } }, keyed()));
    assert.deepEqual([broken.status, broken.filesLoaded], ['failed', 1]);
    assert.match(broken.reasons.join('\n'), /^broken\/2-bad\.csv: /m);
    assert.equal(await count('orders'), 8, 'the good file did not land without the bad one');
    const one = await loaded(await wb.gateway.call(startDataSiloLoad, { body: {
      databaseId: sales.id, table: { kind: 'new', name: 'west' }, source: { kind: 'bucket', connectionId: lake, path: 'one/orders.parquet' }, format: { format: 'parquet' },
      mapping: [{ source: 'id', target: 'id', type: 'integer' }, { source: 'amount', target: 'amount', type: 'double' }],
    } }, keyed()));
    assert.equal(one.status, 'succeeded', one.failureMessage ?? '');
    assert.equal(await count('west'), 2);
  });

  test('a failed load into a new table leaves no table behind; the history is the person\'s own', async () => {
    const failed = await loaded(await wb.gateway.call(startDataSiloLoad, { body: {
      databaseId: sales.id, table: { kind: 'new', name: 'never' }, source: upload('n.csv', 'id\nx\n'), format: { format: 'csv', separator: ',', header: true },
      mapping: [{ source: 'id', target: 'id', type: 'integer' }],
    } }, keyed()));
    assert.equal(failed.status, 'failed');
    assert.equal((await engine(`select table_name from information_schema.tables where table_schema = 'acme_sales' and table_name = 'never'`)).length, 0);
    const mine = await wb.gateway.call(listDataSiloLoads, { query: {} }, wb.cell.as(wb.root));
    assert.ok(mine.loads.length >= 8);
    const theirs = await wb.gateway.call(listDataSiloLoads, { query: {} }, wb.cell.as(member));
    assert.deepEqual(theirs.loads, []);
  });

  test('read access cannot load; a connection the person cannot read, and a marked one, are refused', async () => {
    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: sales.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'read' } }, keyed());
    const body = { databaseId: sales.id, table: { kind: 'existing' as const, name: 'orders' }, source: upload('o.csv', 'id\n1\n'), format: { format: 'csv' as const, separator: ',' as const, header: true },
      mapping: [{ source: 'id', target: 'id' }] };
    await assert.rejects(wb.gateway.call(startDataSiloLoad, { body }, keyed(member)), { code: 'data_silo.load_write_denied' });
    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: sales.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'write' } }, keyed());
    await assert.rejects(wb.gateway.call(previewDataSiloLoad, { body: { source: { kind: 'bucket', connectionId: lake, path: 'daily/*' } } }, keyed(member)), { code: 'data_silo.load_connection' });
    const secret = (await wb.gateway.call(createMarking, { body: { name: 'Finance', kind: 'compartment' } }, wb.cell.as(wb.root))).id;
    // Cleared for it, root may read the connection; its data still cannot keep the marking in their own databases.
    await wb.gateway.call(grantClearance, { body: { markingId: secret, holder: { kind: 'membership', id: wb.root.membershipId } } }, wb.cell.as(wb.root));
    await wb.gateway.call(applyMarking, { body: { markingId: secret, resource: { type: 'connection', id: lake } } }, wb.cell.as(wb.root));
    await assert.rejects(wb.gateway.call(previewDataSiloLoad, { body: { source: { kind: 'bucket', connectionId: lake, path: 'daily/*' } } }, keyed()), { code: 'data_silo.load_marked' });
    // A person's SQL still cannot reach the bucket themselves (ENG-696).
    await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: `select * from s3("uri" = "s3://${bucket}/daily/2026-12-01.csv", "format" = "csv")`, databaseId: sales.id } }, keyed()),
      { code: 'data_silo.outside_reach' });
  });
});
