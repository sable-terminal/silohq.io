// Files' text (D313). A document stored in a Silo (uploaded, synced or attached through Files, or
// imported as a document) has its text read once it is stored, never while the upload waits (a
// recording's text is its transcript, D318: transcription.service.ts): the
// import worker claims texts across organisations (siloes.claim_file_texts, leased) and reads each
// with documentText.util.ts, OCR by the cell's own engine (infra/ocr.infra.ts) for scans and
// images. The text is kept as JSON beside the file (fileTextKey: the Silo's prefix, so the file's
// protection, retention, markings and purge), never in the database.
//
// Search is by a blind index: each distinct term of the text (documentTerms.util.ts), hashed by the
// credential service under the organisation's HMAC key (purpose document_term), the first 16
// bytes kept. A query's terms are hashed the same way; a file matches when it holds them all.
// After the key rotates, a search marks texts hashed under the older key to be hashed again from
// their kept text (no second extraction) and says how many are waiting.
//
// Reading passages or a file's text back is for a person Files has decided may open the file:
// here the Silo open and every marking on it held, now (as opening the file is). A file the
// caller may not open is left out of passages, never named in a refusal.

import { hashForEntityGraph, MAX_ENTITY_HASH_VALUES } from '../../contracts/credential/entityHash.contract.ts';
import { FILE_TEXT_CHARS_PER_READ, FILE_TEXT_MATCH_LIMIT, type PassageView } from '../../contracts/siloes/fileText.contract.ts';
import type { ObjectKey } from '../../infra/objectStorage.infra.ts';
import type { OcrEngine } from '../../infra/ocr.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { SiloFile } from '../../models/siloes/index.model.ts';
import { fileTextRepo, fileTextTermRepo, siloFileRepo } from '../../repos/siloes/index.repo.ts';
import { DocumentTextError, extractText, sniffDocument, type DocFormat, type DocumentText } from '../../utils/documentText.util.ts';
import { passagesOf, questionTerms, queryTerms, termsOf } from '../../utils/documentTerms.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { fileTextKey, loadSilo, open, person, requireSiloes, type Context } from '../siloes-capture/deps.service.ts';
import { clearedForSilo, type ImportDeps } from './import.service.ts';
import { isRecording, storedRecording, transcribeFile } from './transcription.service.ts';

export type TextDeps = ImportDeps & { ocr?: OcrEngine | undefined; maxRecordingMs: number };

/** Distinct terms one file's index keeps. */
export const MAX_TERMS = 50_000;
/** Texts one pass of the worker reads. */
const PASS = 5;
/** Tries before a text that fails for want of something other than its own bytes is given up on. */
const TRIES = 3;

/** A page of kept text; a transcript's pages are timed (D318). */
type KeptPage = DocumentText['pages'][number] & { startMs?: number; endMs?: number; segments?: { startMs: number; endMs: number; text: string }[] };

/** The text as kept beside its file. */
interface KeptText {
  v: 1;
  format: DocFormat | 'audio' | 'video';
  method: DocumentText['method'] | 'transcription';
  ocrConfidence: number | null;
  truncated: boolean;
  pages: KeptPage[];
  /** D318: a recording's length and the language heard. */
  durationMs?: number | undefined;
  language?: string | null | undefined;
}

/**
 * Whether a file just stored has its text read: a document Silo reads text from, kept as it came
 * (uploaded, synced or attached) or read as a document by a definition, or a recording whose sound
 * is transcribed (D318); never a spreadsheet whose rows an import loads, a model or a plan.
 */
export function readsText(file: Pick<SiloFile, 'contentClass' | 'filename'>, bytes: Buffer, stored: boolean): boolean {
  if (file.contentClass === 'asset_model' || file.contentClass === 'site_plan') return false;
  if (!stored && file.contentClass === 'tabular') return false;
  return sniffDocument(bytes, file.filename) !== undefined || isRecording(bytes);
}

