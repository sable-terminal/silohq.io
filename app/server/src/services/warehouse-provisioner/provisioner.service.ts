// warehouse-provisioner (spec 69.13): "Create warehouse", and the steps behind it.
//
// Creating asks for a purpose, a retention and the object types (with their properties) to
// hold, and nothing else. In the creator's own request: silo.create is decided; the
// Warehouse's automation principal is created, owned by the creator, and granted read on
// the connections the nominated types are read through (the creator's authority bounds
// both); the Silo, its nominations and the project row are written with the Silo's lineage.
//
// Then, detached and as the principal, the steps run in order, each recorded as done:
//   project_created   a dedicated Google Cloud project per organisation, in the cell's folder
//   dataset_created   one dataset in the cell's region, its location fixed
//   key_bound         a customer-managed key per organisation, in the same region
//   access_granted    the cell's writer service accounts only; no person
//   tables_created    the tables of the nominated types (warehouse-schema)
//   backfill_started  the backfill (warehouse-sync); the Warehouse is active when it completes
// Every step is idempotent, so a failure names its step, leaves nothing half-made that a
// retry would not finish, and a retry resumes from that step.
//
// The Silo stays 'provisioning' while the federated engine cannot yet route questions to
// the Warehouse (spec 69.16 needs a query connection); the project's own status says whether
// it is built and synchronised.
//
// ENG-670: kept in a Data Silo instead, Silo's own warehouse, where the cell has one. Its steps make
// the organisation's storage vault (the cell's object store, under the organisation's own path) and
// its database naming that vault, then the tables and the backfill as above. Every table the store
// makes in that database is kept in that vault, and the store checks it (dataSiloStore.service.ts).
//
// D326 (ENG-587): kept in the organisation's own database or warehouse instead, chosen by someone
// who may switch Siloes on (silo.enable), the store disclosure accepted and the store checked as
// them (a scratch table made, written, read back and dropped). There is no project, dataset, key
// or access of Silo's to make: provisioning makes the tables in the chosen schema and backfills
// them, through the store's own connection.

