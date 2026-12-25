// warehouse-access: the organisation's own databases in its Data Silo, and SQL in them (ENG-687; Data Silo 13.1,
// docs/siloDataSilo.doc.md).
//
// - Its own databases sit beside the Warehouse's in the organisation's Data Silo, keep their tables in the
//   organisation's storage vault, and are named in the engine as its prefix (from its slug, Tommy's choice on
//   21 December 2026) and their name. The engine has one namespace for the cell, so an engine name is unique
//   across organisations and never reused.
// - Access is a person, a team (a scope and those beneath it) or everyone, to read or to write. The engine enforces
//   it: each database has a read role and a write role, and each person who runs SQL has an engine user of their
//   own holding the roles their access gives them. Their roles are brought into line before each statement, and
//   every user's in the organisation whenever access is taken away or a database dropped, so it ends at once.
// - A statement is the person's own text. It runs as a background job in their session, as their engine user, on
//   one connection with the row cap and time limit set, and nothing else is ever sent on that connection. Its
//   result is kept a day and its record 30 days, and only they read either. The engine's own words for a failure
//   stay with the result (they can quote the person's SQL), except where they would tell whether another
//   organisation's database, table or column exists: those are all answered with one message.
// - The Warehouse's own database is in no role: it is read in SQL only once 13.7 puts Silo's policy on it.

import type {
  DataSiloAccessLevel, DataSiloAccessView, DataSiloDatabaseView, DataSiloGrantee, DataSiloOverview, DataSiloRefreshView, DataSiloResultView, DataSiloStatementView,
} from '../../contracts/warehouse/dataSilo.contract.ts';
import { DATA_SILO_STATEMENT_JOB } from '../../contracts/warehouse/dataSilo.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { AuthoredOutcome, DataSiloEngine } from '../../infra/doris.infra.ts';
import { idTail } from '../../infra/bigquery.infra.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable, type RequestContext } from '../../infra/postgres.infra.ts';
import type { DataSiloDatabase, DataSiloDatabaseAccess, DataSiloStatement, WarehouseProject } from '../../models/siloes/index.model.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import {
  dataSiloDatabaseAccessRepo, dataSiloFunctionRepo, dataSiloDatabaseRepo, dataSiloEngineUserRepo, dataSiloStatementResultRepo, dataSiloStatementRepo, dataSiloViewRepo,
  warehouseProjectRepo,
} from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { bindPlaceholders, CLUSTER_VIEW, firstWord, forBounds, INLINE_STORAGE, makesFunction, makesView, OUTSIDE_REACH, readScript, SESSION_HINT, statementKind, type BoundValue } from '../../utils/sqlScript.util.ts';
import { cancelMyJob, enqueueJob, type JobHandler, type JobRun } from '../jobs/jobs.service.ts';
import { placeOf } from '../warehouse-schema/store.service.ts';
import {
  bindPersonBounds, connectionIdStatement, createOwnDatabase, createRole, listOwnMaterializedViews, createUser, dropDatabase, dropOwnMaterializedView, dropOwnView, dropRole,
  dropUser, grantComputeGroup, grantRole, grantRoleRead, grantRoleVault, grantRoleWrite, grantWorkloadGroup, killQuery, listMaterializedViewQueries, listOwnColumns,
  listOwnTables, listViewDefinitions, revokeRole, sessionLimits,
  setDefaultWorkloadGroup, setMaterializedViewWorkloadGroup, setUserPassword, showGrants, showProcesslist,
  createIcebergDatabase,
} from '../warehouse-schema/generator/doris.generator.ts';
import { ensurePersonBounds, removeOrganisationAccess } from '../warehouse-schema/dataSiloStore.service.ts';
import { dataSiloOf, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { mustHaveCompute, recordComputeUsed } from './dataSiloCompute.service.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import { listFunctions } from './dataSiloFunctions.service.ts';
import { endReceived, endSharesOf } from './dataSiloShare.service.ts';
import { ensureIcebergCatalog, mustHaveIceberg, removeIcebergCatalog } from './dataSiloIceberg.service.ts';
import { policyViewDatabaseOf, removePolicyViews, warehouseViewsOrNone } from './dataSiloPolicyViews.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** Rows a result keeps (one more is read, to know there were more), and its size as JSON. */
export const RESULT_ROWS = 10_000;
export const RESULT_BYTES = 8 * 1024 * 1024;
/** How long a result is kept, and a statement's record. */
const RESULT_KEPT_MS = 24 * 60 * 60 * 1000;

export const MANAGE = 'data_silo.manage';

// ----------------------------------------------------------------------------- names

/**
 * The prefix of every database an organisation makes (Tommy, 21 December 2026: from its slug): lower case, hyphens
 * as underscores, repeats collapsed, at most 20 characters, starting with a letter, and never "ds", which the
 * Warehouse's own databases use.
 */
export function prefixOf(slug: string): string {
  let p = slug.toLowerCase().replaceAll('-', '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(p)) p = `o${p}`;
  p = p.slice(0, 20).replace(/_+$/, '');
  return p === 'ds' ? 'ds_org' : p;
}

export const engineNameOf = (prefix: string, name: string): string => `${prefix}_${name}`;
export const readRoleOf = (databaseId: string): string => `dsr_${idTail(databaseId, 20)}`;
export const writeRoleOf = (databaseId: string): string => `dsw_${idTail(databaseId, 20)}`;
export const personUserOf = (membershipId: string): string => `dsp_${idTail(membershipId, 20)}`;

// ----------------------------------------------------------------------------- views

function granteeOf(a: DataSiloDatabaseAccess): DataSiloGrantee {
  if (a.granteeMembershipId !== null) return { kind: 'membership', membershipId: a.granteeMembershipId };
  if (a.granteeScopeId !== null) return { kind: 'scope', scopeId: a.granteeScopeId };
  return { kind: 'organisation' };
}

export const accessView = (a: DataSiloDatabaseAccess): DataSiloAccessView => ({
  id: a.id, grantee: granteeOf(a), level: a.level as DataSiloAccessLevel, grantedBy: a.grantedBy, grantedAt: a.grantedAt, revokedAt: a.revokedAt,
});

export const databaseView = (d: DataSiloDatabase, myAccess: DataSiloAccessLevel | null): DataSiloDatabaseView => ({
  id: d.id, name: d.name, engineName: d.engineName, description: d.description, status: d.status as DataSiloDatabaseView['status'],
  createdBy: d.createdBy, createdAt: d.createdAt, myAccess, sharedBy: d.sharedBy, format: d.format,
});

export const statementView = (s: DataSiloStatement): DataSiloStatementView => ({
  id: s.id, databaseId: s.databaseId, sql: s.sqlText, status: s.status as DataSiloStatementView['status'], jobId: s.backgroundJobId,
  rowsReturned: s.rowsReturned, rowsAffected: s.rowsAffected === null ? null : Number(s.rowsAffected), truncated: s.truncated,
  failureCode: s.failureCode, failureMessage: s.failureMessage, automationRunId: s.automationRunId, toolCredentialId: s.toolCredentialId,
  queuedAt: s.queuedAt, startedAt: s.startedAt, finishedAt: s.finishedAt,
});

// ----------------------------------------------------------------------------- who may

export function person(ctx: Context): string {
  if (ctx.request.membershipId === undefined) {
    throw new AppError('forbidden', 'the Data Silo\'s own databases are used by a person', { code: 'data_silo.person_required' });
  }
  return ctx.request.membershipId;
}

export async function holds(deps: Pick<AccessDeps, 'services'>, ctx: Context, permission: string): Promise<boolean> {
  const answer = await deps.services.call(authorise, { body: { permission } }, { request: ctx.request, correlationId: ctx.correlationId });
  return answer.decision === 'allow';
}

/** ENG-691 (D-18): sharing with other organisations, both ways, is for org.sharing.manage held organisation-wide. */
export async function mayShare(deps: Pick<AccessDeps, 'services'>, ctx: Context): Promise<boolean> {
  const answer = await deps.services.call(authorise, { body: { permission: 'org.sharing.manage', organisationWide: true } }, { request: ctx.request, correlationId: ctx.correlationId });
  return answer.decision === 'allow';
}

async function mustManage(deps: Pick<AccessDeps, 'services'>, ctx: Context): Promise<void> {
  if (!(await holds(deps, ctx, MANAGE))) {
    throw new AppError('forbidden', 'making, sharing and dropping the Data Silo\'s own databases needs data_silo.manage', {
      code: 'data_silo.not_permitted', details: { permission: MANAGE },
    });
  }
}

type Unavailable = DataSiloOverview['unavailableReason'];

/** Whether the organisation has a Data Silo its own databases can live in, and why not. */
export function availability(deps: Pick<AccessDeps, 'dataSilo'>, project: WarehouseProject | undefined): Unavailable {
  if (deps.dataSilo === undefined) return 'cell_without_data_silo';
  if (project === undefined) return 'no_warehouse';
  if (placeOf(project) !== 'data_silo') return 'not_in_data_silo';
  if (project.status === 'provisioning') return 'provisioning';
  if (project.status === 'failed') return 'failed';
  // A purged Warehouse leaves the organisation's own databases, their vault and workload group (D251: a purge is never
  // refused part-way); they stay usable until dropped.
  return null;
}

export function mustBeAvailable(deps: Pick<AccessDeps, 'dataSilo'>, project: WarehouseProject | undefined): WarehouseProject {
  const reason = availability(deps, project);
  if (reason !== null) {
    throw new AppError('conflict', 'the organisation has no Data Silo for its own databases', { code: 'data_silo.unavailable', details: { reason } });
  }
  return project!;
}

// ----------------------------------------------------------------------------- reading

export async function readDataSilo(deps: AccessDeps, ctx: Context): Promise<DataSiloOverview> {
  const membershipId = person(ctx);
  const canManage = await holds(deps, ctx, MANAGE);
  const canShare = await mayShare(deps, ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!);
    const reason = availability(deps, project);
    const organisation = await organisationRepo.findById(db, ctx.request.organisationId!);
    const mine = new Map((await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).map((a) => [a.databaseId, a.level]));
    const all = await dataSiloDatabaseRepo.listActive(db);
    const databases = all.filter((d) => canManage || mine.has(d.id)).map((d) => databaseView(d, mine.get(d.id) ?? null));
    return {
      available: reason === null, unavailableReason: reason, prefix: organisation === undefined ? null : prefixOf(organisation.slug),
      canManage, canQuery: reason === null && (canManage || mine.size > 0 || warehouseInSql(project!)), canShare: reason === null && canShare,
      iceberg: deps.iceberg !== undefined, databases,
      warehouseViews: reason === null && warehouseInSql(project!) && organisation !== undefined ? policyViewDatabaseOf(prefixOf(organisation.slug), membershipId) : null,
      // ENG-693 (D-19 2A): where their tools connect, where this Silo has the proxy and the Data Silo is theirs to use.
      toolsAddress: reason === null ? deps.tools?.address ?? null : null,
    };
  }, { readOnly: true });
}

