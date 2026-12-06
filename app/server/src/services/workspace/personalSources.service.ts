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
// A document (a PDF, text, or a scan) goes the same road, read by Silo's AI only where they say it may: stored, then read
// in the background as them (their Silo's carve-out acknowledged by them, a definition drafted from it by the model and
// published, the file read with it), its kinds of thing made theirs once it is read.
//
// A step that fails after the source is recorded leaves it failed, saying why, for them to remove or try again.

import type { z } from 'zod';
import { deriveAndApply } from '../../contracts/ontology/proposal.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { retireOwnTypes } from '../../contracts/ontology/lifecycle.contract.ts';
import { changeConnectionStatus } from '../../contracts/connect-registry/connection.contract.ts';
import { requestPurge } from '../../contracts/siloes/siloes.contract.ts';
import { applyMarking, createOwnMarking, endOwnMarking, shareOwnMarking, unshareOwnMarking } from '../../contracts/policy/governance.contract.ts';
import { getDeclassification, requestOwnDeclassification } from '../../contracts/policy/declassification.contract.ts';
import { acknowledgeCarveout, releaseOwnSilo, createImportSilo, createSource, draftDefinition, publishDefinition, readFileWith, uploadFile } from '../../contracts/siloes/import.contract.ts';
import { OWN_DOCUMENT_EXTENSIONS, type addMyFile, type makeConnectionMine, type PersonalSourceView, type replaceMyFile } from '../../contracts/workspace/personalSource.contract.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { PersonalSource } from '../../models/workspace/personalSource.model.ts';
import { personalProviderRepo, personalSourceRepo } from '../../repos/workspace/index.repo.ts';
import { connectionRepo, connectorRepo } from '../../repos/connect/index.repo.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { personalShareRepo } from '../../repos/ontology/index.repo.ts';
import { recipientOf } from '../../repos/ontology/personalShare.repo.ts';
import { scopeRepo } from '../../repos/iam/index.repo.ts';
import type { ShareGrantee } from '../../contracts/workspace/sharing.contract.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import { effectivePolicy, permitted } from './sharing.service.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';

type Keyed = Context & Pick<HandlerContext, 'idempotencyKey'>;

/** How long a person's own Silo keeps its rows (chosen: ten years, as long as an Import Silo may; removing it hides them at once). */
const KEPT_DAYS = 3_650;

export const sourceView = (r: PersonalSource, giving: PersonalSourceView['giving'] = null): PersonalSourceView => ({
  id: r.id, kind: r.kind, name: r.name, filename: r.filename, connectionId: r.kind === 'connection' ? r.connectionId : null,
  status: r.status === 'removed' ? 'failed' : r.status, giving: r.status === 'given' ? null : giving, readByModel: r.readByModel, failure: r.failure,
  sizeBytes: Number(r.sizeBytes), objectTypeIds: r.objectTypeIds, createdAt: r.createdAt, lastReadAt: r.lastReadAt,
});

const sizeOf = (contentBase64: string): number => Math.floor((contentBase64.replace(/=+$/, '').length * 3) / 4);

/** Why a step failed, in words a person can act on; never a value from the file. */
const why = (step: string, error: unknown): string =>
  `${step}: ${isAppError(error) ? error.message : 'something went wrong'}`.slice(0, 500);

async function mine(deps: WorkspaceDeps, me: Member, sourceId: string): Promise<PersonalSource> {
  const row = await inTransaction(deps.databases.pool('control'), me.request, (db) => personalSourceRepo.findById(db, sourceId), { readOnly: true });
  // Removed, or given to the organisation: no longer theirs.
  if (row === undefined || row.membershipId !== me.membershipId || row.status === 'removed' || row.status === 'given') {
    throw new AppError('not_found', 'no such source of yours', { code: 'workspace.own_source_unknown' });
  }
  return row;
}

/** A file Silo reads as a table, and one Silo's AI reads (Import's content classes). */
const isTable = (contentClass: string) => contentClass === 'tabular';
const isDocument = (contentClass: string) => contentClass === 'structured' || contentClass === 'prose';
const documentNamed = (filename: string) => OWN_DOCUMENT_EXTENSIONS.some((x) => filename.toLowerCase().endsWith(`.${x}`));

