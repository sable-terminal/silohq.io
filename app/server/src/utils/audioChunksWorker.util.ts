// The audio splitter's worker thread (D318): one recording, read through the parent in blocks (it
// holds the object store), its audio cut into pieces the parent asks for one at a time. See
// audioChunks.util.ts for what a piece is and why.
//
// Containers and codecs are read by libav.js (FFmpeg's libavformat and libavcodec compiled to
// WebAssembly; @libav.js/variant-webcodecs 6.11.9, LGPL-2.1, used unmodified): MP4, MOV and M4A,
// Matroska and WebM, Ogg, FLAC and WAV. Nothing is decoded: each piece is the recording's own
// packets in a container of their own (AAC in M4A, Opus or Vorbis in Ogg, FLAC, PCM in WAV), so
// no audio is re-encoded and none is lost. An MP3 file is cut here at its frame boundaries (this
// build of libav.js has no MP3 demuxer), each piece its frames as they are.
//
// Protocol: the worker posts { read } for bytes it needs and the parent answers { data }; it posts
// { info } once it has read the recording's header, then waits for { next } before each piece,
// answering { chunk } or { end }; { error } ends it with a reason.

import { parentPort, workerData } from 'node:worker_threads';

export interface SplitJob {
  size: number;
  chunkMs: number;
  overlapMs: number;
  /** The packets one piece holds at most, in bytes. */
  maxChunkBytes: number;
  /** A piece in its container at most, in bytes. */
  maxPieceBytes: number;
}

const checkedPiece = (data: ArrayBuffer, job: SplitJob): ArrayBuffer => {
  if (data.byteLength > job.maxPieceBytes) throw new Failure('bounds', `a piece of the recording came to more than ${job.maxPieceBytes} bytes`);
  return data;
};

export type AudioFailure = 'format' | 'no_audio' | 'codec' | 'bounds' | 'unreadable';

export interface AudioInfo {
  /** The container, by its first bytes: mp4 (MP4, MOV, M4A, 3GP), matroska (and WebM), ogg, flac, wav or mp3. */
  container: string;
  /** The audio codec as FFmpeg names it (aac, opus, vorbis, flac, pcm_s16le, mp3). */
  codec: string;
  sampleRate: number;
  channels: number;
  /** The recording's length, as its header gives it or as its packets add up to. */
  durationMs: number;
  /** A video track beside the audio (only the audio is read). */
  hasVideo: boolean;
}

export interface ChunkOut {
  index: number;
  /** Where the piece starts in the recording. */
  startMs: number;
  durationMs: number;
  mediaType: ChunkMediaType;
  data: ArrayBuffer;
}

export type ChunkMediaType = 'audio/mp4' | 'audio/ogg' | 'audio/flac' | 'audio/wav' | 'audio/mpeg';

export type ToWorker = { type: 'data'; pos: number; data: ArrayBuffer | null } | { type: 'next' };
export type FromWorker =
  | { type: 'read'; pos: number; length: number }
  | { type: 'info'; info: AudioInfo }
  | { type: 'chunk'; chunk: ChunkOut }
  | { type: 'end' }
  | { type: 'error'; reason: AudioFailure; message: string };

/** The container each codec's pieces are put in. A codec not listed is not cut. */
export const MUXERS: Readonly<Record<string, { format: string; mediaType: ChunkMediaType }>> = {
  aac: { format: 'ipod', mediaType: 'audio/mp4' },
  alac: { format: 'ipod', mediaType: 'audio/mp4' },
  opus: { format: 'ogg', mediaType: 'audio/ogg' },
  vorbis: { format: 'ogg', mediaType: 'audio/ogg' },
  flac: { format: 'flac', mediaType: 'audio/flac' },
  pcm_s16le: { format: 'wav', mediaType: 'audio/wav' },
  pcm_s24le: { format: 'wav', mediaType: 'audio/wav' },
  pcm_s32le: { format: 'wav', mediaType: 'audio/wav' },
  pcm_f32le: { format: 'wav', mediaType: 'audio/wav' },
  pcm_u8: { format: 'wav', mediaType: 'audio/wav' },
  pcm_mulaw: { format: 'wav', mediaType: 'audio/wav' },
  pcm_alaw: { format: 'wav', mediaType: 'audio/wav' },
};

class Failure extends Error {
  readonly reason: AudioFailure;

