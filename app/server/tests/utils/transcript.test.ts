// A transcript from overlapping pieces (D318): each word kept once, from the piece whose half of
// the overlap its middle falls in; segments where the endpoint gave no words; pages of a minute.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clockLabel, mergePieces, transcriptPages, type PieceTranscript } from '../../src/utils/transcript.util.ts';

// The spoken words, timed in the recording: "the north pump failed its pressure test on tuesday".
const SCRIPT = ['The', 'north', 'pump', 'failed', 'its', 'pressure', 'test', 'on', 'Tuesday.'].map((text, i) => ({ text, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));

/** A piece as an endpoint hears it: the words wholly inside it, and a word cut at either edge heard in part. */
function heard(startMs: number, durationMs: number): PieceTranscript {
  const end = startMs + durationMs;
  const words = SCRIPT.filter((w) => w.endMs > startMs && w.startMs < end).map((w) => {
    const cut = w.startMs < startMs || w.endMs > end;
    return { text: cut ? `${w.text.slice(0, 2)}-` : w.text, startMs: Math.max(w.startMs, startMs) - startMs, endMs: Math.min(w.endMs, end) - startMs };
  });
  return { startMs, durationMs, segments: [{ startMs: words[0]!.startMs, endMs: words.at(-1)!.endMs, text: words.map((w) => w.text).join(' '), words }] };
}

describe('pieces merged', () => {
  test('each word once, the whole one: a word cut at an edge is kept from the piece that heard it whole', () => {
    // Four-second pieces overlapping by one: 0–4.5 s, 3.5–8 s, 7–9.2 s; "test" (6.1–6.8) is whole in the second only... and the cuts fall mid-word.
    const pieces = [heard(0, 4500), heard(3500, 4500), heard(7000, 2200)];
    const merged = mergePieces(pieces);
    const words = merged.flatMap((s) => s.text.split(' '));
    assert.deepEqual(words, SCRIPT.map((w) => w.text));
    assert.equal(merged[0]!.startMs, 100);
    assert.ok(merged.every((s, i) => i === 0 || s.startMs >= merged[i - 1]!.startMs), 'in order');
  });

  test('segments without words: kept by their middle, so one heard twice is kept once', () => {
    const merged = mergePieces([
      { startMs: 0, durationMs: 60_000, segments: [{ startMs: 0, endMs: 30_000, text: 'first' }, { startMs: 57_000, endMs: 59_000, text: 'edge' }] },
      { startMs: 55_000, durationMs: 60_000, segments: [{ startMs: 2_000, endMs: 4_000, text: 'edge' }, { startMs: 10_000, endMs: 20_000, text: 'second' }] },
    ]);
    assert.deepEqual(merged.map((s) => [s.startMs, s.text]), [[0, 'first'], [57_000, 'edge'], [65_000, 'second']]);
  });
});

describe('pages', () => {
  test('about a minute each, labelled by when they start; past an hour h:mm:ss', () => {
    const segments = [0, 20_000, 59_000, 61_000, 130_000, 3_725_000].map((startMs, i) => ({ startMs, endMs: startMs + 5_000, text: `s${i}` }));
    const pages = transcriptPages(segments);
    assert.deepEqual(pages.map((p) => [p.n, p.label, p.text]), [[1, '0:00', 's0 s1 s2'], [2, '1:01', 's3'], [3, '2:10', 's4'], [4, '1:02:05', 's5']]);
    assert.deepEqual(pages[0]!.segments.map((s) => s.startMs), [0, 20_000, 59_000]);
    assert.deepEqual([clockLabel(0), clockLabel(59_999), clockLabel(3_600_000)], ['0:00', '0:59', '1:00:00']);
  });
});
