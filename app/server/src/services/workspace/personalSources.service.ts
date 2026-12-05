// Each person's own data (their own model, stage 5; docs/siloPersonalModel.doc.md). A spreadsheet of theirs becomes a
// kind of thing they alone see, by the same road a file takes into any Import Silo, taken as them under member.own_data:
//
// 1. a marking of their own for it (policy: held by them alone, granted by no administrator);
// 2. an Import Silo of their own (under the organisation's residency, counted in its plan), carrying that marking, so the
//    connection it answers through carries it too and nobody without it reads a row;
// 3. an upload point keeping only the newest file, the file, a definition drafted from it (a table never asks a model)
//    and published, and the file read with it;
// 4. its kinds of thing made as theirs (ontology derivePersonal: never joined or linked to the organisation's).
//
// A step that fails after the source is recorded leaves it failed, saying why, for them to remove or try again.

import type { z } from 'zod';
import { deriveAndApply } from '../../contracts/ontology/proposal.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { applyMarking, createOwnMarking, endOwnMarking } from '../../contracts/policy/governance.contract.ts';
import { createImportSilo, createSource, draftDefinition, publishDefinition, readFileWith, uploadFile } from '../../contracts/siloes/import.contract.ts';
import type { addMyFile, PersonalSourceView, replaceMyFile } from '../../contracts/workspace/personalSource.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { PersonalSource } from '../../models/workspace/personalSource.model.ts';
import { personalSourceRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';

type Keyed = Context & Pick<HandlerContext, 'idempotencyKey'>;

/** How long a person's own Silo keeps its rows (chosen: ten years, as long as an Import Silo may; removing it hides them at once). */
const KEPT_DAYS = 3_650;

export const sourceView = (r: PersonalSource): PersonalSourceView => ({
  id: r.id, kind: r.kind, name: r.name, filename: r.filename, status: r.status === 'removed' ? 'failed' : r.status, failure: r.failure,
  sizeBytes: Number(r.sizeBytes), objectTypeIds: r.objectTypeIds, createdAt: r.createdAt, lastReadAt: r.lastReadAt,
});

const sizeOf = (contentBase64: string): number => Math.floor((contentBase64.replace(/=+$/, '').length * 3) / 4);

/** Why a step failed, in words a person can act on; never a value from the file. */
const why = (step: string, error: unknown): string =>
  `${step}: ${isAppError(error) ? error.message : 'something went wrong'}`.slice(0, 500);

async function mine(deps: WorkspaceDeps, me: Member, sourceId: string): Promise<PersonalSource> {
  const row = await inTransaction(deps.databases.pool('control'), me.request, (db) => personalSourceRepo.findById(db, sourceId), { readOnly: true });
  if (row === undefined || row.membershipId !== me.membershipId || row.status === 'removed') {
    throw new AppError('not_found', 'no such source of yours', { code: 'workspace.own_source_unknown' });
  }
  return row;
}

/** Reads a received file with a definition drafted from it, and makes its kinds of thing theirs; the connection and the types. */
async function readAndMake(deps: WorkspaceDeps, ctx: Keyed, siloId: string, fileId: string, contentClass: string, name: string)
  : Promise<{ connectionId: string; objectTypeIds: string[] }> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  if (contentClass !== 'tabular') {
    throw new AppError('validation', 'it is not read as a table: your own data is a spreadsheet for now (a .csv, .tsv, .xlsx or .xls file)', { code: 'workspace.own_file_not_table' });
  }
  const draft = await deps.services.call(draftDefinition, { params: { siloId }, body: { fileId } }, options);
  const definition = await deps.services.call(publishDefinition, { params: { siloId }, body: { route: 'builder', document: draft.document } }, options);
  if (definition.connectionId === null) throw new AppError('validation', 'its columns make nothing to read', { code: 'workspace.own_file_empty' });
  await deps.services.call(readFileWith, { params: { siloId, fileId }, body: { definitionId: definition.id } }, options);
  const derived = await deps.services.call(deriveAndApply, { body: { connectionId: definition.connectionId, personal: { displayName: name } } }, options);
  if (derived.outcome === 'awaiting_review') throw new AppError('conflict', 'its kind of thing waits for a review', { code: 'workspace.own_type_waiting' });
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  const objectTypeIds = manifest.objectTypes.filter((t) => t.contributingObjects.some((c) => c.connectionId === definition.connectionId)).map((t) => t.id);
  return { connectionId: definition.connectionId, objectTypeIds };
}