/** The background read of a document of theirs (see ownDocumentJobs). */
export const OWN_DOCUMENT_JOB = 'own_document_read';

/** Reads a received file with a definition drafted from it, and makes its kinds of thing theirs; the connection and the types. */
async function readAndMake(deps: WorkspaceDeps, ctx: Keyed, siloId: string, fileId: string, name: string, document: boolean)
  : Promise<{ connectionId: string; objectTypeIds: string[] }> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  // A document: their Silo's carve-out acknowledged by them (they said Silo's AI may read it), and its fields proposed by the model.
  if (document) await deps.services.call(acknowledgeCarveout, { params: { siloId } }, options);
  const draft = await deps.services.call(draftDefinition, { params: { siloId }, body: { fileId } }, options);
  if (draft.document.objects.length === 0) throw new AppError('validation', 'Silo\'s AI found nothing in it to keep', { code: 'workspace.own_file_empty' });
  const definition = await deps.services.call(publishDefinition, { params: { siloId }, body: { route: document ? 'ai' : 'builder', document: draft.document } }, options);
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
  if (documentNamed(input.filename) && !input.readWithModel) {
    throw new AppError('validation', 'a document is read by Silo\'s AI: say it may read it, or add a spreadsheet', { code: 'workspace.own_document_consent' });
  }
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
  return read(deps, ctx, row, { filename: input.filename, contentBase64: input.contentBase64 }, `own.${key}.file`, input.readWithModel);
}

/**
 * Puts the file through its upload point and reads it; the row ready, or failed saying why. A document's first read is
 * Silo's AI's, in the background (the row reading until then); a newer version of one is read by the definition the
 * first made, as its upload point reads every file.
 */
