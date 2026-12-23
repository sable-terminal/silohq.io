// The Data Silo's SQL page in a real browser (ENG-687; Data Silo 13.1), on the real engine (npm run datasilo:up; skipped
// when it is not running). The organisation's Warehouse is kept in a Data Silo, set up as provisioning leaves it. Its
// super admin makes a database from the page, runs a script statement by statement (a table made, rows written, rows
// read back exactly), sees a statement that names a table beyond their access answered in plain words, and finds
// their statements in their history. No script or style is blocked.
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createDataSiloEngine, type DataSiloEngine } from '../../server/src/infra/doris.infra.ts';
import { createPolarisAdapter } from '../../server/src/infra/polaris.infra.ts';
import { createRequire } from 'node:module';
import { changeConnectionStatus, createConnection as createSourceConnection } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWarehouseAccessService } from '../../server/src/routes/warehouse-access/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { ensureOrganisationAccess, removeOrganisationAccess } from '../../server/src/services/warehouse-schema/dataSiloStore.service.ts';
import { createDatabase, createVault, dropDatabase } from '../../server/src/services/warehouse-schema/generator/doris.generator.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { login } from '../../server/src/contracts/auth/session.contract.ts';
import { acceptDataSiloShare, createDataSiloDatabase, offerDataSiloShare, readDataSiloStatement, runDataSiloStatement } from '../../server/src/contracts/warehouse/dataSilo.contract.ts';
import { provisionOrganisation } from '../../server/src/db/scripts/provision.script.ts';
import { withTransaction } from '../../server/src/infra/postgres.infra.ts';
import { CELL_ID } from '../../server/tests/db/fixtures.helper.ts';
import { inTx, uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, doc, PASSWORD, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { createMemoryStore } from '../../server/tests/services/memoryStore.helper.ts';
import { connectTool } from '../../server/tests/services/tools.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
const S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';
const BUCKET = 'silo-data-silo-test';
const USER_KEY = 'local-only-key-for-the-data-silo-users-0001';
const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: USER_KEY,
};

