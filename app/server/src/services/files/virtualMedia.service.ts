// Virtual media sets (D312; contracts/files/media.contract.ts): a media set over a connection's
// object that lists files (a large bucket, a drive's folder), its items read where they sit and
// never copied. Listing and opening run under the caller's own access to the connection: sharing
// the set shares what it is, never a reach into the source. A file opens through the object's
// content request, at most 25 MB in one reply. The listing helpers are shared with media set
// syncs (mediaSync.service.ts), which read the same sources.

import { readConnectionFiles } from '../../contracts/connect-runtime/files.contract.ts';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { manifestSchema } from '../../contracts/connect/manifest.contract.ts';
import { MEDIA_SYNC_MAX_FILE_BYTES } from '../../contracts/files/mediaSync.contract.ts';
import type { MediaKind } from '../../contracts/files/media.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { memberOf, recordEvent, type Context, type FilesDeps } from './deps.service.ts';
import { reachable } from './media.service.ts';

/** Whoever the request acts for holds the connection now. */
export async function holds(deps: FilesDeps, ctx: Context, connectionId: string): Promise<boolean> {
  const answer = await deps.services.call(resolveAccess, { body: { connections: [connectionId] } }, { request: ctx.request, correlationId: ctx.correlationId });
  return answer.decision === 'allow' && (answer.connections.find((c) => c.id === connectionId)?.access ?? 'none') !== 'none';
}

/** A file as a sync sees it: its key in its source (a name in a folder, an identifier in a listing), what it is called, its size, time and the provider's checksum. */
export interface Listed { key: string; name: string; size: number; modifiedAt: string; checksum: string | null }

export const listFolder = async (deps: FilesDeps, ctx: Context, connectionId: string, folder: string): Promise<Listed[]> => {
  const out = await deps.services.call(readConnectionFiles, { body: { connectionId, operation: { kind: 'list', directory: folder } } },
    { request: ctx.request, correlationId: ctx.correlationId });
  if (out.kind !== 'list') throw new AppError('integrity', 'a listing came back as something else', { code: 'files.media_sync_listing' });
  return out.entries.map((e) => ({ key: e.name, name: e.name, size: e.size, modifiedAt: e.modifiedAt, checksum: null }));
};

/** D312: a REST object that lists files, read as any object is; its manifest's files block names the fields. */
export const listObject = async (deps: FilesDeps, ctx: Context, connectionId: string, object: string): Promise<Listed[]> => {
  const out = await deps.services.call(readObject, { body: { connectionId, reason: 'query', step: { object } } }, { request: ctx.request, correlationId: ctx.correlationId });
  const files = await filesBlockOf(deps, ctx, connectionId, object);
  const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  return out.rows.flatMap((r) => {
    const key = text(r[files.identifier]);
    const name = text(r[files.name]);
    const size = Number(r[files.size]);
    if (key === '' || name === '' || !Number.isFinite(size) || size < 0) return [];
    return [{ key, name: name.slice(0, 255), size, modifiedAt: text(r[files.modifiedAt]).slice(0, 40) || '-', checksum: files.checksum === undefined || text(r[files.checksum]) === '' ? null : text(r[files.checksum]).slice(0, 200) }];
  });
};

/** The object's files block and identifier field, from the manifest the connection runs. */
export async function filesBlockOf(deps: FilesDeps, ctx: Context, connectionId: string, object: string) {
  const manifest = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const connection = await connectionRepo.findById(db, connectionId);
    const row = connection === undefined ? undefined : await connectorManifestRepo.findById(db, connection.manifestId);
    return row === undefined ? undefined : manifestSchema.parse(row.document);
  }, { readOnly: true });
  const found = manifest?.objects.find((o) => o.name === object);
  if (found?.files === undefined) throw new AppError('validation', 'that object does not list files', { code: 'files.object_not_files' });
  return { ...found.files, identifier: found.identifier[0]! };
}