async function read(deps: WorkspaceDeps, ctx: Keyed, row: PersonalSource, file: { filename: string; contentBase64: string }, idempotencyKey: string,
  readWithModel: boolean): Promise<PersonalSourceView> {
  const me = member(ctx);
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const pool = deps.databases.pool('control');
  let step = 'the file was not stored';
  try {
    const stored = await deps.services.call(uploadFile, {
      params: { siloId: row.siloId!, sourceId: row.siloSourceId! }, body: { filename: file.filename, contentBase64: file.contentBase64 },
    }, { ...options, idempotencyKey });
    const document = isDocument(stored.contentClass);
    if (!document && !isTable(stored.contentClass)) {
      throw new AppError('validation', 'it is neither a spreadsheet nor a document Silo reads (a PDF, text or a scan)', { code: 'workspace.own_file_not_table' });
    }
    let made: { connectionId: string; objectTypeIds: string[] } | undefined;
    if (row.connectionId === null && document) {
      if (!readWithModel) throw new AppError('validation', 'a document is read by Silo\'s AI: say it may read it', { code: 'workspace.own_document_consent' });
      // Read by Silo's AI after the request returns, as them: listed as reading until then.
      return sourceView(await inTransaction(pool, me.request, async (db) => {
        const updated = (await personalSourceRepo.update(db, row.id, {
          status: 'reading', failure: null, readByModel: true, filename: file.filename, sizeBytes: String(sizeOf(file.contentBase64)),
        }))!;
        await enqueueJob(db, me.request, { kind: OWN_DOCUMENT_JOB, service: 'workspace', subject: { sourceId: row.id, fileId: stored.id } });
        return updated;
      }).finally(() => deps.wake?.()));
    }
    if (row.connectionId === null) {
      step = 'it could not be read';
      made = await readAndMake(deps, ctx, row.siloId!, stored.id, row.name, false);
    } else if (document !== row.readByModel) {
      throw new AppError('validation', row.readByModel ? 'a newer version of a document is a document' : 'it is not read as a table: a newer version of a spreadsheet is a spreadsheet',
        { code: 'workspace.own_file_not_table' });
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
  if (row.kind !== 'file') throw new AppError('conflict', 'a system of yours is read from the system itself, never from a file', { code: 'workspace.own_source_not_file' });
  return read(deps, ctx, row, input, `own.${ctx.idempotencyKey ?? uuidv7()}.replace`, row.readByModel);
}

/**
 * A document of theirs read by Silo's AI, run by the workspace service's worker as them: made kinds of thing of theirs,
 * or failed saying why (and the job failed with it, so they are told).
 */
export function ownDocumentJobs(deps: WorkspaceDeps): JobHandler[] {
  return [{
    kind: OWN_DOCUMENT_JOB,
    async run(run) {
      const { sourceId, fileId } = run.job.subject as { sourceId: string; fileId: string };
      const ctx: Keyed = { request: run.ctx.request, correlationId: run.ctx.correlationId, idempotencyKey: run.job.id, caller: 'workspace' };
      const me = member(ctx);
      const pool = deps.databases.pool('control');
      const row = await mine(deps, me, sourceId);
      if (row.status !== 'reading') return { sourceId, status: row.status };
      await run.stage('reading');
      try {
        const made = await readAndMake(deps, ctx, row.siloId!, fileId, row.name, true);
        await inTransaction(pool, me.request, (db) => personalSourceRepo.update(db, row.id, {
          status: 'ready', failure: null, lastReadAt: new Date().toISOString(), connectionId: made.connectionId, objectTypeIds: made.objectTypeIds,
        }));
        return { sourceId, status: 'ready' };
      } catch (error) {
        await inTransaction(pool, me.request, async (db) => {
          await personalSourceRepo.update(db, row.id, { status: 'failed', failure: why('Silo\'s AI could not read it', error) });
          await recordEvent(db, me, ctx.correlationId, {
            event: 'personal_source_failed', resource: { type: 'personal_source', id: row.id }, detail: { code: isAppError(error) ? error.code : null },
          });
        });
        throw error;
      }
    },
  }];
}

export async function listMySourcesNow(deps: WorkspaceDeps, ctx: Context): Promise<{ sources: PersonalSourceView[] }> {
  const me = member(ctx);
  const rows = await inTransaction(deps.databases.pool('control'), me.request, (db) => personalSourceRepo.listed(db, me.membershipId), { readOnly: true });
  const sources: PersonalSourceView[] = [];
  for (const row of rows) {
    if (row.giveDeclassificationId === null || row.status === 'given') {
      sources.push(sourceView(row));
      continue;
    }
    // Asked to give it to the organisation: done once approved (completed here if not at once), declined otherwise.
    const state = await giftState(deps, ctx, row.giveDeclassificationId);
    if (state === 'executed') sources.push(sourceView(await completeGift(deps, ctx, row)));
    else sources.push(sourceView(row, state === 'awaiting_approval' || state === 'approved' ? 'waiting' : 'declined'));
  }
  return { sources };
}

// ----------------------------------------------------------------------------- given to the organisation

const giftOptions = (ctx: Context) => ({ request: ctx.request, correlationId: ctx.correlationId });

async function giftState(deps: WorkspaceDeps, ctx: Context, declassificationId: string) {
  return (await deps.services.call(getDeclassification, { params: { declassificationId } }, giftOptions(ctx))).status;
}

/**
 * Asks for it to become the organisation's: their marking to come off it (and off its kinds of thing), approved by someone
 * they shared it with. A request declined or expired may be asked again.
 */
export async function giveMySourceNow(deps: WorkspaceDeps, ctx: Context, sourceId: string, reason: string | undefined): Promise<PersonalSourceView> {
  const me = member(ctx);
  const row = await mine(deps, me, sourceId);
  if (row.status !== 'ready' || row.connectionId === null) throw new AppError('conflict', 'it is given once it is read', { code: 'workspace.own_source_not_ready' });
  if (row.giveDeclassificationId !== null && ['awaiting_approval', 'approved'].includes(await giftState(deps, ctx, row.giveDeclassificationId))) {
    throw new AppError('conflict', 'it is being given already: someone you shared it with decides', { code: 'workspace.own_gift_waiting' });
  }
  const resource = row.kind === 'file' ? { type: 'silo' as const, id: row.siloId! } : { type: 'connection' as const, id: row.connectionId };
  const asked = await deps.services.call(requestOwnDeclassification, {
    params: { markingId: row.markingId }, body: { resource, justification: reason ?? `Given to the organisation by its owner, from their own model: ${row.name}` },
  }, giftOptions(ctx));
  return sourceView(await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const updated = (await personalSourceRepo.update(db, row.id, { giveDeclassificationId: asked.id }))!;
    await recordEvent(db, me, ctx.correlationId, {
      event: 'personal_source_give_requested', resource: { type: 'personal_source', id: row.id }, detail: { declassification_id: asked.id },
    });
    return updated;
  }), 'waiting');
}

