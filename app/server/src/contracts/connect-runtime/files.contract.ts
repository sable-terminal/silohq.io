// A connection's files (D312): a folder's entries and one file's bytes on an SFTP server (through
// the credential service, or the agent where the manifest says) or a file share (through the
// agent), for the files service, which keeps folders in step with media sets. The caller checks
// that whoever it acts for holds the connection; connect-runtime reads only active connections
// of those protocols, under their base path.

import { z } from 'zod';
import { sendSftpRequest } from '../credential/connectionCredential.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const readConnectionFiles = defineContract({
  service: 'connect-runtime', name: 'readConnectionFiles', method: 'POST', path: '/v1/connection-files',
  callers: ['files'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ connectionId: z.uuid(), operation: sendSftpRequest.body.shape.operation }),
  response: sendSftpRequest.response,
  maxBodyBytes: 4 * 1024,
});
