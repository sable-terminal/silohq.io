// Media set syncs (D312): a folder on an SFTP server or a file share, or a REST object that lists
// files (a cloud drive's folder or a bucket, declared in its manifest's files block), kept in step
// with a media set, on a schedule. A listing's own checksum, where it gives one, decides whether a
// file changed without downloading it. Each run lists the folder (the files matching its pattern, by name), and
// for each file new since the last run, or whose size or time changed, reads it and hashes it: a
// new file becomes an item; a changed one whose hash changed replaces its item (the old item is
// removed from the set, its upload left in Files); one whose hash did not change adds nothing. A
// file gone from the folder leaves its item. Runs take at most a bound of files and bytes, the
// rest the next run.
//
// A sync is set by whoever may add to the set and holds the connection; it runs as its own
// automation principal, which they own and bound at every run (policy: read on the connection,
// file.upload and silo.import), so a sync never reaches more than its owner does now. Items are
// added for the owner. Removing the sync revokes its principal.

import { backgroundJobView } from '../workspace/backgroundJob.contract.ts';
import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/** What a sync's principal is granted, its owner bounding it (policy). */
export const MEDIA_SYNC_PRINCIPAL_PERMISSIONS = ['file.upload', 'silo.import'] as const;
/** Files one run reads; the rest the next run. */
export const MEDIA_SYNC_FILES_PER_RUN = 200;
/** The largest file a sync takes: what one server-side upload into a Silo carries. A larger one is counted, for a person to upload. */
export const MEDIA_SYNC_MAX_FILE_BYTES = 25 * 1024 * 1024;

const params = z.strictObject({ mediaSetId: z.uuid() });
const syncParams = z.strictObject({ mediaSetId: z.uuid(), syncId: z.uuid() });
const folder = z.string().min(1).max(500).regex(/^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+)*$/, 'a folder under the connection\'s base: names, never ..');
const outcome = z.object({
  listed: z.int(), added: z.int(), replaced: z.int(), unchanged: z.int(),
  /** Matching files left for the next run (the run's bound reached); larger than a sync takes (25 MB); refused by the Silo (not media). */
  left: z.int(), tooLarge: z.int(), refused: z.int(),
  /** Set where the run failed: a code, never a file name. */
  failure: z.string().nullable(),
});
export type MediaSyncOutcome = z.infer<typeof outcome>;

export const mediaSyncView = z.object({
  id: z.uuid(), mediaSetId: z.uuid(), connectionId: z.uuid(),
  /** A folder (SFTP, a file share), or the connection's REST object that lists files (a cloud drive, a bucket): one or the other. */
  folder: z.string().nullable(), object: z.string().nullable(),
  pattern: z.string(), schedule: z.string(), timezone: z.string(),
  status: z.enum(['active', 'paused']), pausedReason: z.enum(['failures', 'archived']).nullable(),
  nextRunAt: z.string().nullable(), lastRunAt: z.string().nullable(), lastOutcome: outcome.nullable(),
  createdBy: z.uuid(), createdAt: z.string(),
});
export type MediaSyncView = z.infer<typeof mediaSyncView>;

export const setMediaSync = defineContract({
  service: 'files', name: 'setMediaSync', method: 'POST', path: '/v1/media-sets/:mediaSetId/syncs', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  params,
  body: z.strictObject({
    connectionId: z.uuid(),
    /** A folder on an SFTP server or a file share; or object, a REST object of the connection that lists files. */
    folder: folder.optional(),
    object: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).optional(),
    /** Names to take: * for anything, ? for one character (photo-*.jpg); every file by default. */
    pattern: z.string().trim().min(1).max(200).regex(/^[^/\\]+$/, 'a pattern names files, not folders').default('*'),
    /** Five fields, minute hour day-of-month month day-of-week, in the organisation's time zone; at most every 15 minutes. */
    schedule: z.string().trim().min(9).max(200),
  }).refine((b) => (b.folder === undefined) !== (b.object === undefined), 'a sync reads a folder or a listing object: one of them'),
  response: mediaSyncView, status: 201,
});

export const listMediaSyncs = defineContract({
  service: 'files', name: 'listMediaSyncs', method: 'GET', path: '/v1/media-sets/:mediaSetId/syncs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params,
  response: z.object({ syncs: z.array(mediaSyncView) }),
});

export const removeMediaSync = defineContract({
  service: 'files', name: 'removeMediaSync', method: 'POST', path: '/v1/media-sets/:mediaSetId/syncs/:syncId/removal', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: syncParams,
  response: z.object({ removed: z.literal(true) }),
});

/** Runs a sync now, as it would run on its schedule, and answers with what it did. */
export const runMediaSyncNow = defineContract({
  service: 'files', name: 'runMediaSyncNow', method: 'POST', path: '/v1/media-sets/:mediaSetId/syncs/:syncId/runs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: syncParams,
  timeoutMs: 270_000,
  response: outcome,
});

/** Background work (4 Dec 2026): run after the request returns, as its schedule runs it; its outcome is kept on the sync. */
export const startMediaSyncRun = defineContract({
  service: 'files', name: 'startMediaSyncRun', method: 'POST', path: '/v1/media-sets/:mediaSetId/syncs/:syncId/run-jobs', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: syncParams,
  response: z.object({ job: backgroundJobView }),
  status: 202,
});