/** The organisation's now: a Silo of theirs released to it, and the source no longer theirs (listed as given). */
async function completeGift(deps: WorkspaceDeps, ctx: Context, row: PersonalSource): Promise<PersonalSource> {
  if (row.kind === 'file' && row.siloId !== null) await deps.services.call(releaseOwnSilo, { params: { siloId: row.siloId } }, giftOptions(ctx));
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const current = (await personalSourceRepo.findById(db, row.id))!;
    if (current.status === 'given') return current;
    const updated = (await personalSourceRepo.update(db, row.id, { status: 'given', givenAt: new Date().toISOString() }))!;
    await recordEvent(db, { organisationId: row.organisationId, membershipId: ctx.request.membershipId ?? row.membershipId, request: ctx.request }, ctx.correlationId, {
      event: 'personal_source_given', resource: { type: 'personal_source', id: row.id }, subjectMembershipId: row.membershipId,
      detail: { declassification_id: row.giveDeclassificationId },
    });
    return updated;
  });
}

/** Policy, once the declassification giving a source is carried out: the source becomes the organisation's. */
export async function completeOwnGiftNow(deps: WorkspaceDeps, ctx: Context, declassificationId: string): Promise<{ given: boolean }> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => personalSourceRepo.byGift(db, declassificationId), { readOnly: true });
  if (row === undefined || row.status === 'removed') return { given: false };
  if (row.status === 'given') return { given: true };
  if (await giftState(deps, ctx, declassificationId) !== 'executed') return { given: false };
  return { given: (await completeGift(deps, ctx, row)).status === 'given' };
}

/**
 * Removed: nobody holds its marking from now, so what it made is seen by nobody at once, them included; its kinds of thing
 * are retired from the organisation's model; and what is kept of it is deleted, as them: a spreadsheet's Silo is purged
 * (its rows, files and texts, leaving a receipt of counts), and a system of theirs is revoked, its sign-in erased (its
 * rows were always read from the system itself).
 */
export async function removeMySourceNow(deps: WorkspaceDeps, ctx: Context, sourceId: string): Promise<{ removed: boolean; purgeId: string | null }> {
  const me = member(ctx);
  const pool = deps.databases.pool('control');
  const row = await inTransaction(pool, me.request, (db) => personalSourceRepo.findById(db, sourceId), { readOnly: true });
  if (row === undefined || row.membershipId !== me.membershipId || row.status === 'removed' || row.status === 'given') return { removed: false, purgeId: null };
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  // A system of theirs is revoked while they still hold its marking, as its owner may revoke any connection of theirs.
  if (row.kind === 'connection' && row.connectionId !== null) {
    const connection = await inTransaction(pool, me.request, (db) => connectionRepo.findById(db, row.connectionId!), { readOnly: true });
    if (connection !== undefined && connection.status !== 'revoked') {
      await deps.services.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move: 'revoke', version: connection.version } }, options);
    }
  }
  await deps.services.call(endOwnMarking, { params: { markingId: row.markingId } }, options);
  if (row.connectionId !== null) await deps.services.call(retireOwnTypes, { body: { connectionId: row.connectionId } }, options);
  const purge = row.kind === 'file' && row.siloId !== null
    ? await deps.services.call(requestPurge, { params: { siloId: row.siloId }, body: { scope: 'silo' } }, options) : undefined;
  return inTransaction(pool, me.request, async (db) => {
    const at = new Date().toISOString();
    // Nobody holds its marking now, colleagues it was shared with included: their shares end with it.
    for (const share of await personalShareRepo.ofElement(db, 'source', row.id)) await personalShareRepo.update(db, share.id, { revokedAt: at });
    await personalSourceRepo.update(db, row.id, { status: 'removed', removedAt: at });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'personal_source_removed', resource: { type: 'personal_source', id: row.id }, detail: { purge_id: purge?.id ?? null },
    });
    return { removed: true, purgeId: purge?.id ?? null };
  });
}