export async function readDatabase(deps: AccessDeps, ctx: Context, databaseId: string) {
  const membershipId = person(ctx);
  const canManage = await holds(deps, ctx, MANAGE);
  const { database, level, access, project } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const database = await dataSiloDatabaseRepo.findById(db, databaseId);
    const level = (await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).find((a) => a.databaseId === databaseId)?.level ?? null;
    if (database === undefined || database.status !== 'active' || (!canManage && level === null)) {
      throw new AppError('not_found', 'no such database', { code: 'data_silo.database_not_found' });
    }
    return {
      database, level, access: canManage ? await dataSiloDatabaseAccessRepo.listLive(db, databaseId) : [],
      project: await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!),
    };
  }, { readOnly: true });
  // Its tables as the reader's own engine user sees them: nothing without access, even for a manager.
  let tables: { name: string; kind: 'table' | 'view' | 'materialized_view'; columns: { name: string; type: string; nullable: boolean }[]; refresh: DataSiloRefreshView | null }[] = [];
  if (level !== null && availability(deps, project) === null) {
    const user = await ensurePersonUser(deps, ctx, project!, membershipId);
    await bringIntoLine(deps, ctx, membershipId, user);
    const engine = dataSiloOf(deps);
    // ENG-690: an Iceberg database is listed by Silo, its reader's access to it checked above: their access is to the
    // whole namespace, while the catalog's own listing needs rights on the catalog. It holds no materialised views.
    const listed = database.format === 'iceberg'
      ? [await engine.admin.run(listOwnTables(database.engineName)), await engine.admin.run(listOwnColumns(database.engineName)), { rows: [] }]
      : await engine.runAs({ user, password: engine.passwordOf(user) },
        [listOwnTables(database.engineName), listOwnColumns(database.engineName), listOwnMaterializedViews(database.engineName)]);
    const [names, columns, views] = listed;
    // ENG-689: the engine lists a materialised view as a table; its own listing says how it refreshes.
    const materialized = new Map(views!.rows.map((v) => [String(v['Name']), refreshOf(v)]));
    tables = names!.rows.map((t) => {
      const name = String(t['table_name']);
      const refresh = materialized.get(name) ?? null;
      return {
        name, kind: refresh !== null ? 'materialized_view' as const : String(t['table_type']).toUpperCase().includes('VIEW') ? 'view' as const : 'table' as const, refresh,
        columns: columns!.rows.filter((c) => String(c['table_name']) === name)
          .map((c) => ({ name: String(c['column_name']), type: typeWords(String(c['column_type'] ?? c['data_type'])), nullable: String(c['is_nullable']) === 'YES' })),
      };
    });
  }
  // D-15: its alias functions, for those who may read it.
  const functions = level === null ? [] : await listFunctions(deps, ctx, databaseId);
  return { database: databaseView(database, level), tables, functions, access: access.map(accessView) };
}

/** A database as its maker's retried request sees it: keyed creates answer with what they made, as it stands. */
export async function replayDatabase(deps: AccessDeps, ctx: Context, databaseId: string): Promise<DataSiloDatabaseView> {
  const membershipId = person(ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const database = await dataSiloDatabaseRepo.findById(db, databaseId);
    if (database === undefined) throw new AppError('not_found', 'no such database', { code: 'data_silo.database_not_found' });
    const level = (await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).find((a) => a.databaseId === databaseId)?.level ?? null;
    return databaseView(database, level);
  }, { readOnly: true });
}

/** A statement as its person's retried request sees it: run once, answered with its record as it stands. */
export async function replayStatement(deps: AccessDeps, ctx: Context, statementId: string): Promise<DataSiloStatementView> {
  return (await readStatement(deps, ctx, statementId)).statement;
}

/** A materialised view's refresh, from the engine's listing ("BUILD IMMEDIATE REFRESH AUTO ON SCHEDULE EVERY 1 HOUR"). */
export function refreshOf(row: Record<string, unknown>): DataSiloRefreshView {
  const info = String(row['RefreshInfo'] ?? '').toUpperCase();
  const state = String(row['RefreshState'] ?? '').toUpperCase();
  const every = /ON SCHEDULE EVERY\s+(\d+\s+[A-Z]+)/.exec(info)?.[1] ?? null;
  return {
    when: info.includes('ON COMMIT') ? 'on_change' : info.includes('ON SCHEDULE') ? 'schedule' : 'manual',
    every,
    last: state === 'SUCCESS' ? 'succeeded' : state === 'RUNNING' ? 'running' : state === 'FAIL' ? 'failed' : 'not_yet',
    paused: String(row['State'] ?? '').toUpperCase() === 'PAUSE' || /PAUSE/.test(String(row['State'] ?? '').toUpperCase()),
  };
}

/** A column's type as people write it: the engine's own versions of its types (decimalv3, datetimev2) named plainly. */
export const typeWords = (type: string): string => type.replace(/\b(decimal|datetime|date)v[23]\b/gi, '$1');

// ----------------------------------------------------------------------------- databases

