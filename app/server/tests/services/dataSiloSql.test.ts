// ENG-687 (Data Silo 13.1): the organisation's own databases in its Data Silo, and SQL in them, through the cell's
// services on the real engine (npm run datasilo:up; skipped when it is not running). A Warehouse is kept in a Data
// Silo; its super admin makes a database beside it, writes and reads it in SQL, and gives a member access to read it.
// The engine enforces that access through each person's own engine user and roles: read cannot write, access taken
// away ends at once, the Warehouse's database and another organisation's are out of reach and say nothing of what
// they hold. One statement at a time, no session hints; the engine's guards still hold; rows stop at the cap; a
// running statement is cancelled; the meter counts the organisation's own databases; dropping one removes its bytes
// and its roles; and the Warehouse's purge leaves them, until the last is dropped.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { purgeWarehouse } from '../../src/contracts/warehouse/access.contract.ts';
import {
  cancelDataSiloStatement, createDataSiloDatabase, downloadDataSiloExport, dropDataSiloDatabase, grantDataSiloAccess, listDataSiloStatements, readDataSilo,
  readDataSiloDatabase, readDataSiloExport, readDataSiloStatement, revokeDataSiloAccess, runDataSiloStatement, startDataSiloExport, type DataSiloExportView,
  type DataSiloStatementView,
} from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { parquetReadObjects } from 'hyparquet';
import { createWarehouse, getWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import mysql from 'mysql2/promise';
import { createDorisAdapter, derivedPassword, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import { personUserOf, refreshGroupOf } from '../../src/services/warehouse-access/dataSilo.service.ts';
import { createDataSiloFunction, removeDataSiloFunction, setDataSiloOwnGroup } from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { billableBytes } from '../../src/services/warehouse-schema/dataSiloStore.service.ts';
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
import type { Signed } from './connect.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createCron, listCronRuns, runCronNow } from '../../src/contracts/scheduler/cron.contract.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createSchedulerService } from '../../src/routes/scheduler/index.route.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
const S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';
const BUCKET = 'silo-data-silo-test';

const reachable = await new Promise<boolean>((resolve) => {
  const socket = createConnection({ host: HOST, port: PORT }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});

const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
  DATA_SILO_METERING_INTERVAL_SECONDS: '1',
};

/** The cell's compute group: the configuration's default, as DATA_SILO above leaves it. */
const ENGINE_COMPUTE_GROUP = 'default_compute_group';

/** Another organisation's database, made by the engine's administrator: what this organisation must not learn of. */
const OTHER = 'zzother_eng687_secret';

let wb: WritebackCell;
let doris: DorisAdapter;
let warehouse: WarehouseView;
let member: Signed;
let sales: { id: string; engineName: string };

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const keyed = (who: Signed = wb.root) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
/** A statement run as a person, waited for: its record and its result. */
async function run(who: Signed, text: string, databaseId: string | undefined = sales?.id) {
  const started = await wb.gateway.call(runDataSiloStatement, { body: { sql: text, ...(databaseId === undefined ? {} : { databaseId }) } }, keyed(who));
  return until(`the statement "${text.slice(0, 40)}"`, async () => {
    const read = await wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, wb.cell.as(who));
    return FINISHED.has(read.statement.status) ? read : undefined;
  }, 60_000);
}
const failure = (s: DataSiloStatementView) => [s.status, s.failureCode];

