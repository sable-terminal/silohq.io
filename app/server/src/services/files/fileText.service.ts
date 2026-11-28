// Files by their text (D313). siloes-import holds each document's text beside its Silo file and its
// blind index; Files decides who may open what. A search asks siloes-import which Silo files hold
// the query's terms (identifiers only), keeps the entries this person may open (their own upload,
// one shared with them to download, or an item of a media set they may see; every marking on it
// held, now), and asks for the passages of those alone; siloes-import checks the Silo is open and
// its markings held again. What matched but may not be opened is never counted or named.
//
// A file's whole text is opened as the file is: the same checks as downloading it, recorded as
// opened (file_opened, text: true).

import { matchFileTexts, readFileText, readFileTextPassages } from '../../contracts/siloes/fileText.contract.ts';
import type { FileTextHit } from '../../contracts/files/fileText.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { File } from '../../models/files/index.model.ts';
import { fileMarkingRepo, fileRepo, mediaItemRepo, mediaSetRepo } from '../../repos/files/index.repo.ts';
import { scopeMembershipRepo } from '../../repos/iam/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { fileNotFound, memberOf, recordEvent, satisfiesAll, type Actor, type Context, type FilesDeps } from './deps.service.ts';
import { heldOn, itemNotFound, liveItem, reachable as reachableSet } from './media.service.ts';

const call = (actor: Actor, ctx: Context) => ({ request: actor.request, correlationId: ctx.correlationId });

/** Files whose text holds the query's terms, that this person may open, with their best passages. */
export async function searchFileText(deps: FilesDeps, ctx: Context, query: { q: string; match: 'all' | 'most'; limit: number }) {
  const actor = await memberOf(deps, ctx);
  const matched = await deps.services.call(matchFileTexts, { body: { query: query.q, match: query.match } }, call(actor, ctx));
  const empty = { results: [] as FileTextHit[], terms: matched.terms, rehashing: matched.rehashing };
  if (matched.siloFileIds.length === 0) return empty;
  const pool = deps.databases.pool('control');

  // The entries of those files, and how this person reaches each: as a file of theirs or shared to download, or through a media set.
  const reach = await inTransaction(pool, actor.request, async (db) => {
    const entries = await fileRepo.listAvailableForSiloFiles(db, matched.siloFileIds);
    const ids = entries.map((e) => e.id);
    const scopePaths = await scopeMembershipRepo.activeScopePaths(db, actor.membershipId);
    const visible = new Map((await fileRepo.listVisible(db, { membershipId: actor.membershipId, scopePaths, which: 'all', fileIds: ids, limit: ids.length || 1 }))
      .map((r) => [r.id, r.access]));
    const items = await mediaItemRepo.listLiveForFiles(db, ids);
    const sets = new Map((await mediaSetRepo.listByIds(db, [...new Set(items.map((i) => i.mediaSetId))], items.length || 1)).map((s) => [s.id, s]));
    const viaSet = new Map<string, { mediaSetId: string; mediaItemId: string }>();
    for (const item of items) {
      if (viaSet.has(item.fileId)) continue;
      const set = sets.get(item.mediaSetId);
      if (set !== undefined && await heldOn(db, set, actor) !== undefined) viaSet.set(item.fileId, { mediaSetId: set.id, mediaItemId: item.id });
    }
    const labels = await fileMarkingRepo.labelsFor(db, ids);
    return { entries, visible, viaSet, labels };
  }, { readOnly: true });

  // In the order found; opened as a download would be (viewing a shared file is not opening it).
  const bySilo = new Map(reach.entries.map((e) => [e.siloFileId!, e]));
  const held = new Map<string, boolean>();
  const holds = async (markingIds: string[]) => {
    for (const id of markingIds) if (!held.has(id)) held.set(id, await satisfiesAll(deps, ctx, [id]));
    return markingIds.every((id) => held.get(id) === true);
  };
  const open: { entry: File; via: { mediaSetId: string; mediaItemId: string } | null; markings: { id: string; name: string }[] }[] = [];
  for (const siloFileId of matched.siloFileIds) {
    if (open.length >= query.limit) break;
    const entry = bySilo.get(siloFileId);
    if (entry === undefined) continue;
    const access = reach.visible.get(entry.id);
    const via = access === 'owner' || access === 'download' ? null : reach.viaSet.get(entry.id);
    if (via === undefined) continue;
    const markings = reach.labels.filter((l) => l.fileId === entry.id).map((l) => ({ id: l.id, name: l.name }));
    if (!await holds(markings.map((m) => m.id))) continue;
    open.push({ entry, via, markings });
  }
  if (open.length === 0) return empty;
  const passages = await deps.services.call(readFileTextPassages, {
    body: { siloFileIds: open.map((o) => o.entry.siloFileId!), query: query.q, perFile: 2, match: query.match },
  }, call(actor, ctx));
  const found = new Map(passages.files.map((f) => [f.siloFileId, f]));
  const results: FileTextHit[] = [];
  for (const o of open) {
    const text = found.get(o.entry.siloFileId!);
    if (text === undefined) continue;
    results.push({
      fileId: o.entry.id, name: o.entry.name, contentType: o.entry.contentType, markings: o.markings,
      mediaSetId: o.via?.mediaSetId ?? null, mediaItemId: o.via?.mediaItemId ?? null, format: text.format, method: text.method, passages: text.passages,
    });
  }
  await inTransaction(pool, actor.request, (db) => recordEvent(db, actor, ctx.correlationId, {
    event: 'files_searched', resource: null, detail: { terms: matched.terms, results: results.length, match: query.match },
  }));
  return { results, terms: matched.terms, rehashing: matched.rehashing };
}

