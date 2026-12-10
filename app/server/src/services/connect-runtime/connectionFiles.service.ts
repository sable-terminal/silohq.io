// A connection's files (D312; contracts/connect-runtime/files.contract.ts): a folder's entries
// and one file's bytes, for the files service's media set syncs. Only an active SFTP or file
// share connection answers, under its base path, through the same channel its reads use: the
// credential service for SFTP (or the agent where the manifest says), the agent for a file share.

import type { z } from 'zod';
import type { readConnectionFiles as contract } from '../../contracts/connect-runtime/files.contract.ts';
import { sendAuthorisedRequest, sendSftpRequest, type EgressResponse, type PreparedRequest } from '../../contracts/credential/connectionCredential.contract.ts';
import { manifestForConnection, manifestSchema, type Manifest } from '../../contracts/connect/manifest.contract.ts';
import { refreshConnectionToken } from '../../contracts/oauth/oauth.contract.ts';
import { parametersOf } from '../../contracts/connect/parameters.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { withLogin } from './agent.service.ts';
import { filesFor, type ReadContext } from './engine.service.ts';
import { expandPath, sendOnce } from './protocols/rest/rest.protocol.ts';
import type { Caller, RuntimeDeps } from './read.service.ts';

type Operation = z.input<typeof contract.body>['operation'];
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
  const manifest = manifestForConnection(manifestSchema.parse(manifestRow.document), connection.authOption);
  const operation = input.operation;
  if (operation.kind === 'content') return restContent(deps, caller, { connection, manifest, operation });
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
  return files(operation);
}

/**
 * D312: one file's bytes from a REST object that lists files, through its content request, sent
 * by the credential service with the connection's credential as any read is; refused past maxBytes.
 */
async function restContent(deps: RuntimeDeps, caller: Caller, input: {
  connection: { id: string; organisationId: string; agentPoolId: string | null; parameters: unknown };
  manifest: Manifest; operation: Extract<Operation, { kind: 'content' }>;
}): Promise<Answer> {
  const { connection, manifest, operation } = input;
  const object = manifest.objects.find((o) => o.name === operation.object);
  if (manifest.protocol.kind !== 'rest' || object?.files === undefined) {
    throw new AppError('validation', 'that object does not list files', { code: 'files.object_not_files' });
  }
  const params = parametersOf(connection.parameters as never);
  const template = object.files.content;
  const options = { request: caller.request, correlationId: caller.correlationId };
  const timeout = AbortSignal.timeout(deps.bounds.wallTimeMs);
  const ctx = {
    manifest, connection: { id: connection.id, organisationId: connection.organisationId, agentPoolId: connection.agentPoolId }, params, now: new Date(),
    deadline: performance.now() + deps.bounds.wallTimeMs, signal: AbortSignal.any([caller.signal, timeout]), maxRows: deps.bounds.maxRowsPerSourceStep,
    send: (request: PreparedRequest): Promise<EgressResponse> => deps.services.call(sendAuthorisedRequest, {
      body: { connectionId: connection.id, reason: 'query', request },
    }, { ...options, signal: caller.signal }),
    refresh: async () => { await deps.services.call(refreshConnectionToken, { body: { connectionId: connection.id } }, options); },
    stats: { pages: 0, sourceRows: 0, typeMismatches: 0, retries: 0 },
  } as unknown as ReadContext;
  const path = expandPath(template.path, params).replace(/\{identifier\}/g, () => encodeURIComponent(operation.identifier));
  const response = await sendOnce(ctx, {
    method: 'GET', path, query: Object.fromEntries(Object.entries(template.query).map(([k, v]) => [k, String(v)])),
    headers: Object.fromEntries(Object.entries(template.headers).map(([k, v]) => [k.toLowerCase(), v])), body: undefined,
  }, { file: true });
  const bytes = response.bytes ?? Buffer.alloc(0);
  if (bytes.length > operation.maxBytes) {
    throw new AppError('bounds', 'the file is larger than the read may take', { code: 'files.content_too_large', details: { bound: 'bytes', limit: operation.maxBytes } });
  }
  return { kind: 'read', size: bytes.length, contentBase64: bytes.toString('base64') };
}