  constructor(reason: AudioFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

// ----------------------------------------------------------------------------- the parent's bytes

const BLOCK = 1 << 20;
const pendingReads = new Map<number, (data: Buffer | null) => void>();
const nextWaiters: (() => void)[] = [];
let blockSink: ((pos: number, data: Buffer | null) => void) | undefined;

const post = (m: FromWorker, transfer: ArrayBuffer[] = []): void => parentPort!.postMessage(m, transfer);

parentPort?.on('message', (m: ToWorker) => {
  if (m.type === 'next') { nextWaiters.shift()?.(); return; }
  const data = m.data === null ? null : Buffer.from(m.data);
  const waiter = pendingReads.get(m.pos);
  if (waiter !== undefined) { pendingReads.delete(m.pos); waiter(data); return; }
  blockSink?.(m.pos, data);
});

/** Bytes from the recording (fewer at its end; null past it). */
function read(pos: number, length: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    pendingReads.set(pos, resolve);
    post({ type: 'read', pos, length });
  });
}

const askedForNext = (): Promise<void> => new Promise((resolve) => nextWaiters.push(resolve));

// ----------------------------------------------------------------------------- windowing

interface Unit {
  /** Seconds from the start of the recording. */
  t: number;
  dur: number;
  size: number;
}

/**
 * Units (packets or frames) into pieces: a piece holds the units starting within chunk seconds of
 * its first (priming before zero counted from zero), or fewer where the bytes would pass the bound;
 * the next starts with every unit sounding in the overlap seconds before the unit that ended it, so
 * a word cut at the edge of one is whole in the next. Pulled a piece at a time: units are read only
 * as far as the piece asked for.
 */
export async function* windows<U extends Unit>(units: AsyncIterable<U> | Iterable<U>, chunkS: number, overlapS: number, maxBytes: number): AsyncGenerator<U[]> {
  let pending: U[] = [];
  let bytes = 0;
  for await (const u of units) {
    if (u.size > maxBytes) throw new Failure('bounds', `one packet of the recording is larger than a piece may be (${maxBytes} bytes)`);
    if (pending.length > 0 && (u.t >= Math.max(0, pending[0]!.t) + chunkS || bytes + u.size > maxBytes)) {
      yield pending;
      let next = u.t - overlapS;
      // Always forward: a piece cut short by its bytes may hold less than the overlap.
      if (next <= pending[0]!.t) next = u.t;
      const first = pending[0]!;
      // Every unit sounding in the overlap, so it is never shorter than asked (units are whole: it may be longer).
      pending = pending.filter((p) => p !== first && p.t + p.dur > next);
      bytes = pending.reduce((n, p) => n + p.size, 0);
    }
    pending.push(u);
    bytes += u.size;
  }
  if (pending.length > 0) yield pending;
}

const span = (units: readonly Unit[]) => {
  const first = Math.max(0, units[0]!.t);
  const last = units.at(-1)!;
  return { startMs: Math.round(first * 1000), durationMs: Math.max(1, Math.round((last.t + last.dur - first) * 1000)) };
};

// ----------------------------------------------------------------------------- MP3, by its frames

const MP3_KBPS: Record<'1' | '2', number[]> = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES: Record<number, number[]> = { 3: [44_100, 48_000, 32_000], 2: [22_050, 24_000, 16_000], 0: [11_025, 12_000, 8_000] };

/** An MPEG audio layer III frame header at a position: its size, sample rate and samples. */
export function mp3Frame(b: Buffer, at: number): { size: number; rate: number; samples: number; channels: number } | undefined {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1]! & 0xe0) !== 0xe0) return undefined;
  const version = (b[at + 1]! >> 3) & 3;
  const layer = (b[at + 1]! >> 1) & 3;
  if (version === 1 || layer !== 1) return undefined;
  const kbps = MP3_KBPS[version === 3 ? '1' : '2'][(b[at + 2]! >> 4) & 15];
  const rate = MP3_RATES[version]![(b[at + 2]! >> 2) & 3];
  if (kbps === undefined || kbps === 0 || rate === undefined) return undefined;
  const padding = (b[at + 2]! >> 1) & 1;
  const mpeg1 = version === 3;
  const size = Math.floor(((mpeg1 ? 144 : 72) * kbps * 1000) / rate) + padding;
  return { size, rate, samples: mpeg1 ? 1152 : 576, channels: ((b[at + 3]! >> 6) & 3) === 3 ? 1 : 2 };
}

