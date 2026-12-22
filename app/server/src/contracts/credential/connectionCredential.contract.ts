// The credential service's connection endpoints (spec 15.2, 61.3). Every auth field a
// person gives a connection is sealed here; the manifest decides which are secret. A secret
// never leaves: the service places it in the request itself, sends the request to the host
// the manifest names, and returns the response. Connection parameters are not credentials:
// they are public data on the connection row.

import { recordValue } from '../../utils/recordValue.util.ts';
import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const fieldName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

/** Unwrap reasons a connection credential may be opened for (spec 61.3; idp, mfa_verify and sso_assert are not). */
export const CONNECTION_UNWRAP_REASONS = ['connect', 'query', 'mutation', 'read_back', 'refresh', 'probe', 'rotation', 'change_stream'] as const;

export const storeConnectionCredentials = defineContract({
  service: 'credential', name: 'storeConnectionCredentials', method: 'POST', path: '/v1/connection-credentials',
  callers: ['connect-registry'],
  // Each value replaces the live one for its field; storing the same value again leaves
  // the connection as it was.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ connectionId: z.uuid(), values: z.record(fieldName, z.string().min(1).max(16_384)) }),
  response: z.object({
    fields: z.array(z.object({ name: z.string(), kind: z.enum(['secret', 'public']), lastFour: z.string().nullable() })),
  }),
  maxBodyBytes: 128 * 1024,
});

export const revokeConnectionCredentials = defineContract({
  service: 'credential', name: 'revokeConnectionCredentials', method: 'POST', path: '/v1/connection-credentials/revocations',
  callers: ['connect-registry'],
  // Revoking what is already revoked revokes nothing more.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ connectionId: z.uuid() }),
  response: z.object({ revoked: z.number().int().min(0) }),
  maxBodyBytes: 1_024,
});

const headerName = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/);

/** D437: the largest plain body a request carries (an import job's upload). */
export const PLAIN_BODY_CHARS = 24 * 1024 * 1024;

/** A prepared request: a path on the manifest's base URL, never a host. */
/** D326: the largest file sent as a request's body (a file of a Silo kept in a bucket): 48 MiB. */
export const MAX_FILE_BODY_BYTES = 48 * 1024 * 1024;

export const preparedRequest = z.strictObject({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().max(4_096).regex(/^\/[^\s]*$/),
  query: z.record(z.string().min(1).max(200), z.string().max(4_096)),
  headers: z.record(headerName, z.string().max(8_192)),
  /** A JSON body. */
  body: z.json().optional(),
  /** D306: the response is a file whose bytes matter (an archive, an encoding): its body comes back as base64. */
  binary: z.literal(true).optional(),
  /** An XML body instead (SOAP): its text, sent as is, and one of SOAP's content types (1.2's with its action). */
  xml: z.strictObject({
    text: z.string().max(1_048_576),
    contentType: z.string().regex(/^(text\/xml; charset=utf-8|application\/soap\+xml; charset=utf-8(; action="[^"\r\n\\]{0,500}")?)$/),
  }).optional(),
  /** D437: a plain body instead (the CSV or lines of JSON an import job takes): its text, sent as is, with its content type. */
  text: z.strictObject({
    text: z.string().max(PLAIN_BODY_CHARS),
    // D326: application/xml finishes a file written in parts (S3's list of parts, Azure's list of blocks).
    contentType: z.enum(['text/csv; charset=utf-8', 'text/csv', 'application/x-ndjson', 'text/plain; charset=utf-8', 'application/xml']),
  }).optional(),
  /** D326: a file's bytes instead (a file of a Silo kept in a bucket), sent as they are, with their content type. */
  bytes: z.strictObject({
    base64: z.base64().max(Math.ceil(MAX_FILE_BODY_BYTES / 3) * 4),
    contentType: z.string().min(3).max(200).regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i),
  }).optional(),
}).refine((r) => [r.body, r.xml, r.text, r.bytes].filter((b) => b !== undefined).length <= 1, 'a request has one body');
export type PreparedRequest = z.infer<typeof preparedRequest>;

export const egressResponse = z.object({
  status: z.number().int().min(100).max(599),
  /** Lower-cased names. Set-Cookie is never returned. */
  headers: z.record(z.string(), z.string()),
  body: z.string(),
  /** D306: base64 where the request asked for its bytes (binary). */
  encoding: z.enum(['text', 'base64']).optional(),
});
export type EgressResponse = z.infer<typeof egressResponse>;

/**
 * D326: a short-lived link to read one file of a bucket, signed in its query by the expression its
 * manifest declares (files.link): the content request's URL for the identifier, with the query the
 * expression gives. The secret stays here; the link carries a signature that lapses after seconds.
 */
export const signConnectionLink = defineContract({
  service: 'credential', name: 'signConnectionLink', method: 'POST', path: '/v1/connection-links',
  callers: ['connect-runtime'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    object: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    identifier: z.string().min(1).max(1_024),
    seconds: z.int().min(60).max(604_800),
  }),
  response: z.object({ url: z.string(), expiresAt: z.string() }),
  maxBodyBytes: 4 * 1024,
});

