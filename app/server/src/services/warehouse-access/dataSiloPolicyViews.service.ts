// warehouse-access: the organisation's Warehouse in SQL, each person seeing it only as Silo's policy lets them (ENG-693;
// Tommy, 22 December 2026, D-19 1A: per-person policy views; docs/siloDataSilo.doc.md).
//
// - Each person has a view database of their own (<prefix>_wh_<their id's last twelve>), granted to their engine user
//   alone and made by Silo as the engine's admin. Its views read the Warehouse's tables, which the person holds no right
//   on: the engine checks their rights on the view alone (measured, 13.7).
// - An object type's view exists only where Silo would show the person the type at all, as its own Warehouse reads do
//   (read.service.ts): the type visible, every marking on what is held of it satisfied, every connection feeding it
//   readable. Each held property then shows as policy has it: its value (allow), masked as Silo masks it ('****' and at
//   most the last four characters of text; nothing of any other type), withheld as null (redact), or left out (deny,
//   not visible). Its history view holds only the changes of the properties shown in full. A link type's view exists
//   where the link type and both object types' views do.
// - The person's access is decided as it is now, without a session (as for a stream's owner): checked before each of
//   their statements, the views made again only when what they are made from changed (a fingerprint of the Warehouse's
//   tables and the person's access), so a grant or a mask takes effect at their next statement.
// - Nothing of the Warehouse's values passes through Silo here: only names, ids and policy.

import { createHash } from 'node:crypto';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { describeWarehouseTables } from '../../contracts/warehouse/read.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { idTail } from '../../infra/bigquery.infra.ts';
import type { WarehouseProject } from '../../models/siloes/index.model.ts';
import { dataSiloPolicyViewRepo } from '../../repos/siloes/index.repo.ts';
import type { DorisStatement } from '../../infra/doris.infra.ts';
import { createOwnDatabase, createPolicyView, dropDatabase, dropOwnView, grantUserRead, listOwnTables, revokeUserRead } from '../warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/**
 * As bringWarehouseViewsIntoLine, never failing the caller: where the views cannot be made current (the catalog or
 * policy unreachable), the person's read on them is taken away, so a view never shows more than policy does now.
 */
export async function warehouseViewsOrNone(deps: AccessDeps, ctx: Context, project: WarehouseProject, prefix: string, membershipId: string, user: string)
  : Promise<string | undefined> {
  try {
    return await bringWarehouseViewsIntoLine(deps, ctx, project, prefix, membershipId, user);
  } catch (error) {
    deps.logger.failure('a person\'s Warehouse views could not be brought into line; their read on them is taken away until they can', error,
      { event: 'data_silo.policy_views_failed', organisationId: ctx.request.organisationId! });
    await dataSiloOf(deps).admin.run(revokeUserRead(user, policyViewDatabaseOf(prefix, membershipId))).catch(() => undefined);
    return undefined;
  }
}

/** Every person's view database in the organisation gone, with its record: the Warehouse's tables, or the people, go. */
export async function removePolicyViews(deps: AccessDeps, ctx: Context): Promise<void> {
  const pool = deps.databases.pool('control');
  const kept = await inTransaction(pool, ctx.request, (db) => dataSiloPolicyViewRepo.listForOrganisation(db), { readOnly: true });
  for (const v of kept) await dataSiloOf(deps).admin.run(dropDatabase({ database: v.engineName }));
  await inTransaction(pool, ctx.request, async (db) => {
    for (const v of kept) await dataSiloPolicyViewRepo.remove(db, { organisationId: v.organisationId, membershipId: v.membershipId });
  });
}

/** A person's own view database's name. */
export const policyViewDatabaseOf = (prefix: string, membershipId: string): string => `${prefix}_wh_${idTail(membershipId, 12)}`;

interface Planned { name: string; statement: DorisStatement }

/**
 * The person's view database brought into line with what they may see of the Warehouse now; its name, or undefined
 * where the Warehouse holds nothing in a Data Silo. Called before each of their statements.
 */
