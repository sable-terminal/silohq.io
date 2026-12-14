// D326 stage 2: the Silo object store, with the files of a Silo kept in the organisation's own
// bucket or SFTP server sent there (docs/siloCapabilityProgramme.doc.md, "D326").
//
// Every service that holds a Silo's files addresses them by their object keys, as before:
// org/<org>/silo/<Silo>/<path> (an Import Silo's files, texts, rasters, plans, models) or
// org/<org>/series/<Silo>/<path> (a series Silo's files). For a Silo whose files are kept in the
// organisation's own store, this store sends those keys there, through connect-runtime
// (contracts/connect-runtime/siloFiles.contract.ts); every other key, and every other bucket, goes
// to Silo's own storage. A drop object (org/<org>/silo/<Silo>/drop/...) is a transfer landing,
// removed once received: it stays in Silo's storage, where an upload can be signed for it.
//
// Where a Silo's files are kept is chosen when it is made and never changes, so it is looked up
// once a Silo. A file kept in the organisation's own store is opened by a link its store signs,
// where its connection says how (files.link: the credential service signs it, the login never
// leaves); otherwise it opens in the reply.

import { randomUUID } from 'node:crypto';
import { runSiloFiles, SILO_FILE_REPLY_BYTES, type SiloFileAnswer, type SiloFileOperation } from '../../contracts/connect-runtime/siloFiles.contract.ts';
import type { Bucket, ObjectKey, ObjectStore, ObjectUpload } from '../../infra/objectStorage.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';

/** A Silo's file operation on the organisation's own store. */
export type RunSiloFiles = (organisationId: string, siloId: string, operation: SiloFileOperation) => Promise<SiloFileAnswer>;

/** Through connect-runtime, for every service but connect-runtime itself. */
export const remoteSiloFiles = (services: ServiceClient): RunSiloFiles => (organisationId, siloId, operation) =>
  services.call(runSiloFiles, { params: { siloId }, body: { operation } },
    { request: { organisationId }, correlationId: randomUUID(), maxResponseBytes: SILO_FILE_REPLY_BYTES });

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SILO_KEY = new RegExp(`^org/(${UUID})/(silo|series)/(${UUID})(?:/(.*))?$`);
/** The largest file written in pieces (openUpload) for a kept Silo: as large as one kept file. */
const MAX_BUFFERED = 48 * 1024 * 1024;

interface Parsed { organisationId: string; family: 'silo' | 'series'; siloId: string; rest: string }

function parse(key: string): Parsed | undefined {
  const m = SILO_KEY.exec(key);
  if (m === null) return undefined;
  return { organisationId: m[1]!, family: m[2] as 'silo' | 'series', siloId: m[3]!, rest: m[4] ?? '' };
}

/** A key's path within its Silo: a series Silo's under series/, so the two families never meet. */
const pathOf = (p: Parsed): string => (p.family === 'series' ? (p.rest === '' ? 'series' : `series/${p.rest}`) : p.rest);
const keyOf = (p: Parsed, path: string): ObjectKey =>
  `org/${p.organisationId}/${p.family}/${p.siloId}/${p.family === 'series' ? path.replace(/^series\/?/, '') : path}` as ObjectKey;
/** A transfer landing, removed once received: kept in Silo's storage. */
const isDrop = (p: Parsed): boolean => p.family === 'silo' && (p.rest === 'drop' || p.rest.startsWith('drop/'));