/** What a file is, from its name alone: a virtual item is not read to list it. */
const BY_EXTENSION: Record<string, { kind: MediaKind; contentType: string }> = {
  jpg: { kind: 'image', contentType: 'image/jpeg' }, jpeg: { kind: 'image', contentType: 'image/jpeg' }, png: { kind: 'image', contentType: 'image/png' },
  gif: { kind: 'image', contentType: 'image/gif' }, webp: { kind: 'image', contentType: 'image/webp' }, tif: { kind: 'raster', contentType: 'image/tiff' },
  tiff: { kind: 'raster', contentType: 'image/tiff' }, ntf: { kind: 'raster', contentType: 'application/vnd.nitf' }, nitf: { kind: 'raster', contentType: 'application/vnd.nitf' }, heic: { kind: 'image', contentType: 'image/heic' },
  mp4: { kind: 'video', contentType: 'video/mp4' }, mov: { kind: 'video', contentType: 'video/quicktime' }, webm: { kind: 'video', contentType: 'video/webm' },
  mp3: { kind: 'audio', contentType: 'audio/mpeg' }, wav: { kind: 'audio', contentType: 'audio/wav' }, flac: { kind: 'audio', contentType: 'audio/flac' },
  m4a: { kind: 'audio', contentType: 'audio/mp4' }, ogg: { kind: 'audio', contentType: 'audio/ogg' }, pdf: { kind: 'document', contentType: 'application/pdf' },
};
export const guessOf = (name: string) => BY_EXTENSION[name.split('.').at(-1)?.toLowerCase() ?? ''];

/** A listing the caller reads now, refused where they do not hold the connection or the object lists no files. */
export async function readListing(deps: FilesDeps, ctx: Context, connectionId: string, object: string, _probe?: number): Promise<Listed[]> {
  if (!await holds(deps, ctx, connectionId)) throw new AppError('forbidden', 'you do not hold that connection', { code: 'files.media_source_connection' });
  return listObject(deps, ctx, connectionId, object);
}

async function virtualSet(deps: FilesDeps, ctx: Context, mediaSetId: string) {
  const actor = await memberOf(deps, ctx);
  const { set } = await reachable(deps, actor, mediaSetId);
  if (set.sourceConnectionId === null || set.sourceObject === null) {
    throw new AppError('conflict', 'this media set keeps its items in a Silo: list them as items', { code: 'files.media_set_not_virtual' });
  }
  return { actor, set, connectionId: set.sourceConnectionId, object: set.sourceObject };
}

export async function listVirtualMediaItems(deps: FilesDeps, ctx: Context, mediaSetId: string, query: { offset: number; limit: number }) {
  const { connectionId, object } = await virtualSet(deps, ctx, mediaSetId);
  const listed = (await readListing(deps, ctx, connectionId, object)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.key < b.key ? -1 : 1));
  const page = listed.slice(query.offset, query.offset + query.limit);
  return {
    items: page.map((f) => ({ ref: f.key, name: f.name, sizeBytes: f.size, modifiedAt: f.modifiedAt, kind: guessOf(f.name)?.kind ?? null, contentType: guessOf(f.name)?.contentType ?? null })),
    total: listed.length, next: query.offset + query.limit < listed.length ? query.offset + query.limit : null,
  };
}

export async function openVirtualMediaItem(deps: FilesDeps, ctx: Context, mediaSetId: string, ref: string) {
  const { actor, set, connectionId, object } = await virtualSet(deps, ctx, mediaSetId);
  if (!await holds(deps, ctx, connectionId)) throw new AppError('forbidden', 'you do not hold the connection this set reads', { code: 'files.media_source_connection' });
  const read = await deps.services.call(readConnectionFiles, {
    body: { connectionId, operation: { kind: 'content', object, identifier: ref, maxBytes: MEDIA_SYNC_MAX_FILE_BYTES } },
  }, { request: ctx.request, correlationId: ctx.correlationId });
  if (read.kind !== 'read') throw new AppError('integrity', 'a file came back as something else', { code: 'files.media_source_read' });
  await inTransaction(deps.databases.pool('control'), actor.request, (db) => recordEvent(db, actor, ctx.correlationId, {
    event: 'media_virtual_item_opened', resource: { type: 'media_set', id: set.id }, detail: { bytes: read.size },
  }));
  // The listing's name says what it is; its bytes are served as what the name says, or as bytes.
  const listed = (await listObject(deps, ctx, connectionId, object)).find((f) => f.key === ref);
  return { kind: 'content' as const, contentType: (listed === undefined ? undefined : guessOf(listed.name)?.contentType) ?? 'application/octet-stream', content: read.contentBase64 };
}