describe('the organisation\'s own databases in its Data Silo, and SQL in them (ENG-687)', { skip: reachable ? false : `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` }, () => {
  before(async () => {
    await fetch(`${S3}/${BUCKET}`, { method: 'PUT' });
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
        // The statements' job worker runs; the markings sweep does not.
        // ENG-689 (D-9): Files, before warehouse-access, for a scheduled statement's report.
        await cell.start(createFilesService({ store: createMemoryStore() }), 'files', 'test_app', {
          OBJECT_STORE: 's3', OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
        });
        await cell.start(createWarehouseAccessService({ schedule: false, store: createMemoryStore(), filesBucket: 'silo-test-files' }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
        // ENG-689 (D-9): the scheduler, after warehouse-access, which it calls; its own sweep off (runs are asked for).
        await cell.start(createSchedulerService({ sweep: false }), 'scheduler', 'test_app');
      },
    });
    await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
    await engine(`drop database if exists ${OTHER} force`);
    await engine(`create database ${OTHER} properties ('storage_vault_name' = 'silo_test_other_vault')`).catch(async () => {
      // The other vault is made by the store's own test; made here where that test has not run.
      await engine(`create storage vault if not exists silo_test_other_vault properties ("type" = "S3", "s3.endpoint" = "http://s3:8333", "s3.region" = "us-east-1",
        "s3.bucket" = "${BUCKET}", "s3.root.path" = "other", "s3.access_key" = "local", "s3.secret_key" = "local", "provider" = "S3", "use_path_style" = "true")`);
      await engine(`create database ${OTHER} properties ('storage_vault_name' = 'silo_test_other_vault')`);
    });
    await engine(`create table ${OTHER}.payroll (k int, salary int) duplicate key(k) distributed by hash(k) buckets 1`);
    member = await wb.cell.member('analyst@acme.example', 'Member');
  });

  after(async () => {
    // The people's engine users the test made, if a test stopped before the last database was dropped.
    // ENG-693: each person's own views of the Warehouse.
    for (const v of (wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await doris.run({ text: `drop database if exists ${v.engine_name} force`, values: [] }).catch(() => undefined);
    const users = wb === undefined ? [] : (await sql('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    await engine(`drop database if exists ${OTHER} force`).catch(() => undefined);
    if (sales !== undefined) await engine(`drop database if exists ${sales.engineName} force`).catch(() => undefined);
    if (warehouse !== undefined) await engine(`drop database if exists \`${warehouse.dataset}\` force`).catch(() => undefined);
    // The organisation's own engine user and workload group, if a test stopped before the last database was dropped (ENG-700).
    if (warehouse !== undefined) {
      await engine(`drop user if exists '${warehouse.dataset}'@'%'`).catch(() => undefined);
      await engine(`drop workload group if exists ${warehouse.dataset} for ${ENGINE_COMPUTE_GROUP}`).catch(() => undefined);
    }
    // D-20: the plan's shared group the organisation ran in, once nobody uses it.
    await engine(`drop workload group if exists ds_plan_pilot for ${ENGINE_COMPUTE_GROUP}`).catch(() => undefined);
    await doris?.close();
    await wb?.close();
  });

  test('without a Data Silo the page says so; once the Warehouse is kept in one, its super admin may make databases and the member may not', async () => {
    const before = await wb.gateway.call(readDataSilo, {}, wb.cell.as(wb.root));
    assert.deepEqual([before.available, before.unavailableReason], [false, 'no_warehouse']);
    await assert.rejects(wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales' } }, keyed()), { code: 'data_silo.unavailable' });

    const created = await wb.gateway.call(createWarehouse, { body: { purpose: 'Order history', retentionDays: 365, dataSilo: true } }, keyed());
    warehouse = await until('the Warehouse to be ready', async () => {
      const w = await wb.gateway.call(getWarehouse, {}, wb.cell.as(wb.root));
      if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}`);
      return w.status === 'active' ? w : undefined;
    });
    assert.equal(warehouse.id, created.id);

    const overview = await wb.gateway.call(readDataSilo, {}, wb.cell.as(wb.root));
    assert.deepEqual([overview.available, overview.prefix, overview.canManage, overview.canQuery, overview.databases], [true, 'acme', true, true, []]);
    const theirs = await wb.gateway.call(readDataSilo, {}, wb.cell.as(member));
    // ENG-693 (D-19): with the Warehouse kept in the Data Silo, a member with no database of their own still reads it in
    // SQL, as far as their own views of it show them.
    assert.deepEqual([theirs.canManage, theirs.canQuery], [false, true]);
    assert.match(theirs.warehouseViews ?? '', /^acme_wh_[0-9a-f]{12}$/);
    await assert.rejects(wb.gateway.call(createDataSiloDatabase, { body: { name: 'mine' } }, keyed(member)), { code: 'data_silo.not_permitted' });
  });

  test('a database is made beside the Warehouse\'s, named from the organisation\'s slug, in its vault; its maker reads and writes it in SQL', async () => {
    await assert.rejects(wb.gateway.call(createDataSiloDatabase, { body: { name: '1bad' } }, keyed()), { code: 'contract.request_invalid' });
    const made = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales', description: 'Orders by region' } }, keyed());
    sales = { id: made.id, engineName: made.engineName };
    assert.deepEqual([made.name, made.engineName, made.myAccess], ['sales', 'acme_sales', 'write']);
    await assert.rejects(wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales' } }, keyed()), { code: 'data_silo.database_exists' });

    const created = await run(wb.root, 'create table orders (id int, region varchar(20), amount decimal(12, 2), note json) duplicate key(id) distributed by hash(id) buckets 1');
    assert.equal(created.statement.status, 'succeeded', created.statement.failureMessage ?? '');
    const text = String((await engine('show create table acme_sales.orders'))[0]!['Create Table']);
    assert.match(text, new RegExp(`"storage_vault_name" = "${warehouse.dataset}"`), 'in the organisation\'s vault');
    const inserted = await run(wb.root, `insert into orders values (1, 'North', 12.50, '{"a":1}'), (2, 'South', 99999999.99, null), (3, 'North', 0.01, '"x"')`);
    assert.deepEqual([inserted.statement.status, inserted.statement.rowsAffected, inserted.result?.columns], ['succeeded', 3, []]);
    const read = await run(wb.root, 'select id, region, amount, note from orders order by id');
    assert.equal(read.statement.rowsReturned, 3);
    assert.deepEqual(read.result!.columns.map((c) => c.name), ['id', 'region', 'amount', 'note']);
    assert.deepEqual(read.result!.rows, [['1', 'North', '12.50', '{"a":1}'], ['2', 'South', '99999999.99', null], ['3', 'North', '0.01', '"x"']], 'every value as text, exactly');
    const grouped = await run(wb.root, 'select region, count(*) as n, sum(amount) as total from orders group by region qualify row_number() over (order by region) <= 2 order by region');
    assert.deepEqual(grouped.result!.rows, [['North', '2', '12.51'], ['South', '1', '99999999.99']]);

    const detail = await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: sales.id } }, wb.cell.as(wb.root));
    assert.deepEqual(detail.tables.map((t) => [t.name, t.kind, t.columns.map((c) => c.name)]), [['orders', 'table', ['id', 'region', 'amount', 'note']]]);
    assert.deepEqual(detail.access.map((a) => [a.grantee.kind, a.level]), [['membership', 'write']]);
  });

  test('read access reads and cannot write; the Warehouse\'s database and another organisation\'s are out of reach and say nothing of what they hold', async () => {
    const granted = await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: sales.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'read' } }, keyed());
    assert.equal(granted.level, 'read');
    const theirs = await wb.gateway.call(readDataSilo, {}, wb.cell.as(member));
    assert.deepEqual([theirs.canQuery, theirs.databases.map((d) => [d.name, d.myAccess])], [true, [['sales', 'read']]]);

    assert.deepEqual((await run(member, 'select count(*) from orders')).result!.rows, [['3']]);
    for (const write of [`insert into orders values (4, 'East', 1, null)`, 'create table mine (k int) duplicate key(k) distributed by hash(k) buckets 1', 'drop table orders', 'delete from orders where id = 1']) {
      const s = await run(member, write);
      assert.deepEqual(failure(s.statement), ['failed', 'data_silo.sql.write_denied'], write);
      assert.equal(s.result?.engineMessage ?? null, null, 'no engine words about what may not be done');
    }
    const answers = [];
    for (const reach of [`select * from \`${warehouse.dataset}\`.order_history`, `select * from ${OTHER}.payroll`, `select * from ${OTHER}.nothing_here`, 'select * from no_database_like_it.t', 'select * from acme_sales.no_table']) {
      const s = await run(member, reach);
      answers.push([s.statement.status, s.statement.failureCode, s.statement.failureMessage, s.result?.engineMessage ?? null]);
    }
    assert.equal(new Set(answers.map((a) => JSON.stringify(a))).size, 1, `one answer for all of them: ${JSON.stringify(answers)}`);
    assert.deepEqual(answers[0]!.slice(0, 2), ['failed', 'data_silo.sql.not_found']);
    const databases = (await run(member, 'show databases', undefined)).result!.rows.map((r) => r[0]);
    assert.ok(databases.includes('acme_sales') && !databases.includes(OTHER) && !databases.includes(warehouse.dataset), databases.join(','));
  });

  test('one statement at a time and no session hints; the engine\'s guards still hold; a table in another vault is refused', async () => {
    for (const [text, code] of [
      ['select 1; select 2', 'data_silo.one_statement'],
      ['set sql_select_limit = 99999999; select * from orders', 'data_silo.one_statement'],
      ['select 1 /* ; */', 'data_silo.semicolon_in_comment'],
      ['select /*+ SET_VAR(sql_select_limit = 99999) */ * from orders', 'data_silo.session_hint'],
      ['  ', 'data_silo.statement_empty'],
    ] as const) {
      await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: text, databaseId: sales.id } }, keyed()), { code }, text);
    }
    assert.equal((await run(wb.root, 'select \'a;b\' as x;')).result!.rows[0]![0], 'a;b', 'a semicolon in a string, and one at the end');
    assert.deepEqual(failure((await run(wb.root, `select * from orders for time as of '2026-01-01 00:00:00'`)).statement), ['failed', 'data_silo.sql.point_in_time']);
    assert.deepEqual(failure((await run(wb.root, `select embed('x')`)).statement), ['failed', 'data_silo.sql.ai_functions']);
    assert.deepEqual(failure((await run(wb.root, `create table t2 (k int) duplicate key(k) distributed by hash(k) buckets 1 properties ('storage_vault_name' = 'silo_test_other_vault')`)).statement),
      ['failed', 'data_silo.sql.vault']);
    await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: 'selec 1', databaseId: sales.id } }, keyed()),
      (e: { code?: string; message?: string }) => e.code === 'data_silo.statement_kind' && /'selec' is not one of them/.test(e.message ?? ''));
    const syntax = await run(wb.root, 'select 1 +');
    assert.deepEqual(failure(syntax.statement), ['failed', 'data_silo.sql.syntax']);
    assert.notEqual(syntax.result!.engineMessage ?? '', '', 'the engine\'s own words about the person\'s own SQL');
  });

  test('nothing outside the organisation\'s databases (ENG-696): refused by Silo, and by the engine to the person\'s own user; invalid values fail', async () => {
    const routes = [
      ['select count(*) from s3("uri" = "s3://silo-data-silo-test/x", "s3.endpoint" = "http://s3:8333", "s3.region" = "us-east-1", "s3.access_key" = "local", "s3.secret_key" = "local", "use_path_style" = "true", "format" = "csv")', 'data_silo.inline_storage'],
      ['select count(*) from s3("uri" = "s3://customer-data/orders.csv", "format" = "csv")', 'data_silo.outside_reach'],
      ['select * from http("uri" = "http://127.0.0.1:1/", "format" = "json")', 'data_silo.outside_reach'],
      ['select * from orders into outfile "s3://silo-data-silo-test/exfil/" format as csv properties ("s3.endpoint" = "http://s3:8333", "s3.access_key" = "local", "s3.secret_key" = "local")', 'data_silo.inline_storage'],
      ['select * from backends()', 'data_silo.outside_reach'],
      ['select * from `s3` /* disguised */ ("uri" = "s3://customer-data/orders.csv", "format" = "csv")', 'data_silo.outside_reach'],
    ] as const;
    // Kinds of statement Silo never runs for a person: the engine's rules do not hold these (found 22 December 2026).
    const kinds = [
      'export table orders to "s3://silo-data-silo-test/exfil2/" with s3 ("s3.endpoint" = "http://s3:8333", "s3.access_key" = "local", "s3.secret_key" = "local")',
      'load label acme_sales.l1 (data infile("s3://customer-data/orders.csv") into table orders) with s3 ("s3.endpoint" = "http://s3:8333")',
      'show frontends', 'set enable_strict_cast = false', 'use other_db',
    ];
    for (const [text, code] of routes) {
      await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: text, databaseId: sales.id } }, keyed(wb.root)), { code }, text);
    }
    for (const text of kinds) {
      await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: text, databaseId: sales.id } }, keyed(wb.root)), { code: 'data_silo.statement_kind' }, text);
    }
    // Around Silo, straight to the engine as the root member's own engine user: the engine's rule refuses every one.
    const user = (await sql('select engine_user from siloes.data_silo_engine_users where membership_id = $1', [wb.root.membershipId])).rows[0]!.engine_user as string;
    const own = await mysql.createConnection({ host: HOST, port: PORT, user, password: derivedPassword(DATA_SILO.DATA_SILO_USER_KEY, user), database: 'acme_sales' });
    const asAdmin = await mysql.createConnection({ host: HOST, port: PORT, user: 'root', password: '' });
    try {
      // The query forms, which the engine's rule holds: a second refusal behind Silo's own.
      for (const [text] of routes) await assert.rejects(own.query(text), /sql block rule: silo_person_bounds/, text);
      assert.deepEqual((await own.query('select count(*) as n from orders'))[0], [{ n: 3 }], 'their own tables are untouched');
      // Silo's own identities are not bound: the administrator's http() fails only for want of anything at that address.
      await assert.rejects(asAdmin.query('select * from http("uri" = "http://127.0.0.1:1/", "format" = "json")'), (e: Error) => !/sql block rule/.test(e.message));
    } finally {
      await own.end();
      await asAdmin.end();
    }
    const props = await engine(`show property for '${user}' like 'sql_block_rules'`);
    assert.equal(String(props[0]!['Value']), 'silo_person_bounds', 'the rule bound to the person\'s user');
    const invalid = await run(wb.root, `insert into orders values (40, 'East', cast('abc' as decimal(12, 2)), null)`);
    assert.deepEqual(failure(invalid.statement), ['failed', 'data_silo.sql.invalid_value']);
    assert.match(invalid.result!.engineMessage ?? '', /abc/);
  });

  test('materialised views (ENG-689): refreshed when their table changes or when asked, chosen by the planner, listed as views with their refresh', async () => {
    const onChange = await run(wb.root, 'create materialized view region_totals build immediate refresh auto on commit distributed by random buckets 1 as select region, sum(amount) as total from orders group by region');
    assert.equal(onChange.statement.status, 'succeeded', onChange.statement.failureMessage ?? '');
    const manual = await run(wb.root, 'create materialized view region_counts build immediate refresh auto on manual distributed by random buckets 1 as select region, count(*) as n from orders group by region');
    assert.equal(manual.statement.status, 'succeeded', manual.statement.failureMessage ?? '');
    const counts = async (view: string) => (await run(wb.root, `select region, ${view === 'region_totals' ? 'cast(total as string)' : 'n'} from ${view} order by region`)).result!.rows;
    await until('the views to be built', async () => ((await counts('region_counts')).length === 2 ? true : undefined), 60_000);

    await run(wb.root, `insert into orders values (50, 'West', 5.00, null)`);
    await until('the view refreshed when its table changed', async () => ((await counts('region_totals')).some((r) => r[0] === 'West') ? true : undefined), 60_000);
    assert.equal((await counts('region_counts')).some((r) => r[0] === 'West'), false, 'refreshed only when asked');
    const refreshed = await run(wb.root, 'refresh materialized view region_counts auto');
    assert.equal(refreshed.statement.status, 'succeeded', refreshed.statement.failureMessage ?? '');
    await until('the view refreshed when asked', async () => ((await counts('region_counts')).some((r) => r[0] === 'West') ? true : undefined), 60_000);

    const plan = await run(wb.root, 'explain select region, sum(amount) from orders group by region');
    assert.match(plan.result!.rows.map((r) => r[0]).join('\n'), /region_totals/, 'the planner answers from the view');

    const paused = await run(wb.root, 'pause materialized view job on region_counts');
    assert.equal(paused.statement.status, 'succeeded', paused.statement.failureMessage ?? '');
    const detail = await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: sales.id } }, wb.cell.as(wb.root));
    const byName = new Map(detail.tables.map((t) => [t.name, t]));
    assert.deepEqual([byName.get('region_totals')?.kind, byName.get('region_totals')?.refresh?.when], ['materialized_view', 'on_change']);
    assert.deepEqual([byName.get('region_counts')?.kind, byName.get('region_counts')?.refresh?.when], ['materialized_view', 'manual']);
    assert.equal(byName.get('orders')?.kind, 'table');
    assert.ok(['succeeded', 'running'].includes(byName.get('region_counts')!.refresh!.last));
    const resumed = await run(wb.root, 'resume materialized view job on region_counts');
    assert.equal(resumed.statement.status, 'succeeded', resumed.statement.failureMessage ?? '');
    // The orders as the tests after this one count them.
    assert.equal((await run(wb.root, 'delete from orders where id = 50')).statement.status, 'succeeded');
  });

  test('a view may read another of the organisation\'s databases on its maker\'s rights (ENG-701, D-17): its readers need only its own; it goes once its maker may not read the other', async () => {
    const ledger = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'ledger' } }, keyed());
    const inLedger = await run(wb.root, 'create table entries (k int, salary int) duplicate key(k) distributed by hash(k) buckets 1', ledger.id);
    assert.equal(inLedger.statement.status, 'succeeded', inLedger.statement.failureMessage ?? '');
    await run(wb.root, 'insert into entries values (1, 50), (2, 60)', ledger.id);
    const objects = async () => (await engine(`select table_name from information_schema.tables where table_schema = 'acme_sales' order by table_name`)).map((r) => String(Object.values(r)[0]));
    const kept = async () => (await sql('select name, kind, reads, removed_reason from siloes.data_silo_views order by made_at, name')).rows as
      { name: string; kind: string; reads: string[]; removed_reason: string | null }[];

    // Kept, on the maker's rights: they may read both databases.
    for (const text of [
      'create view pay as select k, salary from acme_ledger.entries',
      'create view pay_joined as select o.id, e.salary from orders o join acme_ledger.entries e on e.k = o.id',
      'create materialized view pay_mv build immediate refresh auto on manual distributed by random buckets 1 as select k, salary from acme_ledger.entries',
    ]) {
      const made = await run(wb.root, text);
      assert.equal(made.statement.status, 'succeeded', `${text}: ${made.statement.failureMessage ?? ''}`);
    }
    assert.deepEqual((await kept()).map((v) => [v.name, v.kind, v.reads, v.removed_reason]), [
      ['pay', 'view', [ledger.id], null], ['pay_joined', 'view', [ledger.id], null], ['pay_mv', 'materialized_view', [ledger.id], null],
    ]);
    // A reader of the view's own database reads it, though not the other database itself.
    const read = await run(member, 'select count(*) from pay');
    assert.deepEqual([read.statement.status, read.result?.rows], ['succeeded', [['2']]], read.statement.failureMessage ?? '');
    assert.equal((await run(member, 'select count(*) from acme_ledger.entries')).statement.status, 'failed');
    // A view over a database its maker may not read (another organisation's) is never kept.
    const peek = await run(wb.root, `create view peek as select * from ${OTHER}.payroll`);
    assert.equal(peek.statement.status, 'failed');
    assert.ok(!(await objects()).includes('peek'));

    // The maker's access to the ledger taken away: the views reading it go at once, recorded with why.
    const grants = (await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: ledger.id } }, wb.cell.as(wb.root))).access;
    const mine = grants.find((a) => a.grantee.kind === 'membership' && a.grantee.membershipId === wb.root.membershipId)!;
    await wb.gateway.call(revokeDataSiloAccess, { params: { databaseId: ledger.id, accessId: mine.id } }, keyed());
    const now = await objects();
    assert.ok(!now.includes('pay') && !now.includes('pay_joined') && !now.includes('pay_mv'), 'gone from the engine');
    assert.deepEqual((await kept()).map((v) => [v.name, v.removed_reason]), [['pay', 'maker_lost_access'], ['pay_joined', 'maker_lost_access'], ['pay_mv', 'maker_lost_access']]);
    const told = (await wb.cell.migrate.query(`select count(*)::int as n from platform.outbox where organisation_id = $1 and payload->>'event' = 'data_silo_view_removed'`, [wb.cell.org])).rows[0].n;
    assert.equal(told, 3);
    await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: ledger.id }, body: { confirmName: 'ledger' } }, keyed());
  });

  test('a materialised view refreshes in the organisation\'s share of compute (ENG-699), whatever group it is made or changed to name', async () => {
    // The organisation's workload group, as recorded (D-20: its plan's in this shared cell).
    const group = String((await sql('select data_silo_group from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0]!['data_silo_group']);
    const groupOf = async (name: string) => refreshGroupOf(String((await engine(`select MvProperties as p from mv_infos('database' = 'acme_sales') where Name = '${name}'`))[0]?.['p'] ?? ''));
    const made = async (text: string) => {
      const done = await run(wb.root, text);
      assert.equal(done.statement.status, 'succeeded', `${text}: ${done.statement.failureMessage ?? ''}`);
    };
    await made('create materialized view held_plain build immediate refresh auto on manual distributed by random buckets 1 as select region, count(*) as n from orders group by region');
    await made(`create materialized view held_normal build immediate refresh auto on manual distributed by random buckets 1 properties ('workload_group' = 'normal') as select region, sum(amount) as total from orders group by region`);
    assert.equal(await groupOf('held_plain'), group, 'made naming none');
    assert.equal(await groupOf('held_normal'), group, 'made naming the engine\'s own');
    assert.equal(await groupOf('region_counts'), group, 'one made before, in a database the person writes');
    await made(`alter materialized view held_plain set ('workload_group' = 'normal')`);
    assert.equal(await groupOf('held_plain'), group, 'changed to the engine\'s own');
    await made(`alter materialized view held_plain set ('workload_group' = '')`);
    assert.equal(await groupOf('held_plain'), group, 'changed to none');

    // Its refresh runs there: a policy in the organisation's group that cancels anything past 1 ms cancels the refresh,
    // asked by the engine's admin. The engine sends its policies to the backends every publish interval, so a new one
    // is asked until it acts, and one dropped is waited out before the next statement runs in the group.
    const publishMs = Number((await engine(`admin show frontend config like 'publish_topic_info_interval_ms'`))[0]?.['Value'] ?? 30_000);
    await engine(`drop workload policy if exists p699_check`);
    await engine(`create workload policy p699_check conditions(query_time > 1) actions(cancel_query) properties('workload_group' = '${ENGINE_COMPUTE_GROUP}.${group}', 'enabled' = 'true')`);
    try {
      const lastTask = async () => (await engine(`select TaskId, Status, ErrorMsg from tasks('type' = 'mv') where MvDatabaseName = 'acme_sales' and MvName = 'held_plain' order by CreateTime desc limit 1`))[0];
      const cancelled = await until('a refresh cancelled by the group\'s policy', async () => {
        const before = String((await lastTask())?.['TaskId'] ?? '');
        await engine('refresh materialized view acme_sales.held_plain complete');
        const task = await until('the refresh to end', async () => {
          const t = await lastTask();
          return t !== undefined && String(t['TaskId']) !== before && ['SUCCESS', 'FAILED', 'CANCELED'].includes(String(t['Status'])) ? t : undefined;
        }, 60_000);
        return String(task['Status']) === 'FAILED' ? task : undefined;
      }, 90_000);
      assert.match(String(cancelled['ErrorMsg']), /cancelled by workload policy: p699_check/);
    } finally {
      await engine(`drop workload policy if exists p699_check`);
      await new Promise((resolve) => setTimeout(resolve, publishMs + 5_000));
    }
    for (const text of ['drop materialized view held_plain', 'drop materialized view held_normal']) assert.equal((await run(wb.root, text)).statement.status, 'succeeded', text);
  });

  test('in a shared cell the organisation runs in its plan\'s group; staff give it its own and take it away, its people and views moving with it (ENG-692, D-20)', async () => {
    const project = async () => (await sql('select data_silo_database as db, data_silo_group as g from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org])).rows[0] as { db: string; g: string };
    const defaultOf = async (user: string) => String((await engine(`show property for '${user}' like 'default_workload_group'`))[0]?.['Value'] ?? '');
    const groupOf = async (name: string) => refreshGroupOf(String((await engine(`select MvProperties as p from mv_infos('database' = 'acme_sales') where Name = '${name}'`))[0]?.['p'] ?? ''));
    const groups = async () => (await engine('select name from information_schema.workload_groups')).map((r) => String(r['name']));
    const { db } = await project();
    assert.equal((await project()).g, 'ds_plan_pilot', 'no entitlement here: a pilot\'s, shared');
    assert.equal(await defaultOf(db), 'ds_plan_pilot');
    const person = personUserOf(wb.root.membershipId);
    assert.equal(await defaultOf(person), 'ds_plan_pilot');
    assert.equal((await run(wb.root, 'create materialized view moved_mv build immediate refresh complete on manual distributed by hash(region) buckets 1 as select region, count(*) as n from orders group by region')).statement.status, 'succeeded');
    assert.equal(await groupOf('moved_mv'), 'ds_plan_pilot');

    const operator = uuidv7();
    await wb.cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, 'Ops', 'sc', true, false, 'active')`, [operator, `sub-${operator}`]);
    const staff = wb.cell.client('admin-portal');
    const asStaff = { request: { organisationId: wb.cell.org, operatorId: operator }, correlationId: uuidv7() };
    await assert.rejects(staff.call(setDataSiloOwnGroup, { body: { own: true, reason: 'x' } }, { request: { organisationId: wb.cell.org }, correlationId: uuidv7() }),
      { code: 'data_silo.staff_required' });
    const own = await staff.call(setDataSiloOwnGroup, { body: { own: true, reason: 'large customer, contract SILO-CT-0042' } }, asStaff);
    assert.deepEqual(own, { group: db, own: true });
    assert.deepEqual([(await project()).g, await defaultOf(db), await defaultOf(person), await groupOf('moved_mv')], [db, db, db, db], 'the organisation, its people and its views moved');
    assert.ok((await groups()).includes(db));
    // Back to its plan's: its own group goes.
    const back = await staff.call(setDataSiloOwnGroup, { body: { own: false, reason: 'contract ended' } }, asStaff);
    assert.deepEqual(back, { group: 'ds_plan_pilot', own: false });
    assert.deepEqual([(await project()).g, await defaultOf(db), await defaultOf(person), await groupOf('moved_mv')], ['ds_plan_pilot', 'ds_plan_pilot', 'ds_plan_pilot', 'ds_plan_pilot']);
    assert.ok(!(await groups()).includes(db), 'its own group dropped');
    const moved = (await sql(`select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'data_silo_group_moved' order by created_at, id`,
      [wb.cell.org])).rows.map((r) => r.detail as { from: string; to: string });
    assert.deepEqual(moved.map((m) => [m.from, m.to]), [['pilot', 'own'], ['own', 'pilot']]);
    await run(wb.root, 'drop materialized view moved_mv on orders');
  });

  test('the SQL surface (ENG-694): what works through the page, and what does not, said with what to write instead', async () => {
    const ok = async (text: string) => {
      const done = await run(wb.root, text);
      assert.equal(done.statement.status, 'succeeded', `${text}: ${done.statement.failureMessage ?? ''} ${done.result?.engineMessage ?? ''}`);
      return done.result!.rows;
    };
    await ok(`create table surface (id int, region varchar(20), quarter varchar(2), amount decimal(12, 2), note string, doc json, place varchar(100)) unique key(id) distributed by hash(id) buckets 1`);
    await ok(`insert into surface values (1, 'North', 'Q1', 10, 'fast delivery and good price', '{"a": {"b": [1, 2]}}', 'POINT(-0.1276 51.5072)'), (2, 'North', 'Q2', 20, 'slow delivery', '{"a": {"b": [3]}}', 'POINT(-2.2426 53.4808)'), (3, 'South', 'Q1', 5, 'good price', null, 'POINT(-1.8904 52.4862)')`);
    assert.deepEqual(await ok('select id from surface qualify row_number() over (partition by region order by amount desc) = 1 order by id'), [['2'], ['3']]);
    assert.equal((await ok('select region, quarter, sum(amount) from surface group by grouping sets ((region), (quarter), ())')).length, 5);
    assert.deepEqual(await ok(`select region, sum(case when quarter = 'Q1' then amount end), sum(case when quarter = 'Q2' then amount end) from surface group by region order by region`),
      [['North', '10.00', '20.00'], ['South', '5.00', null]], 'a pivot written as conditional sums');
    assert.deepEqual(await ok(`select id, e from surface lateral view explode_json_array_int(json_extract(doc, '$.a.b')) t as e order by id, e`), [['1', '1'], ['1', '2'], ['2', '3']]);
    assert.deepEqual(await ok(`select cast(cast('{"a":{"b":"x"}}' as variant)['a']['b'] as string)`), [['x']]);
    assert.deepEqual(await ok(`select st_contains(st_polygon('POLYGON ((-3 50, 0 50, 0 54, -3 54, -3 50))'), st_geometryfromtext(place)) from surface where id = 3`), [['1']]);
    await ok(`create index surface_note on surface (note) using inverted properties ("parser" = "english")`);
    assert.deepEqual(await ok(`select id from surface where note match_any 'price' order by id`), [['1'], ['3']]);
    assert.deepEqual(await ok('with recursive n(x) as (select cast(1 as int) union all select cast(x + 1 as int) from n where x < 5) select sum(x) from n'), [['15']]);
    await ok(`merge into surface t using (select 3 as id, 7.50 as amount) s on t.id = s.id when matched then update set amount = s.amount`);
    assert.deepEqual(await ok('select cast(amount as string) from surface where id = 3'), [['7.50']]);

    const refused = async (text: string, code: string) => {
      const done = await run(wb.root, text);
      assert.deepEqual([done.statement.status, done.statement.failureCode], ['failed', code], text);
      return done.statement.failureMessage ?? '';
    };
    assert.match(await refused(`select * from (select region, quarter, amount from surface) pivot (sum(amount) for quarter in ('Q1', 'Q2'))`, 'data_silo.sql.pivot'), /sum\(case when/);
    assert.match(await refused(`update orders set amount = 1 where id = 1`, 'data_silo.sql.unique_key_only'), /unique key/);
    await refused(`select st_buffer(st_point(0, 0), 1)`, 'data_silo.sql.no_function');
    // D-15: made from the page, by Silo, never in SQL.
    await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: 'create function f(int) returns int properties ("type" = "PYTHON_UDF")', databaseId: sales.id } }, keyed()),
      { code: 'data_silo.function_from_page' });
    await ok('drop table surface');
  });

  test('alias functions (ENG-694, D-15): made by Silo for a person who may write, from a body it reads again; called by whoever may read', async () => {
    const make = (body: string, name = 'add_tax', who: Signed = wb.root) => wb.gateway.call(createDataSiloFunction, {
      params: { databaseId: sales.id }, body: { name, parameters: [{ name: 'x', type: 'decimal' }], body },
    }, wb.cell.as(who));
    const made = await make('round(x * 1.2, 2)');
    assert.deepEqual([made.name, made.parameters, made.body], ['add_tax', [{ name: 'x', type: 'decimal' }], 'round(x * 1.2, 2)']);
    // Read access calls it, and sees it with its body; it cannot make one.
    const called = await run(member, 'select add_tax(10.00) as taxed');
    assert.equal(called.statement.status, 'succeeded', called.statement.failureMessage ?? '');
    assert.equal(called.result!.rows[0]![0], '12.00');
    const detail = await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: sales.id } }, wb.cell.as(member));
    assert.deepEqual(detail.functions.map((f) => [f.name, f.body]), [['add_tax', 'round(x * 1.2, 2)']]);
    await assert.rejects(make('abs(x)', 'mine', member), { code: 'data_silo.function_write_denied' });
    // Refused in words: before the engine, and by it.
    await assert.rejects(make('x + 1000', 'plus'), { code: 'data_silo.function_body' });
    await assert.rejects(make('abs((select max(amount) from orders))', 'peek'), { code: 'data_silo.function_body' });
    await assert.rejects(make(`abs(x); drop database ${sales.engineName}`, 'bad'), { code: 'data_silo.function_body' });
    await assert.rejects(make('no_such_function(x)', 'unknown'), { code: 'data_silo.function_refused' });
    await assert.rejects(make('abs(x)'), { code: 'data_silo.function_exists' });
    assert.deepEqual((await engine(`show functions from ${sales.engineName}`)).map((r) => Object.values(r)[0]), ['add_tax'], 'nothing refused was left behind');
    // Quoted text reaches the engine exactly.
    const quoted = await wb.gateway.call(createDataSiloFunction, {
      params: { databaseId: sales.id }, body: { name: 'label', parameters: [{ name: 'r', type: 'string' }], body: `concat(r, ' it''s "ok"')` },
    }, wb.cell.as(wb.root));
    assert.equal((await run(wb.root, "select label('a') as l")).result!.rows[0]![0], 'a it\'s "ok"');
    await assert.rejects(wb.gateway.call(createDataSiloFunction, {
      params: { databaseId: sales.id }, body: { name: 'slash', parameters: [{ name: 'r', type: 'string' }], body: String.raw`concat(r, '\')` },
    }, wb.cell.as(wb.root)), { code: 'data_silo.function_body' });
    // Removed by someone who may write: gone from the engine and the page.
    await wb.gateway.call(removeDataSiloFunction, { params: { databaseId: sales.id, functionId: made.id } }, wb.cell.as(wb.root));
    await wb.gateway.call(removeDataSiloFunction, { params: { databaseId: sales.id, functionId: quoted.id } }, wb.cell.as(wb.root));
    assert.deepEqual(await engine(`show functions from ${sales.engineName}`), []);
    assert.deepEqual((await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: sales.id } }, wb.cell.as(wb.root))).functions, []);
  });

  test('scheduled SQL (ENG-689, D-9): a Cron runs its statement as its owner, its rows its answer, and reports them as CSV in Files', async () => {
    const sqlText = "select id, amount from orders where region = 'North' order by id";
    const body = (over: Record<string, unknown> = {}) => ({
      name: `North orders ${uuidv7().slice(-6)}`, subject: { dataSilo: { databaseId: sales.id, sql: sqlText } }, trigger: { schedule: '0 6 * * *' },
      condition: { kind: 'result' as const, operator: 'returned_rows' as const }, actions: [{ kind: 'report' as const, format: 'csv' as const }], ...over,
    });
    const made = await wb.gateway.call(createCron, { body: body() as never }, keyed());
    assert.deepEqual(made.dataSilo, { databaseId: sales.id, sql: sqlText });
    // Refused as it is made: two statements; a figure, which SQL's rows have none of; a mutation.
    await assert.rejects(wb.gateway.call(createCron, { body: body({ subject: { dataSilo: { databaseId: sales.id, sql: 'select 1; select 2' } } }) as never }, keyed()),
      { code: 'data_silo.one_statement' });
    await assert.rejects(wb.gateway.call(createCron, { body: body({ condition: { kind: 'value', operator: 'above', figure: { measure: 'n' }, threshold: 1 } }) as never }, keyed()),
      { code: 'scheduler.data_silo_conditions' });

    const started = await wb.gateway.call(runCronNow, { params: { cronId: made.id } }, keyed());
    assert.equal(started.skipped, null);
    const done = await until('the Cron run', async () => {
      const runs = (await wb.gateway.call(listCronRuns, { params: { cronId: made.id }, query: { limit: 10 } }, wb.cell.as(wb.root))).runs;
      const run = runs.find((r) => r.id === started.runId);
      return run !== undefined && run.status !== 'running' ? run : undefined;
    }, 120_000);
    assert.deepEqual([done.status, done.conditionOutcome, done.error], ['completed', 'met', null], JSON.stringify(done));
    assert.deepEqual(done.actions.map((a) => [a.kind, a.outcome]), [['report', 'succeeded']]);
    // Run as its owner, in their own history, marked as the Cron's.
    const mine = (await wb.gateway.call(listDataSiloStatements, { query: { limit: 100 } }, wb.cell.as(wb.root))).statements;
    assert.equal(mine.find((x) => x.automationRunId === started.runId)?.sql, sqlText);
    // Its report: the rows as CSV in Files.
    const north = Number((await engine(`select count(*) as n from acme_sales.orders where region = 'North'`))[0]!['n']);
    const file = (await sql('select content_type, name from files.files where id = $1', [done.actions[0]!.fileId])).rows[0] as { content_type: string; name: string };
    assert.equal(file.content_type, 'text/csv');
    assert.equal(done.actions[0]!.resultCounts?.['rows'], north);
  });

  test('rows stop at the cap and say so; a running statement is cancelled; history is the person\'s own', async () => {
    const many = await run(wb.root, `select number from numbers('number' = '10050')`);
    assert.deepEqual([many.statement.status, many.statement.rowsReturned, many.statement.truncated, many.result!.rows.length], ['succeeded', 10_000, true, 10_000]);

    const started = await wb.gateway.call(runDataSiloStatement, { body: { sql: `select count(*) from numbers('number' = '900000000000') a` } }, keyed());
    await until('the statement to be running', async () => {
      const s = (await wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, wb.cell.as(wb.root))).statement;
      return s.status === 'running' ? s : undefined;
    }, 30_000);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const at = Date.now();
    await wb.gateway.call(cancelDataSiloStatement, { params: { statementId: started.id } }, keyed());
    const ended = await until('the statement to end', async () => {
      const s = (await wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, wb.cell.as(wb.root))).statement;
      return FINISHED.has(s.status) ? s : undefined;
    }, 30_000);
    assert.equal(ended.status, 'cancelled');
    assert.ok(Date.now() - at < 10_000, 'stopped on the engine, not at the job\'s next look');

    const mine = await wb.gateway.call(listDataSiloStatements, { query: { limit: 100 } }, wb.cell.as(member));
    assert.ok(mine.statements.length > 0 && mine.statements.every((s) => !s.sql.includes('numbers(')), 'only their own');
    await assert.rejects(wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, wb.cell.as(member)), { code: 'data_silo.statement_not_found' });
  });

  test('each statement\'s time goes to metering; once the compute allowance is used new statements are refused until it is raised (ENG-692)', async () => {
    // What ran above, the cancelled one included, went to metering through the outbox with how long it ran in the engine.
    const sent = (await wb.cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and event = 'data_silo_compute_used'`, [wb.cell.org])).rows
      .map((r) => r.payload as { kind: string; elapsedMs: number; membershipId: string });
    assert.ok(sent.length > 0 && sent.every((p) => p.kind === 'statement' && p.elapsedMs > 0), 'each run that reached the engine is sent');
    assert.ok(sent.some((p) => p.elapsedMs >= 1_000), 'the statement cancelled after a second counts the second it ran');

    // As metering records it: the starting three hours used, and no allowance from the contract yet.
    await sql(`insert into billing.compute_usage (id, organisation_id, kind, source_id, membership_id, elapsed_ms, started_at, finished_at)
      values ($1, $2, 'load', $3, $4, 10800000, now() - interval '3 hours', now())`, [uuidv7(), wb.cell.org, uuidv7(), wb.root.membershipId]);
    await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: 'select 1', databaseId: sales.id } }, keyed()),
      (e: { code?: string; message?: string }) => e.code === 'data_silo.compute_used'
        && /used its Data Silo compute included before your contract's allowance is recorded/.test(e.message ?? '')
        && /start again when Silo raises your allowance/.test(e.message ?? ''));
    // Silo staff record the contract's: work starts again.
    const operator = uuidv7();
    await wb.cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, 'Ops', 'sc', true, false, 'active')`, [operator, `sub-${operator}`]);
    await wb.cell.migrate.query(`insert into billing.compute_allowances (id, organisation_id, allowance_seconds, period, effective_from, contract_reference, reason, set_by)
      values ($1, $2, 360000, 'month', now()::date, 'SILO-CT-0042', 'signed contract', $3)`, [uuidv7(), wb.cell.org, operator]);
    assert.equal((await run(wb.root, 'select 1')).statement.status, 'succeeded');
  });

  test('an export runs while the compute allowance is used (ENG-703): every table as Parquet with its schema, for the person who asked', async () => {
    // Used again: far past the month's allowance. Statements are refused; an export is not.
    await sql(`insert into billing.compute_usage (id, organisation_id, kind, source_id, membership_id, elapsed_ms, started_at, finished_at)
      values ($1, $2, 'statement', $3, $4, 999999000, now() - interval '1 hour', now())`, [uuidv7(), wb.cell.org, uuidv7(), wb.root.membershipId]);
    await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: 'select 1', databaseId: sales.id } }, keyed()), { code: 'data_silo.compute_used' });
    const exported = async (who: Signed, body: { databaseId?: string }): Promise<DataSiloExportView> => {
      const started = await wb.gateway.call(startDataSiloExport, { body }, keyed(who));
      return until('the export', async () => {
        const e = await wb.gateway.call(readDataSiloExport, { params: { exportId: started.id } }, wb.cell.as(who));
        return FINISHED.has(e.status) ? e : undefined;
      }, 120_000);
    };
    const done = await exported(wb.root, { databaseId: sales.id });
    assert.equal(done.status, 'succeeded', done.failureMessage ?? '');
    const tables = (await engine(`select table_name from information_schema.tables where table_schema = '${sales.engineName}' and table_type = 'BASE TABLE'`))
      .map((r) => String(r['table_name'])).sort();
    assert.deepEqual([...new Set(done.files.map((f) => f.table))].sort(), tables, 'every table, and no view');

    // Each file read in pieces through the gateway, and checked against its SHA-256.
    const download = async (file: 'schema' | number): Promise<Buffer> => {
      const parts: Buffer[] = [];
      let offset = 0;
      let total = 0;
      let sha = '';
      do {
        const r = await wb.gateway.call(downloadDataSiloExport, { params: { exportId: done.id }, query: { file, offset, length: 4096 } }, wb.cell.as(wb.root));
        const piece = Buffer.from(r.content, 'base64');
        parts.push(piece);
        offset += piece.length;
        total = r.totalBytes;
        sha = r.sha256;
      } while (offset < total);
      const whole = Buffer.concat(parts);
      assert.equal(createHash('sha256').update(whole).digest('hex'), sha);
      return whole;
    };
    const orders = done.files.find((f) => f.table === 'orders')!;
    const bytes = await download(orders.index);
    const rows = await parquetReadObjects({ file: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }) as Record<string, unknown>[];
    const count = Number((await engine(`select count(*) as n from ${sales.engineName}.orders`))[0]!['n']);
    assert.equal(rows.length, count, 'every row');
    const south = rows.find((r) => r['region'] === 'South')!;
    assert.deepEqual([south['id'], south['amount']], [2n, '99999999.99'], 'whole numbers as such; a decimal as the engine\'s own text, exact');
    const schema = JSON.parse((await download('schema')).toString('utf8')) as { tables: Record<string, { columns: { name: string; type: string }[]; rows: number }> };
    assert.equal(schema.tables['orders']!.rows, count);
    assert.match(schema.tables['orders']!.columns.find((c) => c.name === 'amount')!.type, /decimal/i);

    // Only the person who asked sees it.
    await assert.rejects(wb.gateway.call(readDataSiloExport, { params: { exportId: done.id } }, wb.cell.as(member)), { code: 'data_silo.export_not_found' });
    await assert.rejects(wb.gateway.call(downloadDataSiloExport, { params: { exportId: done.id }, query: { file: 'schema' } }, wb.cell.as(member)), { code: 'data_silo.export_not_found' });
    // The Warehouse: for someone who manages its Silo, not for the member.
    await assert.rejects(wb.gateway.call(startDataSiloExport, { body: {} }, keyed(member)), { code: 'data_silo.export_not_permitted' });
    const whole = await exported(wb.root, {});
    assert.equal(whole.status, 'succeeded', whole.failureMessage ?? '');
    const kept = (await sql('select table_name from siloes.warehouse_tables where dropped_at is null')).rows.map((r) => String(r.table_name)).sort();
    assert.deepEqual([...new Set(whole.files.map((f) => f.table)), ...whole.leftOut.map((l) => l.table)].sort(), kept, 'each of its tables exported, or left out and named');

    // Raised again, for what follows.
    const operator = uuidv7();
    await wb.cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, 'Ops', 'sc', true, false, 'active')`, [operator, `sub-${operator}`]);
    await wb.cell.migrate.query(`insert into billing.compute_allowances (id, organisation_id, allowance_seconds, period, effective_from, contract_reference, reason, set_by)
      values ($1, $2, 1000000000, 'month', now()::date, 'SILO-CT-0042 amendment 1', 'approved increase', $3)`, [uuidv7(), wb.cell.org, operator]);
  });

  test('access taken away ends at once, even for the engine user\'s open session; a team or everyone may be given it', async () => {
    const live = (await wb.gateway.call(readDataSiloDatabase, { params: { databaseId: sales.id } }, wb.cell.as(wb.root))).access;
    const theirs = live.find((a) => a.grantee.kind === 'membership' && a.grantee.membershipId === member.membershipId)!;
    await wb.gateway.call(revokeDataSiloAccess, { params: { databaseId: sales.id, accessId: theirs.id } }, keyed());
    const user = (await sql('select engine_user from siloes.data_silo_engine_users where membership_id = $1', [member.membershipId])).rows[0]!.engine_user as string;
    assert.equal(String((await engine(`show grants for '${user}'@'%'`))[0]!['Roles']), '', 'their roles revoked in the engine at once');
    await assert.rejects(wb.gateway.call(runDataSiloStatement, { body: { sql: 'select 1', databaseId: sales.id } }, keyed(member)), { code: 'data_silo.database_not_found' });

    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: sales.id }, body: { grantee: { kind: 'organisation' }, level: 'read' } }, keyed());
    assert.deepEqual((await run(member, 'select count(*) from orders')).result!.rows, [['3']], 'everyone in the organisation');
  });

  test('the meter counts the organisation\'s own databases with the Warehouse\'s', async () => {
    // The engine refreshes tablet sizes every tablet_stat_update_interval_second (60 s by default).
    const own = await until('the engine to size the database\'s tablets', async () => {
      const bytes = await billableBytes(doris, { database: 'acme_sales' });
      return bytes > 0n ? bytes : undefined;
    }, 150_000);
    const expected = own + await billableBytes(doris, { database: warehouse.dataset });
    await until('a Data Silo measurement counting both', async () => {
      const { rows } = await sql(`select payload from platform.outbox where event = 'storage_measured' and payload->>'store' = 'data_silo'
        and payload->>'siloId' = $1 order by id desc limit 1`, [warehouse.siloId]);
      const payload = rows[0]?.payload as { bytesHeld: string } | undefined;
      return payload !== undefined && payload.bytesHeld === String(expected) ? payload : undefined;
    }, 60_000);
  });

  test('dropping a database takes its name typed again; its bytes and roles go; the Warehouse\'s purge leaves the rest until the last is dropped', async () => {
    const ops = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'ops' } }, keyed());
    await assert.rejects(wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: ops.id }, body: { confirmName: 'sales' } }, keyed()), { code: 'data_silo.confirm_name' });
    const dropped = await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: ops.id }, body: { confirmName: 'ops' } }, keyed());
    assert.equal(dropped.status, 'dropped');
    assert.equal((await engine(`show databases like 'acme_ops'`)).length, 0);
    const roles = (await engine('show roles')).map((r) => String(r['Name'] ?? Object.values(r)[0]));
    assert.ok(!roles.some((r) => r.endsWith(ops.id.replaceAll('-', '').slice(-20))), 'its roles gone');

    await wb.cell.client('siloes-capture').call(purgeWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root));
    assert.equal((await engine(`show databases like '${warehouse.dataset}'`)).length, 0, 'the Warehouse\'s database gone');
    assert.deepEqual((await run(wb.root, 'select count(*) from orders')).result!.rows, [['3']], 'the organisation\'s own database stays usable');

    await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: sales.id }, body: { confirmName: 'sales' } }, keyed());
    const users = (await sql('select engine_user, dropped_at from siloes.data_silo_engine_users')).rows as { engine_user: string; dropped_at: string | null }[];
    assert.ok(users.length >= 2 && users.every((u) => u.dropped_at !== null), 'every person\'s engine user dropped');
    for (const u of users) assert.equal((await engine(`select user from mysql.user where user = '${u.engine_user}'`)).length, 0);
    const after = await wb.gateway.call(readDataSilo, {}, wb.cell.as(wb.root));
    assert.deepEqual(after.databases, []);
  });
});
