// A recording's transcript from its pieces (D318). Each piece of the recording (audioChunks.util.ts)
// is transcribed on its own, its times counted from its own start; pieces overlap, so the words in
// an overlap are heard twice. Each is kept once: an overlap is cut at its middle, and a word (or a
// segment, where the endpoint gave no words) belongs to the piece its middle falls in. A word cut
// at a piece's edge sits near that edge, away from the middle, so the copy kept is the whole one.
//
// The transcript is kept as timed segments, and read as pages of about a minute each (labelled by
// the time they start), so search, passages and Ask treat a recording as they treat a document.

export interface TimedWord {
  startMs: number;
  endMs: number;
  text: string;
}

export interface TimedSegment {
  startMs: number;
  endMs: number;
  text: string;
  words?: TimedWord[] | undefined;
}

export interface PieceTranscript {
  /** Where the piece starts in the recording. */
  startMs: number;
  durationMs: number;
  /** As the endpoint gave them: times from the piece's start. */
  segments: TimedSegment[];
}

export interface TranscriptPage {
  n: number;
  /** When the page starts: m:ss, or h:mm:ss past an hour. */
  label: string;
  text: string;
  ocr: false;
  startMs: number;
  endMs: number;
  segments: { startMs: number; endMs: number; text: string }[];
}

const mid = (x: { startMs: number; endMs: number }) => (x.startMs + x.endMs) / 2;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Pieces merged as they come: each held until the next says where their overlap is cut. */
export function createTranscriptMerger() {
  const out: TimedSegment[] = [];
  let held: PieceTranscript | undefined;
  let from = Number.NEGATIVE_INFINITY;

  const keep = (piece: PieceTranscript, upTo: number) => {
    for (const s of piece.segments) {
      const shift = (x: { startMs: number; endMs: number }) => ({ startMs: Math.round(piece.startMs + x.startMs), endMs: Math.round(piece.startMs + Math.max(x.startMs, x.endMs)) });
      if (s.words !== undefined && s.words.length > 0) {
        const words = s.words.map((w) => ({ ...shift(w), text: clean(w.text) })).filter((w) => w.text !== '' && mid(w) >= from && mid(w) < upTo);
        if (words.length === 0) continue;
        out.push({ startMs: words[0]!.startMs, endMs: words.at(-1)!.endMs, text: words.map((w) => w.text).join(' ') });
        continue;
      }
      const segment = { ...shift(s), text: clean(s.text) };
      if (segment.text !== '' && mid(segment) >= from && mid(segment) < upTo) out.push(segment);
    }
  };

  return {
    add(piece: PieceTranscript): void {
      if (held !== undefined) {
        // The overlap: from this piece's start to the held one's end, cut at its middle.
        const cut = piece.startMs < held.startMs + held.durationMs ? (piece.startMs + held.startMs + held.durationMs) / 2 : piece.startMs;
        keep(held, cut);
        from = cut;
      }
      held = piece;
    },
    finish(): TimedSegment[] {
      if (held !== undefined) keep(held, Number.POSITIVE_INFINITY);
      held = undefined;
      return out.sort((a, b) => a.startMs - b.startMs);
    },
  };
}

export function mergePieces(pieces: readonly PieceTranscript[]): TimedSegment[] {
  const merger = createTranscriptMerger();
  for (const p of pieces) merger.add(p);
  return merger.finish();
}

export function clockLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Segments as pages of about pageMs each: a page ends with the first segment ending past it. */
export function transcriptPages(segments: readonly TimedSegment[], pageMs = 60_000): TranscriptPage[] {
  const pages: TranscriptPage[] = [];
  let current: TranscriptPage | undefined;
  for (const s of segments) {
    if (current === undefined || s.startMs >= current.startMs + pageMs) {
      current = { n: pages.length + 1, label: clockLabel(s.startMs), text: '', ocr: false, startMs: s.startMs, endMs: s.endMs, segments: [] };
      pages.push(current);
    }
    current.segments.push({ startMs: s.startMs, endMs: s.endMs, text: s.text });
    current.text = current.text === '' ? s.text : `${current.text} ${s.text}`;
    current.endMs = Math.max(current.endMs, s.endMs);
  }
  return pages;
}
