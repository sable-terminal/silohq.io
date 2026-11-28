// A recording's audio in pieces a speech model takes (D318): the audio track of an audio or video
// file, cut at packet boundaries into pieces of a set length that overlap a little, each a small
// file of its own (AAC in M4A, Opus or Vorbis in Ogg, FLAC, PCM in WAV, MP3 frames as they are).
// Nothing is decoded or re-encoded: the speech endpoint decodes each piece itself.
//
// Why pieces: a speech endpoint takes a bounded request (Speech-to-Text's synchronous recognize a
// minute and 10 MB; a self-hosted server what it is configured for), and a long recording sent
// whole would outlive any call's timeout. Why overlap: a cut may fall inside a word, which the next
// piece then holds whole (transcript.util.ts keeps each word once).
//
// The recording is never read whole: the worker asks for the blocks it needs (an MP4's index, then
// its audio), which the caller reads from wherever the file is kept (the object store's range
// reads). The work runs in a worker thread (audioChunksWorker.util.ts), the demuxer compiled to
// WebAssembly, so a recording that would never finish costs that thread: one silent past the
// timeout is stopped.

import { Worker } from 'node:worker_threads';
import type { AudioFailure, AudioInfo, ChunkMediaType, FromWorker, SplitJob, ToWorker } from './audioChunksWorker.util.ts';

export type { AudioInfo, ChunkMediaType } from './audioChunksWorker.util.ts';

export type AudioErrorReason = AudioFailure | 'timeout';

export class AudioError extends Error {
  readonly reason: AudioErrorReason;

  constructor(reason: AudioErrorReason, message: string) {
    super(message);
    this.name = 'AudioError';
    this.reason = reason;
  }
}

export interface AudioSource {
  size: number;
  /** Up to length bytes from pos (fewer at the end of the file). */
  read(pos: number, length: number): Promise<Buffer>;
}

export interface AudioChunk {
  index: number;
  /** Where the piece starts in the recording. */
  startMs: number;
  durationMs: number;
  mediaType: ChunkMediaType;
  data: Buffer;
}

export interface SplitOptions {
  chunkMs: number;
  overlapMs: number;
  maxChunkBytes: number;
  /** How long the worker may go without a word while it is waited on (default 60 s). */
  timeoutMs?: number | undefined;
}

export interface AudioReader {
  info: AudioInfo;
  /** The pieces in order, each read only once the one before it has been taken. */
  chunks(): AsyncGenerator<AudioChunk>;
  close(): Promise<void>;
}

/** The recording opened: its audio's facts as its header gives them, and its pieces on asking. */
export async function openAudio(source: AudioSource, options: SplitOptions): Promise<AudioReader> {
  if (!(options.chunkMs > 0) || options.overlapMs < 0 || options.overlapMs * 2 >= options.chunkMs) {
    throw new RangeError('a piece is longer than twice its overlap');
  }
  // Packets are budgeted below the bound, leaving room for each piece's container (an M4A's index
  // grows with its packets); a piece that still passes it is refused, never sent to be refused.
  const packetBytes = Math.max(1024, Math.floor(options.maxChunkBytes * 0.95) - 16 * 1024);
  const job: SplitJob = { size: source.size, chunkMs: options.chunkMs, overlapMs: options.overlapMs, maxChunkBytes: packetBytes, maxPieceBytes: options.maxChunkBytes };
  const timeoutMs = options.timeoutMs ?? 60_000;
  const worker = new Worker(new URL('./audioChunksWorker.util.ts', import.meta.url), {
    workerData: job,
    resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 },
    // libav.js writes FFmpeg's own warnings: dropped, never logged (they may name a stream's tags).
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();

  // Messages from the worker, waited on one at a time; reads are answered as they come.
  const inbox: FromWorker[] = [];
  let waiting: ((m: FromWorker) => void) | undefined;
  let failed: AudioError | undefined;
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  const fail = (error: AudioError) => {
    failed ??= error;
    void worker.terminate();
    const w = waiting;
    waiting = undefined;
    w?.({ type: 'error', reason: error.reason === 'timeout' ? 'unreadable' : error.reason, message: error.message });
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => fail(new AudioError('timeout', `the recording was not read within ${timeoutMs} ms`)), timeoutMs);
  };
  const send = (m: ToWorker, transfer: ArrayBuffer[] = []) => worker.postMessage(m, transfer);
  worker.on('message', (m: FromWorker) => {
    if (m.type === 'read') {
      // The read is the caller's time, not the worker's.
      clearTimeout(timer);
      const length = Math.max(0, Math.min(m.length, source.size - m.pos));
      const reading = m.pos >= source.size ? Promise.resolve(null) : source.read(m.pos, length);
      reading.then((data) => {
        if (closed || failed !== undefined) return;
        const bytes = data === null ? null : new Uint8Array(data).buffer;
        send({ type: 'data', pos: m.pos, data: bytes }, bytes === null ? [] : [bytes]);
        arm();
      }, (error: unknown) => fail(new AudioError('unreadable', `the recording could not be read from its store: ${error instanceof Error ? error.message : 'unknown'}`)));
      return;
    }
    const w = waiting;
    if (w !== undefined) { waiting = undefined; w(m); } else inbox.push(m);
  });
  worker.on('error', (e: Error) => fail(new AudioError('unreadable', (e as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY'
    ? 'the recording needed more memory than its reader has' : 'the recording\'s reader stopped')));
  worker.on('exit', () => { if (!closed) fail(new AudioError('unreadable', 'the recording\'s reader stopped')); });

  const receive = (): Promise<FromWorker> => {
    if (failed !== undefined) return Promise.reject(failed);
    const queued = inbox.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    arm();
    return new Promise<FromWorker>((resolve) => { waiting = resolve; }).then((m) => {
      clearTimeout(timer);
      if (failed !== undefined) throw failed;
      return m;
    });
  };
  const close = async () => {
    closed = true;
    clearTimeout(timer);
    await worker.terminate();
  };

  const first = await receive().catch(async (error: unknown) => { await close(); throw error; });
  if (first.type === 'error') { await close(); throw new AudioError(first.reason, first.message); }
  if (first.type !== 'info') { await close(); throw new AudioError('unreadable', 'the recording\'s reader answered out of turn'); }

  return {
    info: first.info,
    close,
    async *chunks() {
      try {
        for (;;) {
          send({ type: 'next' });
          const m = await receive();
          if (m.type === 'end') return;
          if (m.type === 'error') throw new AudioError(m.reason, m.message);
          if (m.type !== 'chunk') throw new AudioError('unreadable', 'the recording\'s reader answered out of turn');
          yield { index: m.chunk.index, startMs: m.chunk.startMs, durationMs: m.chunk.durationMs, mediaType: m.chunk.mediaType, data: Buffer.from(m.chunk.data) };
        }
      } finally {
        await close();
      }
    },
  };
}

/** A recording held in memory as a source (tests, and files small enough to have been read whole). */
export const bufferSource = (bytes: Buffer): AudioSource => ({
  size: bytes.length,
  read: async (pos, length) => bytes.subarray(pos, pos + length),
});