export const sendAuthorisedRequest = defineContract({
  service: 'credential', name: 'sendAuthorisedRequest', method: 'POST', path: '/v1/authorised-requests',
  callers: ['connect-runtime'],
  // The runtime decides whether a request may be repeated (reads are; writes go through
  // the write-back engine's own keys).
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    reason: z.enum(['connect', 'query', 'mutation', 'read_back', 'probe', 'change_stream']),
    request: preparedRequest,
    /**
     * Conformance only (spec 17.2, the error class): place a deliberately wrong value
     * instead of each secret, to see the source refuse it. Probe reason only; nothing is
     * opened, so nothing is recorded as an unwrap.
     */
    invalidCredentials: z.literal(true).optional(),
  }),
  response: egressResponse,
  // The largest body: a file's bytes as base64 (D326), or a plain text body, and the request around it.
  maxBodyBytes: Math.max(PLAIN_BODY_CHARS, Math.ceil(MAX_FILE_BODY_BYTES / 3) * 4) + 1024 * 1024,
});

/**
 * The login of a connection through the Silo Agent, for one piece of work on one agent (spec
 * 10.7). A cell-custody login is opened here and sealed to that agent's X25519 key with HPKE
 * (RFC 9180; utils/hpke.util.ts), bound to the organisation, the agent, the connection and the
 * work, valid for two minutes: connect-runtime relays it and never holds it in clear. An
 * agent-custody connection's login stays on the agent's host: nothing is opened, and the use is
 * recorded held_by_agent. Each use is in iam.credential_unwraps either way.
 */
export const AGENT_CREDENTIAL_INFO = 'silo.agent_credential.v1';
export const AGENT_CREDENTIAL_SECONDS = 120;

export const sealAgentCredentials = defineContract({
  service: 'credential', name: 'sealAgentCredentials', method: 'POST', path: '/v1/agent-credentials',
  callers: ['connect-runtime'],
  // Each call opens and seals afresh for one piece of work; nothing to repeat.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    reason: z.enum(['connect', 'query', 'mutation', 'read_back', 'probe', 'change_stream']),
    agentId: z.uuid(),
    workId: z.uuid(),
  }),
  response: z.discriminatedUnion('custody', [
    z.object({ custody: z.literal('agent') }),
    z.object({
      custody: z.literal('cell'),
      /** HPKE enc || ciphertext || tag, base64. */
      sealed: z.base64(),
      expiresAt: z.iso.datetime({ offset: true }),
    }),
  ]),
  maxBodyBytes: 1_024,
});

