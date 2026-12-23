// ENG-670 (Data Silo 4): a Warehouse kept in a Data Silo, Silo's own warehouse (docs/siloDataSilo.doc.md), made and
// kept through the cell's Warehouse services on the real engine: Apache Doris 4.2.0 with storage separated from compute
// (npm run datasilo:up; skipped when it is not running). The cell is commercial and has no BigQuery, so an organisation
// chooses a Data Silo or its own store. The Warehouse is created there; provisioning makes the organisation's storage
// vault and database and the tables, and backfills them through the federated engine; it is changed at the source,
// read as of an instant, aggregated, reconciled, written by observations and the Action ledger, swept and purged. What
// is not built for a Data Silo yet (direct SQL access, hand-over, export, moving cells) is refused saying so.
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { exportWarehouse, grantWarehouseSqlAccess, handOverWarehouse, purgeWarehouse } from '../../src/contracts/warehouse/access.contract.ts';
import { applyWarehouseObservations } from '../../src/contracts/warehouse/observations.contract.ts';
import { aggregateWarehouse, readWarehouseAsOf, readWarehouseHistory } from '../../src/contracts/warehouse/read.contract.ts';
import { sweepWarehouse } from '../../src/contracts/warehouse/retention.contract.ts';
import {
  createWarehouse, getWarehouse, purgeActionLedgerValues, reconcileWarehouse, setActionLedger, syncWarehouse, writeActionLedger, type WarehouseView,
} from '../../src/contracts/warehouse/warehouse.contract.ts';
import { getSiloesSetting } from '../../src/contracts/siloes/siloes.contract.ts';
import { createDorisAdapter, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import { billableBytes, vaultOf } from '../../src/services/warehouse-schema/dataSiloStore.service.ts';
import { measureVault, VAULT_MEASURE_EVERY_MS } from '../../src/services/warehouse-reconcile/dataSiloMetering.service.ts';
import { createObjectStore } from '../../src/infra/objectStorage.infra.ts';
import pg from 'pg';
import { CELL_ID } from '../db/fixtures.helper.ts';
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

/** The cell's Data Silo: the engine, and the test environment's S3 store (as the engine's nodes reach it) for vaults. */
const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
  // ENG-678: where Silo itself reaches the vault store, to measure what it holds; the engine reaches it as s3:8333.
  DATA_SILO_VAULT_SILO_ENDPOINT: S3,
  // ENG-677: the meter's windows, a second long here.
  DATA_SILO_METERING_INTERVAL_SECONDS: '1',
  // ENG-679: every write a bulk load, from one row, through the frontend's HTTP port to the backend's public endpoint.
  DATA_SILO_HTTP_PORT: process.env['DATA_SILO_TEST_HTTP_PORT'] ?? '58030', DATA_SILO_LOAD_REDIRECT: 'public', DATA_SILO_BULK_ROWS: '1',
};

let wb: WritebackCell;
let doris: DorisAdapter;
let manifest: OntologyManifest;
let warehouse: WarehouseView;

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
/** The engine, asked directly: what the Data Silo holds. */
const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const dataSiloTables = async () => (await engine(`select table_name as name from information_schema.tables where table_schema = '${warehouse.dataset}' order by table_name`))
  .map((r) => String(r['name']));

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const current = () => wb.gateway.call(getWarehouse, {}, wb.cell.as(wb.root));
const runs = async () => (await sql('select mode, status, error from siloes.warehouse_sync_runs order by started_at, id')).rows as { mode: string; status: string; error: string | null }[];
const synced = (count: number) => until(`${count} sync runs to finish`, async () => {
  const all = await runs();
  const failed = all.find((r) => r.status === 'failed');
  if (failed !== undefined) throw new Error(`a sync failed: ${failed.error}`);
  return all.length >= count && all.every((r) => r.status === 'completed') ? all : undefined;
});

const type = () => manifest.objectTypes.find((t) => t.id === wb.orderTypeId)!;
const property = (apiName: string) => type().properties.find((p) => p.apiName === apiName)!.identityId;
const orderRows = async () => engine(`select \`customer\`, \`status\`, cast(\`amount\` as string) as amount_text, \`_first_observed_at\` as first
  from \`${warehouse.dataset}\`.\`order\` order by \`amount\``);
const nominated = () => [{ objectTypeId: wb.orderTypeId, properties: ['customer', 'status', 'amount'] }];
const keyed = () => ({ ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });

