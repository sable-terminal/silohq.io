// ENG-693 (Tommy, 22 December 2026, D-19 1A): the organisation's Warehouse in SQL, each person seeing it only as Silo's
// policy lets them, through views of their own, on the real engine (npm run datasilo:up; skipped when it is not running).
// A Warehouse is kept in the Data Silo and backfilled; each person reads it in their own view database, made by Silo and
// granted to them alone: the types and properties they may see, masked or withheld as Silo masks them, and nothing of a
// type whose marking they do not hold. A change of policy takes effect at their next statement, and the Warehouse's own
// tables stay out of reach.
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { applyMarking, createFieldPolicy, createMarking, grantClearance, grantConnection, retireFieldPolicy } from '../../src/contracts/policy/governance.contract.ts';
import { readDataSilo, readDataSiloStatement, runDataSiloStatement } from '../../src/contracts/warehouse/dataSilo.contract.ts';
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
import type { Signed } from './connect.helper.ts';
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

};

let wb: WritebackCell;
let doris: DorisAdapter;
let manifest: OntologyManifest;
let warehouse: WarehouseView;
let member: Signed;

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
/** The engine, asked directly: what the Data Silo holds. */
const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;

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
const nominated = () => [{ objectTypeId: wb.orderTypeId, properties: ['customer', 'status', 'amount'] }];
const keyed = () => ({ ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
async function run(who: Signed, text: string) {
  const started = await wb.gateway.call(runDataSiloStatement, { body: { sql: text } }, { ...wb.cell.as(who), idempotencyKey: uuidv7() });
  return until(`the statement "${text.slice(0, 40)}"`, async () => {
    const read = await wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, wb.cell.as(who));
    return FINISHED.has(read.statement.status) ? read : undefined;
  }, 60_000);
}
const viewsOf = async (who: Signed) => (await wb.gateway.call(readDataSilo, {}, wb.cell.as(who))).warehouseViews!;

describe('the Warehouse in SQL, each person as Silo\'s policy lets them see it (ENG-693, D-19)', { skip: reachable ? false : `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` }, () => {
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
        await cell.start(createWarehouseAccessService({ schedule: false, streams: false }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
      },
    });
    await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
    manifest = await wb.cell.client('warehouse-schema').call(getManifest, { query: {} }, wb.cell.as(wb.root));
    member = await wb.cell.member('analyst@acme.example', 'Member', 'engineering');
    // The member reads the orders' connection, as anyone given it does.
    await wb.gateway.call(grantConnection, { body: { connectionId: wb.sqlConnection, grantee: { kind: "membership", id: member.membershipId }, access: "read" } }, wb.cell.as(wb.root));
    await wb.gateway.call(createWarehouse, { body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated(), dataSilo: true } }, keyed());
    warehouse = await until('the Warehouse to be active', async () => {
      const w = await current();
      if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}: ${JSON.stringify(await runs())}`);
      return w.status === 'active' ? w : undefined;
    });
    await synced(1);
  });

  after(async () => {
    const users = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    const views = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows as { engine_name: string }[];
    for (const v of views) await engine(`drop database if exists ${v.engine_name} force`).catch(() => undefined);
    if (warehouse !== undefined) {
      await engine(`drop database if exists \`${warehouse.dataset}\` force`).catch(() => undefined);
      await engine(`drop user if exists '${warehouse.dataset}'@'%'`).catch(() => undefined);
      await engine(`drop workload group if exists ${warehouse.dataset} for default_compute_group`).catch(() => undefined);
      await engine('drop workload group if exists ds_plan_pilot for default_compute_group').catch(() => undefined);
    }
    await doris?.close();
    await wb?.close();
  });

  test('a person reads the Warehouse in views of their own, exactly; the Warehouse\'s own tables stay out of reach', async () => {
    const mine = await viewsOf(wb.root);
    assert.match(mine, /^acme_wh_[0-9a-f]{12}$/);
    const read = await run(wb.root, `select customer, status, cast(amount as string) as amount_text from ${mine}.\`order\` order by amount limit 2`);
    assert.equal(read.statement.status, 'succeeded', read.statement.failureMessage ?? '');
    assert.deepEqual(read.result!.rows, [['customer 1', 'open', '10.000000000'], ['customer 2', 'open', '20.000000000']]);
    assert.equal((await run(wb.root, `select count(*) from ${mine}.order__history`)).statement.status, 'succeeded');
    const base = await run(wb.root, `select count(*) from \`${warehouse.dataset}\`.\`order\``);
    assert.equal(base.statement.status, 'failed', 'the table under the view is refused');
    // Another person's views are theirs alone.
    const theirs = await viewsOf(member);
    assert.notEqual(theirs, mine);
    assert.equal((await run(member, `select count(*) from ${mine}.\`order\``)).statement.status, 'failed');
  });

  test('a mask shows what Silo shows, a withheld property is null, a denied one is not there; a change takes effect at the next statement', async () => {
    const theirs = await viewsOf(member);
    const before = await run(member, `select customer from ${theirs}.\`order\` order by customer limit 1`);
    assert.equal(before.statement.status, 'succeeded', before.statement.failureMessage ?? '');
    assert.deepEqual(before.result!.rows, [['customer 1']]);
    const memberRole = wb.cell.roles['Member']!;
    const masked = await wb.gateway.call(createFieldPolicy, { body: { target: { propertyId: property('customer') }, effect: 'mask', appliesTo: { roleId: memberRole, includeDescendants: false } } }, wb.cell.as(wb.root));
    await wb.gateway.call(createFieldPolicy, { body: { target: { propertyId: property('status') }, effect: 'redact', appliesTo: { roleId: memberRole, includeDescendants: false } } }, wb.cell.as(wb.root));
    await wb.gateway.call(createFieldPolicy, { body: { target: { propertyId: property('amount') }, effect: 'deny', appliesTo: { roleId: memberRole, includeDescendants: false } } }, wb.cell.as(wb.root));
    const after = await run(member, `select customer, status from ${theirs}.\`order\` order by silo_object_id limit 1`);
    assert.equal(after.statement.status, 'succeeded', after.statement.failureMessage ?? '');
    assert.match(String(after.result!.rows[0]![0]), /^\*\*\*\*er \d$/);
    assert.equal(after.result!.rows[0]![1], null);
    assert.equal((await run(member, `select amount from ${theirs}.\`order\``)).statement.status, 'failed', 'a denied property is not there');
    assert.deepEqual((await run(member, `select distinct property from ${theirs}.order__history`)).result!.rows, [], 'no changes of what is not shown in full');
    // The Super admin is not under these policies.
    assert.deepEqual((await run(wb.root, `select customer from ${await viewsOf(wb.root)}.\`order\` order by customer limit 1`)).result!.rows, [['customer 1']]);
    await wb.gateway.call(retireFieldPolicy, { params: { fieldPolicyId: masked.id } }, wb.cell.as(wb.root));
    assert.deepEqual((await run(member, `select customer from ${theirs}.\`order\` order by customer limit 1`)).result!.rows, [['customer 1']]);
  });

  test('a type whose marking the person does not hold is not there at all; cleared, it is', async () => {
    const theirs = await viewsOf(member);
    const marking = (await wb.gateway.call(createMarking, { body: { name: 'Commercial', kind: 'compartment' } }, wb.cell.as(wb.root))).id;
    await wb.gateway.call(grantClearance, { body: { markingId: marking, holder: { kind: 'membership', id: wb.root.membershipId } } }, wb.cell.as(wb.root));
    await wb.gateway.call(applyMarking, { body: { markingId: marking, resource: { type: 'object_type', id: wb.orderTypeId } } }, wb.cell.as(wb.root));
    assert.equal((await run(member, `select count(*) from ${theirs}.\`order\``)).statement.status, 'failed');
    assert.equal((await run(wb.root, `select count(*) from ${await viewsOf(wb.root)}.\`order\``)).statement.status, 'succeeded', 'cleared, it is there');
    await wb.gateway.call(grantClearance, { body: { markingId: marking, holder: { kind: 'membership', id: member.membershipId } } }, wb.cell.as(wb.root));
    assert.equal((await run(member, `select count(*) from ${theirs}.\`order\``)).statement.status, 'succeeded');
  });
});
