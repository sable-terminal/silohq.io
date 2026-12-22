// warehouse-access: tables of the organisation's own databases shared, read only, with another organisation in the same
// cell (ENG-691; Tommy, 22 December 2026, D-18; docs/siloDataSilo.doc.md).
//
// - Both sides approve, each a person with org.sharing.manage held across the organisation. The sharer chooses the
//   tables or views of one of its own databases (and, if it likes, only some of their columns) and is given a code once:
//   Silo keeps only its hash. Nothing names the other organisation until it accepts, so no organisation learns which
//   others are in the cell. The code works once, for seven days.
// - The receiver reads the offer by the code (from whom, what), names the database it will be, and accepts. Silo makes
//   that database in the engine: a view, made as the engine's admin, over each shared table with only its shared columns.
//   The engine checks a reader's rights on the view alone (measured, 13.5), so the receiver's people read what was shared
//   and nothing of the sharer's database. The receiver gives its own people read access to it, never write.
// - The receiver may copy what it reads into its own databases, and is told so when the offer is shown: a copy stays
//   after the share ends.
// - Either side ends it at any time: the sharer withdraws it, the receiver drops the database, or the sharer drops the
//   database it shares. The views and the database go from the engine first, so access ends at once.
// - Each step is audited in both organisations. The other organisation is never read here but through the security
//   definer functions that make the share (its name is kept as it was when the share was accepted).
// - Only the organisation's own databases are shared, never the Warehouse's; a share received cannot be shared on.

import { createHash, randomBytes } from 'node:crypto';
import type { DataSiloDatabaseView, DataSiloShareView, ShareOfferView } from '../../contracts/warehouse/dataSilo.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { DataSiloDatabase, DataSiloShare } from '../../models/siloes/index.model.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { dataSiloDatabaseAccessRepo, dataSiloDatabaseRepo, dataSiloShareRepo, warehouseProjectRepo, type ShareOffer } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import {
  createOwnDatabase, createRole, createShareView, dropDatabase, dropRole, grantRoleRead, listOwnColumns, listOwnTables,
} from '../warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { databaseView, engineNameOf, holds, MANAGE, mayShare, mustBeAvailable, mustBeEngineTables, person, prefixOf, readRoleOf } from './dataSilo.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;
type Objects = { table: string; columns: string[] | null }[];

/** How long an offer may be accepted for. */
const OFFER_DAYS = 7;

export const codeSha256 = (code: string): string => createHash('sha256').update(code, 'utf8').digest('hex');

export function shareView(s: DataSiloShare, now = Date.now()): DataSiloShareView {
  const expired = s.status === 'offered' && Date.parse(s.offerExpiresAt) <= now;
  return {
    id: s.id, databaseId: s.databaseId, name: s.name, description: s.description, objects: s.objects as Objects,
    status: expired ? 'expired' : s.status, offeredAt: s.offeredAt, offerExpiresAt: s.offerExpiresAt,
    receivingOrganisation: s.receivingOrganisationName, acceptedAt: s.acceptedAt,
    endedReason: s.endedReason, endedAt: s.endedAt,
  };
}

async function mustShare(deps: AccessDeps, ctx: Context): Promise<void> {
  if (!(await mayShare(deps, ctx))) {
    throw new AppError('forbidden', 'sharing with other organisations needs org.sharing.manage, held across the organisation', {
      code: 'data_silo.share_not_permitted', details: { permission: 'org.sharing.manage' },
    });
  }
}

/** An event in the other organisation, as Silo's: it is audited on both sides. */
async function recordThere(deps: AccessDeps, organisationId: string, correlationId: string, e: Parameters<typeof recordEvent>[3]): Promise<void> {
  const request = { organisationId };
  await inTransaction(deps.databases.pool('control'), request, (db) => recordEvent(db, request, correlationId, e));
}

// ----------------------------------------------------------------------------- the sharer