/** Whether a file starts as MP3: an ID3v2 tag, or two frames one after the other. */
export function isMp3(head: Buffer): boolean {
  if (head.toString('latin1', 0, 3) === 'ID3') return true;
  const first = mp3Frame(head, 0);
  return first !== undefined && mp3Frame(head, first.size) !== undefined;
}

interface Frame extends Unit { offset: number }

async function mp3Frames(size: number): Promise<{ frames: Frame[]; rate: number; channels: number }> {
  let buffer: Buffer = Buffer.alloc(0);
  let bufferAt = 0;
  // A byte range of the file, read through the parent a block at a time.
  const bytesAt = async (pos: number, length: number): Promise<Buffer> => {
    if (pos < bufferAt || pos + length > bufferAt + buffer.length) {
      const got = await read(pos, Math.max(length, BLOCK));
      buffer = got ?? Buffer.alloc(0);
      bufferAt = pos;
    }
    return buffer.subarray(pos - bufferAt, pos - bufferAt + length);
  };
  let at = 0;
  const head = await bytesAt(0, 10);
  if (head.toString('latin1', 0, 3) === 'ID3' && head.length >= 10) {
    const tag = ((head[6]! & 0x7f) << 21) | ((head[7]! & 0x7f) << 14) | ((head[8]! & 0x7f) << 7) | (head[9]! & 0x7f);
    at = 10 + tag + ((head[5]! & 0x10) !== 0 ? 10 : 0);
  }
  const frames: Frame[] = [];
  let samples = 0;
  let rate = 0;
  let channels = 0;
  let lost = 0;
  while (at + 4 <= size) {
    const header = mp3Frame(await bytesAt(at, 4), 0);
    if (header === undefined || at + header.size > size) {
      // Junk between frames (or a trailing tag): look for the next frame, a bounded distance on.
      if (++lost > 64 * 1024) break;
      at++;
      continue;
    }
    lost = 0;
    if (rate === 0) { rate = header.rate; channels = header.channels; }
    frames.push({ offset: at, size: header.size, t: samples / rate, dur: header.samples / header.rate });
    samples += header.samples * (rate / header.rate);
    at += header.size;
  }
  if (frames.length === 0) throw new Failure('unreadable', 'the MP3 file holds no frames');
  return { frames, rate, channels };
}

async function splitMp3(job: SplitJob): Promise<void> {
  const { frames, rate, channels } = await mp3Frames(job.size);
  const last = frames.at(-1)!;
  post({ type: 'info', info: { container: 'mp3', codec: 'mp3', sampleRate: rate, channels, durationMs: Math.round((last.t + last.dur) * 1000), hasVideo: false } });
  let index = 0;
  for await (const piece of windows(frames, job.chunkMs / 1000, job.overlapMs / 1000, job.maxChunkBytes)) {
    await askedForNext();
    const from = piece[0]!.offset;
    const to = piece.at(-1)!.offset + piece.at(-1)!.size;
    const data = await read(from, to - from);
    if (data === null || data.length < to - from) throw new Failure('unreadable', 'the MP3 file ended early');
    const bytes = checkedPiece(new Uint8Array(data).buffer, job);
    post({ type: 'chunk', chunk: { index: index++, ...span(piece), mediaType: 'audio/mpeg', data: bytes } }, [bytes]);
  }
  await askedForNext();
  post({ type: 'end' });
}

// ----------------------------------------------------------------------------- libav.js

