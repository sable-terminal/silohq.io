// A recording's audio in pieces (D318), against recordings independent writers made
// (tests/fixtures/recordings: one spoken sentence of about nine seconds, said by macOS's speech
// synthesiser; AAC in M4A, PCM in WAV and FLAC written by Apple's afconvert; H.264 with AAC in MP4,
// VP9 with Opus in WebM, Opus in Ogg, Vorbis in Matroska and MP3 written by FFmpeg's encoders
// through PyAV 14.2). When the splitter was built, every piece it cut from each was decoded by
// FFmpeg (PyAV) to the length expected; here each piece is checked by being read again.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { AudioError, bufferSource, openAudio, type AudioChunk } from '../../src/utils/audioChunks.util.ts';
import { containerOf, isMp3, mp3Frame, windows } from '../../src/utils/audioChunksWorker.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/recordings/${name}`, import.meta.url));
const OPTIONS = { chunkMs: 4000, overlapMs: 1000, maxChunkBytes: 10 << 20 };

async function piecesOf(name: string, options = OPTIONS) {
  const reader = await openAudio(bufferSource(fixture(name)), options);
  const pieces: AudioChunk[] = [];
  for await (const c of reader.chunks()) pieces.push(c);
  return { info: reader.info, pieces };
}

const refusedAs = (reason: string) => (e: unknown) => e instanceof AudioError && e.reason === reason;

describe('each container and codec, cut without decoding', () => {
  const cases: [string, string, string, boolean, string][] = [
    ['speech.m4a', 'mp4', 'aac', false, 'audio/mp4'],
    ['speech-video.mp4', 'mp4', 'aac', true, 'audio/mp4'],
    ['speech-video.webm', 'matroska', 'opus', true, 'audio/ogg'],
    ['speech.ogg', 'ogg', 'opus', false, 'audio/ogg'],
    ['speech-vorbis.mkv', 'matroska', 'vorbis', false, 'audio/ogg'],
    ['speech.flac', 'flac', 'flac', false, 'audio/flac'],
    ['speech.wav', 'wav', 'pcm_s16le', false, 'audio/wav'],
    ['speech.mp3', 'mp3', 'mp3', false, 'audio/mpeg'],
  ];
  for (const [name, container, codec, hasVideo, mediaType] of cases) {
    test(`${name}: ${codec} in ${container}, in three overlapping pieces, each a recording of its own`, async () => {
      const { info, pieces } = await piecesOf(name);
      assert.deepEqual([info.container, info.codec, info.hasVideo], [container, codec, hasVideo]);
      assert.ok(Math.abs(info.durationMs - 9000) < 200, `about nine seconds: ${info.durationMs}`);
      assert.equal(pieces.length, 3);
      assert.ok(pieces.every((p) => p.mediaType === mediaType));
      assert.equal(pieces[0]!.startMs, 0);
      for (let i = 1; i < pieces.length; i++) {
        const before = pieces[i - 1]!;
        const overlap = before.startMs + before.durationMs - pieces[i]!.startMs;
        // At least the second asked for; more by up to one packet (FLAC's here are half a second).
        assert.ok(overlap >= 990 && overlap <= 1600, `piece ${i} starts at least a second before the last ended: ${overlap} ms`);
      }
      const last = pieces.at(-1)!;
      assert.ok(Math.abs(last.startMs + last.durationMs - info.durationMs) < 250, 'the pieces reach the end');
      // Each piece is a file in its own right: read again, the same codec, as long as it says.
      for (const p of pieces) {
        const again = await openAudio(bufferSource(p.data), { chunkMs: 60_000, overlapMs: 0, maxChunkBytes: 10 << 20 });
        await again.close();
        assert.equal(again.info.codec, codec);
        assert.ok(Math.abs(again.info.durationMs - p.durationMs) < 150, `piece of ${p.durationMs} ms read as ${again.info.durationMs} ms`);
      }
    });
  }

  test('a piece is cut short where its bytes would pass the bound, and never comes to more than it', async () => {
    const bound = 64 * 1024;
    const { pieces } = await piecesOf('speech.wav', { ...OPTIONS, maxChunkBytes: bound });
    assert.ok(pieces.length > 3, `more, shorter pieces: ${pieces.length}`);
    assert.ok(pieces.every((p) => p.data.length <= bound));
    for (let i = 1; i < pieces.length; i++) assert.ok(pieces[i]!.startMs > pieces[i - 1]!.startMs, 'always forward');
  });
});

