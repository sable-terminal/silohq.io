// D326 (ENG-587): the Warehouse kept in the organisation's own database instead of Silo's BigQuery
// (docs/siloCapabilityProgramme.doc.md, "D326: copies where the customer keeps them"). The cell is the
// sovereign build (ENG-593): no BigQuery at all, and connect-runtime keeps copies only on site, so a
// cloud store is refused. The store is a Postgres connection reached through the Silo Agent (a fake agent
// running each statement in a throwaway database, as the write-back tests do); actions signs each
// call's grant. The Warehouse is made there, backfilled through the federated engine, changed at
// the source, read as of an instant, aggregated, reconciled, written by observations and the Action
// ledger, swept and purged, all in the organisation's own schema.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { exportWarehouse, grantWarehouseSqlAccess, handOverWarehouse, purgeWarehouse } from '../../src/contracts/warehouse/access.contract.ts';
import { applyWarehouseObservations } from '../../src/contracts/warehouse/observations.contract.ts';
import { aggregateWarehouse, readWarehouseAsOf, readWarehouseHistory } from '../../src/contracts/warehouse/read.contract.ts';
import { sweepWarehouse } from '../../src/contracts/warehouse/retention.contract.ts';
import {
  createWarehouse, getWarehouse, purgeActionLedgerValues, reconcileWarehouse, setActionLedger, syncWarehouse, writeActionLedger, type WarehouseView,
} from '../../src/contracts/warehouse/warehouse.contract.ts';
import { checkSiloFiles } from '../../src/contracts/connect-runtime/siloFiles.contract.ts';
import { checkSiloStore, keptTableName } from '../../src/contracts/connect-runtime/siloStore.contract.ts';
import { getSiloesSetting } from '../../src/contracts/siloes/siloes.contract.ts';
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
import { replayWatch } from '../../src/contracts/scheduler/cron.contract.ts';
import { warehouseCoverage } from '../../src/contracts/warehouse/read.contract.ts';
import { createSchedulerService } from '../../src/routes/scheduler/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
let manifest: OntologyManifest;
/** The sovereign build, carrying the Warehouse (ENG-593); its cell kind stays the test cell's. */
const SOVEREIGN = { SILO_BUILD_TARGET: 'sovereign', SILO_APPROVED_CAPABILITIES: 'siloes_capture,siloes_import,object_index,warehouse' };
let warehouse: WarehouseView;
/** ENG-611: an instant before the source changed, and the change's object, for the replay. */
let beforeChange = '';
let schemaPort = 0;
const SCHEMA = 'silo_warehouse';

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
const customerTables = async () => (await wb.customer.query(
  'select table_name from information_schema.tables where table_schema = $1 order by table_name', [SCHEMA])).rows.map((r) => r.table_name as string);

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const current = () => wb.gateway.call(getWarehouse, {}, wb.cell.as(wb.root));
const runs = async () => (await sql('select mode, status, error from siloes.warehouse_sync_runs order by started_at, id')).rows as { mode: string; status: string; error: string | null }[];
/** Every sync run so far finished, and at least this many of them. */
const synced = (count: number) => until(`${count} sync runs to finish`, async () => {
  const all = await runs();
  const failed = all.find((r) => r.status === 'failed');
  if (failed !== undefined) throw new Error(`a sync failed: ${failed.error}`);
  return all.length >= count && all.every((r) => r.status === 'completed') ? all : undefined;
});

const type = () => manifest.objectTypes.find((t) => t.id === wb.orderTypeId)!;
const property = (apiName: string) => type().properties.find((p) => p.apiName === apiName)!.identityId;
const table = (name: string) => keptTableName(warehouse.siloId, name);
const orderRows = async () => (await wb.customer.query(
  `select "customer", "status", "amount"::text as amount_text, "_first_observed_at" as first from ${SCHEMA}.${table('order')} order by "amount"`)).rows;