export async function addMyFileNow(deps: WorkspaceDeps, ctx: Keyed, input: z.output<typeof addMyFile.body>): Promise<PersonalSourceView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'member.own_data' });
  const pool = deps.databases.pool('control');
  const taken = await inTransaction(pool, me.request, async (db) => (await personalSourceRepo.mine(db, me.membershipId)).some((r) => r.name.toLowerCase() === input.name.toLowerCase()),
    { readOnly: true });
  if (taken) throw new AppError('conflict', 'you have a source of that name already: give this one another', { code: 'workspace.own_source_name_taken' });
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const key = ctx.idempotencyKey ?? uuidv7();
  const id = uuidv7();
  const marking = await deps.services.call(createOwnMarking, { body: { sourceName: input.name } }, options);
  // A Silo's name is the organisation's to keep unique: told apart by this source's id.
  const silo = await deps.services.call(createImportSilo, {
    body: { name: `Own data ${id.slice(-8)}: ${input.name}`.slice(0, 200), purpose: 'A person\'s own data, in their own model alone', retentionDays: KEPT_DAYS, personal: true },
  }, { ...options, idempotencyKey: `own.${key}.silo` });
  await deps.services.call(applyMarking, { body: { markingId: marking.id, resource: { type: 'silo', id: silo.id } } }, options);
  const upload = await deps.services.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', keeps: 'latest_file' } }, options);
  const row = await inTransaction(pool, me.request, async (db) => {
    const inserted = await personalSourceRepo.insert(db, {
      id, organisationId: me.organisationId, membershipId: me.membershipId, kind: 'file', name: input.name, filename: input.filename,
      siloId: silo.id, siloSourceId: upload.id, markingId: marking.id, sizeBytes: String(sizeOf(input.contentBase64)),
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'personal_source_added', resource: { type: 'personal_source', id }, detail: { kind: 'file', silo_id: silo.id } });
    return inserted;
  }).catch((error: unknown) => {
    const mapped = isAppError(error) ? error : fromDatabaseError(error);
    if (mapped.category === 'conflict') throw new AppError('conflict', 'you have a source of that name already: give this one another', { code: 'workspace.own_source_name_taken' });
    throw mapped;
  });
  return read(deps, ctx, row, { filename: input.filename, contentBase64: input.contentBase64 }, `own.${key}.file`);
}

/** Puts the file through its upload point and reads it; the row ready, or failed saying why. */
async function read(deps: WorkspaceDeps, ctx: Keyed, row: PersonalSource, file: { filename: string; contentBase64: string }, idempotencyKey: string)
  : Promise<PersonalSourceView> {
  const me = member(ctx);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const pool = deps.databases.pool('control');
  let step = 'the file was not stored';
  try {
    const stored = await deps.services.call(uploadFile, {
      params: { siloId: row.siloId, sourceId: row.siloSourceId }, body: { filename: file.filename, contentBase64: file.contentBase64 },
    }, { ...options, idempotencyKey });
    let made: { connectionId: string; objectTypeIds: string[] } | undefined;
    if (row.connectionId === null) {
      step = 'it could not be read';
      made = await readAndMake(deps, ctx, row.siloId, stored.id, stored.contentClass, row.name);
    } else if (stored.contentClass !== 'tabular') {
      throw new AppError('validation', 'it is not read as a table: a newer version of a spreadsheet is a spreadsheet', { code: 'workspace.own_file_not_table' });
    }
    return sourceView(await inTransaction(pool, me.request, async (db) => {
      const updated = (await personalSourceRepo.update(db, row.id, {
        status: 'ready', failure: null, filename: file.filename, sizeBytes: String(sizeOf(file.contentBase64)), lastReadAt: new Date().toISOString(),
        ...(made === undefined ? {} : { connectionId: made.connectionId, objectTypeIds: made.objectTypeIds }),
      }))!;
      if (made === undefined) {
        await recordEvent(db, me, ctx.correlationId, { event: 'personal_source_replaced', resource: { type: 'personal_source', id: row.id }, detail: {} });
      }
      return updated;
    }));
  } catch (error) {
    const failure = why(step, error);
    const failed = await inTransaction(pool, me.request, async (db) => {
      const updated = (await personalSourceRepo.update(db, row.id, { status: 'failed', failure }))!;
      await recordEvent(db, me, ctx.correlationId, {
        event: 'personal_source_failed', resource: { type: 'personal_source', id: row.id }, detail: { code: isAppError(error) ? error.code : null },
      });
      return updated;
    });
    return sourceView(failed);
  }
}

export async function replaceMyFileNow(deps: WorkspaceDeps, ctx: Keyed, sourceId: string, input: z.output<typeof replaceMyFile.body>): Promise<PersonalSourceView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'member.own_data' });
  const row = await mine(deps, me, sourceId);
  return read(deps, ctx, row, input, `own.${ctx.idempotencyKey ?? uuidv7()}.replace`);
}

export async function listMySourcesNow(deps: WorkspaceDeps, ctx: Context): Promise<{ sources: PersonalSourceView[] }> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => ({ sources: (await personalSourceRepo.mine(db, me.membershipId)).map(sourceView) }),
    { readOnly: true });
}

export async function removeMySourceNow(deps: WorkspaceDeps, ctx: Context, sourceId: string): Promise<{ removed: boolean }> {
  const me = member(ctx);
  const row = await inTransaction(deps.databases.pool('control'), me.request, (db) => personalSourceRepo.findById(db, sourceId), { readOnly: true });
  if (row === undefined || row.membershipId !== me.membershipId || row.status === 'removed') return { removed: false };
  // Nobody holds its marking from now: its kind of thing is seen by nobody, them included.
  await deps.services.call(endOwnMarking, { params: { markingId: row.markingId } }, { request: ctx.request, correlationId: ctx.correlationId });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await personalSourceRepo.update(db, row.id, { status: 'removed', removedAt: new Date().toISOString() });
    await recordEvent(db, me, ctx.correlationId, { event: 'personal_source_removed', resource: { type: 'personal_source', id: row.id }, detail: {} });
    return { removed: true };
  });
}