export async function offerShare(deps: AccessDeps, ctx: Context, input: {
  databaseId: string; name: string; description?: string | undefined; objects: { table: string; columns?: string[] | undefined }[];
}): Promise<{ share: DataSiloShareView; code: string }> {
  const membershipId = person(ctx);
  await mustShare(deps, ctx);
  const pool = deps.databases.pool('control');
  const database = await inTransaction(pool, ctx.request, async (db) => {
    mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    return dataSiloDatabaseRepo.findById(db, input.databaseId);
  }, { readOnly: true });
  if (database === undefined || database.status !== 'active') throw new AppError('not_found', 'no such database', { code: 'data_silo.database_not_found' });
  if (database.sharedFrom !== null) {
    throw new AppError('validation', `this database is shared with you by ${database.sharedBy}: a share received cannot be shared on`, { code: 'data_silo.share_of_share' });
  }
  mustBeEngineTables(database, 'Sharing');
  // Each table or view as the engine has it now, and each column chosen one of its own.
  const engine = dataSiloOf(deps);
  const tables = await engine.admin.run(listOwnTables(database.engineName));
  const columns = await engine.admin.run(listOwnColumns(database.engineName));
  const named = new Map(tables.rows.map((t) => [String(t['table_name']).toLowerCase(), String(t['table_name'])]));
  const objects: Objects = [];
  for (const o of input.objects) {
    const table = named.get(o.table.toLowerCase());
    if (table === undefined) throw new AppError('not_found', `${database.name} has no table or view ${o.table}`, { code: 'data_silo.share_no_table' });
    if (objects.some((x) => x.table === table)) throw new AppError('validation', `${table} is chosen twice`, { code: 'data_silo.share_objects' });
    const own = new Map(columns.rows.filter((c) => String(c['table_name']) === table).map((c) => [String(c['column_name']).toLowerCase(), String(c['column_name'])]));
    let chosen: string[] | null = null;
    if (o.columns !== undefined) {
      chosen = [];
      for (const c of o.columns) {
        const column = own.get(c.toLowerCase());
        if (column === undefined) throw new AppError('not_found', `${table} has no column ${c}`, { code: 'data_silo.share_no_column' });
        if (!chosen.includes(column)) chosen.push(column);
      }
    }
    objects.push({ table, columns: chosen });
  }
  const code = randomBytes(24).toString('base64url');
  const id = uuidv7();
  const row = await inTransaction(pool, ctx.request, async (db) => {
    const row = await dataSiloShareRepo.insert(db, {
      id, organisationId: ctx.request.organisationId!, databaseId: database.id, name: input.name,
      description: input.description === undefined || input.description.trim() === '' ? null : input.description.trim(),
      objects: objects as never, codeSha256: codeSha256(code), offerExpiresAt: new Date(Date.now() + OFFER_DAYS * 86_400_000).toISOString(), offeredBy: membershipId,
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_share_offered', resource: { type: 'data_silo_share', id },
      detail: { database_id: database.id, name: input.name, tables: objects.length }, service: 'warehouse-access',
    });
    return row;
  });
  return { share: shareView(row), code };
}

/** The organisation's shares, for those who may share or manage the Data Silo. */
export async function listShares(deps: AccessDeps, ctx: Context, limit: number | undefined): Promise<{ shares: DataSiloShareView[]; canShare: boolean }> {
  person(ctx);
  const canShare = await mayShare(deps, ctx);
  if (!canShare && !(await holds(deps, ctx, MANAGE))) return { shares: [], canShare };
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloShareRepo.list(db, limit ?? 100), { readOnly: true });
  return { shares: rows.map((s) => shareView(s)), canShare };
}

/**
 * An active share ended by the sharer (withdrawn, or its database dropped): the receiver's database for it goes from the
 * engine first, so their access ends at once, then the share and their database are recorded as ended, on both sides.
 */
