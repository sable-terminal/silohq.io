// Recordings' transcripts (D318): an audio or video file stored in an import Silo has its sound
// transcribed by the import worker, as a document has its text read (fileText.service.ts), and the
// transcript is kept and indexed the same way, so Files search, passages, Ask and clause comparison
// treat a recording as they treat a document.
//
// The recording is never read whole: its audio is cut into overlapping pieces as the cell's
// transcription route asks (utils/audioChunks.util.ts, reading the object a block at a time), each
// piece sent through the model gateway, and the pieces' timed segments merged so each word is kept
// once (utils/transcript.util.ts). Sending a recording to a model is the extraction carve-out (spec
// 62.5): only in an import Silo whose carve-out was acknowledged (checked here first, and by the
// gateway on every piece). It is charged to the person who stored it, a token per started ten
// minutes, before the first piece is sent; a file no person stored is not charged, as a document's
// extraction is not.

import { charge } from '../../contracts/metering/charge.contract.ts';
import { transcribeAudio, transcriptionRoute } from '../../contracts/model-gateway/transcription.contract.ts';
import type { ObjectKey } from '../../infra/objectStorage.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { FileText, SiloFile } from '../../models/siloes/index.model.ts';
import { fileTextRepo, siloRepo } from '../../repos/siloes/index.repo.ts';
import { AudioError, openAudio, type AudioReader } from '../../utils/audioChunks.util.ts';
import { isAppError } from '../../utils/errors.util.ts';
import { createTranscriptMerger, transcriptPages, type TranscriptPage } from '../../utils/transcript.util.ts';
import { MEDIA_HEAD_BYTES, mediaFacts } from './mediaFacts.service.ts';
import type { TextDeps } from './fileText.service.ts';

/** The characters a transcript keeps (as a document's text: 2,000,000). */
const MAX_CHARS = 2_000_000;
/** How long a claimed text is held while its pieces are sent: renewed after each. */
const LEASE_MS = 15 * 60_000;

export interface Transcript {
  format: 'audio' | 'video';
  pages: TranscriptPage[];
  truncated: boolean;
  durationMs: number;
  language: string | null;
}

/** Whether a file's first bytes say it is a recording (audio, or video with its sound). */
export function isRecording(head: Buffer): boolean {
  const kind = mediaFacts(head.subarray(0, MEDIA_HEAD_BYTES))?.kind;
  return kind === 'audio' || kind === 'video';
}

/** Whether a stored file is a recording, by its first bytes, read from the store. */
export async function storedRecording(deps: TextDeps, file: SiloFile): Promise<boolean> {
  const size = Number(file.sizeBytes);
  if (size === 0) return false;
  return isRecording(await deps.store.getRange('siloes', file.objectStoreKey as ObjectKey, 0, Math.min(size, MEDIA_HEAD_BYTES) - 1));
}

/**
 * A recording's transcript, or why there is none (a failure code kept on the text). A failure of
 * something other than the recording (the gateway, metering, the store) is thrown, to be tried again.
 */
export async function transcribeFile(deps: TextDeps, file: SiloFile, text: FileText, correlationId: string): Promise<Transcript | { failure: string }> {
  const organisationId = file.organisationId;
  const request = { organisationId };
  const route = await deps.services.call(transcriptionRoute, {}, { request, correlationId });
  if (!route.configured) return { failure: 'transcription.not_configured' };
  const silo = await inTransaction(deps.databases.pool('control'), request, (db) => siloRepo.findById(db, file.siloId), { readOnly: true });
  if (silo === undefined || silo.kind !== 'import' || silo.carveoutAcknowledgedAt === null) return { failure: 'transcription.not_enabled' };

  const key = file.objectStoreKey as ObjectKey;
  let reader: AudioReader;
  try {
    reader = await openAudio({
      size: Number(file.sizeBytes),
      read: (pos, length) => deps.store.getRange('siloes', key, pos, pos + length - 1),
    }, { chunkMs: route.chunkMs, overlapMs: route.overlapMs, maxChunkBytes: route.maxChunkBytes });
  } catch (error) {
    if (error instanceof AudioError) return { failure: `transcription.${error.reason}` };
    throw error;
  }
  try {
    const { info } = reader;
    if (!route.codecs.includes(info.codec)) return { failure: 'transcription.codec' };
    if (info.durationMs > deps.maxRecordingMs) return { failure: 'transcription.too_long' };

    // Charged before anything is sent, once per file (a retry is the same charge).
    if (text.requestedBy !== null) {
      try {
        await deps.services.call(charge, { body: { operation: 'transcription', correlationId: file.id, siloFileId: file.id, durationMs: Math.max(1, info.durationMs) } },
          { request: { organisationId, membershipId: text.requestedBy }, correlationId, idempotencyKey: `transcribe-${file.id.replaceAll('-', '')}` });
      } catch (error) {
        if (isAppError(error) && (error.category === 'bounds' || error.category === 'forbidden')) return { failure: 'charge.refused' };
        throw error;
      }
    }

    const merger = createTranscriptMerger();
    let language: string | null = null;
    try {
      for await (const piece of reader.chunks()) {
        const reply = await deps.services.call(transcribeAudio, {
          body: {
            siloId: file.siloId, fileId: file.id, startMs: piece.startMs, durationMs: piece.durationMs,
            audio: { mediaType: piece.mediaType, contentBase64: piece.data.toString('base64') },
          },
        }, { request, correlationId });
        merger.add({ startMs: piece.startMs, durationMs: piece.durationMs, segments: reply.segments });
        language ??= reply.language !== null && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(reply.language) ? reply.language : null;
        // Still this worker's: the lease runs on while pieces are sent.
        await inTransaction(deps.databases.pool('control'), request, (db) => fileTextRepo.update(db, { organisationId, siloFileId: file.id }, {
          leaseExpiresAt: new Date(deps.now() + LEASE_MS).toISOString(),
        }));
      }
    } catch (error) {
      if (error instanceof AudioError) return { failure: `transcription.${error.reason}` };
      if (isAppError(error) && error.code === 'model.extraction_not_enabled') return { failure: 'transcription.not_enabled' };
      throw error;
    }

    let pages = transcriptPages(merger.finish());
    let truncated = false;
    let chars = 0;
    const kept: TranscriptPage[] = [];
    for (const p of pages) {
      if (chars + p.text.length > MAX_CHARS) { truncated = true; break; }
      kept.push(p);
      chars += p.text.length;
    }
    pages = kept;
    return { format: info.hasVideo ? 'video' : 'audio', pages, truncated, durationMs: Math.max(1, info.durationMs), language };
  } finally {
    await reader.close();
  }
}