export async function bringWarehouseViewsIntoLine(deps: AccessDeps, ctx: Context, project: WarehouseProject, prefix: string, membershipId: string, user: string)
  : Promise<string | undefined> {
  const org = { organisationId: ctx.request.organisationId! };
  const described = await deps.services.call(describeWarehouseTables, {}, { request: ctx.request, correlationId: ctx.correlationId });
  if (described.database === null) return undefined;
  const source = described.database;
  const access = await deps.services.call(resolveAccess, {
    body: {
      objectTypes: described.objectTypes.map((t) => t.objectTypeId).slice(0, 500),
      properties: described.objectTypes.flatMap((t) => t.properties.map((p) => p.identityId)).slice(0, 500),
      connections: [...new Set(described.objectTypes.flatMap((t) => t.connections))].slice(0, 500),
      markings: [...new Set(described.objectTypes.flatMap((t) => t.markings))].slice(0, 500),
      linkTypes: described.linkTypes.map((l) => l.linkTypeId).slice(0, 500),
      asMembershipId: membershipId,
    },
  }, { request: org, correlationId: ctx.correlationId });

  const name = policyViewDatabaseOf(prefix, membershipId);
  const planned: Planned[] = [];
  const shownTypes = new Set<string>();
  if (access.decision === 'allow') {
    for (const t of described.objectTypes) {
      const typeVisible = access.objectTypes.some((x) => x.id === t.objectTypeId && x.visible)
        && t.markings.every((m) => access.markings.some((x) => x.id === m && x.satisfied))
        && t.connections.every((c) => (access.connections.find((x) => x.id === c)?.access ?? 'none') !== 'none');
      if (!typeVisible) continue;
      const columns: { column: string; as?: string; show: 'value' | 'mask' | 'null' }[] = [{ column: 'silo_object_id', show: 'value' }];
      const inFull: string[] = [];
      for (const p of t.properties) {
        const decided = access.properties.find((x) => x.id === p.identityId);
        if (decided === undefined || !decided.visible || decided.effect === 'deny') continue;
        if (decided.effect === 'allow') {
          columns.push({ column: p.column, as: p.apiName, show: 'value' }, { column: `${p.column}__disputed`, as: `${p.apiName}__disputed`, show: 'value' });
          inFull.push(p.apiName);
        } else if (decided.effect === 'mask') {
          // Silo shows a masked value only of text; of any other type, nothing.
          columns.push({ column: p.column, as: p.apiName, show: p.type === 'STRING' ? 'mask' : 'null' });
        } else {
          columns.push({ column: p.column, as: p.apiName, show: 'null' });
        }
      }
      columns.push({ column: '_first_observed_at', as: 'first_observed_at', show: 'value' }, { column: '_observed_at', as: 'observed_at', show: 'value' });
      shownTypes.add(t.objectTypeId);
      planned.push({ name: t.apiName, statement: createPolicyView(name, t.apiName, { database: source, table: t.table }, columns) });
      planned.push({
        name: `${t.apiName}__history`,
        statement: createPolicyView(name, `${t.apiName}__history`, { database: source, table: t.historyTable }, [
          { column: 'silo_object_id', show: 'value' }, { column: 'property', show: 'value' }, { column: 'previous_value', show: 'value' },
          { column: 'new_value', show: 'value' }, { column: 'observed_at', show: 'value' },
        ], inFull),
      });
    }
    for (const l of described.linkTypes) {
      const linkVisible = access.linkTypes.some((x) => x.id === l.linkTypeId && x.visible) && shownTypes.has(l.fromTypeId) && shownTypes.has(l.toTypeId);
      if (!linkVisible) continue;
      planned.push({
        name: l.apiName,
        statement: createPolicyView(name, l.apiName, { database: source, table: l.table }, [
          { column: 'from_object_id', show: 'value' }, { column: 'to_object_id', show: 'value' }, { column: '_observed_at', as: 'observed_at', show: 'value' },
        ]),
      });
    }
  }
  const fingerprint = createHash('sha256').update(JSON.stringify({ source, views: planned.map((p) => p.statement.text) })).digest('hex');

  const pool = deps.databases.pool('control');
  const kept = await inTransaction(pool, ctx.request, (db) => dataSiloPolicyViewRepo.findByKey(db, { organisationId: org.organisationId, membershipId }), { readOnly: true });
  if (kept?.fingerprint === fingerprint) return name;

  const engine = dataSiloOf(deps);
  if (kept === undefined) {
    await engine.admin.run(createOwnDatabase(name, project.dataSiloVault!)).catch((error: unknown) => {
      if ((error as { code?: string }).code !== 'data_silo.exists') throw error;
    });
  }
  await engine.admin.run(grantUserRead(user, name));
  // Every view made again from what the person may see now: those no longer shown go.
  const there = (await engine.admin.run(listOwnTables(name))).rows.map((r) => String(r['table_name']));
  for (const view of there) await engine.admin.run(dropOwnView(name, view));
  for (const p of planned) await engine.admin.run(p.statement);
  await inTransaction(pool, ctx.request, async (db) => {
    const key = { organisationId: org.organisationId, membershipId };
    if (kept === undefined) await dataSiloPolicyViewRepo.insert(db, { ...key, engineName: name, fingerprint, views: planned.length });
    else await dataSiloPolicyViewRepo.update(db, key, { fingerprint, views: planned.length, refreshedAt: new Date().toISOString() });
  });
  return name;
}