async function endAsSharer(deps: AccessDeps, ctx: Context, share: DataSiloShare, reason: 'withdrawn' | 'database_dropped', membershipId: string): Promise<void> {
  const engine = dataSiloOf(deps);
  if (share.receivingEngineName !== null) await engine.admin.run(dropDatabase({ database: share.receivingEngineName }));
  if (share.receivingDatabaseId !== null) await engine.admin.run(dropRole(readRoleOf(share.receivingDatabaseId)));
  const other = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const other = await dataSiloShareRepo.end(db, { id: share.id, organisationId: share.organisationId, side: 'sharer', reason, endedBy: membershipId, now: new Date().toISOString() });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_share_ended', resource: { type: 'data_silo_share', id: share.id }, detail: { by: 'sharer', reason }, service: 'warehouse-access',
    });
    return other;
  });
  if (other !== undefined && share.receivingDatabaseId !== null) {
    await recordThere(deps, other, ctx.correlationId, {
      event: 'data_silo_share_ended', resource: { type: 'data_silo_database', id: share.receivingDatabaseId }, detail: { by: 'sharer', reason }, service: 'warehouse-access',
    });
  }
}

export async function withdrawShare(deps: AccessDeps, ctx: Context, shareId: string): Promise<DataSiloShareView> {
  const membershipId = person(ctx);
  await mustShare(deps, ctx);
  const pool = deps.databases.pool('control');
  const share = await inTransaction(pool, ctx.request, (db) => dataSiloShareRepo.findById(db, shareId), { readOnly: true });
  if (share === undefined) throw new AppError('not_found', 'no such share', { code: 'data_silo.share_not_found' });
  if (share.status === 'offered') {
    await inTransaction(pool, ctx.request, async (db) => {
      await dataSiloShareRepo.withdrawOffer(db, share.id, membershipId, 'withdrawn');
      await recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'data_silo_share_ended', resource: { type: 'data_silo_share', id: share.id }, detail: { by: 'sharer', reason: 'withdrawn', accepted: false }, service: 'warehouse-access',
      });
    });
  } else if (share.status === 'active') {
    await endAsSharer(deps, ctx, share, 'withdrawn', membershipId);
  }
  const now = await inTransaction(pool, ctx.request, (db) => dataSiloShareRepo.findById(db, shareId), { readOnly: true });
  return shareView(now ?? share);
}

/** The sharer's database is being dropped: every share of it ends first, offers and active ones alike. */
export async function endSharesOf(deps: AccessDeps, ctx: Context, database: DataSiloDatabase, membershipId: string): Promise<void> {
  const live = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloShareRepo.liveFor(db, database.id), { readOnly: true });
  for (const share of live) {
    if (share.status === 'offered') {
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        await dataSiloShareRepo.withdrawOffer(db, share.id, membershipId, 'database_dropped');
        await recordEvent(db, ctx.request, ctx.correlationId, {
          event: 'data_silo_share_ended', resource: { type: 'data_silo_share', id: share.id }, detail: { by: 'sharer', reason: 'database_dropped', accepted: false }, service: 'warehouse-access',
        });
      });
    } else {
      await endAsSharer(deps, ctx, share, 'database_dropped', membershipId);
    }
  }
}

// ----------------------------------------------------------------------------- the receiver

async function offerOf(deps: AccessDeps, ctx: Context, code: string): Promise<ShareOffer> {
  const offer = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => dataSiloShareRepo.offerByCode(db, codeSha256(code), ctx.request.organisationId!, new Date().toISOString()), { readOnly: true });
  if (offer === undefined) {
    throw new AppError('not_found', 'there is no offer for that code: it may be mistyped, already accepted, withdrawn or past its seven days', { code: 'data_silo.share_offer_not_found' });
  }
  return offer;
}

export async function readOffer(deps: AccessDeps, ctx: Context, code: string): Promise<ShareOfferView> {
  person(ctx);
  await mustShare(deps, ctx);
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
  }, { readOnly: true });
  const offer = await offerOf(deps, ctx, code);
  return { from: offer.organisationName, name: offer.name, description: offer.description, objects: offer.objects, offerExpiresAt: offer.offerExpiresAt };
}