/**
 * SFTP (spec 14.4): the credential service, which holds the login, runs the session and
 * returns a directory's file names or one file's bytes; the cell parses them. The server is
 * the manifest's sftp host, pinned by the connection's host_key_sha256: a server presenting
 * any other key is refused before the login is sent. Bounded: a file over maxBytes is refused,
 * never truncated. Writes (D350): a file created whole and never over another (the same bytes
 * already there are the same write, retried), read back for its SHA-256; and a file removed only
 * while it still holds exactly the bytes written, by their SHA-256 (gone or changed is said).
 */
export const SFTP_MAX_LIST_ENTRIES = 10_000;
/** The largest file a write drops (D350): 10 MiB. */
export const SFTP_MAX_WRITE_BYTES = 10 * 1024 * 1024;
/** D326: the largest file of a Silo kept on the server written in one request: 48 MiB; a larger one goes in parts. */
export const SFTP_MAX_REPLACE_BYTES = 48 * 1024 * 1024;
/** D326: the largest part of a file written in parts. */
export const SFTP_MAX_PART_BYTES = 32 * 1024 * 1024;
const sftpDirectory = z.string().min(1).max(500).regex(/^(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+)*$/);
const sftpName = z.string().min(1).max(255).regex(/^[^/\\\u0000]+$/).refine((n) => n !== '.' && n !== '..');
export const sendSftpRequest = defineContract({
  service: 'credential', name: 'sendSftpRequest', method: 'POST', path: '/v1/sftp-requests',
  callers: ['connect-runtime'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    reason: z.enum(['connect', 'query', 'probe', 'change_stream', 'mutation']),
    operation: z.discriminatedUnion('kind', [
      /** Under the connection's base path; relative segments, never "..". */
      z.strictObject({ kind: z.literal('list'), directory: sftpDirectory }),
      z.strictObject({
        kind: z.literal('read'), directory: sftpDirectory, name: sftpName, maxBytes: z.int().min(1).max(100 * 1024 * 1024),
        /** D326: bytes start to end inclusive, for a large file read in parts. */
        range: z.strictObject({ start: z.int().min(0), end: z.int().min(0) }).refine((r) => r.end >= r.start, 'a range ends after it starts').optional(),
      }),
      /** D350: a new file, whole; never over another file. */
      z.strictObject({ kind: z.literal('write'), directory: sftpDirectory, name: sftpName, contentBase64: z.base64().max(Math.ceil(SFTP_MAX_WRITE_BYTES / 3) * 4) }),
      /** D350: a file removed only while it holds exactly the bytes whose SHA-256 is given. */
      z.strictObject({ kind: z.literal('remove'), directory: sftpDirectory, name: sftpName, sha256: z.string().regex(/^[0-9a-f]{64}$/), maxBytes: z.int().min(1).max(100 * 1024 * 1024) }),
      /**
       * D326: a file of a Silo kept on the server, written whole over any of that name (written beside it,
       * then renamed over it), its folders made where missing. Only for a Silo's own folder: connect-runtime asks.
       */
      z.strictObject({ kind: z.literal('replace'), directory: sftpDirectory, name: sftpName, contentBase64: z.base64().max(Math.ceil(SFTP_MAX_REPLACE_BYTES / 3) * 4) }),
      /** D326: a file of a Silo kept on the server removed, whatever it holds; gone already is said. */
      z.strictObject({ kind: z.literal('unlink'), directory: sftpDirectory, name: sftpName }),
      /**
       * D326: one part of a large file, written at its offset beside the file (the first part begins it,
       * its folders made where missing); commit puts it in place.
       */
      z.strictObject({
        kind: z.literal('part'), directory: sftpDirectory, name: sftpName, offset: z.int().min(0), first: z.boolean(),
        contentBase64: z.base64().max(Math.ceil(SFTP_MAX_PART_BYTES / 3) * 4),
      }),
      /** D326: a file written in parts put in place, over any of that name. */
      z.strictObject({ kind: z.literal('commit'), directory: sftpDirectory, name: sftpName }),
    ]),
  }),
  response: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('list'), entries: z.array(z.object({ name: z.string(), size: z.int().min(0), modifiedAt: z.string() })).max(SFTP_MAX_LIST_ENTRIES) }),
    z.object({ kind: z.literal('read'), size: z.int().min(0), contentBase64: z.string() }),
    /** As read back from the server once written; existed: the same bytes were there already (a retried write). */
    z.object({ kind: z.literal('write'), size: z.int().min(0), sha256: z.string(), existed: z.boolean() }),
    z.object({ kind: z.literal('remove'), outcome: z.enum(['removed', 'gone', 'changed']) }),
    z.object({ kind: z.literal('replace'), size: z.int().min(0), sha256: z.string() }),
    z.object({ kind: z.literal('unlink'), outcome: z.enum(['removed', 'gone']) }),
    z.object({ kind: z.literal('part'), size: z.int().min(0) }),
    z.object({ kind: z.literal('commit'), size: z.int().min(0) }),
  ]),
  maxBodyBytes: 72 * 1024 * 1024,
});