export async function createDatabase(deps: AccessDeps, ctx: Context, input: { name: string; description?: string | undefined; format?: 'engine' | 'iceberg' | undefined }): Promise<DataSiloDatabaseView> {
  const membershipId = person(ctx);
  await mustManage(deps, ctx);
  const format = input.format ?? 'engine';
  if (format === 'iceberg') mustHaveIceberg(deps);
  const pool = deps.databases.pool('control');
  const { project, engineName: ownName, id, prefix } = await inTransaction(pool, ctx.request, async (db) => {
    const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    const organisation = await organisationRepo.findById(db, ctx.request.organisationId!);
    const live = await dataSiloDatabaseRepo.listActive(db);
    if (live.some((d) => d.name === input.name)) {
      throw new AppError('conflict', 'the organisation already has a database with that name', { code: 'data_silo.database_exists' });
    }
    return { project, engineName: engineNameOf(prefixOf(organisation!.slug), input.name), id: uuidv7(), prefix: prefixOf(organisation!.slug) };
  }, { readOnly: true });
  const engine = dataSiloOf(deps);
  // ENG-690 (D-11): an Iceberg database is a namespace in the organisation's Iceberg catalog, made on its first.
  const engineName = format === 'iceberg' ? `${await ensureIcebergCatalog(deps, ctx, project, prefix)}.${input.name}` : ownName;
  try {
    // Never "if not exists": a name another organisation's database has is refused, never shared.
    await engine.admin.run(format === 'iceberg' ? createIcebergDatabase(engineName) : createOwnDatabase(engineName, project.dataSiloVault!));
  } catch (error) {
    if (isAppError(error) && error.code === 'data_silo.exists') throw taken();
    throw error;
  }
  try {
    await engine.admin.run(createRole(readRoleOf(id)));
    await engine.admin.run(grantRoleRead(readRoleOf(id), engineName));
    await engine.admin.run(createRole(writeRoleOf(id)));
    await engine.admin.run(grantRoleWrite(writeRoleOf(id), engineName));
    // An Iceberg database's tables are kept by the catalog, not in a vault.
    if (format === 'engine') await engine.admin.run(grantRoleVault(writeRoleOf(id), project.dataSiloVault!));
    const row = await inTransaction(pool, ctx.request, async (db) => {
      const row = await dataSiloDatabaseRepo.insert(db, {
        id, organisationId: ctx.request.organisationId!, warehouseProjectId: project.id, name: input.name, engineName,
        description: input.description === undefined || input.description === '' ? null : input.description, createdBy: membershipId, format,
      });
      // Whoever makes it may write it.
      await dataSiloDatabaseAccessRepo.insert(db, {
        id: uuidv7(), organisationId: ctx.request.organisationId!, databaseId: id, granteeMembershipId: membershipId, level: 'write', grantedBy: membershipId,
      });
      await recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'data_silo_database_created', resource: { type: 'data_silo_database', id }, detail: { name: input.name, engine_name: engineName, format },
        service: 'warehouse-access',
      });
      return row;
    });
    return databaseView(row, 'write');
  } catch (error) {
    // The record could not be kept (a unique name raced, the cell's database refused): nothing is left in the engine.
    await engine.admin.run(dropDatabase({ database: engineName })).catch(() => undefined);
    await engine.admin.run(dropRole(readRoleOf(id))).catch(() => undefined);
    await engine.admin.run(dropRole(writeRoleOf(id))).catch(() => undefined);
    if ((error as { code?: string }).code === '23505') throw taken();
    throw error;
  }
}

const taken = () => new AppError('conflict', 'that name is taken in this Silo: choose another', { code: 'data_silo.name_taken' });

export async function dropOwnDatabase(deps: AccessDeps, ctx: Context, databaseId: string, confirmName: string): Promise<DataSiloDatabaseView> {
  const membershipId = person(ctx);
  await mustManage(deps, ctx);
  const pool = deps.databases.pool('control');
  const database = await inTransaction(pool, ctx.request, (db) => dataSiloDatabaseRepo.findById(db, databaseId), { readOnly: true });
  if (database === undefined) throw new AppError('not_found', 'no such database', { code: 'data_silo.database_not_found' });
  if (database.status === 'dropped') return databaseView(database, null);
  if (confirmName !== database.name) {
    throw new AppError('validation', 'type the database\'s name to drop it', { code: 'data_silo.confirm_name' });
  }
  const engine = dataSiloOf(deps);
  // ENG-691 (D-18): a database another organisation shares with this one ends the share there; one this organisation
  // shares ends its shares first, so the receivers' access ends before its tables go.
  if (database.sharedFrom !== null) await endReceived(deps, ctx, database, membershipId);
  else await endSharesOf(deps, ctx, database, membershipId);
  // FORCE: the bytes go, not into the engine's recycle bin.
  await engine.admin.run(dropDatabase({ database: database.engineName }));
  await engine.admin.run(dropRole(readRoleOf(database.id)));
  await engine.admin.run(dropRole(writeRoleOf(database.id)));
  const at = new Date().toISOString();
  const { row, project, remaining } = await inTransaction(pool, ctx.request, async (db) => {
    const row = (await dataSiloDatabaseRepo.update(db, database.id, { status: 'dropped', droppedBy: membershipId, droppedAt: at }))!;
    // ENG-694 (D-15): its functions go with it.
    await dataSiloFunctionRepo.markDatabaseDropped(db, database.id, membershipId);
    for (const a of await dataSiloDatabaseAccessRepo.listLive(db, database.id)) {
      await dataSiloDatabaseAccessRepo.update(db, a.id, { revokedBy: membershipId, revokedAt: at });
    }
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_database_dropped', resource: { type: 'data_silo_database', id: database.id }, detail: { name: database.name, engine_name: database.engineName },
      service: 'warehouse-access',
    });
    return {
      row, project: await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!),
      remaining: (await dataSiloDatabaseRepo.listActive(db)).length,
    };
  });
  // After the Warehouse's purge, the last of the organisation's own databases takes what they used with it: the
  // workload group, the Warehouse's user if any is left, and the people's engine users.
  if (remaining === 0 && project?.status === 'purged') {
    // People first: the engine will not drop a workload group a user still has as their default.
    await removePeople(deps, ctx);
    await removeOrganisationAccess(engine, { database: project.dataSiloDatabase! });
    // ENG-690: its Iceberg catalog, empty now, goes too.
    await removeIcebergCatalog(deps, ctx, project);
  }
  // D-17: views elsewhere that read this database go with it, and the views kept in it are recorded as gone.
  await enforceViewMakers(deps, ctx.request, ctx.correlationId);
  return databaseView(row, null);
}

// ----------------------------------------------------------------------------- access

export async function grantAccess(deps: AccessDeps, ctx: Context, databaseId: string, grantee: DataSiloGrantee, level: DataSiloAccessLevel): Promise<DataSiloAccessView> {
  const membershipId = person(ctx);
  await mustManage(deps, ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const database = await dataSiloDatabaseRepo.findById(db, databaseId);
    if (database === undefined || database.status !== 'active') throw new AppError('not_found', 'no such database', { code: 'data_silo.database_not_found' });
    // ENG-691 (D-18): a share from another organisation is read only.
    if (database.sharedFrom !== null && level === 'write') {
      throw new AppError('validation', `this database is shared with you by ${database.sharedBy}: it can be read, never written`, { code: 'data_silo.share_read_only' });
    }
    const same = (await dataSiloDatabaseAccessRepo.listLive(db, databaseId)).find((a) => sameGrantee(granteeOf(a), grantee));
    // A grantee has one live grant: a change of level ends the old one and gives the new.
    if (same !== undefined) {
      if (same.level === level) return accessView(same);
      await dataSiloDatabaseAccessRepo.update(db, same.id, { revokedBy: membershipId, revokedAt: new Date().toISOString() });
    }
    const row = await dataSiloDatabaseAccessRepo.insert(db, {
      id: uuidv7(), organisationId: ctx.request.organisationId!, databaseId, level, grantedBy: membershipId,
      granteeMembershipId: grantee.kind === 'membership' ? grantee.membershipId : null,
      granteeScopeId: grantee.kind === 'scope' ? grantee.scopeId : null,
      granteeOrganisation: grantee.kind === 'organisation',
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_access_granted', resource: { type: 'data_silo_database', id: databaseId },
      detail: { access_id: row.id, grantee: grantee.kind, level, ...(same === undefined ? {} : { replaced: same.id }) }, service: 'warehouse-access',
    });
    return accessView(row);
  });
  // Granting needs no engine change now: a person's roles are brought into line before their next statement.
}

