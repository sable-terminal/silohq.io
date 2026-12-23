// The Warehouse (spec 69.12 to 69.23): an organisation's own BigQuery warehouse, built and
// kept by Silo. Four services share these contracts:
//
//   warehouse-provisioner  creates the Warehouse Silo and walks provisioning step by step
//                          (project, dataset, key, access, tables, backfill), each step
//                          recorded, retried from where it failed;
//   warehouse-schema       turns the nominated object types into tables (current, history,
//                          links) through the warehouse generator, following the ontology;
//   warehouse-sync         reads the nominated types through the federated engine, as the
//                          Warehouse's own service principal, and writes the tables;
//   warehouse-reconcile    compares row counts and a sample of keys with the sources and
//                          resyncs drift.
//
// The Action ledger (spec 48.2, 66.4) is a table of the Warehouse too: switched on by a
// holder of silo.enable, with its own disclosure, off by default; warehouse-schema creates
// it, and warehouse-sync writes the rows the actions service sends after each receipt.
//
// D326 (ENG-587): the Warehouse may be kept in the organisation's own database or warehouse
// instead (an existing one, on site or in any cloud), chosen when it is made, by someone who may
// switch Siloes on, its disclosure accepted and the store checked. Then there is no project,
// dataset or key of Silo's: provisioning makes the tables there and backfills them, and direct
// SQL access, hand-over and export are the organisation's own, in their store.
//
// Nothing here carries a record value, except the ledger's values when the person who
// switched it on chose them: views are references, counts and times.

import { z } from 'zod';
import { storeSchema } from '../connect-runtime/siloStore.contract.ts';
import { apiName } from '../ontology/manifest.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const WAREHOUSE_EVENTS = [
  'warehouse_provisioned', 'warehouse_provision_failed', 'warehouse_table_created', 'warehouse_schema_changed',
  'warehouse_backfill_completed', 'warehouse_sync_failed', 'warehouse_reconciled', 'warehouse_sql_access_granted',
  'warehouse_sql_access_revoked', 'warehouse_handed_over', 'warehouse_purged',
  // ENG-680: following the C.H.A.O.S map; a system kept when it is connected; a link table's standing changing.
  'warehouse_map_followed', 'warehouse_connection_kept', 'warehouse_link_standing_changed',
  // ENG-685: a system awaiting approval before it is copied, and the decision.
  'warehouse_source_awaiting_approval', 'warehouse_source_decided',
  // ENG-687: the organisation's own databases in its Data Silo, who may use them, and each statement run there.
  'data_silo_database_created', 'data_silo_database_dropped', 'data_silo_access_granted', 'data_silo_access_revoked', 'data_silo_statement_run',
  // ENG-688: a file loaded into one of the organisation's own tables.
  'data_silo_load_started', 'data_silo_load_finished',
  // ENG-703: an export from the Data Silo, never stopped by the compute allowance.
  'data_silo_export_started', 'data_silo_export_finished',
  // ENG-692 (D-20): an organisation moved to its plan's or its own workload group, and staff giving it one of its own.
  'data_silo_group_moved', 'data_silo_own_group_set',
  // ENG-694 (D-15): an alias function made for a person in one of the organisation's own databases, and removed.
  'data_silo_function_made', 'data_silo_function_removed',
  // ENG-701 (D-17): a view on its maker's rights removed, as its maker may no longer read a database it reads.
  'data_silo_view_removed',
  // ENG-688 (D-1): a stream from a Kafka topic into one of the organisation's own tables: made, paused, resumed, stopped.
  'data_silo_stream_created', 'data_silo_stream_paused', 'data_silo_stream_resumed', 'data_silo_stream_stopped',
  // ENG-691 (D-18): a share between organisations offered, accepted and ended, recorded on both sides.
  'data_silo_share_offered', 'data_silo_share_accepted', 'data_silo_share_ended',
  // ENG-693 (D-19 2A): a person's sign-in for their own tools made, and revoked; a tool signing in through the proxy.
  'data_silo_tool_credential_made', 'data_silo_tool_credential_revoked', 'data_silo_tool_signed_in',
  // ENG-708 (D-27): an Iceberg table's deleted rows removed from storage, asked for now or by the nightly run.
  'data_silo_deleted_rows_removal_started', 'data_silo_deleted_rows_removed',
  // ENG-712: files in the organisation's Iceberg prefix that no table named any more, left by a removal cut short, swept.
  'data_silo_unreferenced_files_removed',
  // The Action ledger (48.4)
  'ledger_enabled', 'ledger_disabled', 'ledger_row_written', 'ledger_purged',
] as const;
export type WarehouseEventName = (typeof WAREHOUSE_EVENTS)[number];