export function keptFilesStore(inner: ObjectStore, deps: { databases: Databases; run: RunSiloFiles }): ObjectStore {
  const kept = new Map<string, boolean>();
  /** Whether the key is a kept Silo's own file, looked up once a Silo (where its files are kept never changes). */
  const routed = async (bucket: Bucket, key: string): Promise<Parsed | undefined> => {
    if (bucket !== 'siloes') return undefined;
    const p = parse(key);
    if (p === undefined || isDrop(p)) return undefined;
    let isKept = kept.get(p.siloId);
    if (isKept === undefined) {
      const silo = await inTransaction(deps.databases.pool('control'), { organisationId: p.organisationId }, (db) => siloRepo.findById(db, p.siloId), { readOnly: true });
      if (silo === undefined) return undefined;
      isKept = silo.filesConnectionId !== null;
      kept.set(p.siloId, isKept);
    }
    return isKept ? p : undefined;
  };
  const run = (p: Parsed, operation: SiloFileOperation) => deps.run(p.organisationId, p.siloId, operation);
  const answer = <K extends SiloFileAnswer['op']>(out: SiloFileAnswer, op: K): Extract<SiloFileAnswer, { op: K }> => {
    if (out.op !== op) throw new AppError('integrity', 'the store answered another operation', { code: 'silo_files.answer_mismatch' });
    return out as Extract<SiloFileAnswer, { op: K }>;
  };
  const put = async (p: Parsed, body: Buffer, contentType: string): Promise<void> => {
    if (p.rest === '') throw new TypeError('a kept Silo\'s file is named within the Silo');
    answer(await run(p, { op: 'put', path: pathOf(p), contentType, contentBase64: body.toString('base64') }), 'put');
  };
  const store: ObjectStore = {
    async put(bucket, key, body, contentType) {
      const p = await routed(bucket, key);
      return p === undefined ? inner.put(bucket, key, body, contentType) : put(p, body, contentType);
    },
    async openUpload(bucket, key, contentType): Promise<ObjectUpload> {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.openUpload(bucket, key, contentType);
      // Written whole when finished: the organisation's store takes a file in one request.
      const chunks: Buffer[] = [];
      let bytes = 0;
      return {
        async write(chunk) {
          bytes += chunk.length;
          if (bytes > MAX_BUFFERED) throw new AppError('bounds', 'a file kept in your own store is at most 48 MiB', { code: 'silo_files.too_large', details: { limit: MAX_BUFFERED } });
          chunks.push(chunk);
        },
        async finish() {
          await put(p, Buffer.concat(chunks), contentType);
          return { bytes };
        },
        async abort() {
          chunks.length = 0;
        },
      };
    },
    async get(bucket, key) {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.get(bucket, key);
      return Buffer.from(answer(await run(p, { op: 'get', path: pathOf(p) }), 'get').contentBase64, 'base64');
    },
    async getRange(bucket, key, start, end) {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.getRange(bucket, key, start, end);
      return Buffer.from(answer(await run(p, { op: 'get_range', path: pathOf(p), start, end }), 'get_range').contentBase64, 'base64');
    },
    async head(bucket, key) {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.head(bucket, key);
      const bytes = answer(await run(p, { op: 'head', path: pathOf(p) }), 'head').bytes;
      return bytes === null ? undefined : { bytes, contentType: undefined };
    },
    async delete(bucket, key) {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.delete(bucket, key);
      answer(await run(p, { op: 'delete', path: pathOf(p) }), 'delete');
    },
    async purge(bucket, key) {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.purge(bucket, key);
      // The organisation's store keeps no versions Silo can reach: the file goes, as its store removes things.
      return { versions: answer(await run(p, { op: 'delete', path: pathOf(p) }), 'delete').removed ? 1 : 0 };
    },
    async list(bucket, prefix, limit) {
      const p = await routed(bucket, prefix);
      if (p === undefined) return inner.list(bucket, prefix, limit);
      // A kept Silo's files; and, for the whole of an Import Silo, any transfer still landing in Silo's storage.
      const own = p.family === 'silo' && p.rest === '' ? await inner.list(bucket, prefix, limit) : [];
      const theirs = answer(await run(p, { op: 'list', prefix: pathOf(p), limit }), 'list').paths;
      return [...own, ...theirs.map((path) => keyOf(p, path))].slice(0, limit);
    },
  };
  if (inner.signUpload !== undefined) {
    const sign = inner.signUpload.bind(inner);
    store.signUpload = async (bucket, key, options) => {
      if (await routed(bucket, key) !== undefined) {
        throw new AppError('unavailable', 'a file kept in your own store is sent through the API', { code: 'import.signed_upload_unavailable' });
      }
      return sign(bucket, key, options);
    };
  }
  // A kept file's link is signed by its store, where its connection says how (files.link); otherwise it opens in the reply.
  const signOwn = inner.signRead?.bind(inner);
  store.signRead = async (bucket, key, expiresInSeconds) => {
    const p = await routed(bucket, key);
    if (p === undefined) {
      if (signOwn === undefined) throw new AppError('unavailable', 'this cell\'s storage does not sign reads', { code: 'import.signed_read_unavailable' });
      return signOwn(bucket, key, expiresInSeconds);
    }
    try {
      const out = answer(await run(p, { op: 'link', path: pathOf(p), seconds: Math.max(60, expiresInSeconds) }), 'link');
      return { url: out.url, expiresAt: out.expiresAt };
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'silo_files.no_link') throw error;
      throw new AppError('unavailable', 'a file kept in your own store is opened in the reply: its store signs no links', { code: 'import.signed_read_unavailable' });
    }
  };
  return store;
}
