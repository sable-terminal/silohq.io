// ENG-691 (Tommy, 22 December 2026, D-18): tables of one organisation's own Data Silo database shared, read only, with
// another organisation in the same cell, through the cell's services on the real engine (npm run datasilo:up) with its
// vault on the stores (npm run stores:up); skipped when either is not running. Both sides approve with
// org.sharing.manage: the sharer offers and is given a code once; the receiver reads the offer by it and accepts,
// naming the database the share becomes. The receiver reads only what was shared (only its columns), never writes it,
// may copy it into its own database, and gives its own people read access only. Either side ends it, and access ends at
// once; dropping the sharer's database ends its shares. Every step is audited on both sides.
import assert from 'node:assert/strict';
import { createConnection as tcp } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { login } from '../../src/contracts/auth/session.contract.ts';
import {
  acceptDataSiloShare, createDataSiloDatabase, dropDataSiloDatabase, grantDataSiloAccess, listDataSiloShares, offerDataSiloShare, readDataSilo,
  readDataSiloShareOffer, readDataSiloStatement, runDataSiloStatement, withdrawDataSiloShare, type DataSiloStatementView,
} from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { createWarehouse, getWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import { provisionOrganisation } from '../../src/db/scripts/provision.script.ts';
import { createDorisAdapter, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import { withTransaction } from '../../src/infra/postgres.infra.ts';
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
import { CELL_ID } from '../db/fixtures.helper.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { PASSWORD, type Signed } from './connect.helper.ts';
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
const skip = !engineUp ? `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` : !storesUp ? 'the stores are not running: npm run stores:up' : false;

const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: VAULT_BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
};

let wb: WritebackCell;
let doris: DorisAdapter;
const warehouses: WarehouseView[] = [];
/** The receiving organisation, its super admin and a member. */
let globex: { id: string; root: Signed; member: Signed };
let acmeMember: Signed;
let sales: { id: string; engineName: string };
let ledger: { id: string; engineName: string };

const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const asAcme = (who: Signed = wb.root, extra: Partial<CallOptions> = {}) => ({ ...wb.cell.as(who), ...extra });
const asGlobex = (who: Signed = globex.root, extra: Partial<CallOptions> = {}): CallOptions =>
  ({ request: { organisationId: globex.id, membershipId: who.membershipId, sessionId: who.sessionId }, ...extra });
const keyed = (options: CallOptions) => ({ ...options, idempotencyKey: uuidv7() });
const events = async (organisationId: string, event: string) => (await wb.cell.migrate.query(
  `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = $2 order by created_at`, [organisationId, event])).rows
  .map((r) => r.detail as Record<string, unknown>);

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

describe('sharing between organisations in the cell (ENG-691, D-18)', { skip }, () => {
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
    acmeMember = await wb.cell.member('analyst@acme.example', 'Member');
    // A second organisation in the same cell, as any is provisioned.
    const made = await withTransaction(wb.cell.migrate, {}, (db) => provisionOrganisation(db, {
      slug: 'globex', name: 'Globex', email: 'root@globex.example', firstName: 'Root', lastName: 'Admin', password: PASSWORD, cellId: CELL_ID,
      plan: 'business', timeZone: 'Europe/London',
    }, { ARGON2_MEMORY_KIB: '1024', ARGON2_PASSES: '1' }));
    const globexRoot = await wb.gateway.call(login, { body: { organisationSlug: 'globex', email: 'root@globex.example', password: PASSWORD } });
    globex = { id: made.organisationId, root: globexRoot, member: globexRoot };
    for (const org of [wb.cell.org, globex.id]) {
      await inTx(wb.cell.app, { orgId: org }, () => wb.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [org]));
    }
    await warehouseFor(asAcme());
    await warehouseFor(asGlobex());

    const s = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales' } }, keyed(asAcme()));
    sales = { id: s.id, engineName: s.engineName };
    const l = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'ledger' } }, keyed(asAcme()));
    ledger = { id: l.id, engineName: l.engineName };
    for (const text of [
      'create table orders (id int, region varchar(20), amount decimal(12, 2), margin decimal(12, 2)) distributed by hash(id) buckets 1',
      'insert into orders values (1, \'North\', 12.50, 3.10), (2, \'South\', 99.99, 20.00)',
      'create table staff (id int, name varchar(40), salary int) distributed by hash(id) buckets 1',
      'insert into staff values (1, \'Ada\', 90000)',
    ]) assert.equal((await run(asAcme(), text, sales.id)).statement.status, 'succeeded', text);
    assert.equal((await run(asAcme(), 'create table entries (id int, total int) distributed by hash(id) buckets 1', ledger.id)).statement.status, 'succeeded');
  });

  after(async () => {
    // ENG-693: each person's own views of the Warehouse.
    for (const v of (wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await doris.run({ text: `drop database if exists ${v.engine_name} force`, values: [] }).catch(() => undefined);
    const users = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    const databases = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_databases').catch(() => ({ rows: [] }))).rows as { engine_name: string }[];
    for (const d of databases) await engine(`drop database if exists ${d.engine_name} force`).catch(() => undefined);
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

  test('a share is offered by org.sharing.manage, of tables and columns its database has, and its code is given once', async () => {
    const body = { databaseId: sales.id, name: 'orders_for_partners', description: 'Orders, without margins', objects: [{ table: 'ORDERS', columns: ['id', 'region', 'amount'] }] };
    await assert.rejects(wb.gateway.call(offerDataSiloShare, { body }, asAcme(acmeMember)), { code: 'data_silo.share_not_permitted' });
    await assert.rejects(wb.gateway.call(offerDataSiloShare, { body: { ...body, objects: [{ table: 'invoices' }] } }, asAcme()), { code: 'data_silo.share_no_table' });
    await assert.rejects(wb.gateway.call(offerDataSiloShare, { body: { ...body, objects: [{ table: 'orders', columns: ['cost'] }] } }, asAcme()), { code: 'data_silo.share_no_column' });
    const offered = await wb.gateway.call(offerDataSiloShare, { body }, asAcme());
    assert.match(offered.code, /^[A-Za-z0-9_-]{32}$/);
    assert.deepEqual([offered.share.status, offered.share.objects], ['offered', [{ table: 'orders', columns: ['id', 'region', 'amount'] }]]);
    const kept = (await wb.cell.migrate.query('select code_sha256 from siloes.data_silo_shares where id = $1', [offered.share.id])).rows[0].code_sha256 as string;
    assert.notEqual(kept, offered.code, 'only its hash is kept');
    assert.equal(JSON.stringify(await wb.gateway.call(listDataSiloShares, { query: {} }, asAcme())).includes(offered.code), false, 'never shown again');
    assert.equal((await events(wb.cell.org, 'data_silo_share_offered')).length, 1);
    (globalThis as { offer?: string }).offer = offered.code;
  });

  test('the receiver reads the offer by its code and accepts it as a database of its own; never the sharer itself, never twice', async () => {
    const code = (globalThis as { offer?: string }).offer!;
    await assert.rejects(wb.gateway.call(readDataSiloShareOffer, { body: { code: 'x'.repeat(32) } }, asGlobex()), { code: 'data_silo.share_offer_not_found' });
    await assert.rejects(wb.gateway.call(readDataSiloShareOffer, { body: { code } }, asAcme()), { code: 'data_silo.share_offer_not_found' });
    const offer = await wb.gateway.call(readDataSiloShareOffer, { body: { code } }, asGlobex());
    assert.deepEqual([offer.from, offer.name, offer.objects], ['Acme', 'orders_for_partners', [{ table: 'orders', columns: ['id', 'region', 'amount'] }]]);
    const made = await wb.gateway.call(acceptDataSiloShare, { body: { code, name: 'acme_orders' } }, asGlobex());
    assert.deepEqual([made.name, made.engineName, made.sharedBy, made.myAccess], ['acme_orders', 'globex_acme_orders', 'Acme', 'read']);
    await assert.rejects(wb.gateway.call(acceptDataSiloShare, { body: { code, name: 'again' } }, asGlobex()), { code: 'data_silo.share_offer_not_found' });
    const theirs = await wb.gateway.call(listDataSiloShares, { query: {} }, asAcme());
    assert.deepEqual([theirs.shares[0]!.status, theirs.shares[0]!.receivingOrganisation], ['active', 'Globex']);
    assert.equal((await events(globex.id, 'data_silo_share_accepted')).length, 1);
    assert.deepEqual((await events(wb.cell.org, 'data_silo_share_accepted')).map((d) => d['receiving_organisation_id']), [globex.id]);
  });

  test('the receiver reads only what was shared, never writes it, and may copy it into its own database', async () => {
    const shared = (await wb.gateway.call(readDataSilo, {}, asGlobex())).databases.find((d) => d.name === 'acme_orders')!;
    const read = await run(asGlobex(), 'select * from orders order by id', shared.id);
    assert.equal(read.statement.status, 'succeeded', read.statement.failureMessage ?? '');
    assert.deepEqual(read.result!.columns.map((c) => c.name), ['id', 'region', 'amount'], 'the margin is not shared');
    assert.deepEqual(read.result!.rows, [['1', 'North', '12.50'], ['2', 'South', '99.99']]);
    // Nothing of the sharer's own database: not its other tables, not the margin.
    assert.equal(failure((await run(asGlobex(), `select * from ${sales.engineName}.staff`, shared.id)).statement)[0], 'failed');
    assert.equal(failure((await run(asGlobex(), `select margin from ${sales.engineName}.orders`, shared.id)).statement)[0], 'failed');
    assert.equal(failure((await run(asGlobex(), 'insert into orders values (3, \'East\', 1.00)', shared.id)).statement)[0], 'failed');
    await assert.rejects(wb.gateway.call(grantDataSiloAccess, { params: { databaseId: shared.id }, body: { grantee: { kind: 'organisation' }, level: 'write' } }, keyed(asGlobex())),
      { code: 'data_silo.share_read_only' });
    // A copy into a database of its own: it stays after the share ends (below).
    const own = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'mine' } }, keyed(asGlobex()));
    assert.equal((await run(asGlobex(), `create table copied as select * from ${shared.engineName}.orders`, own.id)).statement.status, 'succeeded');
    assert.deepEqual((await run(asGlobex(), 'select count(*) as n from copied', own.id)).result!.rows, [['2']]);
    // The sharer changes a row: the share reads it as it is now.
    assert.equal((await run(asAcme(), 'insert into orders values (3, \'East\', 5.00, 1.00)', sales.id)).statement.status, 'succeeded');
    assert.deepEqual((await run(asGlobex(), 'select count(*) as n from orders', shared.id)).result!.rows, [['3']]);
  });

  test('a withdrawal ends the receiver\'s access at once; its database is gone, its copy stays, and both sides record it', async () => {
    const shared = (await wb.gateway.call(readDataSilo, {}, asGlobex())).databases.find((d) => d.name === 'acme_orders')!;
    const share = (await wb.gateway.call(listDataSiloShares, { query: {} }, asAcme())).shares.find((s) => s.status === 'active')!;
    const ended = await wb.gateway.call(withdrawDataSiloShare, { params: { shareId: share.id } }, asAcme());
    assert.deepEqual([ended.status, ended.endedReason], ['ended', 'withdrawn']);
    assert.equal((await engine(`show databases like '${shared.engineName}'`)).length, 0, 'gone from the engine');
    const now = await wb.gateway.call(readDataSilo, {}, asGlobex());
    assert.equal(now.databases.some((d) => d.id === shared.id), false);
    assert.equal(failure((await run(asGlobex(), `select * from ${shared.engineName}.orders`)).statement)[0], 'failed');
    const mine = now.databases.find((d) => d.name === 'mine')!;
    assert.deepEqual((await run(asGlobex(), 'select count(*) as n from copied', mine.id)).result!.rows, [['2']], 'the copy stays');
    assert.deepEqual((await events(globex.id, 'data_silo_share_ended')).map((d) => [d['by'], d['reason']]), [['sharer', 'withdrawn']]);
    assert.deepEqual((await events(wb.cell.org, 'data_silo_share_ended')).map((d) => [d['by'], d['reason']]), [['sharer', 'withdrawn']]);
  });

  test('the receiver ends a share by dropping its database; dropping the sharer\'s database ends its shares and offers', async () => {
    const offer = async (databaseId: string, name: string, table: string) =>
      (await wb.gateway.call(offerDataSiloShare, { body: { databaseId, name, objects: [{ table }] } }, asAcme())).code;
    const a = await wb.gateway.call(acceptDataSiloShare, { body: { code: await offer(sales.id, 'staff_list', 'staff'), name: 'acme_staff' } }, asGlobex());
    assert.deepEqual((await run(asGlobex(), 'select name from staff', a.id)).result!.rows, [['Ada']]);
    await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: a.id }, body: { confirmName: 'acme_staff' } }, keyed(asGlobex()));
    const byReceiver = (await wb.gateway.call(listDataSiloShares, { query: {} }, asAcme())).shares.find((s) => s.name === 'staff_list')!;
    assert.deepEqual([byReceiver.status, byReceiver.endedReason], ['ended', 'ended_by_receiver']);
    assert.deepEqual((await events(wb.cell.org, 'data_silo_share_ended')).at(-1), { by: 'receiver', reason: 'ended_by_receiver' });

    const b = await wb.gateway.call(acceptDataSiloShare, { body: { code: await offer(ledger.id, 'entries', 'entries'), name: 'acme_ledger' } }, asGlobex());
    const pending = await offer(ledger.id, 'entries_again', 'entries');
    await wb.gateway.call(dropDataSiloDatabase, { params: { databaseId: ledger.id }, body: { confirmName: 'ledger' } }, keyed(asAcme()));
    const shares = (await wb.gateway.call(listDataSiloShares, { query: {} }, asAcme())).shares.filter((s) => s.databaseId === ledger.id);
    assert.deepEqual(shares.map((s) => [s.name, s.status, s.endedReason]).sort(), [['entries', 'ended', 'database_dropped'], ['entries_again', 'ended', 'database_dropped']]);
    assert.equal((await wb.gateway.call(readDataSilo, {}, asGlobex())).databases.some((d) => d.id === b.id), false);
    await assert.rejects(wb.gateway.call(readDataSiloShareOffer, { body: { code: pending } }, asGlobex()), { code: 'data_silo.share_offer_not_found' });
  });

  test('a share received cannot be shared on, and an offer left unaccepted runs out after seven days', async () => {
    const code = (await wb.gateway.call(offerDataSiloShare, { body: { databaseId: sales.id, name: 'orders_again', objects: [{ table: 'orders' }] } }, asAcme())).code;
    const got = await wb.gateway.call(acceptDataSiloShare, { body: { code, name: 'acme_orders_2' } }, asGlobex());
    await assert.rejects(wb.gateway.call(offerDataSiloShare, { body: { databaseId: got.id, name: 'onward', objects: [{ table: 'orders' }] } }, asGlobex()),
      { code: 'data_silo.share_of_share' });
    const late = await wb.gateway.call(offerDataSiloShare, { body: { databaseId: sales.id, name: 'late', objects: [{ table: 'orders' }] } }, asAcme());
    await wb.cell.migrate.query(`update siloes.data_silo_shares set offer_expires_at = now() - interval '1 minute' where id = $1`, [late.share.id]);
    await assert.rejects(wb.gateway.call(readDataSiloShareOffer, { body: { code: late.code } }, asGlobex()), { code: 'data_silo.share_offer_not_found' });
    assert.equal((await wb.gateway.call(listDataSiloShares, { query: {} }, asAcme())).shares.find((s) => s.id === late.share.id)!.status, 'expired');
  });
});