const reachable = await new Promise<boolean>((resolve) => {
  const socket = createConnection({ host: HOST, port: PORT }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});

// ENG-688 (D-1): a Kafka broker for the stream (npm run streams:up); its test is skipped without one.
const BROKER = process.env['KAFKA_TEST_BROKER'] ?? '127.0.0.1:59092';
const kafkaUp = await new Promise<boolean>((resolve) => {
  const socket = createConnection({ host: BROKER.split(':')[0]!, port: Number(BROKER.split(':')[1]) }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});

const catalogUp = await fetch('http://127.0.0.1:58182/q/health/ready', { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);

let cell: ConnectCell;
let engine: DataSiloEngine;
let browser: Browser;
let origin: string;
let page: Page;
let database: string;
/** ENG-693: the port Silo's proxy for people's own tools listens on. */
let toolsPort = 0;
/** Other organisations' Data Silo databases made here, removed after. */
const others: string[] = [];
const problems: string[] = [];

const sql = (text: string, values: unknown[] = []) => inTx(cell.app, { orgId: cell.org }, () => cell.app.query(text, values));

describe('the Data Silo\'s SQL page in a browser (ENG-687)', { skip: skip || (reachable ? false : `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)`) }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', ...DATA_SILO });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    // ENG-688 (D-1): a stream reads its topic through connect-runtime and the credential service: started first, so
    // warehouse-access knows where it is.
    await cell.start(createConnectRuntimeService({}), 'connect-runtime', 'test_app');
    // ENG-688: uploads wait in object storage until loaded (in memory here); loads go to the engine's HTTP port.
    await cell.start(createWarehouseAccessService({
      schedule: false, store: createMemoryStore(), filesBucket: 'silo-test-files', toolsProxy: { port: 0, onListening: (port) => { toolsPort = port; } },
    }), 'warehouse-access', 'test_app',
      { ...DATA_SILO, DATA_SILO_HTTP_PORT: process.env['DATA_SILO_TEST_HTTP_PORT'] ?? '58030', DATA_SILO_LOAD_REDIRECT: 'public',
        // ENG-690: the cell's Iceberg catalog, where it is running (npm run datasilo:up).
        ...(catalogUp ? { DATA_SILO_CATALOG_URI: 'http://127.0.0.1:58181', DATA_SILO_CATALOG_ENGINE_URI: 'http://datasilo-catalog:8181', DATA_SILO_CATALOG_CLIENT_SECRET: 'local-polaris-root-secret' } : {}) });
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');

    // The organisation's Data Silo, as provisioning leaves it: its vault, its database, and its own engine user and share of compute.
    database = `ds_${uuidv7().replaceAll('-', '').slice(-20)}`;
    engine = createDataSiloEngine({ host: HOST, port: PORT, user: 'root', password: '', userKey: USER_KEY, computeGroup: 'default_compute_group' });
    await fetch(`${S3}/${BUCKET}`, { method: 'PUT' });
    await engine.admin.run(createVault(database, {
      endpoint: 'http://s3:8333', region: 'us-east-1', bucket: BUCKET, path: `web/${database}`, provider: 'S3', pathStyle: true, accessKey: 'local', secretKey: 'local',
    }));
    await engine.admin.run(createDatabase({ database }, database));
    await ensureOrganisationAccess(engine, { database, vault: database }, database);
    const silo = uuidv7();
    await sql('update iam.organisations set storage_enabled = true where id = $1', [cell.org]);
    await sql(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by)
      values ($1, $2, 'warehouse', 'Warehouse', 'The business', 365, 'europe-west2', 'provisioning', $3, $4)`, [silo, cell.org, database, root.membershipId]);
    await sql(`insert into siloes.warehouse_projects (id, organisation_id, silo_id, dataset, location, data_silo_database, data_silo_vault, status, provisioning_step, created_by)
      values ($1, $2, $3, $4, 'europe-west2', $4, $4, 'active', 'backfill_started', $5)`, [uuidv7(), cell.org, silo, database, root.membershipId]);

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/siloes/data-silo/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/siloes/data-silo/`);
  });

  after(async () => {
    await browser?.close();
    if (engine !== undefined) {
      // Every organisation's people (another's included, ENG-691), so their workload groups can go too.
      // ENG-693: each person's own views of the Warehouse.
      for (const v of (cell === undefined ? [] : (await cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await engine.admin.run(dropDatabase({ database: v.engine_name })).catch(() => undefined);
      const users = cell === undefined ? [] : (await cell.migrate.query('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
      for (const u of users) await engine.admin.run({ text: `drop user if exists '${u.engine_user}'@'%'`, values: [] }).catch(() => undefined);
      await engine.admin.run(dropDatabase({ database: 'acme_sales' })).catch(() => undefined);
      await engine.admin.run(dropDatabase({ database })).catch(() => undefined);
      await removeOrganisationAccess(engine, { database }).catch(() => undefined);
      const made = cell === undefined ? [] : (await cell.migrate.query('select engine_name from siloes.data_silo_databases').catch(() => ({ rows: [] }))).rows as { engine_name: string }[];
      for (const d of made) await engine.admin.run(dropDatabase({ database: d.engine_name })).catch(() => undefined);
      // ENG-690: the organisation's Iceberg catalog, in the engine and in Polaris.
      await engine.admin.run({ text: 'drop catalog if exists ice_acme', values: [] }).catch(() => undefined);
      if (catalogUp) {
        await createPolarisAdapter({ uri: 'http://127.0.0.1:58181', realm: 'POLARIS', clientId: 'root', clientSecret: 'local-polaris-root-secret' }).removeOrganisationCatalog('ice_acme').catch(() => undefined);
      }
      for (const other of others) {
        await engine.admin.run(dropDatabase({ database: other })).catch(() => undefined);
        await removeOrganisationAccess(engine, { database: other }).catch(() => undefined);
      }
      await engine.close();
    }
    await cell?.close();
  });

  test('a database made from the page, a script run statement by statement, rows read back exactly, and a refusal in plain words', async () => {
    await page.getByRole('heading', { name: 'Data Silo', level: 1 }).waitFor();
    // The next step first: with no database, making one; the SQL comes once there is one.
    await page.getByText('Make a database to start').waitFor();
    await page.getByText('No databases yet. Make one, then give people access to it.').waitFor();
    assert.equal(await page.getByRole('textbox', { name: 'Statement', exact: true }).count(), 0);
    await shot(page, 'data-silo-empty');

    await page.getByRole('button', { name: 'New database' }).click();
    const dialog = page.getByRole('dialog', { name: 'New database' });
    await dialog.getByLabel('Name').fill('Sales');
    await dialog.getByText('In SQL: acme_sales').waitFor();
    await dialog.getByLabel('About it').fill('Orders by region');
    await dialog.getByRole('button', { name: 'Make it' }).click();
    await page.getByText('Made acme_sales').waitFor();
    const row = page.getByRole('row', { name: /acme_sales/ });
    await row.getByText('acme_sales').waitFor();
    await row.getByText('Read and write').waitFor();

    // The database just made is chosen for the SQL, so its tables need no prefix.
    assert.equal(await page.getByLabel('Database').locator('option:checked').innerText(), 'sales (read and write)');
    const editor = page.getByRole('textbox', { name: 'Statement', exact: true });
    await editor.fill([
      'create table orders (id int, region varchar(20), amount decimal(12, 2)) duplicate key(id) distributed by hash(id) buckets 1;',
      "insert into orders values (1, 'North', 12.50), (2, 'South', 99999999.99), (3, 'North', 0.01);",
      'select region, count(*) as orders, sum(amount) as total from orders group by region order by region;',
    ].join('\n'));
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByText(/Statement 3 of 3: Done in .*: 2 rows\./).waitFor({ timeout: 60_000 });
    const result = page.getByRole('table', { name: 'Result' });
    await result.getByRole('cell', { name: '99999999.99' }).waitFor();
    assert.deepEqual(await result.locator('tbody tr').allInnerTexts(), ['North\t2\t12.51', 'South\t1\t99999999.99']);
    const tables = page.getByRole('table', { name: 'Tables' });
    await tables.getByText('orders').waitFor();
    await tables.getByText('id int(11), region varchar(20), amount decimal(12, 2)').waitFor();
    await shot(page, 'data-silo-result');

    // ENG-689: a materialised view made on the page is listed as one, with how it keeps up to date.
    await editor.fill('create materialized view region_totals build immediate refresh auto on commit distributed by random buckets 1 as select region, sum(amount) as total from orders group by region');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByText(/^Done in /).waitFor({ timeout: 60_000 });
    const view = page.getByRole('table', { name: 'Tables' }).getByRole('row', { name: /region_totals/ });
    await view.getByText('Materialised view').waitFor();
    await view.getByText('When its tables change').waitFor();
    await view.scrollIntoViewIfNeeded();
    await shot(page, 'data-silo-materialized-view');

    await editor.fill('select * from someone_elses.payroll');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByText('There is no such database, table or column, or you have not been given access to it.').waitFor({ timeout: 60_000 });
    await shot(page, 'data-silo-refused');

    const history = page.getByRole('table', { name: 'Your recent statements' });
    await history.getByText('select * from someone_elses.payroll').waitFor();
    await history.getByText(/^create table orders/).waitFor();
    assert.deepEqual(problems, []);
  });

  test('a sign-in for a tool made on the page, its password shown once; the tool reads through Silo, its statement listed as from a tool; revoked, it stops (ENG-693, D-19 2A)', async () => {
    const tools = page.getByRole('region', { name: 'Your own tools' }).or(page.locator('section', { has: page.getByRole('heading', { name: 'Your own tools' }) })).first();
    await tools.scrollIntoViewIfNeeded();
    await tools.getByText(String(toolsPort), { exact: true }).waitFor();
    await tools.getByText('MySQL, with SSL/TLS required').waitFor();
    await tools.getByText('No sign-ins yet. Make one for each tool, so you can revoke one without the others.').waitFor();
    await tools.getByRole('button', { name: 'Make a sign-in for a tool' }).click();
    const dialog = page.getByRole('dialog', { name: 'Make a sign-in for a tool' });
    await dialog.getByLabel('What it is for').fill('Power BI');
    await dialog.getByRole('button', { name: 'Make the sign-in' }).click();
    const shown = page.getByRole('dialog', { name: 'Power BI can sign in' });
    await shown.getByText('Copy the password now: Silo shows it only once').waitFor();
    const username = await shown.getByText(/^acme\.[a-z0-9]{10}$/).innerText();
    const password = await shown.getByText(/^silo_sql_[A-Za-z0-9_-]{43}$/).innerText();
    await shot(page, 'data-silo-tool-made');
    await shown.getByRole('button', { name: 'Done' }).click();
    const listed = page.getByRole('table', { name: 'Your sign-ins for tools' }).getByRole('row', { name: /Power BI/ });
    await listed.getByText('Signs in').waitFor();
    assert.equal(await page.getByText(password).count(), 0, 'the password is not shown again');

    const tool = await connectTool(toolsPort, username, password, { database: 'acme_sales' });
    try {
      const [rows] = await tool.query('select count(*) as n from orders');
      assert.deepEqual(rows, [{ n: 3 }]);
      await page.reload();
      const history = page.getByRole('table', { name: 'Your recent statements' });
      await history.getByRole('row', { name: /select count\(\*\) as n from orders/ }).getByText('From a tool').waitFor();
      await page.getByRole('table', { name: 'Your sign-ins for tools' }).getByRole('row', { name: /Power BI/ }).getByRole('button', { name: 'Revoke' }).click();
      await page.getByRole('dialog', { name: 'Revoke Power BI?' }).getByRole('button', { name: 'Revoke it' }).click();
      await page.getByRole('table', { name: 'Your sign-ins for tools' }).getByRole('row', { name: /Power BI/ }).getByText('Revoked').waitFor();
      await shot(page, 'data-silo-tool-revoked');
      await assert.rejects(tool.query('select count(*) from orders'), (error: { errno?: number }) => error.errno === 1045);
    } finally {
      await tool.end().catch(() => undefined);
    }
    assert.deepEqual(problems, []);
  });

  test('a file uploaded on the page becomes a new table; a file with a value that does not fit loads nothing and says why (ENG-688)', async () => {
    const tables = page.getByRole('region', { name: 'Tables' }).or(page.locator('section', { has: page.getByRole('heading', { name: 'Tables' }) }));
    await tables.getByRole('button', { name: 'Load a file' }).click();
    let dialog = page.getByRole('dialog', { name: 'Load a file into sales' });
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'regions.csv', mimeType: 'text/csv', buffer: Buffer.from('Region,Target,Opened\nNorth,1200.50,2026-01-04\nSouth,980.00,2026-02-11\nEast,450.25,2026-03-01\n') });
    await dialog.getByRole('button', { name: 'Read the file' }).click();
    await dialog.getByRole('table', { name: 'First rows' }).getByRole('cell', { name: '1200.50' }).waitFor();
    assert.equal(await dialog.getByLabel('New table\'s name').inputValue(), 'regions');
    assert.equal(await dialog.getByLabel('Type of Target').inputValue(), 'decimal');
    assert.equal(await dialog.getByLabel('Type of Opened').inputValue(), 'date');
    await shot(page, 'data-silo-load-preview');
    await dialog.getByRole('button', { name: 'Load it' }).click();
    dialog = page.getByRole('dialog', { name: 'Loading into sales' });
    await dialog.getByText('Loaded 3 rows into regions.').waitFor({ timeout: 60_000 });
    await shot(page, 'data-silo-loaded');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('table', { name: 'Tables' }).getByText('regions').waitFor();

    await tables.getByRole('button', { name: 'Load a file' }).click();
    dialog = page.getByRole('dialog', { name: 'Load a file into sales' });
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'more.csv', mimeType: 'text/csv', buffer: Buffer.from('Region,Target,Opened\nWest,abc,2026-04-01\n') });
    await dialog.getByRole('button', { name: 'Read the file' }).click();
    await dialog.getByRole('table', { name: 'First rows' }).getByRole('cell', { name: 'abc' }).waitFor();
    await dialog.getByRole('radio', { name: 'A table that exists' }).check();
    await dialog.getByLabel('Table', { exact: true }).selectOption('regions');
    assert.equal(await dialog.getByLabel('Column for Target').inputValue(), 'target', 'matched by name');
    await dialog.getByRole('button', { name: 'Load it' }).click();
    dialog = page.getByRole('dialog', { name: 'Loading into sales' });
    await dialog.getByText('more.csv has rows whose values do not fit their columns: nothing was loaded.').waitFor({ timeout: 60_000 });
    await dialog.getByText(/target[\s\S]*abc/).waitFor();
    await shot(page, 'data-silo-load-refused');
    await dialog.getByRole('button', { name: 'Done' }).click();
    const loads = page.getByRole('table', { name: 'Your loads' });
    await loads.getByText('Loaded', { exact: true }).waitFor();
    await loads.getByText('Not loaded').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a load chooses the columns that identify a row (D-13), and a function is made from the page and called (D-15)', async () => {
    const tables = page.getByRole('region', { name: 'Tables' }).or(page.locator('section', { has: page.getByRole('heading', { name: 'Tables' }) }));
    await tables.getByRole('button', { name: 'Load a file' }).click();
    let dialog = page.getByRole('dialog', { name: 'Load a file into sales' });
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'targets.csv', mimeType: 'text/csv', buffer: Buffer.from('Amount,Region\n10.5,North\n20.25,South\n') });
    await dialog.getByRole('button', { name: 'Read the file' }).click();
    await dialog.getByRole('table', { name: 'First rows' }).getByText('20.25').waitFor();
    await dialog.getByRole('checkbox', { name: 'Region identifies a row' }).check();
    await dialog.getByText('region identifies a row: the table can be updated and merged into', { exact: false }).waitFor();
    await dialog.getByRole('button', { name: 'Load it' }).click();
    dialog = page.getByRole('dialog', { name: 'Loading into sales' });
    await dialog.getByText('Loaded 2 rows into targets.').waitFor({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Done' }).click();
    const text = String((await engine.admin.run({ text: 'show create table acme_sales.targets', values: [] })).rows[0]?.['Create Table'] ?? '');
    assert.match(text, /UNIQUE KEY\(`region`\)/);

    const functions = page.locator('section', { has: page.getByRole('heading', { name: 'Functions' }) });
    await functions.getByRole('button', { name: 'Make a function' }).click();
    const make = page.getByRole('dialog', { name: 'Make a function in sales' });
    await make.getByLabel('Name').fill('add_tax');
    await make.getByLabel('Body').fill('round(x * 1.2, 2) + 1');
    await make.getByRole('button', { name: 'Make it' }).click();
    await make.getByText('a function\'s body is one call of a function', { exact: false }).waitFor();
    await make.getByLabel('Body').fill('round(x * 1.2, 2)');
    await make.getByRole('button', { name: 'Make it' }).click();
    await page.getByText('Made add_tax: call it in SQL as add_tax(…)').waitFor();
    await functions.getByText('add_tax(x)').waitFor();
    await shot(page, 'data-silo-function');
    assert.deepEqual(problems, []);
  });

  test('tables shared with another organisation from the page, accepted by them, and withdrawn; and a share from them accepted on the page (ENG-691, D-18)', async () => {
    // Another organisation in this Silo, with a Data Silo of its own as provisioning leaves one.
    const made = await withTransaction(cell.migrate, {}, (db) => provisionOrganisation(db, {
      slug: 'globex', name: 'Globex', email: 'root@globex.example', firstName: 'Root', lastName: 'Admin', password: PASSWORD, cellId: CELL_ID,
      plan: 'business', timeZone: 'Europe/London',
    }, { ARGON2_MEMORY_KIB: '1024', ARGON2_PASSES: '1' }));
    const globexDb = `ds_${uuidv7().replaceAll('-', '').slice(-20)}`;
    others.push(globexDb);
    await engine.admin.run(createVault(globexDb, {
      endpoint: 'http://s3:8333', region: 'us-east-1', bucket: BUCKET, path: `web/${globexDb}`, provider: 'S3', pathStyle: true, accessKey: 'local', secretKey: 'local',
    }));
    await engine.admin.run(createDatabase({ database: globexDb }, globexDb));
    await ensureOrganisationAccess(engine, { database: globexDb, vault: globexDb }, globexDb);
    const api = cell.client('gateway');
    const globexRoot = await api.call(login, { body: { organisationSlug: 'globex', email: 'root@globex.example', password: PASSWORD } });
    const asGlobex = { request: { organisationId: made.organisationId, membershipId: globexRoot.membershipId, sessionId: globexRoot.sessionId } };
    await inTx(cell.app, { orgId: made.organisationId }, async () => {
      const silo = uuidv7();
      await cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [made.organisationId]);
      await cell.app.query(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by)
        values ($1, $2, 'warehouse', 'Warehouse', 'The business', 365, 'europe-west2', 'provisioning', $3, $4)`, [silo, made.organisationId, globexDb, globexRoot.membershipId]);
      await cell.app.query(`insert into siloes.warehouse_projects (id, organisation_id, silo_id, dataset, location, data_silo_database, data_silo_vault, status, provisioning_step, created_by)
        values ($1, $2, $3, $4, 'europe-west2', $4, $4, 'active', 'backfill_started', $5)`, [uuidv7(), made.organisationId, silo, globexDb, globexRoot.membershipId]);
    });

    // Acme shares its regions from the page: the code is shown once.
    await page.reload();
    const databases = page.getByRole('table', { name: 'Databases' });
    await databases.getByRole('row', { name: /^sales/ }).getByRole('button', { name: 'Share' }).click();
    let dialog = page.getByRole('dialog', { name: 'Share from sales' });
    await dialog.getByRole('checkbox', { name: 'Share regions', exact: true }).check();
    await dialog.getByRole('checkbox', { name: 'Share regions.opened' }).uncheck();
    await dialog.getByLabel('Name of the share').fill('regional_targets');
    await shot(page, 'data-silo-share-offer');
    await dialog.getByRole('button', { name: 'Offer the share' }).click();
    dialog = page.getByRole('dialog', { name: 'regional_targets is offered' });
    const code = (await dialog.locator('span', { hasText: /^[A-Za-z0-9_-]{32}$/ }).first().innerText()).trim();
    assert.match(code, /^[A-Za-z0-9_-]{32}$/);
    await dialog.getByRole('button', { name: 'Done' }).click();
    const shares = page.getByRole('table', { name: 'Shares' });
    await shares.getByText('Offered, not yet accepted').waitFor();

    // Globex accepts it, and reads only the columns shared.
    const theirs = await api.call(acceptDataSiloShare, { body: { code, name: 'acme_regions' } }, asGlobex);
    const started = await api.call(runDataSiloStatement, { body: { sql: 'select * from regions order by region', databaseId: theirs.id } }, { ...asGlobex, idempotencyKey: uuidv7() });
    let read: Awaited<ReturnType<typeof api.call<typeof readDataSiloStatement>>> | undefined;
    for (let i = 0; i < 120 && (read === undefined || !['succeeded', 'failed'].includes(read.statement.status)); i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      read = await api.call(readDataSiloStatement, { params: { statementId: started.id } }, asGlobex);
    }
    assert.equal(read!.statement.status, 'succeeded', read!.statement.failureMessage ?? '');
    assert.deepEqual(read!.result!.columns.map((c) => c.name), ['region', 'target'], 'the opening dates are not shared');
    await page.reload();
    await page.getByRole('table', { name: 'Shares' }).getByText('Shared with Globex').waitFor();
    await page.getByRole('table', { name: 'Shares' }).getByRole('button', { name: 'Withdraw' }).click();
    await page.getByRole('dialog', { name: 'Withdraw regional_targets?' }).getByRole('button', { name: 'Withdraw it' }).click();
    await page.getByRole('table', { name: 'Shares' }).getByText('Withdrawn', { exact: true }).waitFor();

    // A share from Globex, accepted on the page.
    const parts = await api.call(createDataSiloDatabase, { body: { name: 'parts' } }, { ...asGlobex, idempotencyKey: uuidv7() });
    for (const text of ['create table parts (sku varchar(20), stock int) distributed by hash(sku) buckets 1', 'insert into parts values (\'A-1\', 40), (\'B-2\', 7)']) {
      const run = await api.call(runDataSiloStatement, { body: { sql: text, databaseId: parts.id } }, { ...asGlobex, idempotencyKey: uuidv7() });
      for (let i = 0; i < 120; i += 1) {
        const now = await api.call(readDataSiloStatement, { params: { statementId: run.id } }, asGlobex);
        if (now.statement.status === 'succeeded') break;
        assert.notEqual(now.statement.status, 'failed', now.statement.failureMessage ?? '');
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    const offered = await api.call(offerDataSiloShare, { body: { databaseId: parts.id, name: 'stock', description: 'Stock of parts', objects: [{ table: 'parts' }] } }, asGlobex);
    await page.getByRole('button', { name: 'Accept a share' }).click();
    dialog = page.getByRole('dialog', { name: 'Accept a share' });
    await dialog.getByLabel('Code').fill(offered.code);
    await dialog.getByRole('button', { name: 'Read the offer' }).click();
    await dialog.getByText('Globex shares 1 table with you').waitFor();
    assert.equal(await dialog.getByLabel('Name of the database here').inputValue(), 'stock');
    await shot(page, 'data-silo-share-accept');
    await dialog.getByRole('button', { name: 'Accept the share' }).click();
    await page.getByText('stock is shared with you').waitFor();
    await databases.getByRole('row', { name: /^stock/ }).getByText('Shared by Globex').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a Kafka topic streamed into a new table from the page: its rows land, and it is stopped from the page (ENG-688, D-1)',
    { skip: kafkaUp ? false : `no Kafka broker on ${BROKER} (npm run streams:up)` }, async () => {
      // A plant's readings on a topic, as its systems send them; kafkajs is the server's.
      type Client = {
        admin(): { connect(): Promise<void>; disconnect(): Promise<void>; createTopics(o: unknown): Promise<boolean>; deleteTopics(o: unknown): Promise<void> };
        producer(): { connect(): Promise<void>; disconnect(): Promise<void>; send(o: unknown): Promise<unknown> };
      };
      const { Kafka, logLevel } = createRequire(new URL('../../server/package.json', import.meta.url))('kafkajs') as {
        Kafka: new (options: Record<string, unknown>) => Client; logLevel: { NOTHING: number };
      };
      const topic = `silo_web_${Date.now().toString(36)}`;
      const kafka = new Kafka({ clientId: 'silo-test', brokers: [BROKER], logLevel: logLevel.NOTHING });
      const admin = kafka.admin();
      await admin.connect();
      await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
      const producer = kafka.producer();
      await producer.connect();
      await producer.send({ topic, messages: [{ s: 't1', c: 20.5 }, { s: 't2', c: 21.25 }, { s: 't3', c: 19 }].map((v) => ({ key: v.s, value: JSON.stringify(v) })) });
      await producer.disconnect();
      try {
        // The organisation's Kafka connection, made as any connection is.
        const root = await cell.signIn('root@acme.example');
        const api = cell.client('gateway');
        const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
        const connector = await api.call(createConnector, { body: { slug: `plant-${uuidv7().slice(-12)}`, name: 'Plant events', provider: 'Example', sourceRoute: 'visual' } }, keyed());
        await api.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
          schemaVersion: '1', identity: { name: 'Plant events', provider: 'Example', version: '1.0.0' },
          transport: { viaAgent: false }, protocol: { kind: 'kafka', brokers: [BROKER], tls: false, sasl: 'none' }, auth: { strategy: 'none' },
          objects: [{
            name: 'readings', label: 'Sensor readings', identifier: ['sensor'],
            fields: [{ name: 'sensor', type: 'string' }, { name: 'celsius', type: 'number' }],
            source: { kind: 'kafka', topic, payload: 'json', decode: { jsonata: '{ "sensor": value.s, "celsius": value.c }' } },
          }],
        }) } }, keyed());
        let connection = await api.call(createSourceConnection, { body: { connectorId: connector.id, name: 'Plant events', owningScopeId: cell.scopes['engineering']! } }, keyed());
        for (const move of ['probe', 'confirm', 'activate'] as const) {
          if (move === 'confirm') await cell.passConformance(connection.id);
          connection = await api.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
        }

        // Back on the page, as from making the connection: the connections are read afresh.
        await page.reload();
        const tables = page.getByRole('region', { name: 'Tables' }).or(page.locator('section', { has: page.getByRole('heading', { name: 'Tables' }) }));
        await tables.getByRole('button', { name: 'Stream from Kafka' }).click();
        let dialog = page.getByRole('dialog', { name: 'Stream from Kafka into sales' });
        await dialog.getByLabel('Kafka connection').selectOption({ label: 'Plant events' });
        await dialog.getByRole('button', { name: 'Find its topics' }).click();
        // Its only topic is read at once: what it holds and its latest records.
        await dialog.getByRole('table', { name: 'Latest records' }).getByRole('cell', { name: '21.25' }).waitFor();
        await dialog.getByText('3 messages held in 1 partition.', { exact: false }).waitFor();
        assert.equal(await dialog.getByLabel('New table\'s name').inputValue(), 'readings');
        await shot(page, 'data-silo-stream-preview');
        await dialog.getByRole('button', { name: 'Start the stream' }).click();
        dialog = page.getByRole('dialog', { name: 'Streaming into readings' });
        await dialog.getByText('The stream is running.', { exact: false }).waitFor();
        await dialog.getByRole('button', { name: 'Done' }).click();

        // Its rows land, and Streams says so.
        const streams = page.getByRole('table', { name: 'Streams' });
        await streams.getByText('Running', { exact: true }).waitFor();
        await streams.getByRole('button', { name: 'Open' }).first().click();
        dialog = page.getByRole('dialog', { name: 'Stream into sales.readings' });
        await dialog.getByText('3 rows loaded in 1 batch.', { exact: false }).waitFor({ timeout: 60_000 });
        const rows = (await engine.admin.run({ text: 'select sensor, celsius from acme_sales.readings order by sensor', values: [] })).rows;
        assert.deepEqual(rows.map((r) => [r['sensor'], Number(r['celsius'])]), [['t1', 20.5], ['t2', 21.25], ['t3', 19]]);
        await shot(page, 'data-silo-stream');
        await dialog.getByRole('button', { name: 'Stop the stream' }).click();
        await page.getByRole('dialog', { name: 'Stop the stream into readings?' }).getByRole('button', { name: 'Stop it' }).click();
        await page.getByText('Stopped', { exact: true }).first().waitFor();
        await dialog.getByRole('button', { name: 'Done' }).click();
        await streams.getByText('Stopped', { exact: true }).waitFor();
        assert.deepEqual(problems, []);
      } finally {
        await admin.deleteTopics({ topics: [topic] }).catch(() => undefined);
        await admin.disconnect();
      }
    });

  test('a database made as Iceberg from the page is marked so, and its tables are read as they were (ENG-690, D-11, D-12)',
    { skip: catalogUp ? false : 'no Iceberg catalog on 127.0.0.1:58181 (npm run datasilo:up)' }, async () => {
      await page.reload();
      await page.getByRole('button', { name: 'New database' }).click();
      const dialog = page.getByRole('dialog', { name: 'New database' });
      await dialog.getByLabel('Name').fill('lake');
      await dialog.getByRole('radio', { name: 'Iceberg tables' }).check();
      await dialog.getByText('In SQL: ice_acme.lake').waitFor();
      await shot(page, 'data-silo-iceberg-new');
      await dialog.getByRole('button', { name: 'Make it' }).click();
      await page.getByText('Made ice_acme.lake').waitFor({ timeout: 60_000 });
      await page.getByRole('table', { name: 'Databases' }).getByRole('row', { name: /^lake/ }).getByText('Iceberg', { exact: true }).waitFor();
      assert.deepEqual(problems, []);
    });

  test('a database exported from the page while the compute allowance is used up, and its files downloaded, checked (ENG-703)', async () => {
    // As metering records it: the starting three hours used. Statements stop; exporting does not.
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `insert into billing.compute_usage (id, organisation_id, kind, source_id, membership_id, elapsed_ms, started_at, finished_at)
       values ($1, $2, 'statement', $3, (select id from iam.memberships limit 1), 10800000, now() - interval '3 hours', now())`, [uuidv7(), cell.org, uuidv7()]));
    const tables = page.getByRole('region', { name: 'Tables' }).or(page.locator('section', { has: page.getByRole('heading', { name: 'Tables' }) }));
    await tables.getByRole('button', { name: 'Export' }).click();
    await page.getByText('Export started', { exact: false }).waitFor();
    const exports = page.getByRole('table', { name: 'Your exports' });
    await exports.getByText('Ready', { exact: true }).waitFor({ timeout: 60_000 });
    await exports.getByRole('button', { name: 'Open' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Export of sales' });
    await dialog.getByText('regions-part-00001.parquet', { exact: true }).waitFor();
    await shot(page, 'data-silo-export');
    const row = dialog.getByRole('row', { name: /regions-part-00001\.parquet/ });
    const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: 'Download' }).click()]);
    assert.equal(download.suggestedFilename(), 'regions-part-00001.parquet');
    await page.getByText('Saved regions-part-00001.parquet, checked against its checksum').waitFor();
    assert.deepEqual(problems, []);
  });
});