interface Stream { index: number; codec_type: number; codec_id: number; codecpar: number; time_base_num: number; time_base_den: number }
interface Packet { data: Uint8Array; pts: number; ptshi: number; dts: number; dtshi: number; duration: number; durationhi: number; stream_index: number; flags: number }
interface LibAV {
  AVMEDIA_TYPE_AUDIO: number;
  AVMEDIA_TYPE_VIDEO: number;
  EAGAIN: number;
  onblockread?: (name: string, pos: number, length: number) => void;
  mkblockreaderdev(name: string, size: number): Promise<void>;
  ff_block_reader_dev_send(name: string, pos: number, data: Uint8Array | null): Promise<void>;
  ff_init_demuxer_file(name: string): Promise<[number, Stream[]]>;
  ff_read_frame_multi(fmt: number, pkt: number, opts: { limit: number }): Promise<[number, Record<number, Packet[]>]>;
  ff_init_muxer(opts: { format_name: string; filename: string; open: boolean; codecpars: boolean }, streams: [number, number, number][]): Promise<[number, number, number, number[]]>;
  ff_write_multi(oc: number, pkt: number, packets: Packet[]): Promise<void>;
  ff_free_muxer(oc: number, pb: number): Promise<void>;
  avformat_close_input_js(fmt: number): Promise<void>;
  avformat_write_header(oc: number, options: number): Promise<number>;
  av_write_trailer(oc: number): Promise<number>;
  av_packet_alloc(): Promise<number>;
  avcodec_get_name(id: number): Promise<string>;
  AVFormatContext_duration(fmt: number): Promise<number>;
  AVFormatContext_durationhi(fmt: number): Promise<number>;
  AVCodecParameters_sample_rate(p: number): Promise<number>;
  AVCodecParameters_ch_layout_nb_channels(p: number): Promise<number>;
  readFile(name: string): Promise<Uint8Array>;
  unlink(name: string): Promise<void>;
}
interface LibAVModule { LibAV(opts: { noworker: boolean; nothreads: boolean }): Promise<LibAV>; AVERROR_EOF: number; i64tof64(lo: number, hi: number): number; f64toi64(v: number): [number, number] }

// AV_NOPTS_VALUE, as libav.js splits 64-bit values: low word 0, high word INT32_MIN.
const isNoPts = (lo: number, hi: number) => lo === 0 && hi === -2147483648;

async function splitLibav(job: SplitJob, container: string): Promise<void> {
  const mod = (await import('@libav.js/variant-webcodecs')) as unknown as { default: LibAVModule };
  const LibAV = mod.default;
  const libav = await LibAV.LibAV({ noworker: true, nothreads: true });
  blockSink = (pos, data) => { void libav.ff_block_reader_dev_send('in', pos, data === null ? null : new Uint8Array(data)); };
  libav.onblockread = (_name, pos, length) => post({ type: 'read', pos, length: Math.max(length, BLOCK) });
  await libav.mkblockreaderdev('in', job.size);

  const open = async () => {
    try {
      return await libav.ff_init_demuxer_file('in');
    } catch {
      throw new Failure('format', 'not a recording Silo reads (MP4, MOV, M4A, WebM, Matroska, Ogg, FLAC, WAV or MP3)');
    }
  };
  let [fmt, streams] = await open();
  const audioOf = (list: Stream[]) => list.find((s) => s.codec_type === libav.AVMEDIA_TYPE_AUDIO);
  let audio = audioOf(streams);
  if (audio === undefined) throw new Failure('no_audio', 'the recording has no audio track');
  const codec = await libav.avcodec_get_name(audio.codec_id);
  const sampleRate = await libav.AVCodecParameters_sample_rate(audio.codecpar);
  const channels = await libav.AVCodecParameters_ch_layout_nb_channels(audio.codecpar);
  const hasVideo = streams.some((s) => s.codec_type === libav.AVMEDIA_TYPE_VIDEO);
  const tb = audio.time_base_num / audio.time_base_den;
  const pkt = await libav.av_packet_alloc();

  // The audio packets in order, each with its time from the start of the recording.
  // A packet without a duration (Matroska's Vorbis) lasts until the next one starts: held one behind.
  async function* packets(context: number, track: Stream): AsyncGenerator<Packet & Unit> {
    let lastEnd = 0;
    let held: (Packet & Unit) | undefined;
    for (;;) {
      const [res, got] = await libav.ff_read_frame_multi(context, pkt, { limit: 256 * 1024 });
      for (const p of got[track.index] ?? []) {
        const ts = isNoPts(p.pts, p.ptshi) ? (isNoPts(p.dts, p.dtshi) ? undefined : LibAV.i64tof64(p.dts, p.dtshi)) : LibAV.i64tof64(p.pts, p.ptshi);
        const t = ts === undefined ? lastEnd : ts * tb;
        const dur = Math.max(0, LibAV.i64tof64(p.duration, p.durationhi) * tb);
        lastEnd = Math.max(lastEnd, t + dur);
        if (held !== undefined) {
          if (held.dur === 0 && t > held.t) held.dur = t - held.t;
          yield held;
        }
        held = Object.assign(p, { t, dur, size: p.data.length });
      }
      if (res === LibAV.AVERROR_EOF) break;
      if (res !== 0 && res !== -libav.EAGAIN) throw new Failure('unreadable', 'the recording could not be read to its end');
    }
    if (held !== undefined) yield held;
  }

  let durationUs = LibAV.i64tof64(await libav.AVFormatContext_duration(fmt), await libav.AVFormatContext_durationhi(fmt));
  if (!(durationUs > 0) || isNoPts(await libav.AVFormatContext_duration(fmt), await libav.AVFormatContext_durationhi(fmt))) {
    // No length in the header: counted from the packets, then read again from the start.
    let end = 0;
    for await (const p of packets(fmt, audio)) end = Math.max(end, p.t + p.dur);
    durationUs = end * 1e6;
    await libav.avformat_close_input_js(fmt);
    [fmt, streams] = await open();
    audio = audioOf(streams)!;
  }
  post({ type: 'info', info: { container, codec, sampleRate, channels, durationMs: Math.round(durationUs / 1000), hasVideo } });
  const muxer = MUXERS[codec];
  if (muxer === undefined) throw new Failure('codec', `audio in ${codec} is not cut into pieces`);

  let index = 0;
  for await (const piece of windows(packets(fmt, audio), job.chunkMs / 1000, job.overlapMs / 1000, job.maxChunkBytes)) {
    await askedForNext();
    const data = checkedPiece(await mux(libav, LibAV, pkt, audio, muxer.format, piece), job);
    post({ type: 'chunk', chunk: { index: index++, ...span(piece), mediaType: muxer.mediaType, data } }, [data]);
  }
  await askedForNext();
  post({ type: 'end' });
}

