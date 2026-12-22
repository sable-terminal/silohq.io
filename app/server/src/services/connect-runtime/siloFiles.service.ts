// D326 stage 2: a Silo's files kept in a folder of the customer's own bucket or SFTP server
// (contracts/connect-runtime/siloFiles.contract.ts), and the check run before one is chosen.
//
// - A bucket is a REST connection whose manifest has an object listing files that also declares
//   how one is put and removed (files.put, files.remove; files.ranges where its content request
//   takes a Range header): S3 and S3-compatible stores signed by their expression, Azure Blob
//   Storage, Google Cloud Storage. A file is the object at <folder>/silo_<12 hex>/<path>; the
//   listing is the object's own read, filtered by that prefix (pushed down where the manifest says).
// - An SFTP server the cell reaches itself: the Silo's files in one folder, <folder>/silo_<12 hex>,
//   each named by its path with "~" between the parts (a path's parts never hold one), so the
//   Silo's whole holding is one listing. Written whole beside the file and renamed over it.
// Both go out as any request of the connection does: the credential service places the login,
// and the private link reaches what is not public.
// - ENG-592: a file share, or an SFTP server the Silo Agent reaches: written through the agent as
//   statements on a grant actions signs, only in the Silo's own folder, in parts of 2 MiB.
//
// A file's bytes are record values in flight: never logged, never in an error.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { BucketAnswer, BucketOperation } from '../../contracts/connect-runtime/connectionBucket.contract.ts';
import type { FilesCheckStep, SiloFileAnswer, SiloFileOperation } from '../../contracts/connect-runtime/siloFiles.contract.ts';
import { SILO_FILE_MAX_BYTES, SILO_FILE_REPLY_BYTES } from '../../contracts/connect-runtime/siloFiles.contract.ts';
import { sendAuthorisedRequest, sendSftpRequest, signConnectionLink, type EgressResponse, type PreparedRequest } from '../../contracts/credential/connectionCredential.contract.ts';
import type { ErrorMeaning, Manifest, ManifestObject } from '../../contracts/connect/manifest.contract.ts';
import { parametersOf } from '../../contracts/connect/parameters.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Connection } from '../../models/connect/connection.model.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { SourceError } from './engine.service.ts';
import { expandPath } from './protocols/rest/rest.protocol.ts';
import { replyTree } from './protocols/rest/feed.protocol.ts';
import { compileExpression } from '../expression-evaluator/evaluator.service.ts';
import { readObject, type RuntimeDeps } from './read.service.ts';
import { contextFor, load, type Caller } from './write.service.ts';
import { signSiloStoreGrant } from '../../contracts/actions/grant.contract.ts';
import { SFTP_HOST_KEY_PARAMETER } from '../../contracts/connect/manifest.contract.ts';
import { HOST_KEY, sftpTarget } from '../../utils/sftpTarget.util.ts';
import { statementsDigest, verifyExecutionGrant } from '../actions/grants.service.ts';
import type { AgentFileStatement, AgentFileWriteResult } from './agent.service.ts';
import { fileShareRoot } from './engine.service.ts';
import { requireOnSite } from './keptOnSite.service.ts';

/** A store of a Silo's files: paths within the Silo, bytes in and out. */
interface FilesStore {
  kind: 'bucket' | 'sftp' | 'file_share';
  put(path: string, bytes: Buffer, contentType: string): Promise<number>;
  get(path: string): Promise<Buffer>;
  getRange(path: string, start: number, end: number): Promise<Buffer>;
  head(path: string): Promise<number | undefined>;
  delete(path: string): Promise<boolean>;
  list(prefix: string, limit: number): Promise<string[]>;
  /** Files under a prefix with their sizes (a bucket's: ENG-688). */
  entries?(prefix: string, limit: number): Promise<{ path: string; size: number }[]>;
  /** A short-lived link to read one file, where the store signs them. */
  link(path: string, seconds: number): Promise<{ url: string; expiresAt: string }>;
  /** A file too large for one request, in parts: begun (with how large each part is but the last), sent, finished or abandoned. */
  start(path: string, contentType: string): Promise<{ upload: string; partBytes: number }>;
  part(path: string, upload: string, part: number, bytes: Buffer): Promise<string | null>;
  finish(path: string, upload: string, parts: { part: number; receipt: string | null }[], contentType: string): Promise<number>;
  abort(path: string, upload: string): Promise<boolean>;
}