/** Provisioning steps in order (spec 69.13); provisioning_step names the last one done. */
export const PROVISIONING_STEPS = ['project_created', 'dataset_created', 'key_bound', 'access_granted', 'tables_created', 'backfill_started'] as const;
/** The steps of a Warehouse kept in a Data Silo (ENG-670): its storage vault, its database, then the tables and the backfill. */
export const DATA_SILO_STEPS = ['vault_created', 'database_created', 'tables_created', 'backfill_started'] as const;
export type ProvisioningStep = (typeof PROVISIONING_STEPS)[number] | (typeof DATA_SILO_STEPS)[number];
/**
 * Where an organisation keeps its Warehouse (ENG-670; decision 20 December 2026, all optional): Silo's
 * BigQuery, a Data Silo (Silo's own warehouse), or the organisation's own database or warehouse.
 */
export const WAREHOUSE_PLACES = ['bigquery', 'data_silo', 'own_store'] as const;
export type WarehousePlace = (typeof WAREHOUSE_PLACES)[number];

export const SYNC_MODES = ['backfill', 'stream', 'scheduled', 'reconcile'] as const;

export const nomination = z.strictObject({
  objectTypeId: z.uuid(),
  /** Property API names held: nothing outside this list is stored (spec 66). */
  properties: z.array(apiName).min(1).max(200),
});
export type Nomination = z.infer<typeof nomination>;

export const warehouseTableView = z.object({
  id: z.uuid(),
  kind: z.enum(['current', 'history', 'link', 'ledger']),
  objectTypeId: z.uuid().nullable(),
  linkTypeId: z.uuid().nullable(),
  tableName: z.string(),
  ontologyVersionId: z.uuid(),
  lastSyncedAt: z.string().nullable(),
  rowCount: z.int(),
  /**
   * current: the last sync of this table completed; stale: its last sync failed, so its rows
   * are never shown as current (spec 69.15); never: not synchronised yet.
   */
  freshness: z.enum(['current', 'stale', 'never']),
  /**
   * A link table's standing on the C.H.A.O.S map at its last sync (ENG-680): stands (written), unproven or failed (not
   * written, its rows kept and not read as fact). Null before its first sync and for other tables.
   */
  linkStanding: z.enum(['stands', 'unproven', 'failed']).nullable(),
});
export type WarehouseTableView = z.infer<typeof warehouseTableView>;

export const warehouseView = z.object({
  id: z.uuid(),
  siloId: z.uuid(),
  siloStatus: z.enum(['provisioning', 'active', 'purging', 'disabled']),
  purpose: z.string(),
  retentionDays: z.int(),
  status: z.enum(['provisioning', 'backfilling', 'active', 'failed', 'handed_over', 'purged']),
  provisioningStep: z.enum(['none', ...PROVISIONING_STEPS, 'vault_created', 'database_created']),
  failedStep: z.string().nullable(),
  location: z.string(),
  /** Where the Warehouse is kept (ENG-670). */
  keptOn: z.enum(WAREHOUSE_PLACES),
  /** Silo's Warehouse project; null where the Warehouse is kept in the organisation's own store. */
  projectId: z.string().nullable(),
  /** The dataset in Silo's project, the database in a Data Silo, or the schema in the organisation's store. */
  dataset: z.string(),
  /** D326: kept in the organisation's own database or warehouse, and who accepted what that means; null in Silo's BigQuery. */
  keptIn: z.object({
    connectionId: z.uuid(), schema: z.string(), dialect: z.string().nullable(), acknowledgedBy: z.uuid().nullable(), acknowledgedAt: z.string().nullable(),
  }).nullable(),
  /** What it keeps: by type, the properties held (a type followed from the map holds all of them, however many). */
  nominations: z.array(z.object({
    objectTypeId: z.uuid(),
    properties: z.array(apiName).min(1),
    /** person: someone chose it; map: Silo added it following the C.H.A.O.S map (ENG-680). */
    origin: z.enum(['person', 'map']),
  })),
  tables: z.array(warehouseTableView),
  /**
   * The systems the Warehouse copies from or has been asked to (ENG-685, ENG-686): kept (it reads them), pending (the
   * request to keep it is still to run, as when the Warehouse was unavailable), awaiting approval (connected by someone
   * who may not add data to the Warehouse), declined, or failed (could not be kept; it may be kept by hand). Anything
   * not kept means the copy is incomplete.
   */
  sources: z.array(z.object({
    connectionId: z.uuid(),
    state: z.enum(['kept', 'pending', 'awaiting_approval', 'declined', 'failed']),
    /** When it reached this state. */
    since: z.string(),
    /** Who granted, asked for or decided it, where a person did. */
    by: z.uuid().nullable(),
  })),
  /** The Action ledger (48.2): off, or on with references only, or with values. */
  actionLedger: z.enum(['off', 'references', 'values']),
  createdAt: z.string(),
});
export type WarehouseView = z.infer<typeof warehouseView>;

