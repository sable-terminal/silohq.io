// The Warehouse as a clone of the business (ENG-680; Tommy, 20 December 2026: "Chaos should be always on its the core
// part of the product. the data silo itself is optional"). An organisation that keeps a Warehouse keeps the whole
// business as the C.H.A.O.S map has it, and the Warehouse follows the map as it grows; there is no switch.
//
// - What it keeps: every active object type that has an active property and is read through systems the Warehouse may
//   read, with all its active properties. Links follow the map's standing when they are synced (sync.service.ts): only
//   a link that stands is written, never one that is only proposed (invariant 4).
// - Who decided: a type the Warehouse adds is recorded as the map's (origin), on its creator's standing.
// - What it may read: the connections its principal was granted, by the creator when it was made, or later by someone
//   who may add data to it (keepSource, decideSource), each recorded in siloes.warehouse_connections. A type on a system
//   it was never granted is not taken, so the Warehouse never makes a table it cannot fill.
// - A type the ontology retires stops being kept (its tables and history stay, under the Silo's retention).

import type { OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { grantConnection } from '../../contracts/policy/governance.contract.ts';
import { applyWarehouseSchema, KEEP_SOURCE_JOB, syncWarehouse } from '../../contracts/warehouse/warehouse.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { SiloObjectType, WarehouseProject } from '../../models/siloes/index.model.ts';
import { siloObjectTypeRepo, warehouseConnectionRepo, warehouseProjectRepo, warehouseSourceRequestRepo } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import type { JobHandler } from '../jobs/jobs.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { demand, readManifest, recordEvent, type Context, type WarehouseDeps } from '../warehouse-schema/warehouse.service.ts';

type ObjectType = OntologyManifest['objectTypes'][number];

/** A type's active properties, by API name. */
export const activeProperties = (type: ObjectType): string[] => type.properties.filter((p) => p.status === 'active').map((p) => p.apiName);

/** The systems a type is read through. */
export const connectionsOf = (type: ObjectType): string[] => [...new Set(type.contributingObjects.map((c) => c.connectionId))];

/**
 * The types the map gives a Warehouse that may read these connections: each active type with an active property and
 * at least one system, every one of them readable, with all its active properties.
 */
export function mapTypes(manifest: OntologyManifest, readable: ReadonlySet<string>): { objectTypeId: string; properties: string[] }[] {
  const out: { objectTypeId: string; properties: string[] }[] = [];
  for (const type of manifest.objectTypes) {
    if (type.status !== 'active') continue;
    const properties = activeProperties(type);
    const systems = connectionsOf(type);
    if (properties.length === 0 || systems.length === 0 || !systems.every((c) => readable.has(c))) continue;
    out.push({ objectTypeId: type.id, properties });
  }
  return out;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && new Set(a).size === new Set([...a, ...b]).size;

/** What one pass changed. */
export interface FollowOutcome {
  added: string[];
  changed: string[];
  removed: string[];
}

/** The work a pass would do: pure, so it can be checked without a Warehouse. */
export function followPlan(manifest: OntologyManifest, live: readonly Pick<SiloObjectType, 'id' | 'objectTypeId' | 'nominatedProperties'>[],
  readable: ReadonlySet<string>): { add: { objectTypeId: string; properties: string[] }[]; change: { id: string; objectTypeId: string; properties: string[] }[]; remove: { id: string; objectTypeId: string }[] } {
  const byId = new Map(manifest.objectTypes.map((t) => [t.id, t]));
  const liveByType = new Map(live.map((n) => [n.objectTypeId, n]));
  const wanted = mapTypes(manifest, readable);
  return {
    add: wanted.filter((w) => !liveByType.has(w.objectTypeId)),
    change: wanted.flatMap((w) => {
      const n = liveByType.get(w.objectTypeId);
      return n === undefined || sameSet(n.nominatedProperties, w.properties) ? [] : [{ id: n.id, objectTypeId: w.objectTypeId, properties: w.properties }];
    }),
    remove: live.filter((n) => byId.get(n.objectTypeId)?.status !== 'active').map((n) => ({ id: n.id, objectTypeId: n.objectTypeId })),
  };
}

/**
 * One pass of a Warehouse following the map, as its own principal: types added, their properties kept to the active
 * ones, retired types no longer kept; then the schema applied and what changed backfilled. Only an active Warehouse
 * follows (not one provisioning, failed, handed over or purged).
 */
export async function followMap(deps: WarehouseDeps, ctx: Context, warehouseId: string): Promise<FollowOutcome> {
  const none: FollowOutcome = { added: [], changed: [], removed: [] };
  const pool = deps.databases.pool('control');
  const state = await inTransaction(pool, ctx.request, async (db) => {
    const project = await warehouseProjectRepo.findById(db, warehouseId);
    if (project === undefined || project.status !== 'active') return undefined;
    return { project, live: await siloObjectTypeRepo.listLive(db, project.siloId), kept: await warehouseConnectionRepo.listConnectionIds(db, project.id) };
  }, { readOnly: true });
  if (state === undefined) return none;
  const manifest = await readManifest(deps, ctx);
  // A Warehouse made before its connections were recorded was granted those of the types it was made with.
  const readable = new Set(state.kept);
  if (readable.size === 0) {
    const byId = new Map(manifest.objectTypes.map((t) => [t.id, t]));
    for (const n of state.live) for (const c of byId.get(n.objectTypeId) === undefined ? [] : connectionsOf(byId.get(n.objectTypeId)!)) readable.add(c);
  }
  const plan = followPlan(manifest, state.live, readable);
  if (plan.add.length + plan.change.length + plan.remove.length === 0) return none;

  const { project } = state;
  const now = new Date().toISOString();
  await inTransaction(pool, ctx.request, async (db) => {
    for (const a of plan.add) {
      await siloObjectTypeRepo.insert(db, {
        id: uuidv7(), organisationId: project.organisationId, siloId: project.siloId, objectTypeId: a.objectTypeId,
        nominatedProperties: a.properties, addedBy: project.createdBy, origin: 'map',
      });
    }
    for (const c of plan.change) await siloObjectTypeRepo.update(db, c.id, { nominatedProperties: c.properties });
    for (const r of plan.remove) await siloObjectTypeRepo.update(db, r.id, { removedAt: now });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'warehouse_map_followed', resource: { type: 'warehouse', id: project.id },
      detail: { types_added: plan.add.length, types_changed: plan.change.length, types_removed: plan.remove.length, ontology_version_id: manifest.version.id },
      service: 'warehouse-provisioner',
    });
  });
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const applied = await deps.services.call(applyWarehouseSchema, { params: { warehouseId: project.id } }, call);
  // What is new or has new properties is read in full, and so is the type each new link table starts from (a link is
  // written with its from type): a new type can bring a link from one already kept. The schedule keeps the rest current.
  const created = new Set(applied.created);
  const linkFrom = applied.tables.filter((t) => t.kind === 'link' && created.has(t.tableName) && t.linkTypeId !== null)
    .map((t) => manifest.linkTypes.find((l) => l.id === t.linkTypeId)?.fromTypeId).filter((id): id is string => id !== undefined);
  const fill = [...new Set([...plan.add.map((a) => a.objectTypeId), ...plan.change.map((c) => c.objectTypeId), ...linkFrom])];
  for (let i = 0; i < fill.length; i += 50) {
    await deps.services.call(syncWarehouse, { params: { warehouseId: project.id }, body: { mode: 'backfill', objectTypeIds: fill.slice(i, i + 50) } }, call);
  }
  return { added: plan.add.map((a) => a.objectTypeId), changed: plan.change.map((c) => c.objectTypeId), removed: plan.remove.map((r) => r.objectTypeId) };
}