const noParts = (): AppError => new AppError('bounds',
  'this file is too large to write in one request, and the store\'s connection says no way to write one in parts (files.parts)', { code: 'silo_files.no_parts' });
/** Azure's block ids are base64 of strings all the same length. */
const blockOf = (part: number): string => Buffer.from(`silo-part-${String(part).padStart(6, '0')}`, 'utf8').toString('base64');
/** The size of each part an SFTP server takes. */
const SFTP_PART_BYTES = 16 * 1024 * 1024;

const noLink = (): AppError =>
  new AppError('unavailable', 'this store signs no read links: the file opens in the reply', { code: 'silo_files.no_link' });

const notFound = (): AppError => new AppError('not_found', 'object not found', { code: 'storage.not_found' });

/** What a status said, as the engines say it. */
function failedWith(status: number): SourceError {
  const meaning: ErrorMeaning = status === 401 || status === 403 ? 'auth' : status === 404 ? 'not_found' : status === 409 || status === 412 ? 'conflict'
    : status === 413 ? 'bounds' : status === 429 ? 'rate_limit' : status >= 400 && status < 500 ? 'validation' : 'upstream';
  return new SourceError(meaning, { status });
}

/** The connection's object that lists files and declares how one is put and removed. */
function filesObject(manifest: Manifest): ManifestObject & { files: NonNullable<ManifestObject['files']> } {
  const object = manifest.protocol.kind === 'rest' ? manifest.objects.find((o) => o.files?.put !== undefined && o.files.remove !== undefined) : undefined;
  if (object === undefined) {
    throw new AppError('validation', 'files are kept in a bucket whose connection says how a file is put and removed, or on an SFTP server', {
      code: 'silo_files.not_a_store',
    });
  }
  return object as never;
}

/** A bucket's files to read only (a load into the Data Silo, ENG-688): an object listing files whose content can be read. */
function readableFilesObject(manifest: Manifest): ManifestObject & { files: NonNullable<ManifestObject['files']> } {
  const object = manifest.protocol.kind === 'rest' ? manifest.objects.find((o) => o.files?.content !== undefined) : undefined;
  if (object === undefined) {
    throw new AppError('validation', 'files are loaded from a bucket whose connection lists its files and reads them', { code: 'bucket.not_a_bucket' });
  }
  return object as never;
}