import { createServicePrincipal, grantConnection } from '../../contracts/policy/governance.contract.ts';
import {
  applyWarehouseSchema, DATA_SILO_STEPS, PROVISIONING_STEPS, syncWarehouse, type Nomination, type ProvisioningStep, type WarehouseView,
} from '../../contracts/warehouse/warehouse.contract.ts';
import { createDatabase, createVault, type VaultSettings } from '../warehouse-schema/generator/doris.generator.ts';
import { desiredGroupOf, ensureEngineGuards, ensureOrganisationAccess } from '../warehouse-schema/dataSiloStore.service.ts';
import { cellCode, idTail, labelValue } from '../../infra/bigquery.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { WarehouseProject } from '../../models/siloes/index.model.ts';
import { siloObjectTypeRepo, siloRepo, warehouseConnectionRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { connectionsOf, mapTypes } from './follow.service.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { writeLineage } from '../lineage/writer.service.ts';
import { requireSiloes } from '../siloes-capture/deps.service.ts';
import { nominatedProperties } from '../warehouse-schema/schema.service.ts';
import { checkSiloStore } from '../../contracts/connect-runtime/siloStore.contract.ts';
import { isKept, placeOf } from '../warehouse-schema/store.service.ts';
import {
  asWarehouse, bigQueryOf, dataSiloOf, datasetOf, demand, loadView, readManifest, recordEvent, warehouseView, type Context, type WarehouseDeps,
} from '../warehouse-schema/warehouse.service.ts';

export interface ProvisionerDeps extends WarehouseDeps {
  cellId: string;
  /** The cell's siloes project: where Warehouse keys live. */
  keyProjectId: string;
  /** The cell's location, for a Warehouse kept in the organisation's own store where the cell has no BigQuery. */
  location: string;
  /** Where the cell's Data Silo keeps vaults (DATA_SILO_VAULT_*), without an organisation's path; undefined without a Data Silo. */
  dataSiloVault?: Omit<VaultSettings, 'path'> | undefined;
  now: () => number;
}

/** The steps of a Warehouse kept in the organisation's own store: no project, dataset, key or access of Silo's. */
const KEPT_STEPS: readonly ProvisioningStep[] = ['tables_created', 'backfill_started'];

const DATASET = 'silo_warehouse';
/** An organisation's Data Silo database and storage vault: the same name, from its id. */
const dataSiloName = (organisationId: string) => `ds_${idTail(organisationId, 20)}`;
const KEY_RING = 'silo-warehouse';
const keyName = (organisationId: string) => `wh-${idTail(organisationId, 20)}`;

function person(ctx: Context): string {
  if (ctx.request.membershipId === undefined) {
    throw new AppError('forbidden', 'a Warehouse is created by a person', { code: 'warehouse.person_required' });
  }
  return ctx.request.membershipId;
}

/**
 * D326: the organisation's own store chosen for the Warehouse, checked as the person choosing it, who
 * must hold silo.enable and have accepted the store disclosure. A failed step stops it, saying the
 * step and what the system said.
 */
async function chosenStore(deps: ProvisionerDeps, ctx: Context, keptIn: { connectionId: string; schema: string }, acknowledged: true | undefined)
  : Promise<{ dialect: string; detail: Record<string, string> }> {
  if (acknowledged !== true) {
    throw new AppError('validation', 'keeping the Warehouse in your own store needs its disclosure accepted', { code: 'warehouse.store_not_acknowledged' });
  }
  await demand(deps, ctx, 'silo.enable');
  const checked = await deps.services.call(checkSiloStore, { body: keptIn }, { request: ctx.request, correlationId: ctx.correlationId });
  const failed = checked.steps.find((st) => !st.ok);
  if (!checked.ok || failed !== undefined || checked.dialect === null) {
    throw new AppError('validation', `the store check failed${failed === undefined ? '' : ` at ${failed.step}: ${failed.problem ?? 'refused'}`}`, {
      code: 'warehouse.store_check_failed', details: { step: failed?.step ?? 'connection', reason: failed?.code ?? 'refused' },
    });
  }
  return {
    dialect: checked.dialect,
    detail: { kept_in: 'customer_store', rows_connection_id: keptIn.connectionId, rows_schema: keptIn.schema, rows_dialect: checked.dialect },
  };
}

export async function createWarehouse(deps: ProvisionerDeps, ctx: Context, input: {
  purpose: string; retentionDays: number; objectTypes?: Nomination[] | undefined;
  keptIn?: { connectionId: string; schema: string } | undefined; storeAcknowledged?: true | undefined; dataSilo?: true | undefined;
}): Promise<WarehouseView> {
  await requireSiloes(deps, ctx);
  const creator = person(ctx);
  const organisationId = ctx.request.organisationId!;
  await demand(deps, ctx, 'silo.create');
  if (input.keptIn !== undefined && input.dataSilo === true) {
    throw new AppError('validation', 'a Warehouse is kept in one place: a Data Silo or your own store, not both', { code: 'warehouse.one_place' });
  }
  if (input.dataSilo === true && (deps.dataSilo === undefined || deps.dataSiloVault === undefined)) {
    throw new AppError('validation', 'this Silo offers no Data Silo: keep the Warehouse in Silo\'s BigQuery or your own store', { code: 'warehouse.data_silo_unavailable' });
  }
  // In Silo's BigQuery unless kept in a Data Silo or the organisation's own store. A cell without Silo's BigQuery
  // (the sovereign build) keeps a Warehouse only in the organisation's own store (ENG-593), or a Data Silo where it has one.
  if (input.keptIn === undefined && input.dataSilo !== true && deps.bigQuery === undefined) {
    throw new AppError('validation', deps.dataSilo === undefined
      ? 'this Silo keeps a Warehouse only in your own store: choose where it is kept'
      : 'this Silo has no BigQuery: keep the Warehouse in a Data Silo or your own store', { code: 'warehouse.store_required' });
  }
  const pool = deps.databases.pool('control');
  const existing = await inTransaction(pool, ctx.request, (db) => warehouseProjectRepo.findByOrganisationId(db, organisationId), { readOnly: true });
  if (existing !== undefined && existing.status !== 'purged') {
    throw new AppError('conflict', 'this organisation already has a Warehouse', { code: 'warehouse.exists' });
  }

  // The nominations, against the ontology the creator can see. Named types are where it starts; with none named it
  // starts with the whole business as the C.H.A.O.S map has it (ENG-680), on the systems the creator may grant.
  const manifest = await readManifest(deps, ctx);
  const chosen = input.objectTypes;
  const connections = new Set<string>();
  if (chosen !== undefined) {
    for (const n of chosen) {
      const type = manifest.objectTypes.find((t) => t.id === n.objectTypeId && t.status === 'active');
      if (type === undefined) throw new AppError('validation', 'a nominated object type is not in the ontology', { code: 'warehouse.unknown_type', details: { objectTypeId: n.objectTypeId } });
      const found = nominatedProperties(manifest, n.objectTypeId, n.properties);
      const unknown = n.properties.filter((p) => !found.some((f) => f.apiName === p));
      if (unknown.length > 0) {
        throw new AppError('validation', `${type.apiName} has no property ${unknown[0]}`, { code: 'warehouse.unknown_property', details: { property: unknown[0]! } });
      }
      for (const c of connectionsOf(type)) connections.add(c);
    }
  } else {
    for (const t of mapTypes(manifest, new Set(manifest.objectTypes.flatMap(connectionsOf)))) {
      for (const c of connectionsOf(manifest.objectTypes.find((x) => x.id === t.objectTypeId)!)) connections.add(c);
    }
  }

  const kept = input.keptIn === undefined ? undefined : await chosenStore(deps, ctx, input.keptIn, input.storeAcknowledged);

  // The principal the Warehouse acts as, granted what it reads, in the creator's authority. Following the map, a system
  // the creator may not grant is left out, and so are its types; a type the creator named must be granted.
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const principal = await deps.services.call(createServicePrincipal, { body: { kind: 'automation', name: 'Warehouse' } }, call);
  const granted = new Set<string>();
  for (const connectionId of connections) {
    try {
      await deps.services.call(grantConnection, {
        body: { connectionId, grantee: { kind: 'service_principal', id: principal.id }, access: 'read', includeDescendants: true },
      }, call);
      granted.add(connectionId);
    } catch (error) {
      if (chosen === undefined && isAppError(error) && error.category === 'forbidden') continue;
      throw error;
    }
  }
  const nominations = chosen === undefined
    ? mapTypes(manifest, granted).map((n) => ({ ...n, origin: 'map' as const }))
    : chosen.map((n) => ({ objectTypeId: n.objectTypeId, properties: n.properties, origin: 'person' as const }));
  const inputs = nominations.map((n) => ({ objectTypeId: n.objectTypeId, typeVersionId: manifest.objectTypes.find((t) => t.id === n.objectTypeId)!.typeVersionId }));

  const siloId = uuidv7();
  const projectId = uuidv7();
  const location = deps.bigQuery?.location ?? deps.location;
  const project = await inTransaction(pool, ctx.request, async (db) => {
    await siloRepo.insert(db, {
      id: siloId, organisationId, kind: 'warehouse', name: 'Warehouse', purpose: input.purpose, retentionDays: input.retentionDays,
      location, status: 'provisioning', storeRef: input.keptIn?.schema ?? (input.dataSilo === true ? dataSiloName(organisationId) : DATASET), createdBy: creator,
      ...(input.keptIn === undefined || kept === undefined ? {} : {
        rowsConnectionId: input.keptIn.connectionId, rowsSchema: input.keptIn.schema, rowsDialect: kept.dialect,
        storeAcknowledgedBy: creator, storeAcknowledgedAt: new Date(deps.now()).toISOString(),
      }),
    });
    for (const n of nominations) {
      await siloObjectTypeRepo.insert(db, {
        id: uuidv7(), organisationId, siloId, objectTypeId: n.objectTypeId, nominatedProperties: n.properties, addedBy: creator, origin: n.origin,
      });
    }
    const name = dataSiloName(organisationId);
    const row = await warehouseProjectRepo.insert(db, input.dataSilo === true ? {
      id: projectId, organisationId, siloId, gcpProjectId: null, dataset: name, location, kmsKeyRef: null,
      dataSiloDatabase: name, dataSiloVault: name, servicePrincipalId: principal.id, createdBy: creator,
    } : input.keptIn === undefined ? {
      id: projectId, organisationId, siloId, gcpProjectId: `silo-${cellCode(deps.cellId)}-${idTail(organisationId, 12)}`, dataset: DATASET, location,
      kmsKeyRef: `projects/${deps.keyProjectId}/locations/${location}/keyRings/${KEY_RING}/cryptoKeys/${keyName(organisationId)}`,
      servicePrincipalId: principal.id, createdBy: creator,
    } : {
      id: projectId, organisationId, siloId, gcpProjectId: null, dataset: input.keptIn.schema, location, kmsKeyRef: null,
      servicePrincipalId: principal.id, createdBy: creator,
    });
    // ENG-680: what its principal may read, in whose authority, so the map is followed only into types it can fill.
    for (const connectionId of granted) {
      await warehouseConnectionRepo.record(db, { id: uuidv7(), organisationId, warehouseProjectId: projectId, connectionId, grantedBy: creator });
    }
    if (kept !== undefined) {
      // Read first by a reviewer: who accepted that the store's administrators can read what the Warehouse keeps there, and when.
      await recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'silo_store_acknowledged', resource: { type: 'silo', id: siloId }, detail: kept.detail, service: 'warehouse-provisioner',
      });
    }
    await writeLineage(db, { organisationId, createdBy: { membershipId: creator } }, {
      artefact: { kind: 'silo', refId: siloId, version: '1' },
      inputs: inputs.map((i) => ({ node: { kind: 'object_type_version', refId: i.objectTypeId, version: i.typeVersionId }, relation: 'derives' })),
    });
    return row;
  });
  startProvisioning(deps, project, ctx.correlationId);
  return loadView(deps, ctx.request, project);
}