// ----------------------------------------------------------------------------- systems of their own

/** The organisation's connectors (those it connects, and those allowed), each allowed or not. */
export async function listPersonalProvidersNow(deps: WorkspaceDeps, ctx: Context) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const allowed = new Map((await personalProviderRepo.list(db)).map((p) => [p.connectorSlug, p.allowedAt]));
    const connectors = new Map<string, string>();
    const connections = await connectionRepo.list(db, 500);
    // A Silo's connection is the Silo's, never a system someone connected.
    const siloes = await siloRepo.sourceConnectionsAmong(db, connections.map((c) => c.id));
    for (const c of connections.filter((x) => !siloes.has(x.id))) {
      const connector = await connectorRepo.findById(db, c.connectorId);
      if (connector !== undefined) connectors.set(connector.slug, connector.name);
    }
    for (const slug of allowed.keys()) if (!connectors.has(slug)) connectors.set(slug, slug);
    return {
      providers: [...connectors].sort((a, b) => a[1].localeCompare(b[1]))
        .map(([slug, name]) => ({ slug, name, allowed: allowed.has(slug), allowedAt: allowed.get(slug) ?? null })),
    };
  }, { readOnly: true });
}

export async function allowPersonalProviderNow(deps: WorkspaceDeps, ctx: Context, slug: string, allowed: boolean) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'connection.manage', organisationWide: true });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const key = { organisationId: me.organisationId, connectorSlug: slug };
    const existing = await personalProviderRepo.findByKey(db, key);
    if (allowed && existing === undefined) await personalProviderRepo.insert(db, { ...key, allowedBy: me.membershipId });
    if (!allowed && existing !== undefined) await personalProviderRepo.remove(db, key);
    if (allowed !== (existing !== undefined)) {
      await recordEvent(db, me, ctx.correlationId, { event: 'personal_provider_allowed', resource: { type: 'organisation', id: me.organisationId }, detail: { slug, allowed } });
    }
    return { slug, allowed };
  });
}

/** Why a connection of theirs cannot be made theirs alone; null where it can. */
async function whyNotOwnable(deps: WorkspaceDeps, ctx: Context, me: Member, connectionId: string)
  : Promise<{ connection: { id: string; name: string }; provider: string; why: string | null } | undefined> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const facts = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const connection = (await connectionRepo.ownedByRead(db, me.membershipId)).find((c) => c.id === connectionId);
    if (connection === undefined || (await siloRepo.sourceConnectionsAmong(db, [connectionId])).size > 0) return undefined;
    const connector = await connectorRepo.findById(db, connection.connectorId);
    const allowed = connector === undefined ? false : (await personalProviderRepo.findByKey(db, { organisationId: me.organisationId, connectorSlug: connector.slug })) !== undefined;
    const already = (await personalSourceRepo.mine(db, me.membershipId)).some((r) => r.connectionId === connectionId);
    return { connection, provider: connector?.name ?? 'a system', allowed, already };
  }, { readOnly: true });
  if (facts === undefined) return undefined;
  const base = { connection: { id: facts.connection.id, name: facts.connection.name }, provider: facts.provider };
  if (facts.already) return { ...base, why: 'It is yours alone already.' };
  if (!facts.allowed) return { ...base, why: `Your administrators have not allowed ${facts.provider} to be made anyone's own.` };
  if (facts.connection.status !== 'active') return { ...base, why: 'Finish connecting it first.' };
  const manifest = await deps.services.call(getManifest, { query: {} }, options);
  if (manifest.objectTypes.some((t) => t.contributingObjects.some((c) => c.connectionId === connectionId))) {
    return { ...base, why: 'It feeds your organisation\'s kinds of thing already, so it stays your organisation\'s.' };
  }
  return { ...base, why: null };
}