const warehouseId = z.strictObject({ warehouseId: z.uuid() });

/**
 * "Create warehouse" (spec 69.13): silo.create; nothing else is asked but purpose and retention. The Warehouse keeps the
 * whole business as the C.H.A.O.S map has it and follows the map as it grows (ENG-680; Tommy, 20 December 2026): with no
 * types named it starts with every active type on the systems its creator may grant; types named are only where it starts.
 */
export const createWarehouse = defineContract({
  service: 'warehouse-provisioner', name: 'createWarehouse', method: 'POST', path: '/v1/warehouses', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    purpose: z.string().trim().min(1).max(500),
    retentionDays: z.int().min(1).max(3_650),
    objectTypes: z.array(nomination).min(1).max(50).optional(),
    /** D326: kept in a schema of one of the organisation's database or warehouse connections, not Silo's BigQuery. */
    keptIn: z.strictObject({ connectionId: z.uuid(), schema: storeSchema }).optional(),
    /** ENG-670: kept in a Data Silo, Silo's own warehouse, where the cell has one. Not with keptIn. */
    dataSilo: z.literal(true).optional(),
    /** The store disclosure (checkSiloStores gives it) accepted by the person choosing the store. */
    storeAcknowledged: z.literal(true).optional(),
  }),
  response: warehouseView, status: 202,
});

export const getWarehouse = defineContract({
  service: 'warehouse-provisioner', name: 'getWarehouse', method: 'GET', path: '/v1/warehouses/current', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: warehouseView,
});

/** Resumes provisioning from the step that failed (spec 69.13: "can be retried"). */
export const retryWarehouseProvisioning = defineContract({
  service: 'warehouse-provisioner', name: 'retryWarehouseProvisioning', method: 'POST', path: '/v1/warehouses/:warehouseId/retry',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  response: warehouseView, status: 202,
});

/**
 * The Warehouse after its organisation moved cells (spec 6.4; D212): its project is the
 * organisation's, not the cell's, so it stays where it is. The cell the organisation moved to
 * adopts it (its writers granted on the dataset and as job users, then a sync from its sources
 * once they answer); the cell it left releases it (its writers' access revoked) before it purges.
 */
export const adoptWarehouse = defineContract({
  service: 'warehouse-provisioner', name: 'adoptWarehouse', method: 'POST', path: '/v1/warehouses/:warehouseId/adoption',
  callers: ['siloes-capture'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  response: z.object({ granted: z.int().min(0) }),
});
export const releaseWarehouse = defineContract({
  service: 'warehouse-provisioner', name: 'releaseWarehouse', method: 'POST', path: '/v1/warehouses/:warehouseId/release',
  callers: ['siloes-capture'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  response: z.object({ revoked: z.int().min(0) }),
});

/** The background job that keeps a system just connected in the Warehouse, as the person who connected it (ENG-686). */
export const KEEP_SOURCE_JOB = 'warehouse_keep_connection';

/**
 * A system not yet kept, decided by someone who may add data to the Warehouse (silo.manage; ENG-685): approved, the
 * Warehouse's principal is granted read on it in their authority and the map is followed into it; declined, nothing of
 * it is copied. A source pending or failed may be kept this way too.
 */
export const decideWarehouseSource = defineContract({
  service: 'warehouse-provisioner', name: 'decideWarehouseSource', method: 'POST', path: '/v1/warehouses/current/sources/:connectionId/decision',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectionId: z.uuid() }),
  body: z.strictObject({ approve: z.boolean() }),
  response: z.object({ state: z.enum(['kept', 'declined']) }),
});