describe('what is refused', () => {
  test('a video with no sound; a file that is not a recording; a packet larger than a piece may be', async () => {
    await assert.rejects(openAudio(bufferSource(fixture('silent-video.mp4')), OPTIONS), refusedAs('no_audio'));
    await assert.rejects(openAudio(bufferSource(Buffer.from('FORM\0\0\0\0AIFFnot a recording Silo reads, padded out to a few bytes')), OPTIONS), refusedAs('format'));
    const reader = await openAudio(bufferSource(fixture('speech.flac')), { ...OPTIONS, maxChunkBytes: 2048 });
    await assert.rejects(async () => { for await (const _ of reader.chunks()) { /* drained */ } }, refusedAs('bounds'));
  });

  test('a piece longer than twice its overlap is the caller\'s to ask for', async () => {
    await assert.rejects(openAudio(bufferSource(fixture('speech.mp3')), { chunkMs: 2000, overlapMs: 1000, maxChunkBytes: 1 << 20 }), RangeError);
  });
});

describe('the parts', () => {
  test('pieces by time and bytes: each overlapping the last; priming before zero counted from zero', async () => {
    const units = Array.from({ length: 10 }, (_, i) => ({ t: i - 0.5, dur: 1, size: 10 }));
    const got: number[][] = [];
    for await (const w of windows(units, 4, 1, 1000)) got.push(w.map((u) => u.t));
    // Each next piece starts with the unit sounding in the second before the cut (3.5–4.5, then 6.5–7.5).
    assert.deepEqual(got, [[-0.5, 0.5, 1.5, 2.5, 3.5], [3.5, 4.5, 5.5, 6.5], [6.5, 7.5, 8.5]]);
    const half: number[][] = [];
    for await (const w of windows(units, 4, 1.2, 1000)) half.push(w.map((u) => u.t));
    assert.deepEqual(half[1]!.slice(0, 2), [2.5, 3.5], 'an overlap reaching into a unit takes the whole unit');
    const byBytes: number[] = [];
    for await (const w of windows(units, 100, 1, 30)) byBytes.push(w.length);
    assert.deepEqual(byBytes, [3, 3, 3, 3, 2].slice(0, byBytes.length));
    assert.ok(byBytes.every((n) => n <= 3));
  });

  test('MP3 frames and containers by their first bytes', () => {
    const mp3 = fixture('speech.mp3');
    assert.ok(isMp3(mp3));
    assert.equal(isMp3(fixture('speech.wav')), false);
    const at = mp3.toString('latin1', 0, 3) === 'ID3' ? 10 + ((mp3[6]! & 0x7f) << 21 | (mp3[7]! & 0x7f) << 14 | (mp3[8]! & 0x7f) << 7 | (mp3[9]! & 0x7f)) : 0;
    assert.deepEqual(mp3Frame(mp3, at) === undefined ? undefined : { rate: mp3Frame(mp3, at)!.rate, samples: mp3Frame(mp3, at)!.samples }, { rate: 16_000, samples: 576 });
    assert.deepEqual(['speech.m4a', 'speech-video.webm', 'speech.ogg', 'speech.flac', 'speech.wav'].map((f) => containerOf(fixture(f))), ['mp4', 'matroska', 'ogg', 'flac', 'wav']);
  });
});