/** What became of a system asked to be kept. */
export type SourceOutcome = 'kept' | 'awaiting_approval' | 'no_warehouse' | 'no_person';

/** The Warehouse a source joins: the organisation's, while Silo still writes it. */
async function writableWarehouse(deps: WarehouseDeps, ctx: Context): Promise<WarehouseProject | undefined> {
  const organisationId = ctx.request.organisationId;
  if (organisationId === undefined) return undefined;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = await warehouseProjectRepo.findByOrganisationId(db, organisationId);
    return project === undefined || project.status === 'handed_over' || project.status === 'purged' || project.servicePrincipalId === null ? undefined : project;
  }, { readOnly: true });
}

/** Whether this person may add data to the Warehouse (silo.manage, as adding a type to a Silo needs). */
async function mayAddData(deps: WarehouseDeps, ctx: Context): Promise<boolean> {
  try {
    await demand(deps, ctx, 'silo.manage');
    return true;
  } catch (error) {
    if (isAppError(error) && error.category === 'forbidden') return false;
    throw error;
  }
}

/** The Warehouse's principal granted read on a system, in this person's authority, recorded and audited. */
async function grantSource(deps: WarehouseDeps, ctx: Context, project: WarehouseProject, connectionId: string, by: string): Promise<void> {
  await deps.services.call(grantConnection, {
    body: { connectionId, grantee: { kind: 'service_principal', id: project.servicePrincipalId! }, access: 'read', includeDescendants: true },
  }, { request: ctx.request, correlationId: ctx.correlationId });
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    // Kept at the same moment by another request: one record is enough.
    if (!await warehouseConnectionRepo.record(db, { id: uuidv7(), organisationId: project.organisationId, warehouseProjectId: project.id, connectionId, grantedBy: by })) return;
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'warehouse_connection_kept', resource: { type: 'warehouse', id: project.id }, detail: { connection_id: connectionId },
      service: 'warehouse-provisioner',
    });
  });
}