/** Queued in the transaction that records the file: the worker reads it once the file is there. */
export async function queueFileText(db: Queryable, file: Pick<SiloFile, 'organisationId' | 'siloId' | 'id'>, requestedBy?: string | undefined): Promise<void> {
  await fileTextRepo.insert(db, { organisationId: file.organisationId, siloId: file.siloId, siloFileId: file.id, requestedBy: requestedBy ?? null });
}

/** Terms hashed under the organisation's key now, 16 bytes each, all under one key version. */
async function hashTerms(deps: TextDeps, request: Context['request'], correlationId: string, terms: readonly string[]): Promise<{ keyVersionId: string; hashes: Buffer[] }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const hashes: Buffer[] = [];
    const versions = new Set<string>();
    for (let i = 0; i < terms.length; i += MAX_ENTITY_HASH_VALUES) {
      const out = await deps.services.call(hashForEntityGraph, { body: { purpose: 'document_term', values: terms.slice(i, i + MAX_ENTITY_HASH_VALUES) } }, { request, correlationId });
      versions.add(out.keyVersionId);
      for (const h of out.hashes) hashes.push(Buffer.from(h.slice(0, 32), 'hex'));
    }
    // The key rotated between two batches: hashed again, all under the new one.
    if (versions.size === 1) return { keyVersionId: [...versions][0]!, hashes };
  }
  throw new AppError('conflict', 'the organisation\'s key changed while terms were hashed', { code: 'import.text_key_changed', retryable: true });
}

/** One pass of the worker: texts due across organisations, each read in turn. */
export async function readDueTexts(deps: TextDeps, correlationId: string): Promise<number> {
  const claimed = await inTransaction(deps.databases.pool('control'), {}, (db) => fileTextRepo.claim(db, PASS, new Date(deps.now()).toISOString()));
  for (const c of claimed) {
    await readOneText(deps, c.organisationId, c.siloFileId, correlationId).catch((error: unknown) =>
      deps.logger.failure('a file\'s text could not be read; it is tried again', error, { event: 'import.text_failed', organisationId: c.organisationId }));
  }
  return claimed.length;
}