export async function listMyOwnableConnectionsNow(deps: WorkspaceDeps, ctx: Context) {
  const me = member(ctx);
  // A Silo's connection (their own spreadsheet's included) is the Silo's, never a system they connected.
  const owned = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const all = await connectionRepo.ownedByRead(db, me.membershipId);
    const siloes = await siloRepo.sourceConnectionsAmong(db, all.map((c) => c.id));
    return all.filter((c) => !siloes.has(c.id));
  }, { readOnly: true });
  const connections = [];
  for (const c of owned) {
    const found = await whyNotOwnable(deps, ctx, me, c.id);
    if (found !== undefined) connections.push({ connectionId: c.id, name: c.name, provider: found.provider, ownable: found.why === null, why: found.why });
  }
  return { connections };
}

export async function makeConnectionMineNow(deps: WorkspaceDeps, ctx: Keyed, input: z.output<typeof makeConnectionMine.body>): Promise<PersonalSourceView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'member.own_data' });
  const found = await whyNotOwnable(deps, ctx, me, input.connectionId);
  if (found === undefined) throw new AppError('not_found', 'no such connection of yours', { code: 'workspace.own_connection_unknown' });
  if (found.why !== null) throw new AppError('conflict', found.why, { code: 'workspace.own_connection_refused' });
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const pool = deps.databases.pool('control');
  const marking = await deps.services.call(createOwnMarking, { body: { sourceName: input.name } }, options);
  // Marked first: from now nobody else reads it, administrators included, while its kinds of thing are made.
  await deps.services.call(applyMarking, { body: { markingId: marking.id, resource: { type: 'connection', id: input.connectionId } } }, options);
  const id = uuidv7();
  const row = await inTransaction(pool, me.request, async (db) => {
    const inserted = await personalSourceRepo.insert(db, {
      id, organisationId: me.organisationId, membershipId: me.membershipId, kind: 'connection', name: input.name, filename: null, siloId: null, siloSourceId: null,
      markingId: marking.id, connectionId: input.connectionId, sizeBytes: '0',
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'personal_source_added', resource: { type: 'personal_source', id }, detail: { kind: 'connection' } });
    return inserted;
  }).catch((error: unknown) => {
    const mapped = isAppError(error) ? error : fromDatabaseError(error);
    if (mapped.category === 'conflict') throw new AppError('conflict', 'you have a source of that name already, or this system is yours already', { code: 'workspace.own_source_name_taken' });
    throw mapped;
  });
  try {
    const derived = await deps.services.call(deriveAndApply, { body: { connectionId: input.connectionId, personal: { displayName: input.name } } }, options);
    if (derived.outcome === 'awaiting_review') throw new AppError('conflict', 'its kinds of thing wait for a review', { code: 'workspace.own_type_waiting' });
    const manifest = await deps.services.call(getManifest, { query: {} }, options);
    const objectTypeIds = manifest.objectTypes.filter((t) => t.contributingObjects.some((c) => c.connectionId === input.connectionId)).map((t) => t.id);
    return sourceView(await inTransaction(pool, me.request, async (db) =>
      (await personalSourceRepo.update(db, row.id, { status: 'ready', objectTypeIds, lastReadAt: new Date().toISOString() }))!));
  } catch (error) {
    return sourceView(await inTransaction(pool, me.request, async (db) => {
      const updated = (await personalSourceRepo.update(db, row.id, { status: 'failed', failure: why('its kinds of thing were not made', error) }))!;
      await recordEvent(db, me, ctx.correlationId, { event: 'personal_source_failed', resource: { type: 'personal_source', id: row.id }, detail: { code: isAppError(error) ? error.code : null } });
      return updated;
    }));
  }
}

// ----------------------------------------------------------------------------- sharing (stage 6)

/** Whom a source is shared with, as its marking is held: a colleague, or a team (everyone in the organisation: its root team). */
async function holderOf(db: Queryable, to: ShareGrantee): Promise<{ kind: 'membership' | 'scope'; id: string }> {
  if (to.kind === 'membership') return { kind: 'membership', id: to.membershipId };
  if (to.kind === 'scope') return { kind: 'scope', id: to.scopeId };
  const root = await scopeRepo.root(db);
  if (root === undefined) throw new AppError('not_found', 'the organisation has no teams to share with', { code: 'workspace.own_share_no_root' });
  return { kind: 'scope', id: root.id };
}

