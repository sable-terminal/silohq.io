// D326 stage 2: a Silo's files kept in a folder of the customer's own bucket or file server
// (docs/siloCapabilityProgramme.doc.md, "D326: copies where the customer keeps them"). The store is
// one of their connections: a bucket by its manifest (S3 and S3-compatible stores, Azure Blob
// Storage, Google Cloud Storage: an object that lists files and declares how one is put and
// removed), or an SFTP server the cell reaches itself. connect-runtime reaches it as any read or
// write of that connection is, the login placed by the credential service.
//
// Callers name a file by its path within the Silo, never a location in the store: connect-runtime
// puts the Silo's files under the folder chosen when it was made (<folder>/silo_<12 hex of the
// Silo>/...), so Siloes sharing a folder never meet, and nothing outside it is reachable.
//
// A file's bytes are record values in flight: never logged, never in an error.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

/** The largest file of a Silo kept in a customer's store sent or read in one request: 48 MiB; a larger one goes in parts. */
export const SILO_FILE_MAX_BYTES = 48 * 1024 * 1024;
/** The largest part of a file written in parts, and of a range read. */
export const SILO_FILE_PART_MAX_BYTES = 32 * 1024 * 1024;
const base64Of = (bytes: number) => z.base64().max(Math.ceil(bytes / 3) * 4);

/** A path within the Silo, as its object keys have it: identifier parts. */
export const siloFilePath = z.string().min(1).max(800).regex(/^[A-Za-z0-9_.-]{1,200}(\/[A-Za-z0-9_.-]{1,200}){0,8}$/, 'must be identifier parts')
  .refine((p) => p.split('/').every((part) => part !== '.' && part !== '..'), 'a path never climbs');
/** The folder chosen for the Silo: the store's own names, no climbing. */
export const siloFilesFolder = z.string().min(1).max(800).regex(/^[A-Za-z0-9_.-]{1,100}(\/[A-Za-z0-9_.-]{1,100}){0,7}$/, 'must be folder names')
  .refine((p) => p.split('/').every((part) => part !== '.' && part !== '..'), 'a folder never climbs');

export const siloFileOperation = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('put'), path: siloFilePath, contentType: z.string().min(3).max(200),
    contentBase64: recordValue(base64Of(SILO_FILE_MAX_BYTES)),
  }),
  z.strictObject({ op: z.literal('get'), path: siloFilePath }),
  /** Bytes start to end inclusive. */
  z.strictObject({ op: z.literal('get_range'), path: siloFilePath, start: z.int().min(0), end: z.int().min(0) }).refine((o) => o.end >= o.start, 'a range ends after it starts'),
  z.strictObject({ op: z.literal('head'), path: siloFilePath }),
  z.strictObject({ op: z.literal('delete'), path: siloFilePath }),
  /** Paths under a prefix of the Silo's (empty: every file it keeps), at most limit. */
  z.strictObject({ op: z.literal('list'), prefix: z.union([z.literal(''), siloFilePath]), limit: z.int().min(1).max(10_000) }),
  /** A short-lived link to read one file, where the store signs them (its manifest's files.link). */
  z.strictObject({ op: z.literal('link'), path: siloFilePath, seconds: z.int().min(60).max(604_800) }),
  /**
   * A file too large for one request, written in parts: begun (the store says how large each part is
   * but the last), each part sent in order from 1, then finished with the parts' receipts, or abandoned.
   */
  z.strictObject({ op: z.literal('put_start'), path: siloFilePath, contentType: z.string().min(3).max(200) }),
  z.strictObject({
    op: z.literal('put_part'), path: siloFilePath, upload: z.string().min(1).max(2_048), part: z.int().min(1).max(10_000),
    contentBase64: recordValue(base64Of(SILO_FILE_PART_MAX_BYTES)),
  }),
  z.strictObject({
    op: z.literal('put_finish'), path: siloFilePath, upload: z.string().min(1).max(2_048), contentType: z.string().min(3).max(200),
    parts: z.array(z.strictObject({ part: z.int().min(1).max(10_000), receipt: z.string().max(1_024).nullable() })).min(1).max(10_000),
  }),
  z.strictObject({ op: z.literal('put_abort'), path: siloFilePath, upload: z.string().min(1).max(2_048) }),
]);
export type SiloFileOperation = z.output<typeof siloFileOperation>;

export const siloFileAnswer = z.discriminatedUnion('op', [
  z.object({ op: z.literal('put'), bytes: z.int().min(0) }),
  z.object({ op: z.literal('get'), contentBase64: recordValue(z.string()) }),
  z.object({ op: z.literal('get_range'), contentBase64: recordValue(z.string()) }),
  /** Null where no file is there. */
  z.object({ op: z.literal('head'), bytes: z.int().min(0).nullable() }),
  z.object({ op: z.literal('delete'), removed: z.boolean() }),
  z.object({ op: z.literal('list'), paths: z.array(z.string()) }),
  z.object({ op: z.literal('link'), url: z.string(), expiresAt: z.string() }),
  z.object({ op: z.literal('put_start'), upload: z.string(), partBytes: z.int().min(1) }),
  z.object({ op: z.literal('put_part'), receipt: z.string().nullable() }),
  z.object({ op: z.literal('put_finish'), bytes: z.int().min(0) }),
  z.object({ op: z.literal('put_abort'), abandoned: z.boolean() }),
]);
export type SiloFileAnswer = z.output<typeof siloFileAnswer>;

/** A reply carrying a file's bytes: the largest file as base64, and the reply around it. */
export const SILO_FILE_REPLY_BYTES = Math.ceil(SILO_FILE_MAX_BYTES / 3) * 4 + 1024 * 1024;

export const runSiloFiles = defineContract({
  service: 'connect-runtime', name: 'runSiloFiles', method: 'POST', path: '/v1/silo-files/:siloId',
  // Every service that reads or writes a Silo's own files: imports and their texts, rasters and recordings; purges and
  // retention; site plans and asset models; organisation exports.
  // D326, stage 3: import-loader, for rows kept in the lake as Parquet.
  callers: ['siloes-import', 'siloes-capture', 'canvas-layout', 'org-export', 'import-loader'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 260_000,
  params: z.strictObject({ siloId: z.uuid() }),
  body: z.strictObject({ operation: siloFileOperation }),
  response: siloFileAnswer,
  maxBodyBytes: SILO_FILE_REPLY_BYTES,
});

/** The steps of a files store check, in order: a failure stops it. */
export const FILES_CHECK_STEPS = ['connection', 'put_file', 'read_back', 'list', 'remove_file'] as const;
export type FilesCheckStep = (typeof FILES_CHECK_STEPS)[number];

/**
 * Before a Silo's files are kept in a store: a scratch file put in the folder, read back, found by
 * listing, and removed, as the person choosing the store (who holds silo.enable). Each step says
 * whether it held, and what the system said where it did not.
 */
export const checkSiloFiles = defineContract({
  service: 'connect-runtime', name: 'checkSiloFiles', method: 'POST', path: '/v1/silo-files-checks',
  callers: ['siloes-import'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 260_000,
  body: z.strictObject({ connectionId: z.uuid(), folder: siloFilesFolder }),
  response: z.object({
    ok: z.boolean(),
    /** What kind of store the connection is, where it is one. */
    store: z.enum(['bucket', 'sftp', 'file_share']).nullable(),
    steps: z.array(z.object({ step: z.enum(FILES_CHECK_STEPS), ok: z.boolean(), problem: z.string().nullable(), code: z.string().nullable() })),
  }),
});
