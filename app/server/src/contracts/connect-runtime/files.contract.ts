// A connection's files (D312): a folder's entries and one file's bytes on an SFTP server (through
// the credential service, or the agent where the manifest says) or a file share (through the
// agent); or one file's bytes from a REST object that lists files (a cloud drive's folder, a
// bucket), through its declared content request; for the files service, which keeps folders in
// step with media sets. A REST object's listing is read as any object is (readObject). The caller checks
// that whoever it acts for holds the connection; connect-runtime reads only active connections
// of those protocols, under their base path.

import { z } from 'zod';
import { sendSftpRequest } from '../credential/connectionCredential.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const readConnectionFiles = defineContract({
  service: 'connect-runtime', name: 'readConnectionFiles', method: 'POST', path: '/v1/connection-files',
  callers: ['files'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    operation: z.union([
      // A media set sync reads: a folder's entries, or one file's bytes. Writing is a write's (D350), and a kept Silo's (D326).
      sendSftpRequest.body.shape.operation.refine((o) => o.kind === 'list' || o.kind === 'read', 'files are listed or read here'),
      /** D312: one file's bytes from a REST object that lists files (a cloud drive, a bucket), by its identifier, through the object's content request. */
      z.strictObject({
        kind: z.literal('content'), object: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), identifier: z.string().min(1).max(1_024),
        maxBytes: z.int().min(1).max(100 * 1024 * 1024),
      }),
    ]),
  }),
  response: sendSftpRequest.response,
  maxBodyBytes: 4 * 1024,
});