const sameGrantee = (a: DataSiloGrantee, b: DataSiloGrantee): boolean =>
  a.kind === b.kind && (a.kind === 'organisation' || (a.kind === 'membership' && b.kind === 'membership' && a.membershipId === b.membershipId)
    || (a.kind === 'scope' && b.kind === 'scope' && a.scopeId === b.scopeId));

export async function revokeAccess(deps: AccessDeps, ctx: Context, databaseId: string, accessId: string): Promise<DataSiloAccessView> {
  const membershipId = person(ctx);
  await mustManage(deps, ctx);
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const before = await dataSiloDatabaseAccessRepo.findById(db, accessId);
    if (before === undefined || before.databaseId !== databaseId) throw new AppError('not_found', 'no such grant', { code: 'data_silo.access_not_found' });
    if (before.revokedAt !== null) return before;
    const row = (await dataSiloDatabaseAccessRepo.update(db, accessId, { revokedBy: membershipId, revokedAt: new Date().toISOString() }))!;
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_access_revoked', resource: { type: 'data_silo_database', id: databaseId }, detail: { access_id: accessId }, service: 'warehouse-access',
    });
    return row;
  });
  // Taken away at once: every engine user in the organisation brought into line, so a statement already running loses it.
  await bringEveryoneIntoLine(deps, ctx);
  // D-17: views made on someone's rights over a database they may no longer read go now.
  await enforceViewMakers(deps, ctx.request, ctx.correlationId);
  return accessView(row);
}

// ----------------------------------------------------------------------------- engine users and roles

/** The workload group the organisation's Data Silo runs in: as recorded (D-20), or its own where none is recorded yet. */
export const groupOfProject = (project: Pick<WarehouseProject, 'dataSiloGroup' | 'dataSiloDatabase'>): string => project.dataSiloGroup ?? project.dataSiloDatabase!;

/** The person's engine user, made the first time they need it: the cell's compute group, the organisation's workload group. */
export async function ensurePersonUser(deps: AccessDeps, ctx: Context, project: WarehouseProject, membershipId: string): Promise<string> {
  const user = personUserOf(membershipId);
  const pool = deps.databases.pool('control');
  const known = await inTransaction(pool, ctx.request, (db) => dataSiloEngineUserRepo.find(db, membershipId), { readOnly: true });
  if (known !== undefined && known.droppedAt === null) return user;
  const engine = dataSiloOf(deps);
  // ENG-696: held to the bounds of a person's statements before it can run one.
  await ensurePersonBounds(engine.admin);
  await engine.admin.run(createUser(user, engine.passwordOf(user)));
  await engine.admin.run(bindPersonBounds(user));
  await engine.admin.run(setUserPassword(user, engine.passwordOf(user)));
  await engine.admin.run(grantComputeGroup(user, engine.computeGroup));
  // The organisation's share of compute: its workload group (ENG-676; D-20: its own, or its plan's in a shared cell).
  await engine.admin.run(grantWorkloadGroup(user, groupOfProject(project)));
  await engine.admin.run(setDefaultWorkloadGroup(user, groupOfProject(project)));
  await inTransaction(pool, ctx.request, (db) => dataSiloEngineUserRepo.record(db, { organisationId: ctx.request.organisationId!, membershipId, engineUser: user }));
  return user;
}

/** The roles a person's access gives them, against those their engine user holds: the difference granted and revoked. */
export async function bringIntoLine(deps: AccessDeps, ctx: Context, membershipId: string, user: string): Promise<void> {
  const access = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloDatabaseAccessRepo.accessOf(db, membershipId), { readOnly: true });
  const wanted = new Set(access.map((a) => (a.level === 'write' ? writeRoleOf(a.databaseId) : readRoleOf(a.databaseId))));
  const engine = dataSiloOf(deps);
  const held = rolesHeld((await engine.admin.run(showGrants(user))).rows);
  for (const role of held) if (!wanted.has(role)) await engine.admin.run(revokeRole(role, user));
  for (const role of wanted) if (!held.has(role)) await engine.admin.run(grantRole(role, user));
}

/** The Data Silo roles a user holds, from SHOW GRANTS: its Roles column, comma-separated. */
export function rolesHeld(rows: readonly Record<string, unknown>[]): Set<string> {
  const text = rows.map((r) => String(r['Roles'] ?? '')).join(',');
  return new Set(text.split(',').map((r) => r.trim()).filter((r) => /^ds[rw]_[a-z0-9]{20}$/.test(r)));
}

async function bringEveryoneIntoLine(deps: AccessDeps, ctx: Context): Promise<void> {
  const users = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloEngineUserRepo.listLive(db), { readOnly: true });
  for (const u of users) await bringIntoLine(deps, ctx, u.membershipId, u.engineUser);
}

/** The organisation's people's engine users, gone (its own databases are gone and its Warehouse purged). */
export async function removePeople(deps: AccessDeps, ctx: Context): Promise<void> {
  // ENG-693: their own views of the Warehouse go with them.
  await removePolicyViews(deps, ctx);
  const engine = dataSiloOf(deps);
  const pool = deps.databases.pool('control');
  const users = await inTransaction(pool, ctx.request, (db) => dataSiloEngineUserRepo.listLive(db), { readOnly: true });
  for (const u of users) await engine.admin.run(dropUser(u.engineUser));
  const at = new Date().toISOString();
  await inTransaction(pool, ctx.request, async (db) => {
    for (const u of users) await dataSiloEngineUserRepo.markDropped(db, u.membershipId, at);
  });
}

/** Whether the organisation still has databases of its own (the Warehouse's purge leaves them, and what they use). */
export async function hasOwnDatabases(deps: AccessDeps, ctx: Context): Promise<boolean> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => (await dataSiloDatabaseRepo.listActive(db)).length > 0, { readOnly: true });
}

// ----------------------------------------------------------------------------- statements

/**
 * One statement, and no hint that sets the session: the engine runs every statement a request holds (so a second could
 * change the first's limits), and SET_VAR lifts the row cap and time limit for the statement it is in (both checked on
 * 4.2.0, 21 December 2026). Checked when it is asked for and again before it is sent.
 */
export function mustBeOneStatement(sql: string): void {
  const reading = readScript(sql);
  if (reading.statements.length === 0) throw new AppError('validation', 'write a statement to run', { code: 'data_silo.statement_empty' });
  if (reading.statements.length > 1) {
    throw new AppError('validation', 'run one statement at a time: the page runs a script statement by statement', { code: 'data_silo.one_statement' });
  }
  if (reading.semicolonInComment) {
    throw new AppError('validation', 'take the semicolon out of the comment: a semicolon is read only as the end of a statement', { code: 'data_silo.semicolon_in_comment' });
  }
  if (SESSION_HINT.test(sql)) {
    throw new AppError('validation', 'a hint that sets the session (SET_VAR) is not allowed: the Data Silo sets each statement\'s limits', { code: 'data_silo.session_hint' });
  }
  // ENG-696: only the kinds of statement Silo runs for a person, and nothing that reaches outside the organisation's
  // databases, read with comments and backticks taken out. The engine's rule refuses the query forms again.
  // D-15: functions are made by Silo, from the database's Functions on this page.
  if (makesFunction(sql)) {
    throw new AppError('validation', 'functions are made from the database\'s Functions, below its tables: Silo makes them for you from one expression, such as round(x * 1.2, 2)', {
      code: 'data_silo.function_from_page',
    });
  }
  if (statementKind(sql) === undefined) {
    throw new AppError('validation', `SQL here runs queries and changes to your organisation's own tables (queries, inserts, new tables and the like): '${firstWord(sql)}' is not one of them`, {
      code: 'data_silo.statement_kind',
    });
  }
  const bounded = forBounds(sql);
  // Storage named in the statement first: the more particular of the two.
  if (INLINE_STORAGE.test(bounded)) {
    throw new AppError('validation', 'SQL here cannot write to or read from storage named in the statement', { code: 'data_silo.inline_storage' });
  }
  if (OUTSIDE_REACH.test(bounded)) {
    throw new AppError('validation', 'SQL here reads only your organisation\'s databases: files, buckets and web addresses come in through a load', { code: 'data_silo.outside_reach' });
  }
  if (CLUSTER_VIEW.test(bounded)) {
    throw new AppError('validation', 'the Data Silo\'s own machines and other people\'s queries are not shown', { code: 'data_silo.cluster_view' });
  }
}