export async function getWarehouse(deps: WarehouseDeps, ctx: Context): Promise<WarehouseView> {
  await requireSiloes(deps, ctx);
  await demand(deps, ctx, 'silo.manage');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!);
    if (project === undefined) throw new AppError('not_found', 'this organisation has no Warehouse', { code: 'warehouse.not_found' });
    return warehouseView(db, project);
  }, { readOnly: true });
}

export async function retryProvisioning(deps: ProvisionerDeps, ctx: Context, warehouseId: string): Promise<WarehouseView> {
  await requireSiloes(deps, ctx);
  await demand(deps, ctx, 'silo.manage');
  const project = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const found = await warehouseProjectRepo.findById(db, warehouseId);
    if (!found) throw new AppError('not_found', 'no such Warehouse', { code: 'warehouse.not_found' });
    if (found.status !== 'failed') throw new AppError('conflict', 'only a failed provisioning is retried', { code: 'warehouse.not_failed' });
    return (await warehouseProjectRepo.update(db, found.id, { status: 'provisioning', failedStep: null }))!;
  });
  startProvisioning(deps, project, ctx.correlationId);
  return loadView(deps, ctx.request, project);
}

function startProvisioning(deps: ProvisionerDeps, project: WarehouseProject, correlationId: string): void {
  void provision(deps, project, correlationId).catch((error: unknown) => {
    deps.logger.failure('Warehouse provisioning stopped outside its record', error, { event: 'warehouse.provision_crashed', organisationId: project.organisationId });
  });
}