/** A piece's packets in a container of their own, their times counted from its first. */
async function mux(libav: LibAV, LibAV: LibAVModule, pkt: number, audio: Stream, format: string, piece: readonly Packet[]): Promise<ArrayBuffer> {
  const name = 'piece';
  const [oc, , pb] = await libav.ff_init_muxer({ format_name: format, filename: name, open: true, codecpars: true }, [[audio.codecpar, audio.time_base_num, audio.time_base_den]]);
  const first = piece[0]!;
  const basePts = isNoPts(first.pts, first.ptshi) ? 0 : LibAV.i64tof64(first.pts, first.ptshi);
  const baseDts = isNoPts(first.dts, first.dtshi) ? basePts : LibAV.i64tof64(first.dts, first.dtshi);
  const shift = (lo: number, hi: number, base: number): [number, number] => (isNoPts(lo, hi) ? [lo, hi] : LibAV.f64toi64(LibAV.i64tof64(lo, hi) - base));
  try {
    await libav.avformat_write_header(oc, 0);
    let samples = 0;
    await libav.ff_write_multi(oc, pkt, piece.map((p, i) => {
      const [pts, ptshi] = shift(p.pts, p.ptshi, basePts);
      const [dts, dtshi] = shift(p.dts, p.dtshi, baseDts);
      // FLAC frames are numbered from the start of the recording: from the piece's, here.
      let data = p.data;
      if (format === 'flac') {
        const variable = (p.data[1]! & 1) === 1;
        data = renumberFlacFrame(p.data, variable ? samples : i);
        samples += Math.round(LibAV.i64tof64(p.duration, p.durationhi) * audio.time_base_num / audio.time_base_den * sampleRateOf(p.data, audio));
      }
      return { ...p, data, pts, ptshi, dts, dtshi, stream_index: 0 };
    }));
    await libav.av_write_trailer(oc);
  } finally {
    await libav.ff_free_muxer(oc, pb);
  }
  const bytes = new Uint8Array(await libav.readFile(name));
  await libav.unlink(name);
  if (format === 'flac') unknownTotal(bytes);
  return bytes.buffer;
}

// ----------------------------------------------------------------------------- FLAC frames

const CRC8 = Uint8Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  return c;
});
const CRC16 = Uint16Array.from({ length: 256 }, (_, n) => {
  let c = n << 8;
  for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
  return c;
});
const crc8 = (b: Uint8Array) => b.reduce((c, x) => CRC8[c ^ x]!, 0);
const crc16 = (b: Uint8Array) => b.reduce((c, x) => ((c << 8) & 0xffff) ^ CRC16[((c >> 8) ^ x) & 0xff]!, 0);