export async function runStatement(deps: AccessDeps, ctx: Context, input: { sql: string; databaseId?: string | undefined }): Promise<DataSiloStatementView> {
  const membershipId = person(ctx);
  mustBeOneStatement(input.sql);
  const canManage = await holds(deps, ctx, MANAGE);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    const access = await dataSiloDatabaseAccessRepo.accessOf(db, membershipId);
    // ENG-693 (D-19): where the Warehouse is kept in the Data Silo, anyone may read it in SQL, as far as their own views
    // of it, made under Silo's policy, show them.
    if (!canManage && access.length === 0 && !warehouseInSql(project)) {
      throw new AppError('forbidden', 'you have not been given access to any of the Data Silo\'s databases', { code: 'data_silo.no_access' });
    }
    if (input.databaseId !== undefined && !access.some((a) => a.databaseId === input.databaseId)) {
      throw new AppError('not_found', 'no such database, or you have not been given access to it', { code: 'data_silo.database_not_found' });
    }
    // D-16: none once the organisation's compute allowance is used.
    await mustHaveCompute(deps, db);
    const id = uuidv7();
    const job = await enqueueJob(db, ctx.request, { kind: DATA_SILO_STATEMENT_JOB, service: 'warehouse-access', subject: { statementId: id } });
    const row = await dataSiloStatementRepo.insert(db, {
      id, organisationId: ctx.request.organisationId!, membershipId, databaseId: input.databaseId ?? null, sqlText: input.sql, backgroundJobId: job.id,
    });
    return statementView(row);
  });
}

export async function listStatements(deps: AccessDeps, ctx: Context, limit = 50): Promise<DataSiloStatementView[]> {
  const membershipId = person(ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
    (await dataSiloStatementRepo.listForMember(db, membershipId, limit)).map(statementView), { readOnly: true });
}

export async function readStatement(deps: AccessDeps, ctx: Context, statementId: string): Promise<{ statement: DataSiloStatementView; result: DataSiloResultView | null }> {
  const membershipId = person(ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const s = await dataSiloStatementRepo.findById(db, statementId);
    // Only the person who ran it: anyone else is told there is no such statement.
    if (s === undefined || s.membershipId !== membershipId) throw new AppError('not_found', 'no such statement', { code: 'data_silo.statement_not_found' });
    const r = await dataSiloStatementResultRepo.findLive(db, statementId, new Date().toISOString());
    return {
      statement: statementView(s),
      result: r === undefined ? null : {
        columns: r.columns as DataSiloResultView['columns'], rows: r.rows as DataSiloResultView['rows'], engineMessage: r.engineMessage, expiresAt: r.expiresAt,
      },
    };
  }, { readOnly: true });
}

export async function cancelStatement(deps: AccessDeps, ctx: Context, statementId: string): Promise<DataSiloStatementView> {
  const membershipId = person(ctx);
  const s = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloStatementRepo.findById(db, statementId), { readOnly: true });
  if (s === undefined || s.membershipId !== membershipId) throw new AppError('not_found', 'no such statement', { code: 'data_silo.statement_not_found' });
  if (s.finishedAt !== null) return statementView(s);
  if (s.backgroundJobId !== null) await cancelMyJob(deps, ctx, s.backgroundJobId);
  // Stopped now, not at the job's next heartbeat.
  if (s.engineConnectionId !== null) await stopOnEngine(deps, Number(s.engineConnectionId));
  const after = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const now = await dataSiloStatementRepo.findById(db, statementId);
    if (now !== undefined && now.status === 'queued') return dataSiloStatementRepo.finish(db, statementId, { status: 'cancelled' });
    return now;
  });
  return statementView(after ?? s);
}

/** The query running on an engine connection, stopped as the administrator (the person's own session would wait behind it). */
async function stopOnEngine(deps: AccessDeps, connectionId: number): Promise<void> {
  const engine = dataSiloOf(deps);
  const listed = await engine.admin.run(showProcesslist());
  const running = listed.rows.find((r) => Number(r['Id']) === connectionId);
  const queryId = running === undefined ? '' : String(running['QueryId'] ?? '');
  if (queryId === '' || queryId === 'null') return;
  await engine.admin.run(killQuery(queryId)).catch((error) => {
    // It ended between the two: nothing to stop.
    if (!(isAppError(error) && error.code === 'data_silo.not_found')) throw error;
  });
}

// ----------------------------------------------------------------------------- the job

export function statementJob(deps: AccessDeps): JobHandler {
  return {
    kind: DATA_SILO_STATEMENT_JOB,
    // Its result shows on the page that ran it.
    notify: false,
    run: (run) => runJob(deps, run),
    async ended(job, end, ctx) {
      const statementId = (job.subject as Record<string, unknown> | null)?.['statementId'];
      if (typeof statementId !== 'string') return;
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        const s = await dataSiloStatementRepo.findById(db, statementId);
        if (s === undefined || s.finishedAt !== null) return;
        const ended = await dataSiloStatementRepo.finish(db, statementId, end === 'cancelled' ? { status: 'cancelled' }
          : { status: 'failed', failureCode: 'data_silo.sql.interrupted', failureMessage: 'The statement was interrupted before it finished. Run it again.' });
        // D-16: the time it ran before it was stopped still counts.
        if (ended !== undefined) {
          await recordComputeUsed(db, ctx.correlationId, {
            organisationId: ended.organisationId, kind: 'statement', sourceId: ended.id, membershipId: ended.membershipId,
            startedAt: ended.startedAt, finishedAt: ended.finishedAt,
          });
        }
      });
    },
  };
}

async function runJob(deps: AccessDeps, run: JobRun) {
  const statementId = (run.job.subject as Record<string, unknown> | null)?.['statementId'];
  if (typeof statementId !== 'string') throw new AppError('validation', 'the job names no statement', { code: 'data_silo.job_subject' });
  return runStatementNow(deps, run.ctx, statementId, { signal: run.signal, stage: (stage) => run.stage(stage) });
}

/**
 * A queued statement run to its end, as the person it is recorded for: from a person's job on the page, or (ENG-689, D-9)
 * a Cron's run as its owner. Checked again first: the Data Silo there, its database live, compute left, one statement.
 */
export async function runStatementNow(deps: AccessDeps, ctx: Pick<HandlerContext, 'request' | 'correlationId'>, statementId: string,
  run: { signal: AbortSignal; stage(stage: string): Promise<void> }): Promise<{ statementId: string }> {
  await executeStatement(deps, ctx, statementId, run);
  return { statementId };
}

/** How a statement's run differs by where it came from (ENG-693): the page and a Cron keep its result for a day; a tool takes it. */
export interface StatementHow {
  /** The result kept for the page (the default); a tool's goes straight back to it. */
  keepResult?: boolean;
  maxRows?: number;
  maxBytes?: number;
  /** The database named by its engine name, where the statement names none of the organisation's own (a tool's USE). */
  defaultDatabase?: string | undefined;
  /** More rows than are read is a failure, not a shortened result (a tool cannot be told its result was cut). */
  refuseTruncated?: boolean;
  /**
   * A tool's prepared statement (ENG-716): the values bound to its placeholders, in order. The statement is kept as the
   * person wrote it, placeholders and all, and the values are never kept; they are bound (utils/sqlScript) as it runs.
   */
  values?: readonly BoundValue[] | undefined;
}

export type StatementEnd = Finish;

/**
 * The statement run, with every check the page's statements have, its end recorded and its compute counted; its end and
 * what the engine gave, for whoever asked (ENG-693: the proxy sends it on to the person's tool).
 */