describe('a Warehouse kept in a Data Silo (ENG-670)', { skip: reachable ? false : `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` }, () => {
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
        // No BIGQUERY_* at all: an organisation keeps a Warehouse in a Data Silo or its own store.
        const env = { WAREHOUSE_BATCH_ROWS: '4', ...DATA_SILO };
        await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app', { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', ...DATA_SILO });
        await cell.start(createWarehouseSchemaService(), 'warehouse-schema', 'test_app', { ...env, HTTP_PORT: String(schemaPort) });
        await cell.start(createWarehouseSyncService({ schedule: false }), 'warehouse-sync', 'test_app', env);
        await cell.start(createWarehouseReconcileService({ schedule: false }), 'warehouse-reconcile', 'test_app', env);
        await cell.start(createWarehouseAccessService({ schedule: false }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
      },
    });
    await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
    await wb.enableWrites(wb.sqlConnection);
    manifest = await wb.cell.client('warehouse-schema').call(getManifest, { query: {} }, wb.cell.as(wb.root));
  });

  after(async () => {
    // The organisation's database, if a test stopped before the purge.
    if (warehouse !== undefined) await doris.run({ text: `drop database if exists \`${warehouse.dataset}\` force`, values: [] }).catch(() => undefined);
    // Its engine user and workload group, if a test stopped before the purge (ENG-700): the engine holds only so many groups.
    if (warehouse !== undefined) {
      await doris.run({ text: `drop user if exists '${warehouse.dataset}'@'%'`, values: [] }).catch(() => undefined);
      await doris.run({ text: `drop workload group if exists ${warehouse.dataset} for default_compute_group`, values: [] }).catch(() => undefined);
      await doris.run({ text: 'drop workload group if exists ds_plan_pilot for default_compute_group', values: [] }).catch(() => undefined);
    }
    await doris?.close();
    await wb?.close();
  });

  test('the cell offers a Data Silo; without BigQuery, a Warehouse is kept there or in the organisation\'s own store, never both', async () => {
    const setting = await wb.gateway.call(getSiloesSetting, {}, wb.cell.as(wb.root));
    assert.deepEqual(setting.stores, { onSiteOnly: false, siloWarehouse: false, dataSilo: true });
    await assert.rejects(wb.gateway.call(createWarehouse, { body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated() } }, keyed()),
      (e: { code?: string; message?: string }) => e.code === 'warehouse.store_required' && /Data Silo or your own store/.test(e.message ?? ''));
    await assert.rejects(wb.gateway.call(createWarehouse, {
      body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated(), dataSilo: true, keptIn: { connectionId: wb.sqlConnection, schema: 'silo' }, storeAcknowledged: true },
    }, keyed()), { code: 'warehouse.one_place' });
  });

  test('provisioning makes the organisation\'s vault, its database and the tables, and backfills them', async () => {
    const created = await wb.gateway.call(createWarehouse, { body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated(), dataSilo: true } }, keyed());
    assert.equal(created.keptOn, 'data_silo');
    assert.equal(created.projectId, null);
    assert.equal(created.keptIn, null);
    assert.match(created.dataset, /^ds_[0-9a-f]{20}$/);
    warehouse = await until('the Warehouse to be active', async () => {
      const w = await current();
      if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}: ${JSON.stringify(await runs())}`);
      return w.status === 'active' ? w : undefined;
    });
    assert.equal(warehouse.provisioningStep, 'backfill_started');
    assert.deepEqual(await dataSiloTables(), ['order', 'order__history']);
    // Every table is kept in the organisation's own vault, named for it.
    const text = String(Object.values((await engine(`show create table \`${warehouse.dataset}\`.\`order\``))[0]!)[1]);
    assert.equal(vaultOf(text), warehouse.dataset);
    // The organisation's own engine user (ENG-676): its own database and vault, the cell's compute group, and its workload
    // group, recorded: in this shared (commercial) cell its plan's, a pilot's with no entitlement (D-20).
    const grants = JSON.stringify(await engine(`show grants for '${warehouse.dataset}'@'%'`));
    assert.match(grants, new RegExp(`${warehouse.dataset}`));
    assert.doesNotMatch(grants, /silo_test_vault|silo_test_other_vault/, 'no other vault');
    const property = await engine(`show property for '${warehouse.dataset}' like 'default_workload_group'`);
    assert.equal(property[0]?.['Value'], 'ds_plan_pilot');
    const { rows: project } = await sql('select data_silo_database, data_silo_vault, data_silo_group, gcp_project_id from siloes.warehouse_projects where id = $1', [warehouse.id]);
    assert.deepEqual(project[0], { data_silo_database: warehouse.dataset, data_silo_vault: warehouse.dataset, data_silo_group: 'ds_plan_pilot', gcp_project_id: null });
    const rows = await orderRows();
    assert.equal(rows.length, 10);
    assert.deepEqual(rows.slice(0, 2).map((r) => [r['customer'], r['status'], r['amount_text']]), [['customer 1', 'open', '10.000000000'], ['customer 2', 'open', '20.000000000']]);
    assert.ok(rows.every((r) => r['first'] !== null), 'each object\'s first observation is written');
    assert.equal(warehouse.tables.find((t) => t.kind === 'current')?.rowCount, 10);
  });

  test('the Data Silo is metered: its billable bytes, the tablets\' sizes summed, recorded as a storage measurement (ENG-677)', async () => {
    // The engine refreshes tablet sizes every tablet_stat_update_interval_second (60 s by default).
    const expected = await until('the engine to report the tables\' sizes', async () => {
      const bytes = await billableBytes(doris, { database: warehouse.dataset });
      return bytes > 0n ? bytes : undefined;
    }, 120_000);
    const latest = await until('a Data Silo measurement of those bytes', async () => {
      const { rows } = await sql(`select payload from platform.outbox where event = 'storage_measured' and payload->>'store' = 'data_silo'
        and payload->>'siloId' = $1 order by id desc limit 1`, [warehouse.siloId]);
      const payload = rows[0]?.payload as { bytesHeld: string; providerCost: string; period: string } | undefined;
      return payload !== undefined && payload.bytesHeld === String(expected) ? payload : undefined;
    }, 60_000);
    assert.equal(latest.bytesHeld, String(expected));
    assert.equal(latest.providerCost, '0.000000', 'no price until ENG-671; billing leaves the data_silo store out');
    assert.match(latest.period, /^\d{4}-\d{2}$/);
  });

  test('what the vault physically holds is measured once a day beside the billable bytes, never billed (ENG-678)', async () => {
    const pool = new pg.Pool({ connectionString: wb.cell.h.url('test_app'), max: 2 });
    try {
      const store = await createObjectStore({ provider: 's3', filesBucket: BUCKET, s3Endpoint: S3, s3Region: 'eu-west-2', s3ForcePathStyle: true, s3AccessKeyId: 'local', s3SecretAccessKey: 'local' });
      const { rows: [project] } = await sql('select id, data_silo_vault from siloes.warehouse_projects where organisation_id = $1', [wb.cell.org]);
      const listed = await store.listDated!('files', `${CELL_ID}/${project.data_silo_vault}` as never, 100_000);
      const physical = listed.reduce((total, o) => total + BigInt(o.bytes), 0n);
      assert.ok(listed.length > 0 && physical > 0n, 'the vault holds the Warehouse\'s tables');
      const billable = await billableBytes(doris, { database: warehouse.dataset });
      const start = Date.now() + 2 * VAULT_MEASURE_EVERY_MS;
      let now = start;
      const deps = { databases: { pool: () => pool }, logger: { failure: () => undefined }, dataSilo: { admin: doris }, intervalSeconds: 3_600,
        now: () => now, vault: { store, cellId: CELL_ID } } as never;
      const rowsOf = async () => (await sql(`select objects, physical_bytes, billable_bytes, truncated from siloes.data_silo_vault_measurements
        where warehouse_project_id = $1 and measured_at >= $2 order by measured_at`, [project.id, new Date(start).toISOString()])).rows;
      await measureVault(deps, wb.cell.org, { id: project.id, dataSiloVault: project.data_silo_vault }, async () => billable);
      const [first] = await rowsOf();
      assert.ok(first !== undefined, 'a measurement is recorded');
      assert.ok(Number(first.objects) >= listed.length && BigInt(first.physical_bytes) >= physical, 'every object under the vault\'s path counted and summed');
      assert.equal(first.billable_bytes, String(billable), 'beside the billable bytes');
      assert.ok(BigInt(first.physical_bytes) >= BigInt(first.billable_bytes), 'the store holds at least what is billed');
      assert.equal(first.truncated, false);
      // Within the day, nothing more; a day on, measured again.
      now = start + 3_600_000;
      await measureVault(deps, wb.cell.org, { id: project.id, dataSiloVault: project.data_silo_vault }, async () => billable);
      assert.equal((await rowsOf()).length, 1, 'at most one a day');
      now = start + VAULT_MEASURE_EVERY_MS + 60_000;
      await measureVault(deps, wb.cell.org, { id: project.id, dataSiloVault: project.data_silo_vault }, async () => billable);
      assert.equal((await rowsOf()).length, 2, 'measured again a day on');
      // Never billed: no storage measurement carries it.
      const { rows: billed } = await sql(`select count(*)::int as n from platform.outbox where event = 'storage_measured' and payload ? 'physicalBytes'`);
      assert.equal(billed[0].n, 0);
    } finally {
      await pool.end();
    }
  });

  test('a change at the source becomes history; an as-of read and a history read answer from the Data Silo', async () => {
    const before = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await wb.customer.query(`update sales.orders set status = 'closed' where id = 3`);
    const sofar = (await runs()).length;
    await wb.gateway.call(syncWarehouse, { params: { warehouseId: warehouse.id }, body: { mode: 'scheduled' } }, wb.cell.as(wb.root));
    await synced(sofar + 1);
    // JSON as the client reads it back: the values, not their text.
    const history = await engine(`select \`property\`, \`previous_value\` as previous, \`new_value\` as next from \`${warehouse.dataset}\`.\`order__history\``);
    assert.deepEqual(history, [{ property: 'status', previous: 'open', next: 'closed' }]);
    assert.equal((await orderRows()).find((r) => r['customer'] === 'customer 3')?.['status'], 'closed');

    const executor = wb.cell.client('executor');
    const asOf = await executor.call(readWarehouseAsOf, {
      body: { objectTypeId: wb.orderTypeId, properties: [property('customer'), property('status')], filters: [], asOf: before, limit: 100 },
    }, wb.cell.as(wb.root));
    assert.equal(asOf.outcome, 'read');
    if (asOf.outcome !== 'read') return;
    assert.equal(asOf.rows.length, 10);
    assert.equal(asOf.rows.find((r) => r.values['customer'] === 'customer 3')?.values['status'], 'open', 'as it stood then');
    const closed = await executor.call(readWarehouseAsOf, {
      body: { objectTypeId: wb.orderTypeId, properties: [property('customer')], filters: [{ property: property('status'), op: 'eq', value: 'closed' }],
        asOf: new Date().toISOString(), limit: 100 },
    }, wb.cell.as(wb.root));
    assert.deepEqual(closed.outcome === 'read' && closed.rows.map((r) => r.values['customer']), ['customer 3']);
    const bounded = await executor.call(readWarehouseAsOf, {
      body: { objectTypeId: wb.orderTypeId, properties: [property('customer')], filters: [], asOf: new Date().toISOString(), limit: 9 },
    }, wb.cell.as(wb.root));
    assert.deepEqual(bounded, { outcome: 'declined', reason: 'bounded' }, 'past its bound, never cut short');

    const changes = await executor.call(readWarehouseHistory, {
      body: { objectTypeId: wb.orderTypeId, properties: [property('status')], from: before, to: new Date(Date.now() + 60_000).toISOString(),
        objectIds: asOf.rows.map((r) => r.objectId), limit: 100 },
    }, wb.cell.as(wb.root));
    assert.equal(changes.outcome, 'read');
    assert.deepEqual(changes.outcome === 'read' && changes.changes.map((c) => [c.property, c.previous, c.value]), [['status', 'open', 'closed']]);
  });

  test('an aggregate is counted by the engine, with its rules for disputes', async () => {
    const out = await wb.cell.client('executor').call(aggregateWarehouse, {
      body: {
        objectTypeId: wb.orderTypeId, groupBy: [property('status')],
        measures: [{ as: 'orders', fn: 'count' }, { as: 'total', fn: 'sum', property: property('amount') }, { as: 'largest', fn: 'max', property: property('amount') }],
        filters: [{ property: property('amount'), op: 'gte', value: 20 }], limit: 10,
      },
    }, wb.cell.as(wb.root));
    assert.equal(out.outcome, 'read');
    if (out.outcome !== 'read') return;
    assert.equal(out.population, 9, 'the order of 10 is filtered out');
    assert.deepEqual(out.groups.map((g) => [g.key['status'], g.objects, g.measures['orders'], g.measures['total'], g.measures['largest']]),
      [['closed', 1, 1, 30, 30], ['open', 8, 8, 510, 100]]);
  });

  test('reconciling counts and samples the Data Silo\'s table; observations change one property and carry the rest', async () => {
    const reconciled = await wb.gateway.call(reconcileWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root));
    assert.deepEqual(reconciled.tables.map((t) => [t.sourceCount, t.tableCount, t.missing, t.outcome]), [[10, 10, 0, 'in_step']]);
    const objects = await wb.cell.client('executor').call(readWarehouseAsOf, {
      body: { objectTypeId: wb.orderTypeId, properties: [property('customer')], filters: [], asOf: new Date().toISOString(), limit: 100 },
    }, wb.cell.as(wb.root));
    const fifth = objects.outcome === 'read' ? objects.rows.find((r) => r.values['customer'] === 'customer 5')! : undefined;
    const firstBefore = (await orderRows()).find((r) => r['customer'] === 'customer 5')!['first'];
    const applied = await wb.cell.client('siloes-capture').call(applyWarehouseObservations, {
      body: { siloId: warehouse.siloId, entries: [{
        objectTypeId: wb.orderTypeId, objectRef: fifth!.objectId, property: 'customer', value: 'customer five', observedAt: new Date().toISOString(),
        connectionId: wb.sqlConnection,
      }] },
    }, wb.cell.as(wb.root));
    assert.deepEqual([applied.applied, applied.history], [1, 1]);
    const changed = (await orderRows()).find((r) => r['customer'] === 'customer five')!;
    assert.deepEqual([changed['status'], changed['amount_text']], ['open', '50.000000000'], 'the columns it did not name are carried over');
    assert.equal(changed['first'], firstBefore, 'the first observation stays');
    assert.equal((await orderRows()).length, 10, 'replaced, never added');
  });

  test('the Action ledger is a table there too; a receipt purge clears its values', async () => {
    await wb.gateway.call(setActionLedger, { params: { warehouseId: warehouse.id }, body: { mode: 'values', disclosureAcknowledged: true } }, wb.cell.as(wb.root));
    assert.ok((await dataSiloTables()).includes('action_ledger'));
    const receiptId = uuidv7();
    const row = {
      ledgerId: uuidv7(), mutationId: uuidv7(), receiptId, commitId: null, actionType: 'close_order@1', genericEdit: false, riskClass: 'data' as const,
      objectType: 'order', objectId: uuidv7(), connectionId: wb.sqlConnection, operation: 'update_partial' as const, fields: ['status'],
      priorValues: { status: 'open' }, newValues: { status: 'closed' }, proposer: wb.root.membershipId!, approvers: [], selfApproved: true,
      origin: 'action' as const, outcome: 'verified' as const, revertsMutationId: null, proposedAt: null, executedAt: new Date().toISOString(), markingIds: [],
    };
    const actions = wb.cell.client('actions');
    assert.equal((await actions.call(writeActionLedger, { body: { receiptId, rows: [row] } }, wb.cell.as(wb.root))).written, 1);
    assert.equal((await actions.call(writeActionLedger, { body: { receiptId, rows: [row] } }, wb.cell.as(wb.root))).written, 0, 'once by ledger id');
    const ledger = async () => engine(`select cast(\`prior_values\` as string) as prior, cast(\`new_values\` as string) as next, cast(\`fields\` as string) as fields
      from \`${warehouse.dataset}\`.\`action_ledger\``);
    assert.deepEqual(await ledger(), [{ prior: '{"status":"open"}', next: '{"status":"closed"}', fields: '["status"]' }]);
    assert.equal((await actions.call(purgeActionLedgerValues, { body: { receiptIds: [receiptId] } }, wb.cell.as(wb.root))).rows, 1);
    assert.deepEqual(await ledger(), [{ prior: null, next: null, fields: '["status"]' }]);
  });

  test('direct SQL access, hand-over and export are not built for a Data Silo yet, and are refused saying so', async () => {
    await assert.rejects(wb.gateway.call(grantWarehouseSqlAccess, { params: { warehouseId: warehouse.id }, body: { googleIdentity: 'analyst@acme.example' } },
      wb.cell.as(wb.root)), { code: 'warehouse.data_silo_access' });
    await assert.rejects(wb.gateway.call(handOverWarehouse, { params: { warehouseId: warehouse.id }, body: { destination: 'organizations/123' } },
      wb.cell.as(wb.root)), { code: 'warehouse.data_silo_hand_over' });
    await assert.rejects(wb.gateway.call(exportWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root)), { code: 'warehouse.data_silo_export' });
  });

  test('the retention sweep removes history before its cutoff; purging drops the organisation\'s database', async () => {
    const swept = await wb.cell.client('siloes-capture').call(sweepWarehouse, {
      params: { siloId: warehouse.siloId }, body: { before: new Date(Date.now() + 60_000).toISOString() },
    }, wb.cell.as(wb.root));
    assert.equal(swept.historyRows, 2, 'the status change and the observation');
    const purged = await wb.cell.client('siloes-capture').call(purgeWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root));
    assert.deepEqual([purged.projectDeleted, purged.keyDestroyed, purged.tables], [false, false, 3]);
    assert.deepEqual(await engine(`select schema_name from information_schema.schemata where schema_name = '${warehouse.dataset}'`), [], 'the database is gone');
    await assert.rejects(engine(`show grants for '${warehouse.dataset}'@'%'`), 'and its engine user');
    assert.equal((await current()).status, 'purged');
  });
});