/** Runs the remaining steps, in order, recording each; stops at the first failure, naming it. */
export async function provision(deps: ProvisionerDeps, project: WarehouseProject, correlationId: string): Promise<void> {
  const ctx = asWarehouse(project, correlationId);
  const pool = deps.databases.pool('control');
  const labels = { organisation: labelValue(project.organisationId), service: 'warehouse-provisioner' };
  const call = { request: ctx.request, correlationId };
  // Silo's own project, dataset, key and access: a Warehouse kept in the organisation's store has none.
  const cloud = () => ({ bigQuery: bigQueryOf(deps), ref: datasetOf(project), gcpProjectId: project.gcpProjectId! });
  const steps: Record<ProvisioningStep, () => Promise<void>> = {
    project_created: async () => {
      const { bigQuery, gcpProjectId } = cloud();
      await bigQuery.ensureProject({ projectId: gcpProjectId, displayName: 'Silo warehouse', labels });
    },
    dataset_created: async () => {
      const { bigQuery, ref } = cloud();
      await bigQuery.ensureDataset(ref, { labels });
    },
    key_bound: async () => {
      const { bigQuery, ref } = cloud();
      const key = await bigQuery.ensureKey({ keyRing: KEY_RING, key: keyName(project.organisationId), rotationDays: 90 });
      await bigQuery.setDatasetKey(ref, key.keyRef);
      if (key.keyRef !== project.kmsKeyRef) {
        await inTransaction(pool, ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { kmsKeyRef: key.keyRef }));
      }
    },
    access_granted: async () => {
      const { bigQuery, ref, gcpProjectId } = cloud();
      for (const member of deps.config.writerMembers) {
        await bigQuery.grantDatasetAccess(ref, member, 'writer');
        await bigQuery.grantJobUser(gcpProjectId, member);
      }
    },
    // A Data Silo: the organisation's vault, under its own path in the cell's object store, then its database naming it.
    vault_created: async () => {
      if (deps.dataSiloVault === undefined) throw new AppError('configuration', 'a Data Silo needs DATA_SILO_VAULT_* settings', { code: 'config.data_silo_missing' });
      // The engine's own guards first (ENG-675): whoever queries it, no point-in-time read of its tables and no AI function.
      await ensureEngineGuards(dataSiloOf(deps).admin);
      await dataSiloOf(deps).admin.run(createVault(project.dataSiloVault!, { ...deps.dataSiloVault, path: `${deps.cellId}/${project.dataSiloVault!}` }));
    },
    // The database naming the vault, then the organisation's own engine user and its workload group (ENG-676; D-20: its
    // own, or its plan's in a shared cell): every Warehouse operation for it runs as that user, which the engine keeps in
    // this database and vault.
    database_created: async () => {
      const engine = dataSiloOf(deps);
      const ref = { database: project.dataSiloDatabase!, vault: project.dataSiloVault! };
      await engine.admin.run(createDatabase(ref, ref.vault));
      const group = await inTransaction(pool, ctx.request, (db) => desiredGroupOf(db, engine, project), { readOnly: true });
      await ensureOrganisationAccess(engine, ref, group);
      await inTransaction(pool, ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { dataSiloGroup: group }));
    },
    tables_created: async () => { await deps.services.call(applyWarehouseSchema, { params: { warehouseId: project.id } }, call); },
    backfill_started: async () => { await deps.services.call(syncWarehouse, { params: { warehouseId: project.id }, body: { mode: 'backfill' } }, call); },
  };
  const place = placeOf(project);
  const order: readonly ProvisioningStep[] = place === 'own_store' ? KEPT_STEPS : place === 'data_silo' ? DATA_SILO_STEPS : PROVISIONING_STEPS;
  const from = project.provisioningStep === 'none' ? 0 : order.indexOf(project.provisioningStep) + 1;
  for (const step of order.slice(from)) {
    try {
      // The backfill reports itself done: the project must be backfilling before it starts.
      if (step === 'backfill_started') {
        await inTransaction(pool, ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { status: 'backfilling' }));
      }
      await steps[step]();
    } catch (error) {
      await inTransaction(pool, ctx.request, async (db) => {
        await warehouseProjectRepo.update(db, project.id, { status: 'failed', failedStep: step });
        await recordEvent(db, ctx.request, correlationId, {
          event: 'warehouse_provision_failed', resource: { type: 'warehouse', id: project.id },
          detail: { step, code: isAppError(error) ? error.code : 'warehouse.step_failed' },
        });
      });
      deps.logger.failure('a Warehouse provisioning step failed; it can be retried', error, { event: 'warehouse.provision_failed', organisationId: project.organisationId });
      return;
    }
    await inTransaction(pool, ctx.request, async (db) => {
      await warehouseProjectRepo.update(db, project.id, { provisioningStep: step });
      if (step === 'tables_created') {
        await recordEvent(db, ctx.request, correlationId, { event: 'warehouse_provisioned', resource: { type: 'warehouse', id: project.id } });
      }
    });
  }
}