/**
 * A system just connected, for the organisation's Warehouse (ENG-680, ENG-685; Tommy, 20 December 2026). Run as the
 * person who connected it, from the job connect-registry queued with the connection (ENG-686), so a Warehouse that was
 * unavailable takes it once it is back. Connecting a system gives that person access; copying its records into shared
 * storage needs its own authority: someone who may add data to the Warehouse (silo.manage) has it kept at once, in their
 * name; anyone else leaves it awaiting approval, and nothing of it is copied until someone who may approves it.
 */
export async function keepSource(deps: WarehouseDeps, ctx: Context, connectionId: string): Promise<SourceOutcome> {
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined) return 'no_person';
  const project = await writableWarehouse(deps, ctx);
  if (project === undefined) return 'no_warehouse';
  const pool = deps.databases.pool('control');
  const kept = await inTransaction(pool, ctx.request, (db) =>
    warehouseConnectionRepo.findByWarehouseProjectIdAndConnectionId(db, { organisationId: project.organisationId, warehouseProjectId: project.id, connectionId }),
  { readOnly: true });
  if (kept !== undefined) return 'kept';
  if (await mayAddData(deps, ctx)) {
    await grantSource(deps, ctx, project, connectionId, membershipId);
    return 'kept';
  }
  await inTransaction(pool, ctx.request, async (db) => {
    if (!await warehouseSourceRequestRepo.request(db, { id: uuidv7(), organisationId: project.organisationId, warehouseProjectId: project.id, connectionId, requestedBy: membershipId })) return;
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'warehouse_source_awaiting_approval', resource: { type: 'warehouse', id: project.id }, detail: { connection_id: connectionId },
      service: 'warehouse-provisioner',
    });
  });
  return 'awaiting_approval';
}

/**
 * A system not yet kept, decided by someone who may add data to the Warehouse (ENG-685): approved, kept in their name;
 * declined, nothing of it is copied. One pending or failed is kept the same way.
 */
export async function decideSource(deps: WarehouseDeps, ctx: Context, connectionId: string, approve: boolean): Promise<{ state: 'kept' | 'declined' }> {
  const membershipId = ctx.request.membershipId;
  if (membershipId === undefined) throw new AppError('forbidden', 'a person decides what the Warehouse copies', { code: 'warehouse.person_required' });
  await demand(deps, ctx, 'silo.manage');
  const project = await writableWarehouse(deps, ctx);
  if (project === undefined) throw new AppError('not_found', 'this organisation has no Warehouse Silo still writes', { code: 'warehouse.not_found' });
  const pool = deps.databases.pool('control');
  const { kept, asked } = await inTransaction(pool, ctx.request, async (db) => {
    const key = { organisationId: project.organisationId, warehouseProjectId: project.id, connectionId };
    return { kept: await warehouseConnectionRepo.findByWarehouseProjectIdAndConnectionId(db, key), asked: await warehouseSourceRequestRepo.findByWarehouseProjectIdAndConnectionId(db, key) };
  }, { readOnly: true });
  if (kept !== undefined) {
    if (!approve) throw new AppError('conflict', 'that system is already kept in the Warehouse', { code: 'warehouse.source_kept' });
    return { state: 'kept' };
  }
  if (approve) await grantSource(deps, ctx, project, connectionId, membershipId);
  await inTransaction(pool, ctx.request, async (db) => {
    const now = new Date().toISOString();
    const status = approve ? 'approved' as const : 'declined' as const;
    if (asked !== undefined && asked.status === 'awaiting_approval') await warehouseSourceRequestRepo.update(db, asked.id, { status, decidedBy: membershipId, decidedAt: now });
    else if (asked === undefined && !approve) {
      await warehouseSourceRequestRepo.insert(db, {
        id: uuidv7(), organisationId: project.organisationId, warehouseProjectId: project.id, connectionId, requestedBy: membershipId,
        status, decidedBy: membershipId, decidedAt: now,
      });
    }
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'warehouse_source_decided', resource: { type: 'warehouse', id: project.id }, detail: { connection_id: connectionId, approved: approve },
      service: 'warehouse-provisioner',
    });
  });
  return { state: approve ? 'kept' : 'declined' };
}

/** The job connect-registry queues with each connection a person makes (ENG-686): run as that person, retried by its queue. */
export function keepSourceJob(deps: WarehouseDeps): JobHandler {
  return {
    kind: KEEP_SOURCE_JOB,
    // Its outcome shows on the Warehouse page; nobody is told of the job itself.
    notify: false,
    async run(run) {
      const connectionId = (run.job.subject as Record<string, unknown> | null)?.['connectionId'];
      if (typeof connectionId !== 'string') throw new AppError('validation', 'the job names no connection', { code: 'warehouse.job_subject' });
      return { outcome: await keepSource(deps, run.ctx, connectionId) };
    },
  };
}