/**
 * Shared with a colleague, a team (everyone in it and in the teams within it) or everyone in the organisation: within the
 * organisation's sharing policy (as a view is shared), and within the part of the organisation it belongs to (as its
 * owner grants any connection of theirs). A team holds its marking as one, so who joins it later reads it too.
 */
export async function shareMySourceNow(deps: WorkspaceDeps, ctx: Context, sourceId: string, given: ShareGrantee): Promise<{ shareId: string; shared: boolean }> {
  const me = member(ctx);
  const row = await mine(deps, me, sourceId);
  if (given.kind === 'membership' && given.membershipId === me.membershipId) throw new AppError('validation', 'it is yours already', { code: 'workspace.own_share_self' });
  if (row.connectionId === null || row.status !== 'ready') throw new AppError('conflict', 'it is shared once it is read', { code: 'workspace.own_source_not_ready' });
  const pool = deps.databases.pool('control');
  const { to, holder } = await inTransaction(pool, me.request, async (db) => {
    // The organisation's root team named as a team is everyone in the organisation.
    const root = given.kind === 'scope' ? await scopeRepo.root(db) : undefined;
    const to: ShareGrantee = given.kind === 'scope' && root?.id === given.scopeId ? { kind: 'organisation' } : given;
    if (!await permitted(db, me.membershipId, to, await effectivePolicy(db, me.organisationId, me.membershipId))) {
      throw new AppError('forbidden', `your organisation's sharing policy does not let you share with ${to.kind === 'membership' ? 'that person' : to.kind === 'scope' ? 'that team' : 'everyone in the organisation'}`,
        { code: 'workspace.own_share_forbidden_by_policy' });
    }
    return { to, holder: await holderOf(db, to) };
  }, { readOnly: true });
  await deps.services.call(shareOwnMarking, { params: { markingId: row.markingId }, body: { to: holder, connectionId: row.connectionId } },
    { request: ctx.request, correlationId: ctx.correlationId });
  return inTransaction(pool, me.request, async (db) => {
    const live = await personalShareRepo.live(db, 'source', row.id, to);
    if (live !== undefined) return { shareId: live.id, shared: false };
    const share = await personalShareRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, membershipId: me.membershipId, elementKind: 'source', elementId: row.id,
      sharedWith: to.kind === 'membership' ? to.membershipId : null, sharedWithScopeId: to.kind === 'scope' ? to.scopeId : null, organisationWide: to.kind === 'organisation',
    });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'personal_source_shared', resource: { type: 'personal_source', id: row.id }, ...(to.kind === 'membership' ? { subjectMembershipId: to.membershipId } : {}),
      detail: { share_id: share.id, to: to.kind },
    });
    return { shareId: share.id, shared: true };
  });
}

export async function unshareMySourceNow(deps: WorkspaceDeps, ctx: Context, sourceId: string, shareId: string): Promise<{ ended: boolean }> {
  const me = member(ctx);
  const row = await mine(deps, me, sourceId);
  const pool = deps.databases.pool('control');
  const found = await inTransaction(pool, me.request, async (db) => {
    const share = await personalShareRepo.findById(db, shareId);
    if (share === undefined || share.elementKind !== 'source' || share.elementId !== row.id || share.revokedAt !== null) return undefined;
    return { share, holder: await holderOf(db, recipientOf(share)) };
  }, { readOnly: true });
  if (found === undefined) return { ended: false };
  if (row.connectionId !== null) {
    await deps.services.call(unshareOwnMarking, { params: { markingId: row.markingId }, body: { to: found.holder, connectionId: row.connectionId } },
      { request: ctx.request, correlationId: ctx.correlationId });
  }
  return inTransaction(pool, me.request, async (db) => {
    await personalShareRepo.update(db, found.share.id, { revokedAt: new Date().toISOString() });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'personal_source_unshared', resource: { type: 'personal_source', id: row.id },
      ...(found.share.sharedWith === null ? {} : { subjectMembershipId: found.share.sharedWith }), detail: { share_id: found.share.id },
    });
    return { ended: true };
  });
}
