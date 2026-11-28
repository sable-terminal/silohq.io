// A connection's files (D312; contracts/connect-runtime/files.contract.ts): a folder's entries
// and one file's bytes, for the files service's media set syncs. Only an active SFTP or file
// share connection answers, under its base path, through the same channel its reads use: the
// credential service for SFTP (or the agent where the manifest says), the agent for a file share.

import type { z } from 'zod';
import { sendSftpRequest } from '../../contracts/credential/connectionCredential.contract.ts';
import { manifestSchema } from '../../contracts/connect/manifest.contract.ts';
import { parametersOf } from '../../contracts/connect/parameters.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { withLogin } from './agent.service.ts';
import { filesFor } from './engine.service.ts';
import type { Caller, RuntimeDeps } from './read.service.ts';

type Operation = z.input<typeof sendSftpRequest.body>['operation'];
type Answer = z.output<typeof sendSftpRequest.response>;

export async function readConnectionFiles(deps: RuntimeDeps, caller: Caller, input: { connectionId: string; operation: Operation }): Promise<Answer> {
  const { connection, manifestRow } = await inTransaction(deps.databases.pool('control'), caller.request, async (db) => {
    const connection = await connectionRepo.findById(db, input.connectionId);
    if (!connection) throw new AppError('not_found', 'no such connection', { code: 'connection.not_found' });
    return { connection, manifestRow: await connectorManifestRepo.findById(db, connection.manifestId) };
  }, { readOnly: true });
  if (!manifestRow) throw new AppError('integrity', 'the connection names a missing manifest', { code: 'connection.manifest_missing' });
  if (connection.status !== 'active') {
    throw new AppError('conflict', `a ${connection.status} connection does not answer`, { code: 'connection.not_active', details: { status: connection.status } });
  }
  const manifest = manifestSchema.parse(manifestRow.document);
  if (manifest.protocol.kind !== 'sftp' && manifest.protocol.kind !== 'file_share') {
    throw new AppError('validation', 'files are read from an SFTP or file share connection', { code: 'files.connection_not_files' });
  }
  const timeout = AbortSignal.timeout(deps.bounds.wallTimeMs);
  const signal = AbortSignal.any([caller.signal, timeout]);
  const options = { request: caller.request, correlationId: caller.correlationId };
  const files = filesFor({
    manifest, connection: { id: connection.id, organisationId: connection.organisationId, agentPoolId: connection.agentPoolId, parameters: parametersOf(connection.parameters) },
    agent: withLogin(deps.agent, { reason: 'query', request: caller.request, correlationId: caller.correlationId }),
    deadline: performance.now() + deps.bounds.wallTimeMs, signal,
    sftp: (operation) => deps.services.call(sendSftpRequest, { body: { connectionId: connection.id, reason: 'query', operation } }, { ...options, signal: caller.signal }),
  });
  return files(input.operation);
}