/** A bucket, through the connection's manifest. */
function bucketStore(deps: RuntimeDeps, caller: Caller, connection: Connection, manifest: Manifest, root: string, readOnly = false): FilesStore {
  const object = readOnly ? readableFilesObject(manifest) : filesObject(manifest);
  const files = object.files;
  const params = parametersOf(connection.parameters);
  const options = (reason: 'query' | 'mutation') => ({
    request: caller.request, correlationId: caller.correlationId, signal: caller.signal, maxResponseBytes: SILO_FILE_REPLY_BYTES, reason,
  });
  const send = async (reason: 'query' | 'mutation', request: PreparedRequest): Promise<EgressResponse> => {
    const { reason: why, ...call } = options(reason);
    return deps.services.call(sendAuthorisedRequest, { body: { connectionId: connection.id, reason: why, request } }, call);
  };
  const requestOf = (template: NonNullable<typeof files.put>, identifier: string): Pick<PreparedRequest, 'method' | 'path' | 'query' | 'headers'> => ({
    method: template.method,
    // {identifier}: the file's name as one encoded segment (Google Cloud Storage's JSON API); {path}: its parts
    // encoded, the slashes kept (S3 and Azure, whose signatures are over the path as the store reads it).
    path: expandPath(template.path, params).replace(/\{identifier\}/g, () => encodeURIComponent(identifier))
      .replace(/\{path\}/g, () => identifier.split('/').map((part) => encodeURIComponent(part)).join('/')),
    query: Object.fromEntries(Object.entries(template.query).map(([k, v]) => [k, String(v).replace(/\{identifier\}/g, () => identifier)])),
    headers: Object.fromEntries(Object.entries(template.headers).map(([k, v]) => [k.toLowerCase(), v])),
  });
  // An empty root is the whole bucket (a load's, ENG-688); a Silo's root is its own folder.
  const at = (path: string): string => (root === '' ? path : `${root}/${path}`);
  const under = root === '' ? '' : `${root}/`;
  const bytesOf = (response: EgressResponse): Buffer => Buffer.from(response.body, response.encoding === 'base64' ? 'base64' : 'utf8');
  const read = async (path: string, range?: { start: number; end: number }): Promise<Buffer> => {
    const base = requestOf(files.content, at(path));
    const response = await send('query', { ...base, binary: true, headers: { ...base.headers, ...(range === undefined ? {} : { range: `bytes=${range.start}-${range.end}` }) } });
    if (response.status === 404) throw notFound();
    if (response.status === 416) return Buffer.alloc(0);
    if (response.status < 200 || response.status >= 300) throw failedWith(response.status);
    const bytes = bytesOf(response);
    // A store that sent the whole file for a range: the range taken from it.
    return range !== undefined && response.status === 200 ? bytes.subarray(range.start, range.end + 1) : bytes;
  };
  const list = async (prefix: string, limit: number): Promise<{ path: string; size: number }[]> => {
    const wanted = at(prefix);
    const out = await readObject(deps, caller, {
      connectionId: connection.id, reason: 'query',
      step: { object: object.name, fields: [files.name, files.size], filters: [{ field: files.name, op: 'starts_with', value: wanted }], sort: [] },
    });
    return out.rows.map((r) => ({ name: String(r[files.name] ?? ''), size: Number(r[files.size] ?? 0) }))
      .filter((r) => r.name.startsWith(under) && r.name.startsWith(wanted))
      .slice(0, limit).map((r) => ({ path: r.name.slice(under.length), size: r.size }));
  };
  return {
    kind: 'bucket',
    async put(path, bytes, contentType) {
      const response = await send('mutation', { ...requestOf(files.put!, at(path)), bytes: { base64: bytes.toString('base64'), contentType } });
      if (response.status < 200 || response.status >= 300) throw failedWith(response.status);
      return bytes.length;
    },
    get: (path) => read(path),
    getRange: (path, start, end) => (files.ranges === true ? read(path, { start, end }) : read(path).then((b) => b.subarray(start, end + 1))),
    async head(path) {
      return (await list(path, 10_000)).find((f) => f.path === path)?.size;
    },
    async delete(path) {
      const response = await send('mutation', requestOf(files.remove!, at(path)));
      if (response.status === 404) return false;
      if (response.status < 200 || response.status >= 300) throw failedWith(response.status);
      return true;
    },
    list: async (prefix, limit) => (await list(prefix, limit)).map((f) => f.path),
    entries: (prefix, limit) => list(prefix, limit),
    async link(path, seconds) {
      if (files.link === undefined) throw noLink();
      return deps.services.call(signConnectionLink, { body: { connectionId: connection.id, object: object.name, identifier: at(path), seconds } },
        { request: caller.request, correlationId: caller.correlationId, signal: caller.signal });
    },
    async start(path) {
      const parts = files.parts;
      if (parts === undefined) throw noParts();
      if (parts.start === undefined) return { upload: 'blocks', partBytes: parts.size };
      const base = requestOf(parts.start.request, at(path));
      const response = await send('mutation', base);
      if (response.status < 200 || response.status >= 300) throw failedWith(response.status);
      const upload = await compileExpression('files.upload', 'jsonata', parts.start.upload.jsonata)
        .evaluate({ input: replyTree(bytesOf(response).toString('utf8')), headers: response.headers }, new Date());
      return { upload: String(upload), partBytes: parts.size };
    },
    async part(path, upload, part, bytes) {
      const parts = files.parts;
      if (parts === undefined) throw noParts();
      const base = withUpload(requestOf(parts.part.request, at(path)), upload, part);
      const response = await send('mutation', { ...base, bytes: { base64: bytes.toString('base64'), contentType: 'application/octet-stream' } });
      if (response.status < 200 || response.status >= 300) throw failedWith(response.status);
      const header = parts.part.receipt?.header.toLowerCase();
      return header === undefined ? null : response.headers[header] ?? null;
    },
    async finish(path, upload, done) {
      const parts = files.parts;
      if (parts === undefined) throw noParts();
      const body = await compileExpression('files.finish', 'jsonata', parts.finish.body.jsonata).evaluate({
        input: null, parts: [...done].sort((a, b) => a.part - b.part).map((p) => ({ part: p.part, block: blockOf(p.part), receipt: p.receipt })), upload,
      }, new Date()) as string;
      const base = withUpload(requestOf(parts.finish.request, at(path)), upload, 0);
      const response = await send('mutation', { ...base, text: { text: body, contentType: parts.finish.contentType } });
      if (response.status < 200 || response.status >= 300) throw failedWith(response.status);
      return (await list(path, 10_000)).find((f) => f.path === path)?.size ?? 0;
    },
    async abort(path, upload) {
      const parts = files.parts;
      if (parts?.abort === undefined) return false;
      const response = await send('mutation', withUpload(requestOf(parts.abort, at(path)), upload, 0));
      return response.status >= 200 && response.status < 300;
    },
  };
}