/** The text of an upload this person may open, checked as opening it is, and recorded as opened. */
async function textOf(deps: FilesDeps, ctx: Context, actor: Actor, file: File, markingIds: string[], window: { from: number; count: number },
  refused: (reason: string) => Promise<never>, mediaSetId?: string) {
  if (!await satisfiesAll(deps, ctx, markingIds)) return refused('marking_unsatisfied');
  if (file.kind !== 'upload' || file.siloFileId === null) throw new AppError('validation', 'an export has no text to read', { code: 'files.text_for_uploads' });
  let out;
  try {
    out = await deps.services.call(readFileText, { params: { siloFileId: file.siloFileId }, query: window }, call(actor, ctx));
  } catch (error) {
    if (isAppError(error) && (error.category === 'forbidden' || error.category === 'not_found')) return refused('silo_access');
    throw error;
  }
  if (out.status === 'done') {
    await inTransaction(deps.databases.pool('control'), actor.request, (db) => recordEvent(db, actor, ctx.correlationId, {
      event: 'file_opened', resource: { type: 'file', id: file.id }, subjectMembershipId: file.createdBy,
      detail: { text: true, pages: out.pages.length, ...(mediaSetId === undefined ? {} : { media_set_id: mediaSetId }) },
    }));
  }
  return out;
}

const refuser = (deps: FilesDeps, ctx: Context, actor: Actor, file: File, extra: Record<string, string> = {}) => async (reason: string): Promise<never> => {
  await inTransaction(deps.databases.pool('control'), actor.request, (db) => recordEvent(db, actor, ctx.correlationId, {
    event: 'file_download_refused', resource: { type: 'file', id: file.id }, subjectMembershipId: file.createdBy, detail: { reason, text: true, ...extra },
  }));
  throw new AppError('forbidden', 'you cannot open this file', { code: 'files.cannot_open', details: { reason } });
};

/** A file's text by page: its creator, or a share to download; every marking held. */
export async function getFileText(deps: FilesDeps, ctx: Context, fileId: string, window: { from: number; count: number }) {
  const actor = await memberOf(deps, ctx);
  const found = await inTransaction(deps.databases.pool('control'), actor.request, async (db) => {
    const scopePaths = await scopeMembershipRepo.activeScopePaths(db, actor.membershipId);
    const [row] = await fileRepo.listVisible(db, { membershipId: actor.membershipId, scopePaths, which: 'all', fileId, limit: 1 });
    return row === undefined ? undefined : { row, markings: (await fileMarkingRepo.labelsFor(db, [fileId])).map((m) => m.id) };
  }, { readOnly: true });
  if (found === undefined) throw fileNotFound();
  const refused = refuser(deps, ctx, actor, found.row);
  if (found.row.access === 'view') return refused('view_only');
  return textOf(deps, ctx, actor, found.row, found.markings, window, refused);
}

/** A media item's text by page: for a person who may see its set; every marking held. */
export async function getMediaItemText(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string, window: { from: number; count: number }) {
  const actor = await memberOf(deps, ctx);
  await reachableSet(deps, actor, mediaSetId);
  const found = await inTransaction(deps.databases.pool('control'), actor.request, async (db) => {
    const live = await liveItem(db, mediaSetId, itemId);
    return live === undefined ? undefined : { file: live.file, markings: (await fileMarkingRepo.labelsFor(db, [live.file.id])).map((m) => m.id) };
  }, { readOnly: true });
  if (found === undefined) throw itemNotFound();
  return textOf(deps, ctx, actor, found.file, found.markings, window, refuser(deps, ctx, actor, found.file, { media_set_id: mediaSetId }), mediaSetId);
}