export async function executeStatement(deps: AccessDeps, ctx: Pick<HandlerContext, 'request' | 'correlationId'>, statementId: string,
  run: { signal: AbortSignal; stage(stage: string): Promise<void> }, how: StatementHow = {})
  : Promise<{ end: Finish | undefined; outcome: AuthoredOutcome | undefined }> {
  const pool = deps.databases.pool('control');
  const loaded = await inTransaction(pool, ctx.request, async (db) => {
    const statement = await dataSiloStatementRepo.findById(db, statementId);
    const project = await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!);
    const database = statement?.databaseId == null ? undefined : await dataSiloDatabaseRepo.findById(db, statement.databaseId);
    // D-16: a statement still queued when the allowance was used up does not start.
    const computeLeft = await mustHaveCompute(deps, db).then(() => undefined, (e: unknown) => {
      if (isAppError(e) && e.code === 'data_silo.compute_used') return e.message;
      throw e;
    });
    return { statement, project, database, computeLeft };
  }, { readOnly: true });
  const { statement, project, database, computeLeft } = loaded;
  // Run once: a job taken up again after its worker was lost finds its statement ended.
  if (statement === undefined || statement.status !== 'queued') return { end: undefined, outcome: undefined };
  const fail = async (code: string, message: string) => {
    const end: Finish = { status: 'failed', failureCode: code, failureMessage: message };
    await finish(deps, ctx, statement, end, undefined);
    return { end, outcome: undefined };
  };
  const named = database?.engineName ?? how.defaultDatabase;
  if (availability(deps, project) !== null) return fail('data_silo.unavailable', 'The organisation has no Data Silo to run this in.');
  if (database !== undefined && database.status !== 'active') return fail('data_silo.database_dropped', 'That database has been dropped.');
  if (computeLeft !== undefined) return fail('data_silo.compute_used', computeLeft);
  try {
    mustBeOneStatement(statement.sqlText);
  } catch {
    return fail('data_silo.one_statement', 'Only one statement, without session hints, is sent to the Data Silo.');
  }
  // ENG-716: a prepared statement's values, bound now and sent with it; the text checked above is the person's own.
  let text = statement.sqlText;
  if (how.values !== undefined) {
    try {
      text = bindPlaceholders(statement.sqlText, how.values);
    } catch (error) {
      return fail('data_silo.sql.syntax', error instanceof TypeError ? `${error.message[0]!.toUpperCase()}${error.message.slice(1)}.` : 'The values bound could not be written.');
    }
  }

  const membershipId = statement.membershipId;
  const user = await ensurePersonUser(deps, ctx, project!, membershipId);
  await bringIntoLine(deps, ctx, membershipId, user);
  // ENG-693 (D-19): the Warehouse as this person may see it now, in their own views.
  if (placeOf(project!) === 'data_silo' && project!.status === 'active') {
    const organisation = await inTransaction(pool, ctx.request, (db) => organisationRepo.findById(db, ctx.request.organisationId!), { readOnly: true });
    await warehouseViewsOrNone(deps, ctx, project!, prefixOf(organisation!.slug), membershipId, user);
  }
  // ENG-690 (Tommy, 22 December 2026, D-12): a table read as it was at an earlier time is an Iceberg table, and every
  // other table in that statement must be one too. The engine refuses the clause anywhere but straight after a full
  // Iceberg name; one of its own tables elsewhere in the statement would answer with the present, so the engine's
  // analysed plan of the statement is read first (before optimisation, which drops an empty table from the plan; found
  // on 4.2.0, 22 December 2026), and a statement scanning any of the engine's own tables refused.
  if (POINT_IN_TIME.test(statement.sqlText)) {
    const plan = await dataSiloOf(deps).runAuthored({
      user, password: dataSiloOf(deps).passwordOf(user), ...(named === undefined ? {} : { database: named }),
      session: sessionLimits({ rows: 10_000, timeoutSeconds: 60 }), connectionId: connectionIdStatement(),
      text: `explain analyzed plan ${text}`, maxRows: 10_000, maxBytes: 4 * 1024 * 1024,
    });
    const planText = plan.ok ? plan.rows.flat().filter((v): v is string => v !== null).join('\n') : '';
    if (/\bLogicalOlapScan\b/.test(planText) && !/qualified=ice_/.test(planText)) {
      return fail('data_silo.sql.point_in_time', POINT_IN_TIME_WORDS);
    }
    if (/\bLogicalOlapScan\b/.test(planText)) {
      return fail('data_silo.sql.point_in_time_mixed',
        'Reading tables as they were at an earlier time works only when every table in the statement is an Iceberg table: this one also reads a table kept as the engine\'s own, which would answer with the present.');
    }
  }
  // ENG-697: a view made or changed is checked against what was there before it ran.
  const writable = makesView(statement.sqlText) ? await writableDatabases(deps, ctx, membershipId) : undefined;
  const viewsBefore = writable === undefined ? undefined : await viewsIn(deps, writable);
  await inTransaction(pool, ctx.request, (db) => dataSiloStatementRepo.start(db, statementId));
  await run.stage('running');

  const engine = dataSiloOf(deps);
  let connectionId: number | undefined;
  const onAbort = () => { if (connectionId !== undefined) void stopOnEngine(deps, connectionId).catch(() => undefined); };
  run.signal.addEventListener('abort', onAbort, { once: true });
  let outcome: AuthoredOutcome;
  try {
    const maxRows = how.maxRows ?? RESULT_ROWS;
    outcome = await engine.runAuthored({
      user, password: engine.passwordOf(user), ...(named === undefined ? {} : { database: named }),
      session: sessionLimits({ rows: maxRows + 1, timeoutSeconds: deps.config.dataSiloStatementTimeoutSeconds }),
      connectionId: connectionIdStatement(),
      text, maxRows, maxBytes: how.maxBytes ?? RESULT_BYTES,
      async onConnection(id) {
        connectionId = id;
        await inTransaction(pool, ctx.request, (db) => dataSiloStatementRepo.update(db, statementId, { engineConnectionId: String(id) }));
        if (run.signal.aborted) onAbort();
      },
    });
  } finally {
    run.signal.removeEventListener('abort', onAbort);
  }
  if (run.signal.aborted && !outcome.ok) outcome = { ok: false, reason: 'cancelled', engineMessage: null };
  let end = outcomeOf(outcome, deps.config.dataSiloStatementTimeoutSeconds);
  // ENG-693: a tool is given all of a result or none of it.
  if (how.refuseTruncated === true && outcome.ok && outcome.truncated) {
    end = {
      status: 'failed', failureCode: 'data_silo.sql.result_too_large',
      failureMessage: `The result is larger than a tool may be sent at once (${(how.maxRows ?? RESULT_ROWS).toLocaleString('en-GB')} rows or ${Math.round((how.maxBytes ?? RESULT_BYTES) / (1024 * 1024))} MB): add a LIMIT or aggregate it, or export the table from the Data Silo page.`,
    };
  }
  // ENG-694: PIVOT and UNPIVOT are not the engine's: said so, with what to write instead.
  if (end.status === 'failed' && end.failureCode === 'data_silo.sql.syntax' && /\b(?:un)?pivot\b/i.test(statement.sqlText)) {
    end = { status: 'failed', failureCode: 'data_silo.sql.pivot', failureMessage: 'PIVOT and UNPIVOT are not available: write a pivot as sum(case when … then … end) for each value, and an unpivot as a union of selects.' };
  }
  // With no database chosen, a table named alone is made nowhere the person may write: say what to do.
  if (database === undefined && end.status === 'failed' && end.failureCode === 'data_silo.sql.write_denied') {
    end = { ...end, failureMessage: 'No database was chosen: choose one, or write the table\'s name in full (database.table).' };
  }
  if (writable !== undefined && viewsBefore !== undefined && end.status === 'succeeded') {
    const removed = await checkViewsMade(deps, ctx, membershipId, writable, viewsBefore);
    await holdRefreshesToOrganisation(deps, writable, groupOfProject(project!));
    if (removed !== undefined) {
      const what = removed === 'materialized_view' ? 'materialised view' : 'view';
      const removedEnd: Finish = {
        status: 'failed', failureCode: 'data_silo.sql.view_other_database',
        failureMessage: `The ${what} read a database you may not read, so it was removed: a view here may read another of your organisation's databases only where you may read it.`,
      };
      await finish(deps, ctx, statement, removedEnd, undefined);
      return { end: removedEnd, outcome: undefined };
    }
  }
  await finish(deps, ctx, statement, end, how.keepResult === false ? undefined : outcome);
  return { end, outcome };
}