/** A file's text read (or its kept text hashed again), kept beside it and indexed; or why it cannot be. */
export async function readOneText(deps: TextDeps, organisationId: string, siloFileId: string, correlationId: string): Promise<void> {
  const pool = deps.databases.pool('control');
  const request = { organisationId };
  const found = await inTransaction(pool, request, async (db) => ({
    text: await fileTextRepo.findByKey(db, { organisationId, siloFileId }), file: await siloFileRepo.findById(db, siloFileId),
  }), { readOnly: true });
  if (found.text === undefined || found.file === undefined) return;
  const { text, file } = found;
  const fail = (failure: string) => inTransaction(pool, request, (db) =>
    fileTextRepo.update(db, { organisationId, siloFileId }, { status: 'failed', failure, leaseExpiresAt: null }));
  if (file.status === 'purged') {
    await inTransaction(pool, request, (db) => fileTextRepo.removeForFiles(db, [siloFileId]));
    return;
  }
  const key = fileTextKey(organisationId, file.siloId, file.id);
  let kept: KeptText;
  if (text.status === 'reindex') {
    kept = JSON.parse((await deps.store.get('siloes', key)).toString('utf8')) as KeptText;
  } else if (await storedRecording(deps, file)) {
    // D318: a recording's text is its transcript.
    let transcript: Awaited<ReturnType<typeof transcribeFile>>;
    try {
      transcript = await transcribeFile(deps, file, text, correlationId);
    } catch (error) {
      if (text.attempts >= TRIES) {
        deps.logger.failure('a recording could not be transcribed after its tries', error, { event: 'import.text_given_up', organisationId });
        return void await fail('transcription.error');
      }
      throw error;
    }
    if ('failure' in transcript) return void await fail(transcript.failure);
    kept = {
      v: 1, format: transcript.format, method: 'transcription', ocrConfidence: null, truncated: transcript.truncated, pages: transcript.pages,
      durationMs: transcript.durationMs, language: transcript.language,
    };
    await deps.store.put('siloes', key, Buffer.from(JSON.stringify(kept)), 'application/json');
  } else {
    let doc: DocumentText;
    try {
      doc = await extractText(await deps.store.get('siloes', file.objectStoreKey as ObjectKey), file.filename, { ocr: deps.ocr?.read });
    } catch (error) {
      if (error instanceof DocumentTextError) return void await fail(error.reason);
      // The OCR timing out or refusing the image is the image's; anything else is tried again, a few times.
      if (isAppError(error) && (error.code === 'ocr.timeout' || error.code === 'ocr.unreadable')) return void await fail(error.code);
      if (text.attempts >= TRIES) {
        deps.logger.failure('a file\'s text could not be read after its tries', error, { event: 'import.text_given_up', organisationId });
        return void await fail('extraction.error');
      }
      throw error;
    }
    kept = { v: 1, format: doc.format, method: doc.method, ocrConfidence: doc.ocrConfidence, truncated: doc.truncated, pages: doc.pages };
    await deps.store.put('siloes', key, Buffer.from(JSON.stringify(kept)), 'application/json');
  }
  const whole = kept.pages.map((p) => p.text).join('\n\n');
  const { terms, truncated } = termsOf(whole, MAX_TERMS);
  const hashed = terms.length === 0 ? undefined : await hashTerms(deps, request, correlationId, terms);
  const stillThere = await inTransaction(pool, request, async (db) => {
    // Locked: a purge removing the row waits, or has already removed it (and then the text just kept goes too).
    if (await fileTextRepo.findForUpdate(db, siloFileId) === undefined) return false;
    await fileTextTermRepo.replaceForFile(db, organisationId, siloFileId, hashed?.hashes ?? []);
    await fileTextRepo.update(db, { organisationId, siloFileId }, {
      status: 'done', textKey: key, format: kept.format, method: kept.method, pages: kept.pages.length, chars: whole.length, truncated: kept.truncated,
      ocrConfidence: kept.ocrConfidence, terms: terms.length, termsTruncated: truncated, keyVersionId: hashed?.keyVersionId ?? null, failure: null,
      extractedAt: new Date(deps.now()).toISOString(), leaseExpiresAt: null, durationMs: kept.durationMs === undefined ? null : String(kept.durationMs),
      language: kept.language ?? null,
    });
    return true;
  });
  if (!stillThere) await deps.store.purge('siloes', key);
}

/** Files whose text holds every term of the query: identifiers only, for Files to narrow to what the person may open. */
export async function matchFileTexts(deps: TextDeps, ctx: Context, query: string, match: 'all' | 'most' = 'all'): Promise<{ siloFileIds: string[]; terms: number; rehashing: number }> {
  await requireSiloes(deps, ctx);
  const terms = match === 'all' ? queryTerms(query) : questionTerms(query);
  if (terms.length === 0) return { siloFileIds: [], terms: 0, rehashing: 0 };
  const hashed = await hashTerms(deps, ctx.request, ctx.correlationId, terms);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await fileTextRepo.rehashOlderThan(db, hashed.keyVersionId);
    return {
      siloFileIds: await fileTextTermRepo.filesMatching(db, hashed.hashes, hashed.keyVersionId, FILE_TEXT_MATCH_LIMIT,
        match === 'all' ? terms.length : Math.ceil(terms.length / 2)),
      terms: terms.length, rehashing: await fileTextRepo.countRehashing(db),
    };
  });
}

/** The Silos of these files the caller may read now (open, every marking held), each decided once. */
async function readableSilos(deps: TextDeps, ctx: Context, siloIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const siloId of new Set(siloIds)) {
    try {
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => open(await loadSilo(db, siloId)), { readOnly: true });
      await clearedForSilo(deps, ctx, siloId);
      out.add(siloId);
    } catch (error) {
      if (!isAppError(error) || !['forbidden', 'not_found', 'conflict'].includes(error.category)) throw error;
    }
  }
  return out;
}