/** {upload}, {part} and {block} in a part request's path and query. */
function withUpload<T extends Pick<PreparedRequest, 'path' | 'query'>>(request: T, upload: string, part: number): T {
  const fill = (text: string, encode: boolean) => text.replace(/\{upload\}/g, () => (encode ? encodeURIComponent(upload) : upload))
    .replace(/\{part\}/g, () => String(part)).replace(/\{block\}/g, () => (encode ? encodeURIComponent(blockOf(part)) : blockOf(part)));
  return { ...request, path: fill(request.path, true), query: Object.fromEntries(Object.entries(request.query).map(([k, v]) => [k, fill(v, false)])) };
}

/** Between a path's parts on an SFTP server, where the Silo's files are one folder: never in a part. */
const SEPARATOR = '~';
const flat = (path: string): string => path.replaceAll('/', SEPARATOR);
const unflat = (name: string): string => name.replaceAll(SEPARATOR, '/');

/** An SFTP server the cell reaches itself, through the credential service. */
function sftpStore(deps: RuntimeDeps, caller: Caller, connection: Connection, manifest: Manifest, root: string): FilesStore {
  if (manifest.transport.viaAgent) {
    throw new AppError('validation', 'a Silo\'s files are kept on an SFTP server the cell reaches itself, not through a Silo Agent', { code: 'silo_files.not_through_agent' });
  }
  const call = (reason: 'query' | 'mutation', operation: z.input<typeof sendSftpRequest.body>['operation']) =>
    deps.services.call(sendSftpRequest, { body: { connectionId: connection.id, reason, operation } },
      { request: caller.request, correlationId: caller.correlationId, signal: caller.signal, maxResponseBytes: SILO_FILE_REPLY_BYTES });
  const entries = async (): Promise<{ name: string; size: number }[]> => {
    try {
      const out = await call('query', { kind: 'list', directory: root });
      return out.kind === 'list' ? out.entries : [];
    } catch (error) {
      // No folder yet: nothing kept.
      if (isAppError(error) && error.category === 'not_found') return [];
      throw error;
    }
  };
  const read = async (path: string, range?: { start: number; end: number }): Promise<Buffer> => {
    try {
      const out = await call('query', { kind: 'read', directory: root, name: flat(path), maxBytes: SILO_FILE_MAX_BYTES, ...(range === undefined ? {} : { range }) });
      return out.kind === 'read' ? Buffer.from(out.contentBase64, 'base64') : Buffer.alloc(0);
    } catch (error) {
      if (isAppError(error) && error.category === 'not_found') throw notFound();
      throw error;
    }
  };
  return {
    kind: 'sftp',
    async put(path, bytes) {
      const out = await call('mutation', { kind: 'replace', directory: root, name: flat(path), contentBase64: bytes.toString('base64') });
      return out.kind === 'replace' ? out.size : bytes.length;
    },
    get: (path) => read(path),
    getRange: (path, start, end) => read(path, { start, end }),
    async head(path) {
      return (await entries()).find((e) => e.name === flat(path))?.size;
    },
    async delete(path) {
      const out = await call('mutation', { kind: 'unlink', directory: root, name: flat(path) });
      return out.kind === 'unlink' && out.outcome === 'removed';
    },
    async list(prefix, limit) {
      const wanted = flat(prefix);
      return (await entries()).filter((e) => e.name.startsWith(wanted) && !e.name.endsWith('.silo-part')).slice(0, limit).map((e) => unflat(e.name));
    },
    // An SFTP server serves no links.
    link: async () => { throw noLink(); },
    // Parts written at their offsets beside the file, then put in place.
    start: async () => ({ upload: 'sftp', partBytes: SFTP_PART_BYTES }),
    async part(path, _upload, part, bytes) {
      await call('mutation', { kind: 'part', directory: root, name: flat(path), offset: (part - 1) * SFTP_PART_BYTES, first: part === 1, contentBase64: bytes.toString('base64') });
      return null;
    },
    async finish(path) {
      const out = await call('mutation', { kind: 'commit', directory: root, name: flat(path) });
      return out.kind === 'commit' ? out.size : 0;
    },
    async abort(path) {
      const out = await call('mutation', { kind: 'unlink', directory: root, name: `${flat(path)}.silo-part` });
      return out.kind === 'unlink' && out.outcome === 'removed';
    },
  };
}