/** ENG-693 (D-19): the Warehouse is read in SQL through per-person views where it is kept, active, in the Data Silo. */
export const warehouseInSql = (project: WarehouseProject): boolean => placeOf(project) === 'data_silo' && project.status === 'active';

/** ENG-690: what is not yet built for an Iceberg database is refused in plain words. */
export function mustBeEngineTables(database: Pick<DataSiloDatabase, 'format'>, what: string): void {
  if (database.format === 'iceberg') {
    throw new AppError('validation', `${what} an Iceberg database is not available yet: use a database of the engine's own tables`, { code: 'data_silo.iceberg_not_yet' });
  }
}

const POINT_IN_TIME_WORDS = 'Reading a table as it was at an earlier time works only on Iceberg tables, named in full straight before the clause: ice_<organisation>.<database>.<table> FOR TIME AS OF \'…\' (or FOR VERSION AS OF a snapshot).';

/** A statement reading a table as it was at an earlier time (ENG-690, D-12). */
const POINT_IN_TIME = /\bfor\s+(system_)?(time|version)\s+as\s+of\b/i;

// ----------------------------------------------------------------------------- views on their maker's rights (ENG-697, ENG-701)

// The engine checks a person's rights on a view and never on the tables under it (found on 4.2.0, 22 December 2026): a
// view in one database over another lets everyone who may read the view read the other database. Tommy decided (D-17,
// 22 December 2026) to keep that as the maker's rights, Snowflake's way: a view or materialised view may read another of
// the organisation's databases while its maker may read it, and its readers need only the view's own database. Silo
// keeps who made each such view and what it reads (siloes.data_silo_views); a view over a database its maker may not read
// (another organisation's included) is removed as it is made; and when the maker may no longer read one (access taken
// away, suspended or gone, the database dropped), the view is removed and the maker told (enforceViewMakers).

type ViewKind = 'view' | 'materialized_view';
type ViewsIn = Map<string, { database: string; name: string; kind: ViewKind; definition: string; group: string | undefined }>;

async function writableDatabases(deps: AccessDeps, ctx: Context, membershipId: string): Promise<string[]> {
  const access = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloDatabaseAccessRepo.accessOf(db, membershipId), { readOnly: true });
  return access.filter((a) => a.level === 'write').map((a) => a.engineName);
}

/** The views and materialised views in these databases, and what each reads, as the engine keeps them. */
async function viewsIn(deps: AccessDeps, databases: readonly string[]): Promise<ViewsIn> {
  const engine = dataSiloOf(deps);
  const out: ViewsIn = new Map();
  if (databases.length === 0) return out;
  const add = (database: string, name: string, kind: ViewKind, definition: string, group?: string) => out.set(`${kind}:${database}.${name}`, { database, name, kind, definition, group });
  for (const r of (await engine.admin.run(listViewDefinitions(databases))).rows) add(String(r['db']), String(r['name']), 'view', String(r['definition'] ?? ''));
  for (const database of databases) {
    for (const r of (await engine.admin.run(listMaterializedViewQueries(database))).rows) {
      add(database, String(r['name']), 'materialized_view', String(r['definition'] ?? ''), refreshGroupOf(String(r['properties'] ?? '')));
    }
  }
  return out;
}

/** The workload group a materialised view names for its refresh, from the engine's `{key=value, …}` list; undefined if none. */
export function refreshGroupOf(properties: string): string | undefined {
  const named = /(?:^\{|,\s*)workload_group=([^,}]*)/.exec(properties.trim())?.[1]?.trim();
  return named === undefined || named === '' ? undefined : named;
}

// ENG-699: a materialised view's refresh runs as the engine's admin, so in the engine's own workload group unless the view
// names one, outside the organisation's share of compute (ENG-676). A person may name the engine's own group, or none,
// though their own use of it is taken away. After any statement that makes or changes one, every materialised view in the
// databases the person writes is held to the organisation's group.
export async function holdRefreshesToOrganisation(deps: AccessDeps, databases: readonly string[], group: string): Promise<void> {
  const engine = dataSiloOf(deps);
  for (const v of (await viewsIn(deps, databases)).values()) {
    if (v.kind === 'materialized_view' && v.group !== group) await engine.admin.run(setMaterializedViewWorkloadGroup(v.database, v.name, group));
  }
}

/**
 * The databases a definition reads, as `catalog.database`: the engine keeps every table and column named in full
 * (`internal`.`database`.`table`, with each column's own table so named), so each name's first two parts are enough.
 */
export function databasesRead(definition: string): string[] {
  const part = '`((?:[^`]|``)+)`';
  const found = new Set<string>();
  for (const m of definition.matchAll(new RegExp(`${part}\\.${part}\\.`, 'g'))) found.add(`${m[1]!.replaceAll('``', '`')}.${m[2]!.replaceAll('``', '`')}`);
  return [...found];
}

/**
 * Each view or materialised view the statement made or changed (D-17): one reading only its own database is left be; one
 * reading other databases of the organisation's that its maker may read is kept, with what it reads, on the maker's
 * rights; one reading anything else is removed. Names the kind of the first removed, or undefined.
 */
async function checkViewsMade(deps: AccessDeps, ctx: Context, membershipId: string, databases: readonly string[], before: ViewsIn): Promise<ViewKind | undefined> {
  const engine = dataSiloOf(deps);
  const pool = deps.databases.pool('control');
  const { readable, idOf } = await inTransaction(pool, ctx.request, async (db) => ({
    readable: new Set((await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).map((a) => a.engineName)),
    idOf: new Map((await dataSiloDatabaseRepo.listActive(db)).map((d) => [d.engineName, d.id])),
  }), { readOnly: true });
  let removed: ViewKind | undefined;
  for (const [key, v] of await viewsIn(deps, databases)) {
    if (before.get(key)?.definition === v.definition) continue;
    const others = databasesRead(v.definition).filter((d) => d !== `internal.${v.database}`);
    const engineNameOf = (d: string) => d.slice('internal.'.length);
    const allowed = others.every((d) => d.startsWith('internal.') && readable.has(engineNameOf(d)) && idOf.has(engineNameOf(d)));
    const databaseId = idOf.get(v.database)!;
    if (!allowed) await engine.admin.run(v.kind === 'view' ? dropOwnView(v.database, v.name) : dropOwnMaterializedView(v.database, v.name));
    await inTransaction(pool, ctx.request, async (db) => {
      const was = await dataSiloViewRepo.findLive(db, databaseId, v.kind, v.name);
      if (was !== undefined) await dataSiloViewRepo.markRemoved(db, was.id, 'replaced');
      if (allowed && others.length > 0) {
        await dataSiloViewRepo.insert(db, {
          id: uuidv7(), organisationId: ctx.request.organisationId!, databaseId, name: v.name, kind: v.kind, madeBy: membershipId,
          reads: others.map((d) => idOf.get(engineNameOf(d))!),
        });
      }
    });
    if (!allowed) removed ??= v.kind;
  }
  return removed;
}

/**
 * Views on their makers' rights (D-17) checked against what each maker may read now: one whose maker may no longer read
 * a database it reads, or whose database it read was dropped, is removed from the engine, recorded with why, and its maker
 * told; one its maker dropped, or whose own database was dropped, is recorded as gone. How many were removed.
 */