/** This cell's writers on a Warehouse the organisation brought with it (6.4; D212), then a sync once its sources answer. */
export async function adoptWarehouse(deps: ProvisionerDeps, ctx: Context, warehouseId: string): Promise<{ granted: number }> {
  const project = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => warehouseProjectRepo.findById(db, warehouseId), { readOnly: true });
  if (project === undefined) throw new AppError('not_found', 'no such Warehouse', { code: 'warehouse.not_found' });
  if (project.status === 'purged' || project.status === 'handed_over') return { granted: 0 };
  // A Data Silo's tables are in the old cell's engine: moving them with the organisation is not built yet, and is said plainly.
  if (placeOf(project) === 'data_silo') {
    throw new AppError('conflict', 'a Warehouse kept in a Data Silo cannot move cells yet: its tables stay in the old cell\'s Data Silo', {
      code: 'warehouse.data_silo_cell_move',
    });
  }
  // Kept in the organisation's own store, the Warehouse is reached through its connection: there is nothing of Silo's to grant.
  if (!isKept(project)) {
    const bigQuery = bigQueryOf(deps);
    const ref = datasetOf(project);
    for (const member of deps.config.writerMembers) {
      await bigQuery.grantDatasetAccess(ref, member, 'writer');
      await bigQuery.grantJobUser(project.gcpProjectId!, member);
    }
  }
  // The sources were left halted for re-authorisation: the sync catches up when they answer, and is retried on schedule.
  await deps.services.call(syncWarehouse, { params: { warehouseId }, body: { mode: 'scheduled' } }, { request: asWarehouse(project, ctx.correlationId).request, correlationId: ctx.correlationId })
    .catch((error: unknown) => deps.logger.failure('the adopted Warehouse could not sync yet; its schedule tries again', error, { event: 'warehouse.adopt_sync_deferred', organisationId: project.organisationId }));
  return { granted: isKept(project) ? 0 : deps.config.writerMembers.length };
}

/** This cell's writers off a Warehouse the organisation took with it (6.4; D212): the project stays the organisation's. */
export async function releaseWarehouse(deps: ProvisionerDeps, ctx: Context, warehouseId: string): Promise<{ revoked: number }> {
  const project = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => warehouseProjectRepo.findById(db, warehouseId), { readOnly: true });
  if (project === undefined) throw new AppError('not_found', 'no such Warehouse', { code: 'warehouse.not_found' });
  if (project.status === 'purged' || placeOf(project) !== 'bigquery') return { revoked: 0 };
  const bigQuery = bigQueryOf(deps);
  const ref = datasetOf(project);
  for (const member of deps.config.writerMembers) await bigQuery.revokeDatasetAccess(ref, member);
  return { revoked: deps.config.writerMembers.length };
}