const keptAt = async (deps: TextDeps, key: string): Promise<KeptText> => JSON.parse((await deps.store.get('siloes', key as ObjectKey)).toString('utf8')) as KeptText;

/** The best passages of each file the caller may read, for a query. */
export async function readFileTextPassages(deps: TextDeps, ctx: Context, input: { siloFileIds: string[]; query: string; perFile: number; match?: 'all' | 'most' | undefined }) {
  await requireSiloes(deps, ctx);
  person(ctx);
  const terms = input.match === 'most' ? questionTerms(input.query) : queryTerms(input.query);
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const files = new Map((await siloFileRepo.listByIds(db, input.siloFileIds)).map((f) => [f.id, f]));
    return (await fileTextRepo.listForFiles(db, input.siloFileIds))
      .filter((t) => t.status === 'done' && files.get(t.siloFileId)?.status !== 'purged' && files.has(t.siloFileId));
  }, { readOnly: true });
  const readable = await readableSilos(deps, ctx, rows.map((r) => r.siloId));
  const out: { siloFileId: string; format: KeptText['format']; method: KeptText['method']; passages: PassageView[] }[] = [];
  for (const id of input.siloFileIds) {
    const row = rows.find((r) => r.siloFileId === id);
    if (row === undefined || !readable.has(row.siloId)) continue;
    const kept = await keptAt(deps, row.textKey!);
    out.push({ siloFileId: id, format: kept.format, method: kept.method, passages: terms.length === 0 ? [] : passagesOf(kept.pages, terms, { perFile: input.perFile }) });
  }
  return { files: out };
}

/** A file's text by page, for a person who may open the file now; where it stands while it is read. */
export async function readFileText(deps: TextDeps, ctx: Context, siloFileId: string, window: { from: number; count: number }) {
  await requireSiloes(deps, ctx);
  person(ctx);
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const file = await siloFileRepo.findById(db, siloFileId);
    if (file === undefined || file.status === 'purged') return undefined;
    open(await loadSilo(db, file.siloId));
    return { file, text: await fileTextRepo.findByKey(db, { organisationId: file.organisationId, siloFileId }) };
  }, { readOnly: true });
  if (found === undefined) throw new AppError('not_found', 'no such file in a Silo', { code: 'import.file_not_found' });
  await clearedForSilo(deps, ctx, found.file.siloId);
  const empty = { failure: null, format: null, method: null, ocrConfidence: null, truncated: false, pageCount: 0, pages: [], next: null, durationMs: null, language: null };
  const t = found.text;
  if (t === undefined) return { status: 'none' as const, ...empty };
  if (t.status === 'failed') return { status: 'failed' as const, ...empty, failure: t.failure };
  if (t.status === 'pending' || t.textKey === null) return { status: 'pending' as const, ...empty };
  const kept = await keptAt(deps, t.textKey);
  const pages: KeptText['pages'] = [];
  let chars = 0;
  let truncated = kept.truncated;
  for (const p of kept.pages.filter((x) => x.n >= window.from).slice(0, window.count)) {
    if (pages.length > 0 && chars + p.text.length > FILE_TEXT_CHARS_PER_READ) break;
    // One page past the bound alone is cut to it.
    const text = p.text.length > FILE_TEXT_CHARS_PER_READ ? p.text.slice(0, FILE_TEXT_CHARS_PER_READ) : p.text;
    if (text.length < p.text.length) truncated = true;
    pages.push({ ...p, text });
    chars += text.length;
  }
  const last = pages.at(-1)?.n;
  return {
    status: 'done' as const, failure: null, format: kept.format, method: kept.method, ocrConfidence: kept.ocrConfidence, truncated,
    pageCount: kept.pages.length, pages, next: last !== undefined && last < kept.pages.length ? last + 1 : null,
    durationMs: kept.durationMs ?? null, language: kept.language ?? null,
  };
}