/** The bytes one statement carries through the agent (its MaxPartBytes): a work frame's worth once base64. */
const AGENT_PART_BYTES = 2 * 1024 * 1024;

/**
 * ENG-592: a file share, or an SFTP server the Silo Agent reaches, holding a Silo's files: each write a
 * set of statements on the grant actions signs for exactly them (the Silo's own store and folder, or a
 * check), carried out by the agent only in a Silo's own folder (a part named silo_...) beneath what its
 * owner lets it write; reads and listings as the connection's own, through the agent.
 */
function agentStore(deps: RuntimeDeps, caller: Caller, connection: Connection, manifest: Manifest, root: string, grantFor: GrantFor): FilesStore {
  if (connection.agentPoolId === null) {
    throw new AppError('validation', 'this connection is reached through its Silo Agent, and names none', { code: 'silo_files.no_agent' });
  }
  const ctx = contextFor(deps, caller, connection, manifest, 'mutation');
  const share = manifest.protocol.kind === 'file_share';
  const write = async (statements: AgentFileStatement[]): Promise<AgentFileWriteResult[]> => {
    const grant = await deps.services.call(signSiloStoreGrant, {
      body: { connectionId: connection.id, folder: grantFor.folder, ...grantFor.authority, statements: statements.length, payloadSha256: statementsDigest(statements) },
    }, { request: caller.request, correlationId: caller.correlationId, signal: caller.signal });
    // Checked here before it leaves the cell; the agent checks it again.
    if (deps.grantKey !== undefined) {
      verifyExecutionGrant(deps.grantKey, grant, { organisationId: connection.organisationId, connectionId: connection.id, object: 'silo_store', statements });
    }
    const base = {
      organisationId: connection.organisationId, connectionId: connection.id, agentPoolId: connection.agentPoolId!, statements, grant,
      timeoutMs: Math.max(1_000, Math.floor(ctx.deadline - performance.now())), signal: ctx.signal,
    };
    if (share) {
      if (ctx.agent.filesWrite === undefined) throw new AppError('source_unreachable', 'no Silo Agent of the connection\'s pool writes file shares', { code: 'agent.unavailable' });
      return ctx.agent.filesWrite({ ...base, root: fileShareRoot(manifest.transport.baseUrl!) });
    }
    const pinned = ctx.params[SFTP_HOST_KEY_PARAMETER];
    if (pinned === undefined || !HOST_KEY.test(pinned)) {
      throw new AppError('validation', `the connection pins no host key: set ${SFTP_HOST_KEY_PARAMETER} to the server's SHA256 fingerprint`, { code: 'sftp.host_key_missing' });
    }
    if (ctx.agent.sftpWrite === undefined) throw new AppError('source_unreachable', 'no Silo Agent of the connection\'s pool writes to SFTP servers', { code: 'agent.unavailable' });
    const target = sftpTarget(manifest.transport.baseUrl!, ctx.params);
    return ctx.agent.sftpWrite({ ...base, host: target.host, port: target.port, basePath: target.basePath, hostKeySha256: pinned });
  };
  const statement = (kind: AgentFileStatement['kind'], name: string, extra: Partial<AgentFileStatement> = {}): AgentFileStatement =>
    ({ id: randomUUID(), kind, directory: root, name, ...extra });
  const carrying = (bytes: Buffer) => ({ contentBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') });
  const entries = async (): Promise<{ name: string; size: number }[]> => {
    try {
      const out = await ctx.files({ kind: 'list', directory: root });
      return out.kind === 'list' ? out.entries : [];
    } catch (error) {
      // No folder yet: nothing kept.
      if (isAppError(error) && error.category === 'not_found') return [];
      throw error;
    }
  };
  const read = async (path: string, range?: { start: number; end: number }): Promise<Buffer> => {
    try {
      const out = await ctx.files({
        kind: 'read', directory: root, name: flat(path), maxBytes: range === undefined ? SILO_FILE_MAX_BYTES : range.end - range.start + 1, ...(range === undefined ? {} : { range }),
      });
      return out.kind === 'read' ? Buffer.from(out.contentBase64, 'base64') : Buffer.alloc(0);
    } catch (error) {
      if (isAppError(error) && error.category === 'not_found') throw notFound();
      throw error;
    }
  };
  const inParts = async (path: string, bytes: Buffer): Promise<void> => {
    for (let at = 0; at < bytes.length; at += AGENT_PART_BYTES) {
      await write([statement('part', flat(path), { ...carrying(bytes.subarray(at, at + AGENT_PART_BYTES)), offset: at, first: at === 0 })]);
    }
  };
  return {
    kind: share ? 'file_share' : 'sftp',
    async put(path, bytes) {
      if (bytes.length <= AGENT_PART_BYTES) {
        await write([statement('replace', flat(path), carrying(bytes))]);
      } else {
        await inParts(path, bytes);
        await write([statement('commit', flat(path))]);
      }
      return bytes.length;
    },
    get: (path) => read(path),
    getRange: (path, start, end) => read(path, { start, end }),
    async head(path) {
      return (await entries()).find((e) => e.name === flat(path))?.size;
    },
    async delete(path) {
      const out = await write([statement('unlink', flat(path))]);
      return out[0]?.outcome === 'removed';
    },
    async list(prefix, limit) {
      const wanted = flat(prefix);
      return (await entries()).filter((e) => e.name.startsWith(wanted) && !e.name.endsWith('.silo-part')).slice(0, limit).map((e) => unflat(e.name));
    },
    link: async () => { throw noLink(); },
    start: async () => ({ upload: 'agent', partBytes: AGENT_PART_BYTES }),
    async part(path, _upload, part, bytes) {
      await write([statement('part', flat(path), { ...carrying(bytes), offset: (part - 1) * AGENT_PART_BYTES, first: part === 1 })]);
      return null;
    },
    async finish(path) {
      const out = await write([statement('commit', flat(path))]);
      return out[0]?.size ?? 0;
    },
    async abort(path) {
      const out = await write([statement('unlink', `${flat(path)}.silo-part`)]);
      return out[0]?.outcome === 'removed';
    },
  };
}

/** What a write through the agent is authorised by: the Silo and its files folder, or a check of one. */
interface GrantFor { folder: string; authority: { siloId: string } | { checkId: string } }

/** ENG-592: a file share, or SFTP the agent reaches: through the Silo Agent. */
const throughAgent = (manifest: Manifest): boolean =>
  manifest.protocol.kind === 'file_share' || (manifest.protocol.kind === 'sftp' && manifest.transport.viaAgent === true);

function storeOf(deps: RuntimeDeps, caller: Caller, connection: Connection, manifest: Manifest, root: string, grantFor: GrantFor): FilesStore {
  if (manifest.transport.store !== undefined) {
    throw new AppError('validation', 'a Silo\'s files are kept in one of your own systems, never in another Silo', { code: 'silo_files.store_is_silo' });
  }
  if (throughAgent(manifest)) {
    return agentStore(deps, caller, connection, manifest, root, grantFor);
  }
  if (manifest.protocol.kind === 'sftp') return sftpStore(deps, caller, connection, manifest, root);
  if (manifest.protocol.kind === 'rest') return bucketStore(deps, caller, connection, manifest, root);
  throw new AppError('validation', 'files are kept in a bucket, on an SFTP server or on a file share', { code: 'silo_files.not_a_store' });
}

/** The Silo's own folder in the store: its files never meet another Silo's. */
const siloRoot = (folder: string, siloId: string): string => `${folder}/silo_${siloId.replaceAll('-', '').slice(-12)}`;

export async function runSiloFiles(deps: RuntimeDeps, caller: Caller, siloId: string, operation: SiloFileOperation): Promise<SiloFileAnswer> {
  const silo = await inTransaction(deps.databases.pool('control'), caller.request, (db) => siloRepo.findById(db, siloId), { readOnly: true });
  if (silo === undefined) throw new AppError('not_found', 'no such Silo', { code: 'silo.not_found' });
  if (silo.filesConnectionId === null || silo.filesFolder === null) {
    throw new AppError('validation', 'the Silo\'s files are kept in Silo\'s own storage', { code: 'silo_files.not_kept' });
  }
  if (silo.status === 'disabled' && operation.op !== 'list' && operation.op !== 'delete' && operation.op !== 'head') {
    throw new AppError('conflict', 'the Silo is disabled', { code: 'silo_files.silo_disabled' });
  }
  const { connection, manifest } = await load(deps, caller, silo.filesConnectionId, false);
  if (operation.op === 'put' || operation.op === 'put_start' || operation.op === 'put_part' || operation.op === 'put_finish') {
    if (silo.status === 'purging' || silo.status === 'disabled') throw new AppError('conflict', 'the Silo is being purged', { code: 'silo_files.silo_purging' });
    if (!connection.writesEnabled) {
      throw new AppError('forbidden', 'the store\'s connection has not earned writes: its write class has not passed (spec 17.1)', { code: 'write.not_enabled' });
    }
    requireOnSite(deps, manifest, 'files');
  }
  const store = storeOf(deps, caller, connection, manifest, siloRoot(silo.filesFolder, silo.id), { folder: silo.filesFolder, authority: { siloId: silo.id } });
  switch (operation.op) {
    case 'put': {
      const bytes = Buffer.from(operation.contentBase64, 'base64');
      return { op: 'put', bytes: await store.put(operation.path, bytes, operation.contentType) };
    }
    case 'get': return { op: 'get', contentBase64: (await store.get(operation.path)).toString('base64') };
    case 'get_range': return { op: 'get_range', contentBase64: (await store.getRange(operation.path, operation.start, operation.end)).toString('base64') };
    case 'head': return { op: 'head', bytes: (await store.head(operation.path)) ?? null };
    case 'delete': return { op: 'delete', removed: await store.delete(operation.path) };
    case 'list': return { op: 'list', paths: await store.list(operation.prefix, operation.limit) };
    case 'link': return { op: 'link', ...await store.link(operation.path, operation.seconds) };
    case 'put_start': return { op: 'put_start', ...await store.start(operation.path, operation.contentType) };
    case 'put_part': return { op: 'put_part', receipt: await store.part(operation.path, operation.upload, operation.part, Buffer.from(operation.contentBase64, 'base64')) };
    case 'put_finish': return { op: 'put_finish', bytes: await store.finish(operation.path, operation.upload, operation.parts, operation.contentType) };
    case 'put_abort': return { op: 'put_abort', abandoned: await store.abort(operation.path, operation.upload) };
  }
}

/**
 * A bucket connection's own files, for a load into the Data Silo (ENG-688): the whole bucket, read only. The caller has
 * checked the person may read the connection; the request goes out as any read of it does.
 */
export async function readConnectionBucket(deps: RuntimeDeps, caller: Caller, connectionId: string, operation: BucketOperation): Promise<BucketAnswer> {
  const { connection, manifest } = await load(deps, caller, connectionId, false);
  if (manifest.transport.store !== undefined || throughAgent(manifest) || manifest.protocol.kind !== 'rest') {
    throw new AppError('validation', 'files are loaded from a bucket connection: S3, Azure Blob Storage or Google Cloud Storage', { code: 'bucket.not_a_bucket' });
  }
  const store = bucketStore(deps, caller, connection, manifest, '', true);
  switch (operation.op) {
    case 'list': return { op: 'list', files: (await store.entries!(operation.prefix, operation.limit)).map((f) => ({ path: f.path, bytes: f.size })) };
    case 'head': return { op: 'head', bytes: (await store.head(operation.path)) ?? null };
    case 'get_range': return { op: 'get_range', contentBase64: (await store.getRange(operation.path, operation.start, operation.end)).toString('base64') };
  }
}

type CheckStep = { step: FilesCheckStep; ok: boolean; problem: string | null; code: string | null };

/** What the system said, in words for the person. */
function problemOf(error: unknown): { problem: string; code: string } {
  if (error instanceof SourceError) {
    const said: Record<string, string> = {
      auth: 'the system refused Silo\'s login, or the login may not do this there',
      not_found: 'the folder or bucket was not found',
      validation: 'the system refused the request',
      conflict: 'the system refused it as a conflict',
      bounds: 'the system refused it as too large',
      rate_limit: 'the system asked Silo to slow down',
      upstream: 'the system did not answer',
    };
    return { problem: said[error.meaning] ?? 'the system refused it', code: error.code };
  }
  if (isAppError(error)) return { problem: error.message, code: error.code };
  return { problem: 'something went wrong', code: 'silo_files.failed' };
}

/**
 * Before a Silo's files are kept in a store, as the person choosing it: a live connection that has
 * earned writes and keeps files; then a scratch file put in the folder, read back, found by
 * listing and removed. A failed step stops the check, and the scratch file is removed if it was put.
 */
export async function checkSiloFiles(deps: RuntimeDeps, caller: Caller, input: { connectionId: string; folder: string })
  : Promise<{ ok: boolean; store: 'bucket' | 'sftp' | 'file_share' | null; steps: CheckStep[] }> {
  let store: FilesStore;
  try {
    const { connection, manifest } = await load(deps, caller, input.connectionId, false);
    if (connection.status !== 'active') throw new AppError('conflict', `the connection is ${connection.status}, not active`, { code: 'connection.not_active' });
    if (!connection.writesEnabled) throw new AppError('forbidden', 'the connection has not earned writes: run its write tests first', { code: 'write.not_enabled' });
    requireOnSite(deps, manifest, 'files');
    // A Silo-named folder of its own, as a Silo's files are kept in (the agent writes nowhere else).
    store = storeOf(deps, caller, connection, manifest, `${input.folder}/silo_check`, { folder: input.folder, authority: { checkId: randomUUID() } });
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { ok: false, store: null, steps: [{ step: 'connection', ok: false, ...problemOf(error) }] };
  }
  const steps: CheckStep[] = [{ step: 'connection', ok: true, problem: null, code: null }];
  const name = `silo_check_${randomBytes(8).toString('hex')}`;
  const content = Buffer.from(`Silo store check ${name}`, 'utf8');
  let put = false;
  const attempt = async (step: FilesCheckStep, work: () => Promise<void>): Promise<boolean> => {
    try {
      await work();
      steps.push({ step, ok: true, problem: null, code: null });
      return true;
    } catch (error) {
      steps.push({ step, ok: false, ...problemOf(error) });
      return false;
    }
  };
  const ok = await attempt('put_file', async () => {
    await store.put(name, content, 'text/plain');
    put = true;
  })
    && await attempt('read_back', async () => {
      if (!(await store.get(name)).equals(content)) throw new AppError('integrity', 'the file read back is not the file put', { code: 'silo_files.read_back_differs' });
    })
    && await attempt('list', async () => {
      if (!(await store.list(name, 10)).includes(name)) {
        throw new AppError('integrity', 'the file put is not found by listing the folder: the connection must filter its file listing by a name prefix', {
          code: 'silo_files.list_misses',
        });
      }
    })
    && await attempt('remove_file', async () => {
      if (!await store.delete(name)) throw new AppError('integrity', 'the file put was not there to remove', { code: 'silo_files.remove_missed' });
      put = false;
    });
  if (put) await store.delete(name).catch(() => false);
  return { ok, store: store.kind, steps };
}

/** D326, stage 3: a Silo's lake for a read in this service: its row files listed and read, as the Silo's files are. */
export function lakeFilesOf(deps: RuntimeDeps, caller: Omit<Caller, 'caller'>, siloId: string): { list(prefix: string): Promise<string[]>; get(path: string): Promise<Buffer> } {
  const here = { ...caller, caller: 'connect-runtime' as const };
  return {
    async list(prefix) {
      const out = await runSiloFiles(deps, here, siloId, { op: 'list', prefix, limit: 10_000 });
      return out.op === 'list' ? out.paths : [];
    },
    async get(path) {
      const out = await runSiloFiles(deps, here, siloId, { op: 'get', path });
      return out.op === 'get' ? Buffer.from(out.contentBase64, 'base64') : Buffer.alloc(0);
    },
  };
}