before(async () => {
  wb = await createWritebackCell({
    // actions before connect-runtime, which asks it for each call's grant.
    early: [{ definition: createActionsService({ sweep: false }), name: 'actions' }],
    runtimeEnv: SOVEREIGN,
    start: async (cell) => {
      await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
      await cell.start(resolutionService, 'resolution', 'test_app');
      // ENG-611: an as-of plan asks warehouse-schema what history it holds (the planner, and the executor that plans in
      // process); it starts later, at a port they are told now.
      schemaPort = await freePort();
      await cell.start(plannerService, 'planner', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
      await cell.start(executorService, 'executor', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
      // ENG-611: the scheduler replays a watch against the history kept here (it runs the set through the executor).
      await cell.start(createSchedulerService({ sweep: false }), 'scheduler', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
      // No BIGQUERY_* at all: a cell without Silo's BigQuery keeps Warehouses only in the organisation's own store.
      const env = { WAREHOUSE_BATCH_ROWS: '4', ...SOVEREIGN };
      await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app', { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', ...SOVEREIGN });
      await cell.start(createWarehouseSchemaService(), 'warehouse-schema', 'test_app', { ...env, HTTP_PORT: String(schemaPort) });
      await cell.start(createWarehouseSyncService({ schedule: false }), 'warehouse-sync', 'test_app', env);
      await cell.start(createWarehouseReconcileService({ schedule: false }), 'warehouse-reconcile', 'test_app', env);
      await cell.start(createWarehouseAccessService({ schedule: false }), 'warehouse-access', 'test_app', env);
      await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
    },
  });
  await wb.customer.query(`create schema ${SCHEMA}`);
  // Siloes are off until a super admin switches them on (spec 66.6).
  await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
  await wb.enableWrites(wb.sqlConnection);
  manifest = await wb.cell.client('warehouse-schema').call(getManifest, { query: {} }, wb.cell.as(wb.root));
});

after(async () => {
  await wb?.close();
});

const nominated = () => [{ objectTypeId: wb.orderTypeId, properties: ['customer', 'status', 'amount'] }];
const keyed = () => ({ ...wb.cell.as(wb.root), idempotencyKey: uuidv7() });

describe('the Warehouse kept in the organisation\'s own database (D326, ENG-587)', () => {
  test('without Silo\'s BigQuery, only a Warehouse kept in the organisation\'s store is made; its disclosure must be accepted', async () => {
    // The page offers only the organisation's own store, on site (ENG-593).
    const setting = await wb.gateway.call(getSiloesSetting, {}, wb.cell.as(wb.root));
    assert.deepEqual(setting.stores, { onSiteOnly: true, siloWarehouse: false, dataSilo: false });
    await assert.rejects(wb.gateway.call(createWarehouse, { body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated() } }, keyed()),
      { code: 'warehouse.store_required' });
    await assert.rejects(wb.gateway.call(createWarehouse, {
      body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated(), keptIn: { connectionId: wb.sqlConnection, schema: SCHEMA } },
    }, keyed()), { code: 'warehouse.store_not_acknowledged' });
    // A schema that is not there fails the check, saying where.
    await assert.rejects(wb.gateway.call(createWarehouse, {
      body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated(), keptIn: { connectionId: wb.sqlConnection, schema: 'no_such_schema' }, storeAcknowledged: true },
    }, keyed()), (error: { code?: string; message?: string }) => error.code === 'warehouse.store_check_failed' && /create_table/.test(error.message ?? ''));
    assert.deepEqual(await customerTables(), [], 'the check leaves nothing behind');
  });

  test('the sovereign build keeps copies only on site: a store the cell reaches itself is refused before anything is put there (ENG-593)', async () => {
    await wb.enableWrites(wb.restConnection);
    const checked = await wb.cell.client('siloes-import').call(checkSiloFiles, { body: { connectionId: wb.restConnection, folder: 'silo' } }, wb.cell.as(wb.root));
    assert.equal(checked.ok, false);
    assert.deepEqual(checked.steps.map((s) => [s.step, s.ok, s.code]), [['connection', false, 'silo_files.not_on_site']]);
    assert.match(checked.steps[0]!.problem ?? '', /on site only/);
    // A database reached through the Silo Agent is on site: its check runs every step.
    const onSite = await wb.cell.client('warehouse-provisioner').call(checkSiloStore, { body: { connectionId: wb.sqlConnection, schema: SCHEMA } }, wb.cell.as(wb.root));
    assert.equal(onSite.ok, true, JSON.stringify(onSite.steps));
    assert.deepEqual(await customerTables(), []);
  });

  test('provisioning makes its tables there and backfills them; no project, dataset or key of Silo\'s', async () => {
    const created = await wb.gateway.call(createWarehouse, {
      body: { purpose: 'Order history', retentionDays: 365, objectTypes: nominated(), keptIn: { connectionId: wb.sqlConnection, schema: SCHEMA }, storeAcknowledged: true },
    }, keyed());
    assert.equal(created.projectId, null);
    assert.equal(created.dataset, SCHEMA);
    assert.deepEqual(created.keptIn && { ...created.keptIn, acknowledgedAt: typeof created.keptIn.acknowledgedAt },
      { connectionId: wb.sqlConnection, schema: SCHEMA, dialect: 'postgres', acknowledgedBy: wb.root.membershipId, acknowledgedAt: 'string' });
    warehouse = await until('the Warehouse to be active', async () => {
      const w = await current();
      if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}: ${JSON.stringify(await runs())}`);
      return w.status === 'active' ? w : undefined;
    });
    assert.equal(warehouse.provisioningStep, 'backfill_started');
    assert.deepEqual(await customerTables(), [table('order'), table('order__history')].sort());
    const rows = await orderRows();
    assert.equal(rows.length, 10);
    assert.deepEqual(rows.slice(0, 2).map((r) => [r.customer, r.status, r.amount_text]), [['customer 1', 'open', '10.000000000'], ['customer 2', 'open', '20.000000000']]);
    assert.ok(rows.every((r) => r.first !== null), 'each object\'s first observation is written');
    assert.equal(warehouse.tables.find((t) => t.kind === 'current')?.rowCount, 10);
    // Read first by a reviewer: who accepted that the store's administrators can read what is kept there.
    const { rows: events } = await sql(`select payload from platform.outbox where event = 'audit_event' and payload->>'event' = 'silo_store_acknowledged'`);
    assert.equal(events.length, 1);
    assert.equal((events[0]!.payload as { detail: Record<string, string> }).detail['rows_dialect'], 'postgres');
    // Recorded, so nothing reads the organisation's catalogue.
    const { rows: recorded } = await sql('select object_table from siloes.store_tables where silo_id = $1 order by object_table', [warehouse.siloId]);
    assert.deepEqual(recorded.map((r) => r.object_table), ['wh__order', 'wh__order__history']);
  });

  test('a change at the source becomes history; an as-of read and a history read answer from the organisation\'s store', async () => {
    const before = new Date().toISOString();
    beforeChange = before;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await wb.customer.query(`update sales.orders set status = 'closed' where id = 3`);
    const sofar = (await runs()).length;
    await wb.gateway.call(syncWarehouse, { params: { warehouseId: warehouse.id }, body: { mode: 'scheduled' } }, wb.cell.as(wb.root));
    await synced(sofar + 1);
    const { rows: history } = await wb.customer.query(`select "property", "previous_value", "new_value" from ${SCHEMA}.${table('order__history')}`);
    assert.deepEqual(history, [{ property: 'status', previous_value: 'open', new_value: 'closed' }]);
    assert.equal((await orderRows()).find((r) => r.customer === 'customer 3')?.status, 'closed');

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

  test('ENG-611: a watch replayed against the history kept there: the set as it stood at each instant, and whether its condition would have been met', async () => {
    const definition = { kind: 'filter' as const, base: { objectTypeId: wb.orderTypeId }, predicate: { cel: 'object.status == "closed"', properties: [property('status')] } };
    const held = (await wb.cell.client('planner').call(warehouseCoverage, { body: { objectTypeIds: [wb.orderTypeId] } }, wb.cell.as(wb.root))).types[0]!;
    const caughtUp = held.watermark;
    const later = new Date(Date.parse(caughtUp) + 3_600_000).toISOString();
    const fde = wb.cell.client('fde-orchestrator');
    const any = await fde.call(replayWatch, { body: { definition, condition: { kind: 'result', operator: 'returned_rows' }, at: [later, caughtUp, beforeChange] } }, wb.cell.as(wb.root));
    assert.deepEqual(any, {
      outcome: 'replayed', points: [{ at: beforeChange, records: 0, met: false }, { at: caughtUp, records: 1, met: true }], met: 1,
      outside: 1, held: { from: held.historyFrom, to: held.watermark },
    }, 'none closed before the change, customer 3 after, oldest first; an hour past where the Warehouse caught up is not replayed');
    const changed = await fde.call(replayWatch, { body: { definition, condition: { kind: 'result', operator: 'differs_from_previous' }, at: [beforeChange, caughtUp, caughtUp] } },
      wb.cell.as(wb.root));
    assert.deepEqual(changed.outcome === 'replayed' && changed.points.map((p) => p.met), [false, true], 'the first has nothing before it; the same instant once');
    const early = await fde.call(replayWatch, { body: { definition, condition: { kind: 'result', operator: 'returned_rows' }, at: ['2020-01-01T00:00:00Z'] } }, wb.cell.as(wb.root));
    assert.deepEqual(early.outcome === 'unavailable' && early.code, 'plan.as_of_unavailable', 'before any history is held');
    const walked = await fde.call(replayWatch, { body: { definition: { kind: 'composite', operation: 'union', operands: [uuidv7(), uuidv7()] },
      condition: { kind: 'result', operator: 'returned_rows' }, at: [caughtUp] } }, wb.cell.as(wb.root));
    assert.deepEqual(walked.outcome === 'unavailable' && walked.code, 'plan.as_of_unsupported');
  });

  test('a large aggregate is counted over the kept table with the engine\'s rules', async () => {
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

  test('reconciling counts and samples the kept table; observations change one property and carry the rest', async () => {
    const reconciled = await wb.gateway.call(reconcileWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root));
    assert.deepEqual(reconciled.tables.map((t) => [t.sourceCount, t.tableCount, t.missing, t.outcome]), [[10, 10, 0, 'in_step']]);

    const executor = wb.cell.client('executor');
    const objects = await executor.call(readWarehouseAsOf, {
      body: { objectTypeId: wb.orderTypeId, properties: [property('customer')], filters: [], asOf: new Date().toISOString(), limit: 100 },
    }, wb.cell.as(wb.root));
    const fifth = objects.outcome === 'read' ? objects.rows.find((r) => r.values['customer'] === 'customer 5')! : undefined;
    const firstBefore = (await orderRows()).find((r) => r.customer === 'customer 5')!.first as Date;
    const applied = await wb.cell.client('siloes-capture').call(applyWarehouseObservations, {
      body: { siloId: warehouse.siloId, entries: [{
        objectTypeId: wb.orderTypeId, objectRef: fifth!.objectId, property: 'customer', value: 'customer five', observedAt: new Date().toISOString(),
        connectionId: wb.sqlConnection,
      }] },
    }, wb.cell.as(wb.root));
    assert.deepEqual([applied.applied, applied.history], [1, 1]);
    const after = (await orderRows()).find((r) => r.customer === 'customer five')!;
    assert.deepEqual([after.status, after.amount_text], ['open', '50.000000000'], 'the columns it did not name are carried over');
    assert.equal((after.first as Date).toISOString(), firstBefore.toISOString(), 'the first observation stays');
    assert.equal((await orderRows()).length, 10, 'replaced, never added');
  });

  test('the Action ledger is a table there too; a receipt purge clears its values', async () => {
    await wb.gateway.call(setActionLedger, { params: { warehouseId: warehouse.id }, body: { mode: 'values', disclosureAcknowledged: true } }, wb.cell.as(wb.root));
    assert.ok((await customerTables()).includes(table('action_ledger')));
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
    const ledger = async () => (await wb.customer.query(`select "prior_values", "new_values", "fields" from ${SCHEMA}.${table('action_ledger')}`)).rows;
    assert.deepEqual(await ledger(), [{ prior_values: { status: 'open' }, new_values: { status: 'closed' }, fields: ['status'] }]);
    assert.equal((await actions.call(purgeActionLedgerValues, { body: { receiptIds: [receiptId] } }, wb.cell.as(wb.root))).rows, 1);
    assert.deepEqual(await ledger(), [{ prior_values: null, new_values: null, fields: ['status'] }]);
  });

  test('direct SQL access, hand-over and export are the organisation\'s own there, and refused saying so', async () => {
    await assert.rejects(wb.gateway.call(grantWarehouseSqlAccess, { params: { warehouseId: warehouse.id }, body: { googleIdentity: 'analyst@acme.example' } },
      wb.cell.as(wb.root)), { code: 'warehouse.kept_access' });
    await assert.rejects(wb.gateway.call(handOverWarehouse, { params: { warehouseId: warehouse.id }, body: { destination: 'organizations/123' } },
      wb.cell.as(wb.root)), { code: 'warehouse.kept_hand_over' });
    await assert.rejects(wb.gateway.call(exportWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root)), { code: 'warehouse.kept_export' });
  });

  test('the retention sweep removes history before its cutoff; purging drops every table Silo made there and leaves the schema', async () => {
    const swept = await wb.cell.client('siloes-capture').call(sweepWarehouse, {
      params: { siloId: warehouse.siloId }, body: { before: new Date(Date.now() + 60_000).toISOString() },
    }, wb.cell.as(wb.root));
    assert.equal(swept.historyRows, 2, 'the status change and the observation');
    const purged = await wb.cell.client('siloes-capture').call(purgeWarehouse, { params: { warehouseId: warehouse.id } }, wb.cell.as(wb.root));
    assert.deepEqual([purged.projectDeleted, purged.keyDestroyed, purged.tables], [false, false, 3]);
    assert.deepEqual(await customerTables(), [], 'every table Silo made there is gone');
    assert.equal((await wb.customer.query(`select 1 from information_schema.schemata where schema_name = $1`, [SCHEMA])).rows.length, 1, 'the schema is theirs');
    assert.equal((await current()).status, 'purged');
  });
});
