// warehouse-access: the workload group each organisation's Data Silo runs in (ENG-692; Tommy, 22 December 2026, D-20).
//
// - Each workload group costs every backend at least 30 threads and about 1.7 MB (measured, docs/siloDataSilo.doc.md),
//   so a shared (commercial) cell does not give each organisation its own. They share their plan's: Pilot, Business or
//   Enterprise, from the source of the entitlement in force. Silo staff may give one its own (setOwnGroup), up to the
//   engine's most (DATA_SILO_MAX_GROUPS). In a dedicated cell, VPC-linked or not, and on site, each has its own.
// - The group is recorded on the organisation's Warehouse (data_silo_group) when its Data Silo is made. When the plan
//   changes, or staff give or take away its own group, the organisation is moved: its engine user and every person's are
//   given the new group as their default, its materialised views refresh there (ENG-699), the old group is no longer
//   theirs to use, and an own group it left is dropped. A sweep looks every ten minutes, so a plan change takes effect
//   within that; a staff change takes effect at once.

import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type RequestContext } from '../../infra/postgres.infra.ts';
import type { WarehouseProject } from '../../models/siloes/index.model.ts';
import { dataSiloDatabaseRepo, dataSiloEngineUserRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { desiredGroupOf, ensureOrganisationAccess, isOwnGroup } from '../warehouse-schema/dataSiloStore.service.ts';
import { dropWorkloadGroup, grantWorkloadGroup, revokeWorkloadGroup, setDefaultWorkloadGroup } from '../warehouse-schema/generator/doris.generator.ts';
import { placeOf } from '../warehouse-schema/store.service.ts';
import { dataSiloOf, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { groupOfProject, holdRefreshesToOrganisation } from './dataSilo.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** A Data Silo whose access has been made: its database exists, so its users and group do. */
const placed = (p: WarehouseProject | undefined): p is WarehouseProject =>
  p !== undefined && placeOf(p) === 'data_silo' && p.dataSiloDatabase !== null && p.status !== 'purged' && p.status !== 'failed'
  && !['none', 'vault_created'].includes(p.provisioningStep);

/** The organisation moved to the group it should run in, if it is not there. Which group it was in and is in now. */
export async function placeOrganisation(deps: AccessDeps, request: RequestContext, correlationId: string)
  : Promise<{ moved: boolean; from?: string; to?: string }> {
  const pool = deps.databases.pool('control');
  const engine = dataSiloOf(deps);
  const read = await inTransaction(pool, request, async (db) => {
    const project = await warehouseProjectRepo.findByOrganisationId(db, request.organisationId!);
    if (!placed(project)) return undefined;
    return {
      project, desired: await desiredGroupOf(db, engine, project),
      people: (await dataSiloEngineUserRepo.listLive(db)).map((u) => u.engineUser),
      databases: (await dataSiloDatabaseRepo.listActive(db)).map((d) => d.engineName),
    };
  }, { readOnly: true });
  if (read === undefined) return { moved: false };
  const { project, desired, people, databases } = read;
  const current = groupOfProject(project);
  if (desired === current && project.dataSiloGroup !== null) return { moved: false, from: current, to: current };

  // The organisation's own user first, then each person's: the new group as their default.
  await ensureOrganisationAccess(engine, { database: project.dataSiloDatabase!, vault: project.dataSiloVault! }, desired);
  for (const user of people) {
    await engine.admin.run(grantWorkloadGroup(user, desired));
    await engine.admin.run(setDefaultWorkloadGroup(user, desired));
  }
  // ENG-699: its materialised views refresh there too.
  if (databases.length > 0) await holdRefreshesToOrganisation(deps, databases, desired);
  if (current !== desired) {
    // The old group is no longer theirs; an own group it left goes.
    for (const user of [project.dataSiloDatabase!, ...people]) {
      await engine.admin.run(revokeWorkloadGroup(user, current)).catch((error: unknown) => {
        if (!isAppError(error)) throw error;
      });
    }
    if (isOwnGroup(current) && current === project.dataSiloDatabase) await engine.admin.run(dropWorkloadGroup(current, engine.computeGroup));
  }
  await inTransaction(pool, request, async (db) => {
    await warehouseProjectRepo.update(db, project.id, { dataSiloGroup: desired });
    await recordEvent(db, request, correlationId, {
      event: 'data_silo_group_moved', resource: { type: 'warehouse', id: project.id },
      detail: { from: isOwnGroup(current) ? 'own' : current.replace('ds_plan_', ''), to: isOwnGroup(desired) ? 'own' : desired.replace('ds_plan_', ''), people: people.length },
      service: 'warehouse-access',
    });
  });
  return { moved: true, from: current, to: desired };
}

/** Every Data Silo in the cell placed: how many moved. One that cannot be is logged and tried again next time. */
export async function placeEveryOrganisation(deps: AccessDeps, correlationId: string): Promise<number> {
  if (deps.dataSilo === undefined) return 0;
  const all = await inTransaction(deps.databases.pool('control'), {}, (db) => warehouseProjectRepo.listDataSilosToMeasure(db, 10_000), { readOnly: true });
  let moved = 0;
  for (const { organisationId } of all) {
    try {
      if ((await placeOrganisation(deps, { organisationId }, correlationId)).moved) moved += 1;
    } catch (error) {
      deps.logger.failure('an organisation\'s Data Silo could not be moved to its workload group; the next pass tries again', error,
        { event: 'data_silo.group_move_failed', organisationId });
    }
  }
  return moved;
}

/**
 * Silo staff give an organisation in a shared cell a workload group of its own, or take it away (D-20), from the admin
 * portal: recorded with who and why, and applied at once. Refused where the engine holds as many groups as it may.
 */
export async function setOwnGroup(deps: AccessDeps, ctx: Context, body: { own: boolean; reason: string }): Promise<{ group: string; own: boolean }> {
  const operatorId = ctx.request.operatorId;
  if (operatorId === undefined) throw new AppError('forbidden', 'a Data Silo\'s workload group is set by Silo staff, from the admin portal', { code: 'data_silo.staff_required' });
  const pool = deps.databases.pool('control');
  const project = await inTransaction(pool, ctx.request, async (db) => {
    const p = await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!);
    if (!placed(p)) throw new AppError('conflict', 'the organisation has no Data Silo', { code: 'data_silo.unavailable' });
    return p;
  }, { readOnly: true });
  if (!dataSiloOf(deps).placement.shared) {
    throw new AppError('conflict', 'in this cell every organisation already has a workload group of its own', { code: 'data_silo.group_not_shared' });
  }
  const was = project.dataSiloOwnGroup;
  await inTransaction(pool, ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { dataSiloOwnGroup: body.own }));
  try {
    const placedNow = await placeOrganisation(deps, ctx.request, ctx.correlationId);
    await inTransaction(pool, ctx.request, (db) => recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_own_group_set', resource: { type: 'warehouse', id: project.id },
      detail: { own: body.own, operator_id: operatorId, reason: body.reason }, service: 'warehouse-access',
    }));
    return { group: placedNow.to ?? groupOfProject(project), own: body.own };
  } catch (error) {
    // Not moved: the choice stays as it was.
    await inTransaction(pool, ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { dataSiloOwnGroup: was }));
    throw error;
  }
}