/**
 * Kafka (ENG-688; Tommy, 22 December 2026, D-1): the credential service, which holds the login, connects to the
 * connection's brokers itself, every socket under the cell's egress rules (the brokers a broker names included), reads,
 * and disconnects; the login never leaves it. offsets: each partition's first and next offset. fetch: messages from the
 * offsets given, before the offsets in until where one is given (a range read again exactly), at most maxMessages and
 * maxBytes of values, waiting at most waitMs for them; and the offsets to read from next. An offset the topic no longer
 * holds (its retention removed it) is read from the partition's first instead, and said in expired. Silo keeps the
 * offsets itself: nothing is committed to the brokers. A message's bytes are record values.
 */
export const KAFKA_MAX_MESSAGES = 10_000;
/** A fetch's values, at most: as base64 in JSON, within a service reply's 8 MiB. */
export const KAFKA_MAX_FETCH_BYTES = 4 * 1024 * 1024;
const kafkaTopic = z.string().regex(/^[A-Za-z0-9._-]{1,249}$/);
const kafkaOffset = z.string().regex(/^\d{1,19}$/);
export const sendKafkaRequest = defineContract({
  service: 'credential', name: 'sendKafkaRequest', method: 'POST', path: '/v1/kafka-requests',
  callers: ['connect-runtime'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 120_000,
  body: z.strictObject({
    connectionId: z.uuid(),
    reason: z.enum(['connect', 'query', 'probe']),
    operation: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('offsets'), topic: kafkaTopic }),
      z.strictObject({
        kind: z.literal('fetch'), topic: kafkaTopic,
        from: z.array(z.strictObject({ partition: z.int().min(0).max(100_000), offset: kafkaOffset })).min(1).max(1_000),
        until: z.array(z.strictObject({ partition: z.int().min(0).max(100_000), offset: kafkaOffset })).max(1_000).optional(),
        maxMessages: z.int().min(1).max(KAFKA_MAX_MESSAGES),
        maxBytes: z.int().min(1).max(KAFKA_MAX_FETCH_BYTES),
        waitMs: z.int().min(0).max(30_000).default(2_000),
      }),
    ]),
  }),
  response: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('offsets'), partitions: z.array(z.object({ partition: z.int(), low: kafkaOffset, high: kafkaOffset })) }),
    z.object({
      kind: z.literal('fetch'),
      messages: z.array(z.object({
        partition: z.int(), offset: kafkaOffset, timestamp: z.string(),
        key: recordValue(z.string().nullable()), valueBase64: recordValue(z.string().nullable()),
      })),
      next: z.array(z.object({ partition: z.int(), offset: kafkaOffset })),
      /** Partitions read from their first offset because the one asked for had gone: from it, up to low. */
      expired: z.array(z.object({ partition: z.int(), from: kafkaOffset, low: kafkaOffset })),
    }),
  ]),
  maxBodyBytes: 256 * 1024,
});