/** A frame or sample number in FLAC's UTF-8-like coding (up to 36 bits). */
function codedNumber(n: number): number[] {
  if (n < 0x80) return [n];
  const lengths = [[0x800, 2, 0xc0], [0x10000, 3, 0xe0], [0x200000, 4, 0xf0], [0x4000000, 5, 0xf8], [0x80000000, 6, 0xfc], [2 ** 36, 7, 0xfe]] as const;
  const [, length, mark] = lengths.find(([limit]) => n < limit)!;
  const out: number[] = [];
  let v = n;
  for (let i = 1; i < length; i++) { out.unshift(0x80 | (v % 64)); v = Math.floor(v / 64); }
  out.unshift(mark | v);
  return out;
}

const SAMPLE_RATES = [0, 88_200, 176_400, 192_000, 8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000];

/** The sample rate a FLAC frame's header names, or the stream's. */
function sampleRateOf(frame: Uint8Array, audio: Stream): number {
  const code = frame[2]! & 0x0f;
  return SAMPLE_RATES[code] || audio.time_base_den / audio.time_base_num;
}

/** A FLAC frame given a new frame (or sample) number, its header's CRC-8 and its CRC-16 made again. */
export function renumberFlacFrame(frame: Uint8Array, number: number): Uint8Array {
  if (frame.length < 8 || frame[0] !== 0xff || (frame[1]! & 0xfe) !== 0xf8) return frame;
  const first = frame[4]!;
  const oldLength = first < 0x80 ? 1 : first >= 0xfe ? 7 : Math.clz32(~first << 24);
  let at = 4 + oldLength;
  const blockCode = frame[2]! >> 4;
  const rateCode = frame[2]! & 0x0f;
  const extra = (blockCode === 6 ? 1 : blockCode === 7 ? 2 : 0) + (rateCode === 12 ? 1 : rateCode === 13 || rateCode === 14 ? 2 : 0);
  const extras = frame.subarray(at, at + extra);
  at += extra;
  const header = Uint8Array.from([...frame.subarray(0, 4), ...codedNumber(number), ...extras]);
  const body = frame.subarray(at + 1, frame.length - 2);
  const out = new Uint8Array(header.length + 1 + body.length + 2);
  out.set(header, 0);
  out[header.length] = crc8(header);
  out.set(body, header.length + 1);
  const sum = crc16(out.subarray(0, out.length - 2));
  out[out.length - 2] = sum >> 8;
  out[out.length - 1] = sum & 0xff;
  return out;
}

/**
 * A FLAC piece's STREAMINFO is the whole recording's (its total samples and MD5): both set to
 * unknown (zero, as the format provides), so no decoder checks the piece against the whole.
 */
export function unknownTotal(flac: Uint8Array): void {
  if (flac.length < 42 || flac[0] !== 0x66 || flac[1] !== 0x4c || flac[2] !== 0x61 || flac[3] !== 0x43 || (flac[4]! & 0x7f) !== 0) return;
  // STREAMINFO from byte 8: total samples are its bits 108 to 143 (the low half of byte 21 to byte 25), then 16 bytes of MD5.
  flac[21] = flac[21]! & 0xf0;
  flac.fill(0, 22, 26);
  flac.fill(0, 26, 42);
}

// ----------------------------------------------------------------------------- the run

/** The container a recording's first bytes say it is (what libav.js is then asked to read). */
export function containerOf(head: Buffer): string {
  if (head.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
  if (head.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (head.toString('latin1', 0, 4) === 'fLaC') return 'flac';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  return 'other';
}

async function run(job: SplitJob): Promise<void> {
  const head = await read(0, Math.min(job.size, 64 * 1024));
  if (head === null || head.length === 0) throw new Failure('unreadable', 'the recording is empty');
  if (isMp3(head)) return splitMp3(job);
  return splitLibav(job, containerOf(head));
}

if (parentPort !== null && workerData !== undefined && workerData !== null) {
  run(workerData as SplitJob).catch((error: unknown) => {
    if (error instanceof Failure) post({ type: 'error', reason: error.reason, message: error.message });
    else post({ type: 'error', reason: 'unreadable', message: 'the recording could not be read' + (process.env['AUDIO_DEBUG'] ? String((error as Error)?.stack) : '') });
  });
}
