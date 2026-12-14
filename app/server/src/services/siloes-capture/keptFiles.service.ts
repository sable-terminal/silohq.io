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
/** Above this a kept Silo's file is written in parts, and read in ranges where one reply cannot carry it. */
const ONE_REQUEST_BYTES = 32 * 1024 * 1024;
/** A range read of a large file: well inside one reply. */
const RANGE_BYTES = 16 * 1024 * 1024;
/** What says a file was too large to read in one reply: the reply's bound, or the store's own. */
const TOO_LARGE = new Set(['bound.response_bytes', 'sftp.file_too_large', 'storage.too_large']);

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
    if (body.length <= ONE_REQUEST_BYTES) {
      answer(await run(p, { op: 'put', path: pathOf(p), contentType, contentBase64: body.toString('base64') }), 'put');
      return;
    }
    const upload = await parted(p, contentType);
    try {
      for (let at = 0; at < body.length; at += upload.partBytes) await upload.send(body.subarray(at, at + upload.partBytes));
      await upload.finish();
    } catch (error) {
      await upload.abort();
      throw error;
    }
  };
  /** A file written in parts: begun, each part sent in order, finished with the parts' receipts or abandoned. */
  const parted = async (p: Parsed, contentType: string) => {
    const path = pathOf(p);
    const started = answer(await run(p, { op: 'put_start', path, contentType }), 'put_start');
    const parts: { part: number; receipt: string | null }[] = [];
    return {
      partBytes: Math.min(started.partBytes, ONE_REQUEST_BYTES),
      async send(chunk: Buffer) {
        const part = parts.length + 1;
        const sent = answer(await run(p, { op: 'put_part', path, upload: started.upload, part, contentBase64: chunk.toString('base64') }), 'put_part');
        parts.push({ part, receipt: sent.receipt });
      },
      async finish() {
        answer(await run(p, { op: 'put_finish', path, upload: started.upload, contentType, parts }), 'put_finish');
      },
      async abort() {
        await run(p, { op: 'put_abort', path, upload: started.upload }).catch(() => undefined);
      },
    };
  };
  /** A file too large for one reply, read in ranges. */
  const ranged = async (p: Parsed): Promise<Buffer> => {
    const size = answer(await run(p, { op: 'head', path: pathOf(p) }), 'head').bytes;
    if (size === null) throw new AppError('not_found', 'object not found', { code: 'storage.not_found' });
    const chunks: Buffer[] = [];
    for (let start = 0; start < size; start += RANGE_BYTES) {
      const end = Math.min(size, start + RANGE_BYTES) - 1;
      chunks.push(Buffer.from(answer(await run(p, { op: 'get_range', path: pathOf(p), start, end }), 'get_range').contentBase64, 'base64'));
    }
    return Buffer.concat(chunks);
  };
  const store: ObjectStore = {
    async put(bucket, key, body, contentType) {
      const p = await routed(bucket, key);
      return p === undefined ? inner.put(bucket, key, body, contentType) : put(p, body, contentType);
    },
    async openUpload(bucket, key, contentType): Promise<ObjectUpload> {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.openUpload(bucket, key, contentType);
      // Held until it is larger than one request takes, then sent in parts as it comes.
      let held: Buffer[] = [];
      let heldBytes = 0;
      let bytes = 0;
      let upload: Awaited<ReturnType<typeof parted>> | undefined;
      const drain = async (all: boolean) => {
        const joined = Buffer.concat(held);
        let at = 0;
        while (joined.length - at >= upload!.partBytes || (all && at < joined.length)) {
          await upload!.send(joined.subarray(at, at + upload!.partBytes));
          at += upload!.partBytes;
        }
        held = at >= joined.length ? [] : [joined.subarray(at)];
        heldBytes = joined.length - Math.min(at, joined.length);
      };
      return {
        async write(chunk) {
          bytes += chunk.length;
          held.push(chunk);
          heldBytes += chunk.length;
          if (upload === undefined && heldBytes > ONE_REQUEST_BYTES) upload = await parted(p, contentType);
          if (upload !== undefined) await drain(false);
        },
        async finish() {
          if (upload === undefined) {
            await put(p, Buffer.concat(held), contentType);
          } else {
            await drain(true);
            await upload.finish();
          }
          return { bytes };
        },
        async abort() {
          held = [];
          await upload?.abort();
        },
      };
    },
    async get(bucket, key) {
      const p = await routed(bucket, key);
      if (p === undefined) return inner.get(bucket, key);
      try {
        return Buffer.from(answer(await run(p, { op: 'get', path: pathOf(p) }), 'get').contentBase64, 'base64');
      } catch (error) {
        // Too large for one reply: read in ranges.
        if (!TOO_LARGE.has(String((error as { code?: unknown }).code))) throw error;
        return ranged(p);
      }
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