export async function enforceViewMakers(deps: AccessDeps, request: RequestContext, correlationId: string): Promise<number> {
  if (deps.dataSilo === undefined) return 0;
  const pool = deps.databases.pool('control');
  const { live, databases } = await inTransaction(pool, request, async (db) => ({
    live: await dataSiloViewRepo.listLive(db), databases: await dataSiloDatabaseRepo.listActive(db),
  }), { readOnly: true });
  if (live.length === 0) return 0;
  const byId = new Map(databases.map((d) => [d.id, d]));
  const engine = dataSiloOf(deps);
  const homes = [...new Set(live.map((v) => byId.get(v.databaseId)?.engineName).filter((n): n is string => n !== undefined))];
  const present = await viewsIn(deps, homes);
  const readableOf = new Map<string, Set<string>>();
  let removed = 0;
  for (const v of live) {
    const home = byId.get(v.databaseId);
    if (home === undefined) {
      await inTransaction(pool, request, (db) => dataSiloViewRepo.markRemoved(db, v.id, 'database_dropped'));
      continue;
    }
    if (!present.has(`${v.kind}:${home.engineName}.${v.name}`)) {
      await inTransaction(pool, request, (db) => dataSiloViewRepo.markRemoved(db, v.id, 'dropped_by_person'));
      continue;
    }
    if (!readableOf.has(v.madeBy)) {
      const ids = await inTransaction(pool, request, async (db) => (await dataSiloDatabaseAccessRepo.accessOf(db, v.madeBy)).map((a) => a.databaseId), { readOnly: true });
      readableOf.set(v.madeBy, new Set(ids));
    }
    const readable = readableOf.get(v.madeBy)!;
    const lost = v.reads.filter((id) => !byId.has(id) || !readable.has(id));
    if (lost.length === 0) continue;
    await engine.admin.run(v.kind === 'view' ? dropOwnView(home.engineName, v.name) : dropOwnMaterializedView(home.engineName, v.name));
    const reason = lost.every((id) => !byId.has(id)) ? 'database_dropped' as const : 'maker_lost_access' as const;
    await inTransaction(pool, request, async (db) => {
      await dataSiloViewRepo.markRemoved(db, v.id, reason);
      await recordEvent(db, request, correlationId, {
        event: 'data_silo_view_removed', resource: { type: 'data_silo_database', id: v.databaseId },
        detail: { view_id: v.id, kind: v.kind, reason }, service: 'warehouse-access',
      });
    });
    removed += 1;
    // Its maker told, where they are still in the organisation to be told.
    await deps.services.call(raiseNotification, {
      body: { recipientMembershipId: v.madeBy, kind: 'data_silo_view_removed', source: { dataSiloViewId: v.id }, channels: ['in_app'] },
    }, { request: { organisationId: request.organisationId! }, correlationId }).catch((error: unknown) => {
      deps.logger.failure('the maker of a removed Data Silo view could not be told', error, { event: 'data_silo.view_notice_failed', organisationId: request.organisationId! });
    });
  }
  return removed;
}

type Finish = { status: 'succeeded'; rowsReturned: number | null; rowsAffected: number | null; truncated: boolean }
  | { status: 'failed'; failureCode: string; failureMessage: string }
  | { status: 'cancelled' };

async function finish(deps: AccessDeps, ctx: Context, statement: DataSiloStatement, end: Finish, outcome: AuthoredOutcome | undefined) {
  const expiresAt = new Date(Date.now() + RESULT_KEPT_MS).toISOString();
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const ended = await dataSiloStatementRepo.finish(db, statement.id, end);
    // D-16: how long it ran, to metering, for the organisation's compute allowance.
    if (ended !== undefined) {
      await recordComputeUsed(db, ctx.correlationId, {
        organisationId: ended.organisationId, kind: 'statement', sourceId: ended.id, membershipId: ended.membershipId,
        startedAt: ended.startedAt, finishedAt: ended.finishedAt,
      });
    }
    if (outcome !== undefined) {
      await dataSiloStatementResultRepo.insert(db, {
        statementId: statement.id, organisationId: statement.organisationId,
        columns: outcome.ok ? outcome.columns : [], rows: outcome.ok ? outcome.rows : [],
        engineMessage: outcome.ok ? null : shownEngineMessage(outcome), expiresAt,
      });
    }
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_statement_run', resource: { type: 'data_silo_statement', id: statement.id },
      detail: {
        database_id: statement.databaseId, status: end.status, ...(end.status === 'failed' ? { failure: end.failureCode } : {}),
        ...(end.status === 'succeeded' ? { rows: end.rowsReturned ?? end.rowsAffected ?? 0 } : {}),
      },
      service: 'warehouse-access',
    });
  });
  return { statementId: statement.id };
}

// ----------------------------------------------------------------------------- the engine's answers, in plain words

const NOT_FOUND = 'There is no such database, table or column, or you have not been given access to it.';

/** What a statement's outcome is recorded as: Silo's own words, by what the engine said. */
export function outcomeOf(outcome: AuthoredOutcome, timeoutSeconds: number): Finish {
  if (outcome.ok) return { status: 'succeeded', rowsReturned: outcome.columns.length === 0 ? null : outcome.rows.length, rowsAffected: outcome.columns.length === 0 ? outcome.affectedRows : null, truncated: outcome.truncated };
  if (outcome.reason === 'cancelled') return { status: 'cancelled' };
  if (outcome.reason === 'timeout') {
    return { status: 'failed', failureCode: 'data_silo.sql.timeout', failureMessage: `The statement ran longer than ${Math.round(timeoutSeconds / 60)} minutes and was stopped.` };
  }
  const m = outcome.engineMessage ?? '';
  const failed = (failureCode: string, failureMessage: string): Finish => ({ status: 'failed', failureCode, failureMessage });
  if (/sql block rule:\s*silo_point_in_time/i.test(m)) {
    return failed('data_silo.sql.point_in_time', POINT_IN_TIME_WORDS);
  }
  if (/sql block rule:\s*silo_ai_functions/i.test(m)) return failed('data_silo.sql.ai_functions', 'AI functions are not available in SQL: Silo\'s AI goes through its model gateway.');
  if (/sql block rule:\s*silo_person_bounds/i.test(m)) return failed('data_silo.sql.outside', 'That reaches outside your organisation\'s databases, which SQL here cannot do.');
  if (/can't cast|cannot cast|can not cast/i.test(m)) return failed('data_silo.sql.invalid_value', 'A value could not be read as its column\'s type, so nothing was changed.');
  // ENG-694: what the engine does not have, in words that say what to write instead.
  if (/only support MOW unique key|only unique table could be updated/i.test(m)) {
    return failed('data_silo.sql.unique_key_only', 'Only a table with a unique key can be updated or merged into: delete and insert the rows, or make the table with a unique key (in SQL with unique key(…), or by loading a file into a new table and choosing the columns that identify a row).');
  }
  if (/can ?not found function/i.test(m)) return failed('data_silo.sql.no_function', 'The Data Silo has no function by that name.');
  // The parser's own complaint first: it lists the words it expected, privileges' names among them.
  if (/mismatched input|no viable alternative|extraneous input|missing .* at /i.test(m)) return failed('data_silo.sql.syntax', 'The statement could not be read as SQL.');
  if (/usage denied[\s\S]*storage vault/i.test(m)) return failed('data_silo.sql.vault', 'Tables are kept in your organisation\'s own storage: leave out storage_vault_name.');
  if (/the \((?:ADMIN|NODE)\) privilege|\[Grant_priv\b/i.test(m)) return failed('data_silo.sql.not_allowed', 'That is done for you by Silo: access is given on the Data Silo page, and settings are Silo\'s.');
  if (/command denied|need \(at least one of\) the \((?:CREATE|DROP|ALTER|LOAD)\)/i.test(m)) {
    return failed('data_silo.sql.write_denied', 'You cannot change this database: your access, if any, is to read it. Ask someone who manages the Data Silo for write access.');
  }
  if (/does not exist|unknown (?:database|table)|permission denied|access denied/i.test(m)) return failed('data_silo.sql.not_found', NOT_FOUND);
  if (/\bsyntax\b/i.test(m)) return failed('data_silo.sql.syntax', 'The statement could not be read as SQL.');
  if (/unknown column/i.test(m)) return failed('data_silo.sql.unknown_column', 'A column it names is not in the table.');
  return failed('data_silo.sql.failed', 'The Data Silo could not run the statement.');
}

/** The engine's words, kept with the result for the person, except where they would tell what exists beyond their access. */
export function shownEngineMessage(outcome: Extract<AuthoredOutcome, { ok: false }>): string | null {
  const m = outcome.engineMessage;
  if (m === null) return null;
  if (/does not exist|unknown (?:database|table)|permission denied|access denied|command denied|usage denied|privilege/i.test(m)) return null;
  return m.slice(0, 2000);
}

export type { Queryable, RequestContext };