export async function acceptShare(deps: AccessDeps, ctx: Context, input: { code: string; name: string; description?: string | undefined }): Promise<DataSiloDatabaseView> {
  const membershipId = person(ctx);
  await mustShare(deps, ctx);
  const pool = deps.databases.pool('control');
  const { project, engineName } = await inTransaction(pool, ctx.request, async (db) => {
    const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    if ((await dataSiloDatabaseRepo.listActive(db)).some((d) => d.name === input.name)) {
      throw new AppError('conflict', 'the organisation already has a database with that name', { code: 'data_silo.database_exists' });
    }
    const organisation = await organisationRepo.findById(db, ctx.request.organisationId!);
    return { project, engineName: engineNameOf(prefixOf(organisation!.slug), input.name) };
  }, { readOnly: true });
  const offer = await offerOf(deps, ctx, input.code);
  const id = uuidv7();
  const engine = dataSiloOf(deps);
  // The database and its views first: once the share is recorded as accepted, it reads.
  try {
    await engine.admin.run(createOwnDatabase(engineName, project.dataSiloVault!));
  } catch (error) {
    if (isAppError(error) && error.code === 'data_silo.exists') throw new AppError('conflict', 'that name is taken in this Silo: choose another', { code: 'data_silo.name_taken' });
    throw error;
  }
  try {
    for (const o of offer.objects) {
      await engine.admin.run(createShareView(engineName, o.table, { database: offer.sourceEngineName, table: o.table }, o.columns));
    }
    await engine.admin.run(createRole(readRoleOf(id)));
    await engine.admin.run(grantRoleRead(readRoleOf(id), engineName));
    const row = await inTransaction(pool, ctx.request, async (db) => {
      const accepted = await dataSiloShareRepo.accept(db, {
        id: offer.id, codeSha256: codeSha256(input.code), receivingOrganisationId: ctx.request.organisationId!, receivingDatabaseId: id, receivingEngineName: engineName,
        now: new Date().toISOString(),
      });
      if (!accepted) throw new AppError('conflict', 'that offer was accepted, withdrawn or ran out meanwhile', { code: 'data_silo.share_offer_taken' });
      const row = await dataSiloDatabaseRepo.insert(db, {
        id, organisationId: ctx.request.organisationId!, warehouseProjectId: project.id, name: input.name, engineName,
        description: input.description === undefined || input.description.trim() === '' ? offer.description : input.description.trim(),
        createdBy: membershipId, sharedFrom: offer.id, sharedBy: offer.organisationName,
      });
      // Whoever accepts it may read it; they give others read access as for any database.
      await dataSiloDatabaseAccessRepo.insert(db, {
        id: uuidv7(), organisationId: ctx.request.organisationId!, databaseId: id, granteeMembershipId: membershipId, level: 'read', grantedBy: membershipId,
      });
      await recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'data_silo_share_accepted', resource: { type: 'data_silo_database', id },
        detail: { share_id: offer.id, from_organisation_id: offer.organisationId, name: input.name, tables: offer.objects.length }, service: 'warehouse-access',
      });
      return row;
    });
    await recordThere(deps, offer.organisationId, ctx.correlationId, {
      event: 'data_silo_share_accepted', resource: { type: 'data_silo_share', id: offer.id },
      detail: { receiving_organisation_id: ctx.request.organisationId! }, service: 'warehouse-access',
    });
    return databaseView(row, 'read');
  } catch (error) {
    // Nothing is left of a share not accepted.
    await engine.admin.run(dropDatabase({ database: engineName })).catch(() => undefined);
    await engine.admin.run(dropRole(readRoleOf(id))).catch(() => undefined);
    throw error;
  }
}

/** The receiver's database for a share is being dropped: the share ends there, and the sharer's side records it. */
export async function endReceived(deps: AccessDeps, ctx: Context, database: DataSiloDatabase, membershipId: string): Promise<void> {
  if (database.sharedFrom === null) return;
  const other = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloShareRepo.end(db, {
    id: database.sharedFrom!, organisationId: database.organisationId, side: 'receiver', reason: 'ended_by_receiver', endedBy: membershipId, now: new Date().toISOString(),
  }));
  if (other !== undefined) {
    await recordThere(deps, other, ctx.correlationId, {
      event: 'data_silo_share_ended', resource: { type: 'data_silo_share', id: database.sharedFrom }, detail: { by: 'receiver', reason: 'ended_by_receiver' }, service: 'warehouse-access',
    });
  }
}

