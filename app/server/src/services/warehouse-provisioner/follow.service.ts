// The Warehouse as a clone of the business (ENG-680; Tommy, 20 December 2026: "Chaos should be always on its the core
// part of the product. the data silo itself is optional"). An organisation that keeps a Warehouse keeps the whole
// business as the C.H.A.O.S map has it, and the Warehouse follows the map as it grows; there is no switch.
//
// - What it keeps: every active object type that has an active property and is read through systems the Warehouse may
//   read, with all its active properties. Links follow the map's standing when they are synced (sync.service.ts): only
//   a link that stands is written, never one that is only proposed (invariant 4).
// - Who decided: a type the Warehouse adds is recorded as the map's (origin), on its creator's standing.
// - What it may read: the connections its principal was granted, by the creator when it was made or by the person who
//   connected a system later (keepConnection), each recorded in siloes.warehouse_connections. A type on a system it was
//   never granted is not taken, so the Warehouse never makes a table it cannot fill.
// - A type the ontology retires stops being kept (its tables and history stay, under the Silo's retention).

import type { OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { grantConnection } from '../../contracts/policy/governance.contract.ts';
import { applyWarehouseSchema, syncWarehouse } from '../../contracts/warehouse/warehouse.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { SiloObjectType } from '../../models/siloes/index.model.ts';
import { siloObjectTypeRepo, warehouseConnectionRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { readManifest, recordEvent, type Context, type WarehouseDeps } from '../warehouse-schema/warehouse.service.ts';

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

/**
 * A system just connected, kept in the organisation's Warehouse (ENG-680; Tommy, 20 December 2026): the Warehouse's
 * principal is granted read on it in the authority of the person who connected it, recorded and audited. The next
 * pass of the map takes its types once the ontology has them. Nothing to do where the organisation has no Warehouse
 * Silo still writes, or where no person connected it.
 */
export async function keepConnection(deps: WarehouseDeps, ctx: Context, connectionId: string): Promise<{ kept: boolean }> {
  const membershipId = ctx.request.membershipId;
  const organisationId = ctx.request.organisationId;
  if (membershipId === undefined || organisationId === undefined) return { kept: false };
  const pool = deps.databases.pool('control');
  const found = await inTransaction(pool, ctx.request, async (db) => {
    const project = await warehouseProjectRepo.findByOrganisationId(db, organisationId);
    if (project === undefined || project.status === 'handed_over' || project.status === 'purged' || project.servicePrincipalId === null) return undefined;
    const had = await warehouseConnectionRepo.findByWarehouseProjectIdAndConnectionId(db, { organisationId, warehouseProjectId: project.id, connectionId });
    return { project, had: had !== undefined };
  }, { readOnly: true });
  if (found === undefined) return { kept: false };
  if (found.had) return { kept: true };
  const { project } = found;
  await deps.services.call(grantConnection, {
    body: { connectionId, grantee: { kind: 'service_principal', id: project.servicePrincipalId! }, access: 'read', includeDescendants: true },
  }, { request: ctx.request, correlationId: ctx.correlationId });
  await inTransaction(pool, ctx.request, async (db) => {
    // Kept at the same moment by another request: one record is enough.
    if (!await warehouseConnectionRepo.record(db, { id: uuidv7(), organisationId, warehouseProjectId: project.id, connectionId, grantedBy: membershipId })) return;
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'warehouse_connection_kept', resource: { type: 'warehouse', id: project.id }, detail: { connection_id: connectionId },
      service: 'warehouse-provisioner',
    });
  });
  return { kept: true };
}