/** Brings the tables level with the nominations and the active ontology version (spec 69.14). */
export const applyWarehouseSchema = defineContract({
  service: 'warehouse-schema', name: 'applyWarehouseSchema', method: 'POST', path: '/v1/warehouses/:warehouseId/schema',
  callers: ['warehouse-provisioner', 'warehouse-sync'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  response: z.object({
    ontologyVersionId: z.uuid(),
    created: z.array(z.string()),
    /** Columns added, as table.column; a changed type adds a versioned column (spec 69.14). */
    added: z.array(z.string()),
    tables: z.array(warehouseTableView),
  }),
});

/** Starts a sync of the nominated types (all, or those named). Answers at once; runs detached. */
export const syncWarehouse = defineContract({
  service: 'warehouse-sync', name: 'syncWarehouse', method: 'POST', path: '/v1/warehouses/:warehouseId/sync',
  callers: ['gateway', 'warehouse-provisioner', 'warehouse-reconcile'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  body: z.strictObject({
    mode: z.enum(['backfill', 'scheduled', 'reconcile']),
    objectTypeIds: z.array(z.uuid()).max(50).optional(),
  }),
  response: z.object({ started: z.array(z.object({ objectTypeId: z.uuid(), tableId: z.uuid() })) }), status: 202,
});

export const reconcileWarehouse = defineContract({
  service: 'warehouse-reconcile', name: 'reconcileWarehouse', method: 'POST', path: '/v1/warehouses/:warehouseId/reconcile',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  response: z.object({
    tables: z.array(z.object({
      tableId: z.uuid(),
      objectTypeId: z.uuid(),
      /** Objects the sources hold, and rows the table holds. */
      sourceCount: z.int(),
      tableCount: z.int(),
      sampled: z.int(),
      missing: z.int(),
      outcome: z.enum(['in_step', 'resynced', 'source_unreachable']),
    })),
  }),
});

// ----------------------------------------------------------------------------- the Action ledger (48.2)

export const ACTION_LEDGER_MODES = ['off', 'references', 'values'] as const;

/** Switches the ledger on (with or without values) or off. On, it needs the disclosure acknowledged (invariant 8). */
export const setActionLedger = defineContract({
  service: 'warehouse-schema', name: 'setActionLedger', method: 'POST', path: '/v1/warehouses/:warehouseId/action-ledger',
  callers: ['gateway'], context: 'organisation', idempotency: 'none',
  params: warehouseId,
  body: z.strictObject({
    mode: z.enum(ACTION_LEDGER_MODES),
    /** The person has read the disclosure the Warehouse view shows for the ledger. */
    disclosureAcknowledged: z.boolean().default(false),
  }),
  response: z.object({ mode: z.enum(ACTION_LEDGER_MODES), disclosure: z.string(), table: warehouseTableView.nullable() }),
});

const id = z.uuid();
export const ledgerRow = z.strictObject({
  ledgerId: id, mutationId: id, receiptId: id, commitId: id.nullable(),
  /** API name and version. */
  actionType: z.string().max(100), genericEdit: z.boolean(), riskClass: z.enum(['data', 'bulk', 'external', 'physical']),
  objectType: z.string().max(100), objectId: id, connectionId: id.nullable(),
  operation: z.enum(['create', 'update_full', 'update_partial', 'delete', 'upsert', 'custom']), fields: z.array(z.string()).max(500),
  /** Record values: sent only when the ledger holds values. */
  priorValues: z.record(z.string(), z.json()).nullable(), newValues: z.record(z.string(), z.json()).nullable(),
  proposer: id.nullable(), approvers: z.array(id), selfApproved: z.boolean(), origin: z.enum(['action', 'revert']),
  outcome: z.enum(['verified', 'diverged', 'failed']), revertsMutationId: id.nullable(), proposedAt: z.string().nullable(), executedAt: z.string(),
  markingIds: z.array(id),
});
export type LedgerRow = z.infer<typeof ledgerRow>;

/**
 * Receipt purge reaches the ledger (48.2): where it holds values, those of these receipts'
 * rows are cleared; references and outcomes stay. ledger_purged with the counts.
 */
export const purgeActionLedgerValues = defineContract({
  service: 'warehouse-sync', name: 'purgeActionLedgerValues', method: 'POST', path: '/v1/warehouses/current/action-ledger/value-purges',
  callers: ['actions'], context: 'organisation', idempotency: 'none',
  body: z.strictObject({ receiptIds: z.array(id).min(1).max(1_000) }),
  response: z.object({ rows: z.int().min(0), mode: z.enum(ACTION_LEDGER_MODES) }),
  maxBodyBytes: 64 * 1024,
});

/** The rows of one executed Action (actions, after its receipt). Values are kept only where the ledger holds them. */
export const writeActionLedger = defineContract({
  service: 'warehouse-sync', name: 'writeActionLedger', method: 'POST', path: '/v1/warehouses/current/action-ledger/rows',
  callers: ['actions'], context: 'organisation', idempotency: 'none',
  body: z.strictObject({ receiptId: id, rows: z.array(ledgerRow).min(1).max(10_000) }),
  response: z.object({ written: z.int().min(0), mode: z.enum(ACTION_LEDGER_MODES) }),
  maxBodyBytes: 32 * 1024 * 1024,
});
