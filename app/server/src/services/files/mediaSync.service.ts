// Media set syncs (D312; contracts/files/mediaSync.contract.ts): a folder on an SFTP server or a
// file share kept in step with a media set. A run, as the sync's automation principal (its owner
// bounding it): lists the folder through connect-runtime; takes the files matching the pattern,
// in name order, whose size or time changed since the last run (or that are new), at most a
// bound of them; reads each, hashes it, and adds it as an item for the owner (a changed file
// replacing its item), or, where the hash did not change, notes the new size and time only. The
// entries keep what each file was; a run's counts are kept on the sync, never a name.

import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import { createHash } from 'node:crypto';
import { readConnectionFiles } from '../../contracts/connect-runtime/files.contract.ts';
import {
  MEDIA_SYNC_FILES_PER_RUN, MEDIA_SYNC_MAX_FILE_BYTES, type MediaSyncOutcome, type MediaSyncView,
} from '../../contracts/files/mediaSync.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { manifestSchema } from '../../contracts/connect/manifest.contract.ts';
import { connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { storeFilesUpload } from '../../contracts/siloes/import.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { MediaSetSync } from '../../models/files/index.model.ts';
import { mediaItemRepo, mediaSetSyncRepo, mediaSyncEntryRepo } from '../../repos/files/index.repo.ts';
import { organisationRepo, servicePrincipalRepo } from '../../repos/iam/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { patternMatcher } from '../connect-runtime/protocols/sftp/sftp.protocol.ts';
import { checkSchedule, nextOccurrence, validTimeZone } from '../scheduler/schedule.service.ts';
import { actorOf, memberOf, recordEvent, type Actor, type Context, type FilesDeps } from './deps.service.ts';
import { addStored, mayAdd, reachable } from './media.service.ts';
import { holds, listFolder, listObject, type Listed } from './virtualMedia.service.ts';

/** At most every 15 minutes. */
const MIN_INTERVAL_MINUTES = 15;
/** Failed runs in a row after which a sync pauses. */
const PAUSE_AFTER_FAILURES = 3;

const viewOf = (s: MediaSetSync): MediaSyncView => ({
  id: s.id, mediaSetId: s.mediaSetId, connectionId: s.connectionId, folder: s.folder, object: s.sourceObject, pattern: s.pattern, schedule: s.schedule, timezone: s.timezone,
  status: s.status, pausedReason: s.pausedReason, nextRunAt: s.nextRunAt, lastRunAt: s.lastRunAt, lastOutcome: s.lastOutcome as MediaSyncOutcome | null,
  createdBy: s.createdBy, createdAt: s.createdAt,
});

const notFound = () => new AppError('not_found', 'no such sync', { code: 'files.media_sync_not_found' });

const listSource = (deps: FilesDeps, ctx: Context, sync: Pick<MediaSetSync, 'connectionId' | 'folder' | 'sourceObject'>): Promise<Listed[]> =>
  (sync.folder !== null ? listFolder(deps, ctx, sync.connectionId, sync.folder) : listObject(deps, ctx, sync.connectionId, sync.sourceObject!));

export async function setMediaSync(deps: FilesDeps, ctx: Context, mediaSetId: string,
  input: { connectionId: string; folder?: string | undefined; object?: string | undefined; pattern: string; schedule: string }): Promise<MediaSyncView> {
  const actor = await memberOf(deps, ctx);
  await mayAdd(deps, ctx, actor, mediaSetId);
  if (!await holds(deps, ctx, input.connectionId)) {
    throw new AppError('forbidden', 'you do not hold that connection, so a sync could not read it', { code: 'files.media_sync_connection' });
  }
  // The folder or listing reads now, as the person setting it: refused here rather than at its first run.
  await listSource(deps, ctx, { connectionId: input.connectionId, folder: input.folder ?? null, sourceObject: input.object ?? null });
  const now = deps.now();
  return inTransaction(deps.databases.pool('control'), actor.request, async (db) => {
    const timezone = (await organisationRepo.findById(db, actor.organisationId))?.calendarTimeZone ?? 'UTC';
    if (!validTimeZone(timezone)) throw new AppError('integrity', 'the organisation\'s time zone is not known', { code: 'files.time_zone_unknown' });
    const schedule = checkSchedule(input.schedule, timezone, MIN_INTERVAL_MINUTES, now);
    const principalId = uuidv7();
    await servicePrincipalRepo.insert(db, {
      id: principalId, organisationId: actor.organisationId, kind: 'automation', name: `Media sync ${mediaSetId}`.slice(0, 200), scopeId: null,
      ownerMembershipId: actor.membershipId, secretHash: null, expiresAt: null, createdBy: actor.membershipId,
    });
    let row: MediaSetSync;
    try {
      row = await mediaSetSyncRepo.insert(db, {
        id: uuidv7(), organisationId: actor.organisationId, mediaSetId, connectionId: input.connectionId, folder: input.folder ?? null, sourceObject: input.object ?? null,
        pattern: input.pattern,
        servicePrincipalId: principalId, schedule: input.schedule, timezone, status: 'active', nextRunAt: new Date(nextOccurrence(schedule, now, timezone)!).toISOString(),
        createdBy: actor.membershipId,
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new AppError('conflict', 'that folder already syncs into this set', { code: 'files.media_sync_exists' });
      throw error;
    }
    await recordEvent(db, actor, ctx.correlationId, {
      event: 'media_sync_set', resource: { type: 'media_set', id: mediaSetId }, subjectMembershipId: actor.membershipId,
      detail: { sync_id: row.id, connection_id: input.connectionId, schedule: input.schedule, service_principal_id: principalId },
    });
    return viewOf(row);
  });
}

export async function listMediaSyncs(deps: FilesDeps, ctx: Context, mediaSetId: string): Promise<{ syncs: MediaSyncView[] }> {
  const actor = await memberOf(deps, ctx);
  await reachable(deps, actor, mediaSetId);
  return inTransaction(deps.databases.pool('control'), actor.request, async (db) => ({ syncs: (await mediaSetSyncRepo.listForSet(db, mediaSetId)).map(viewOf) }),
    { readOnly: true });
}

/** The sync, for its set's owner or whoever set it. */
async function mine(deps: FilesDeps, actor: Actor, mediaSetId: string, syncId: string): Promise<MediaSetSync> {
  const { set } = await reachable(deps, actor, mediaSetId);
  const sync = await inTransaction(deps.databases.pool('control'), actor.request, (db) => mediaSetSyncRepo.findById(db, syncId), { readOnly: true });
  if (sync === undefined || sync.mediaSetId !== mediaSetId) throw notFound();
  if (set.ownerMembershipId !== actor.membershipId && sync.createdBy !== actor.membershipId) {
    throw new AppError('forbidden', 'only the set\'s owner, or whoever set the sync, changes it', { code: 'files.media_sync_not_yours' });
  }
  return sync;
}

export async function removeMediaSync(deps: FilesDeps, ctx: Context, mediaSetId: string, syncId: string): Promise<{ removed: true }> {
  const actor = await memberOf(deps, ctx);
  const sync = await mine(deps, actor, mediaSetId, syncId);
  await inTransaction(deps.databases.pool('control'), actor.request, async (db) => {
    await mediaSetSyncRepo.remove(db, sync.id);
    await servicePrincipalRepo.update(db, sync.servicePrincipalId, { revokedAt: new Date(deps.now()).toISOString() });
    await recordEvent(db, actor, ctx.correlationId, {
      event: 'media_sync_removed', resource: { type: 'media_set', id: mediaSetId }, subjectMembershipId: actor.membershipId,
      detail: { sync_id: sync.id, service_principal_id: sync.servicePrincipalId },
    });
  });
  return { removed: true };
}

export async function runMediaSyncNow(deps: FilesDeps, ctx: Context, mediaSetId: string, syncId: string): Promise<MediaSyncOutcome> {
  const actor = await memberOf(deps, ctx);
  const sync = await mine(deps, actor, mediaSetId, syncId);
  return runSync(deps, sync.organisationId, sync.id, ctx.correlationId);
}

export const MEDIA_SYNC_RUN = 'media_sync_run';

/** Background work (4 Dec 2026): checked now (the sync is the caller's), run as a job; its outcome is kept on the sync. */
export async function startMediaSyncRun(deps: FilesDeps, ctx: Context, mediaSetId: string, syncId: string): Promise<{ job: JobView }> {
  const actor = await memberOf(deps, ctx);
  const sync = await mine(deps, actor, mediaSetId, syncId);
  const job = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    if (await backgroundJobRepo.activeFor(db, [MEDIA_SYNC_RUN], 'syncId', sync.id)) throw new AppError('conflict', 'it is running already', { code: 'files.media_sync_running' });
    return enqueueJob(db, ctx.request, { kind: MEDIA_SYNC_RUN, service: 'files', subject: { mediaSetId, syncId: sync.id } });
  });
  deps.wake?.();
  return { job: jobView(job) };
}

/** The run's job: as its schedule runs it (its principal), the outcome kept on the sync. */
export function mediaSyncJob(deps: FilesDeps): JobHandler {
  return {
    kind: MEDIA_SYNC_RUN,
    async run(job) {
      const { syncId } = job.job.subject as { syncId: string };
      const outcome = await runSync(deps, job.job.organisationId, syncId, job.ctx.correlationId);
      return { syncId, added: outcome.added, failed: outcome.failure !== null };
    },
  };
}

const codeOf = (error: unknown): string => (isAppError(error) ? error.code ?? error.category : 'internal');

/** One run of a sync, as its principal; its outcome kept on the sync, its next run set. */
export async function runSync(deps: FilesDeps, organisationId: string, syncId: string, correlationId: string): Promise<MediaSyncOutcome> {
  const pool = deps.databases.pool('control');
  const sync = await inTransaction(pool, { organisationId }, (db) => mediaSetSyncRepo.findById(db, syncId), { readOnly: true });
  if (sync === undefined) throw notFound();
  const ctx: Context = { request: { organisationId, servicePrincipalId: sync.servicePrincipalId }, correlationId };
  let outcome: MediaSyncOutcome = { listed: 0, added: 0, replaced: 0, unchanged: 0, left: 0, tooLarge: 0, refused: 0, failure: null };
  try {
    outcome = await syncOnce(deps, ctx, sync);
  } catch (error) {
    outcome = { ...outcome, failure: codeOf(error).slice(0, 120) };
  }
  const now = deps.now();
  await inTransaction(pool, { organisationId }, async (db) => {
    const fresh = await mediaSetSyncRepo.findForUpdate(db, syncId);
    if (fresh === undefined) return;
    const failures = outcome.failure === null ? 0 : fresh.failuresInARow + 1;
    const pause = failures >= PAUSE_AFTER_FAILURES;
    const next = nextOccurrence(checkSchedule(fresh.schedule, fresh.timezone, MIN_INTERVAL_MINUTES, now), now, fresh.timezone);
    await mediaSetSyncRepo.update(db, syncId, {
      lastRunAt: new Date(now).toISOString(), lastOutcome: outcome as never, failuresInARow: failures, leaseExpiresAt: null,
      ...(pause ? { status: 'paused' as const, pausedReason: 'failures' as const, nextRunAt: null } : { nextRunAt: next === undefined ? null : new Date(next).toISOString() }),
    });
    const actor = { organisationId, audit: { kind: 'service_principal' as const, servicePrincipalId: sync.servicePrincipalId } };
    await recordEvent(db, actor, correlationId, {
      event: 'media_sync_ran', resource: { type: 'media_set', id: sync.mediaSetId },
      detail: { sync_id: syncId, listed: outcome.listed, added: outcome.added, replaced: outcome.replaced, unchanged: outcome.unchanged, left: outcome.left,
        too_large: outcome.tooLarge, refused: outcome.refused, ...(outcome.failure === null ? {} : { failure: outcome.failure, paused: pause }) },
    });
  });
  return outcome;
}

async function syncOnce(deps: FilesDeps, ctx: Context, sync: MediaSetSync): Promise<MediaSyncOutcome> {
  const actor = await actorOf(deps, ctx);
  const set = await mayAdd(deps, ctx, actor, sync.mediaSetId);
  const pool = deps.databases.pool('control');
  const matches = patternMatcher(sync.pattern);
  const listed = (await listSource(deps, ctx, sync)).filter((e) => matches(e.name)).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const held = new Map((await inTransaction(pool, actor.request, (db) => mediaSyncEntryRepo.listForSync(db, sync.id), { readOnly: true })).map((e) => [e.name, e]));
  // The provider's checksum decides where both sides have one; else the size and time.
  const changed = listed.filter((e) => {
    const was = held.get(e.key);
    if (was === undefined) return true;
    if (e.checksum !== null && was.checksum !== null) return e.checksum !== was.checksum;
    return Number(was.sizeBytes) !== e.size || was.modifiedAt !== e.modifiedAt;
  });
  const out: MediaSyncOutcome = { listed: listed.length, added: 0, replaced: 0, unchanged: listed.length - changed.length, left: 0, tooLarge: 0, refused: 0, failure: null };
  let taken = 0;
  for (const entry of changed) {
    if (entry.size > MEDIA_SYNC_MAX_FILE_BYTES) { out.tooLarge += 1; continue; }
    if (taken >= MEDIA_SYNC_FILES_PER_RUN) { out.left += 1; continue; }
    taken += 1;
    const read = await deps.services.call(readConnectionFiles, {
      body: {
        connectionId: sync.connectionId,
        operation: sync.folder !== null ? { kind: 'read', directory: sync.folder, name: entry.key, maxBytes: MEDIA_SYNC_MAX_FILE_BYTES }
          : { kind: 'content', object: sync.sourceObject!, identifier: entry.key, maxBytes: MEDIA_SYNC_MAX_FILE_BYTES },
      },
    }, { request: ctx.request, correlationId: ctx.correlationId });
    if (read.kind !== 'read') throw new AppError('integrity', 'a file came back as something else', { code: 'files.media_sync_read' });
    const sha256 = createHash('sha256').update(Buffer.from(read.contentBase64, 'base64')).digest('hex');
    const was = held.get(entry.key);
    const note = (mediaItemId: string | null) => inTransaction(pool, actor.request, (db) => mediaSyncEntryRepo.put(db, {
      organisationId: actor.organisationId, syncId: sync.id, name: entry.key, sizeBytes: String(entry.size), modifiedAt: entry.modifiedAt, sha256,
      checksum: entry.checksum, mediaItemId,
    }));
    // Touched, not changed: the new size and time only.
    if (was !== undefined && was.sha256 === sha256) {
      await note(was.mediaItemId);
      out.unchanged += 1;
      continue;
    }
    let stored;
    try {
      stored = await deps.services.call(storeFilesUpload, {
        body: { siloId: set.siloId, filename: entry.name, contentBase64: read.contentBase64, media: true },
      }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `sync.${sync.id}.${sha256}` });
    } catch (error) {
      // Not media (a text file in a photo folder): left, counted, and not read again until it changes.
      if (isAppError(error) && error.category === 'validation') {
        await note(was?.mediaItemId ?? null);
        out.refused += 1;
        continue;
      }
      throw error;
    }
    const item = await addStored(deps, ctx, actor, set, entry.name, stored);
    if (was?.mediaItemId !== undefined && was.mediaItemId !== null) {
      await inTransaction(pool, actor.request, async (db) => {
        const old = await mediaItemRepo.findById(db, was.mediaItemId!);
        if (old === undefined || old.removedAt !== null) return;
        await mediaItemRepo.update(db, old.id, { removedAt: new Date(deps.now()).toISOString(), removedBy: actor.membershipId });
        await recordEvent(db, actor, ctx.correlationId, {
          event: 'media_item_removed', resource: { type: 'media_set', id: set.id }, subjectMembershipId: old.addedBy, detail: { item_id: old.id, file_id: old.fileId, replaced_by: item.id },
        });
      });
      out.replaced += 1;
    } else {
      out.added += 1;
    }
    await note(item.id);
  }
  return out;
}

/** The worker's pass: due syncs, each run once. */
export async function runDueSyncs(deps: FilesDeps, correlationId: string): Promise<number> {
  const due = await inTransaction(deps.databases.pool('control'), {}, (db) => mediaSetSyncRepo.claimDue(db, 20, new Date(deps.now()).toISOString()));
  for (const d of due) {
    await runSync(deps, d.organisationId, d.id, correlationId).catch((error: unknown) => {
      deps.logger.failure('a media sync could not be run; it is tried again when its lease ends', error, { event: 'files.media_sync_failed', organisationId: d.organisationId });
    });
  }
  return due.length;
}
