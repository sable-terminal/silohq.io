// A bucket connection's own files, for a load into the organisation's Data Silo (ENG-688; Data Silo 13.2): the files
// under a prefix with their sizes, one file's size, and a range of its bytes. The bucket is one of the organisation's
// connections (S3 and S3-compatible stores, Azure Blob Storage, Google Cloud Storage, by the manifest's files object),
// reached as any read of it is: the credential service places the login, so no key ever leaves Silo, and the Data
// Silo's engine never reaches the bucket. warehouse-access asks only after checking the person may read the connection.
//
// A file's bytes are record values in flight: never logged, never in an error.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { SILO_FILE_PART_MAX_BYTES, SILO_FILE_REPLY_BYTES } from './siloFiles.contract.ts';

/** A file's key in the bucket: never starting with a slash, never climbing. */
export const bucketPath = z.string().min(1).max(1_024).regex(/^[A-Za-z0-9_.\-=+,@ ()]+(\/[A-Za-z0-9_.\-=+,@ ()]+)*$/, 'must be a file\'s key in the bucket')
  .refine((p) => p.split('/').every((part) => part !== '.' && part !== '..'), 'a path never climbs');
/** A prefix: a key's start, or empty for the whole bucket. */
export const bucketPrefix = z.union([z.literal(''), z.string().max(1_024).regex(/^[A-Za-z0-9_.\-=+,@ ()/]+$/, 'must be the start of a key')
  .refine((p) => !p.startsWith('/') && p.split('/').every((part) => part !== '.' && part !== '..'), 'a prefix never climbs')]);

export const bucketOperation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list'), prefix: bucketPrefix, limit: z.int().min(1).max(10_000) }),
  z.strictObject({ op: z.literal('head'), path: bucketPath }),
  /** Bytes start to end inclusive, at most a part. */
  z.strictObject({ op: z.literal('get_range'), path: bucketPath, start: z.int().min(0), end: z.int().min(0) })
    .refine((o) => o.end >= o.start && o.end - o.start < SILO_FILE_PART_MAX_BYTES, 'a range ends after it starts, within a part'),
]);
export type BucketOperation = z.output<typeof bucketOperation>;

export const bucketAnswer = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), files: z.array(z.object({ path: z.string(), bytes: z.int().min(0) })) }),
  /** Null where no file is there. */
  z.object({ op: z.literal('head'), bytes: z.int().min(0).nullable() }),
  z.object({ op: z.literal('get_range'), contentBase64: recordValue(z.string()) }),
]);
export type BucketAnswer = z.output<typeof bucketAnswer>;

export const readConnectionBucket = defineContract({
  service: 'connect-runtime', name: 'readConnectionBucket', method: 'POST', path: '/v1/connection-buckets/:connectionId',
  callers: ['warehouse-access'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 260_000,
  params: z.strictObject({ connectionId: z.uuid() }),
  body: z.strictObject({ operation: bucketOperation }),
  response: bucketAnswer,
  maxBodyBytes: SILO_FILE_REPLY_BYTES,
});
