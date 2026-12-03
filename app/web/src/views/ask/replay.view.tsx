'use client';

// D422, a replay: an answer over time (a figure for each month, week or day) played as a picture that draws itself, period
// by period, from the answer's own figures, as the reader may see them; never footage made up by a model. It plays in
// the page, and is recorded in this browser into a video to download or keep in Files, carrying the markings of what it
// read. Nothing leaves the browser until the person keeps it. Read aloud, its sentence is spoken by the browser as it
// plays (the recording itself is silent).

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { proseOf } from '../../results/prose.result.ts';
import { useResultNames } from '../../results/result.result.tsx';
import { shapeOf, type Result } from '../../results/structure.result.ts';
import { formatNumber } from '../../utils/format.util.ts';
import { durationOf, frameAt, scaleOf, type ReplayPoint } from './replayFrames.view.ts';
import styles from './artifact.view.module.css';

const WIDTH = 960;
const HEIGHT = 540;

/** A period's label as people say it: a month as "Aug 2026", a day as "3 Dec", anything else as it is. */
function labelOf(value: unknown): string {
  if (typeof value !== 'string') return String(value ?? '');
  const date = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(value);
  if (date === null) return value;
  const d = new Date(Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3] ?? '1')));
  return date[3] === undefined
    ? d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** The answer's periods and figures, where it is one figure over time and wholly on its page; else none. */
export function replayPoints(result: Result): ReplayPoint[] | undefined {
  if (result.kind !== 'groups' || result.page.count > 1 || result.page.groups.length < 2) return undefined;
  if (!shapeOf(result).fits.includes('series')) return undefined;
  const key = Object.keys(result.page.groups[0]!.key);
  const measure = result.measures[0];
  if (key.length !== 1 || measure === undefined) return undefined;
  const monthly = result.page.groups.every((g) => typeof g.key[key[0]!] === 'string' && /-01(T|$)/.test(String(g.key[key[0]!])));
  return [...result.page.groups]
    .sort((a, b) => String(a.key[key[0]!]).localeCompare(String(b.key[key[0]!])))
    .map((g) => {
      const raw = g.key[key[0]!];
      const value = Number(g.measures[measure.as] ?? 0);
      const label = monthly && typeof raw === 'string'
        ? new Date(`${raw.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' })
        : labelOf(raw);
      return { label, value: Number.isFinite(value) ? value : 0 };
    });
}

/** The colours the page is drawn in, so the replay matches the theme it is made in. */
function palette(): { accent: string; text: string; muted: string; border: string; surface: string } {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { accent: v('--accent', '#6d28d9'), text: v('--text', '#171717'), muted: v('--text-muted', '#5f5f66'), border: v('--border', '#d4d4d8'), surface: v('--surface', '#ffffff') };
}

/** One moment of the replay drawn on the canvas, its markings (those of what it read) on every frame. */
function draw(ctx: CanvasRenderingContext2D, points: readonly ReplayPoint[], t: number, title: string, sentence: string, markings: readonly string[]): void {
  const c = palette();
  const { drawn, growing, at } = frameAt(points, t);
  const { low, high } = scaleOf(points);
  ctx.fillStyle = c.surface;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = c.text;
  ctx.font = '600 26px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(title.length > 60 ? `${title.slice(0, 59)}…` : title, 40, 32);
  if (markings.length > 0) {
    ctx.fillStyle = c.muted;
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillText(`Marked: ${markings.join(', ')}`.slice(0, 90), 40, 66);
  }
  if (at !== undefined) {
    ctx.textAlign = 'right';
    ctx.fillStyle = c.accent;
    ctx.font = '600 44px system-ui, sans-serif';
    ctx.fillText(formatNumber(at.value), WIDTH - 40, 24);
    ctx.fillStyle = c.muted;
    ctx.font = '20px system-ui, sans-serif';
    ctx.fillText(at.label, WIDTH - 40, 76);
    ctx.textAlign = 'left';
  }
  // The bars, each period's figure; the one being drawn grows.
  const left = 40;
  const right = WIDTH - 40;
  const top = 130;
  const bottom = HEIGHT - 90;
  const y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - top);
  ctx.strokeStyle = c.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, y(0));
  ctx.lineTo(right, y(0));
  ctx.stroke();
  const slot = (right - left) / points.length;
  const width = Math.max(2, slot * 0.7);
  const every = Math.max(1, Math.ceil(points.length / 12));
  points.forEach((p, i) => {
    const share = i < drawn ? 1 : i === drawn ? growing : 0;
    const x = left + i * slot + (slot - width) / 2;
    if (share > 0) {
      const h = (y(0) - y(p.value)) * share;
      ctx.fillStyle = c.accent;
      ctx.fillRect(x, h >= 0 ? y(0) - h : y(0), width, Math.abs(h));
    }
    if (i % every === 0 || i === points.length - 1) {
      ctx.fillStyle = c.muted;
      ctx.font = '15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.label, x + width / 2, bottom + 12);
      ctx.textAlign = 'left';
    }
  });
  // Its sentence, once the whole picture is drawn: worked out from the answer, as the page says it.
  if (t >= 0.8 && sentence !== '') {
    ctx.fillStyle = c.text;
    ctx.font = '18px system-ui, sans-serif';
    ctx.fillText(sentence.length > 110 ? `${sentence.slice(0, 109)}…` : sentence, 40, HEIGHT - 44);
  }
}

/** A replay of one answer, played in a dialog, and made into a video on request. */
export function Replay({ resultRef, title, onClose, onKeep, markings: marked, problem: failed }: {
  resultRef: string; title: string; onClose: () => void;
  /** Keeps the video in Files (D422), as the page does it; absent, it can be downloaded only. */
  onKeep?: ((video: Blob) => Promise<boolean>) | undefined;
  /** The markings of what it read, printed on every frame; undefined while they are read. */
  markings?: readonly { id: string; name: string }[] | undefined;
  /** Why the markings could not be read, or the video not kept. */
  problem?: unknown;
}) {
  const markings = useMemo(() => (marked ?? []).map((m) => m.name), [marked]);
  const names = useResultNames();
  const result = useQuery('readResult', { params: { queryId: resultRef } }, { staleMs: 10 * 60_000 });
  const points = useMemo(() => (result.data === undefined ? undefined : replayPoints(result.data)), [result.data]);
  const sentence = result.data === undefined ? '' : proseOf(result.data, shapeOf(result.data), names)[0] ?? '';
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [video, setVideo] = useState<{ blob: Blob; url: string } | undefined>();
  const [aloud, setAloud] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [keeping, setKeeping] = useState(false);
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // The whole picture at first (and only that, where motion is reduced).
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx !== null && ctx !== undefined && points !== undefined) draw(ctx, points, 1, title, sentence, markings);
  }, [points, title, sentence, markings]);
  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    if (video !== undefined) URL.revokeObjectURL(video.url);
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  }, [video]);

  /** Plays it once from the start; resolves when the last frame is drawn. */
  const play = () => new Promise<void>((done) => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx === null || ctx === undefined || points === undefined) return done();
    const duration = durationOf(points.length);
    const start = performance.now();
    setPlaying(true);
    if (aloud && typeof speechSynthesis !== 'undefined' && sentence !== '') {
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(`${title}. ${sentence}`));
    }
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      draw(ctx, points, t, title, sentence, markings);
      if (t < 1) frame.current = requestAnimationFrame(step);
      else { setPlaying(false); done(); }
    };
    frame.current = requestAnimationFrame(step);
  });

  const record = async () => {
    setProblem(undefined);
    if (canvas.current === null || typeof MediaRecorder === 'undefined') return setProblem('This browser cannot record a video.');
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    if (mimeType === undefined) return setProblem('This browser cannot record a video Silo can keep.');
    const recorder = new MediaRecorder(canvas.current.captureStream(30), { mimeType, videoBitsPerSecond: 1_200_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
    setRecording(true);
    recorder.start(250);
    await play();
    // A moment on the finished picture, so a video does not stop on its last bar.
    await new Promise((r) => setTimeout(r, 800));
    recorder.stop();
    await stopped;
    setRecording(false);
    const blob = new Blob(chunks, { type: 'video/webm' });
    if (video !== undefined) URL.revokeObjectURL(video.url);
    setVideo({ blob, url: URL.createObjectURL(blob) });
  };

  const fileName = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Replay'}.webm`;
  return (
    <Dialog open onClose={onClose} title="Play it over time" size="lg"
      description="Drawn period by period from the answer's own figures, as you may see them. Nothing is made up.">
      {result.status === 'error' ? <ErrorMessage error={result.error} onRetry={result.refetch} /> : null}
      {result.data !== undefined && points === undefined ? (
        <p className={styles.muted}>This answer is not one figure over time on one page, so it has no replay. Ask for it by month, week or day to play it.</p>
      ) : null}
      {points !== undefined ? (
        <div className={styles.replay}>
          <canvas ref={canvas} width={WIDTH} height={HEIGHT} className={styles.replayCanvas} role="img"
            aria-label={`${title}: ${points.map((p) => `${p.label} ${formatNumber(p.value)}`).join(', ')}`} />
          <div className={styles.replayControls}>
            <Button icon="play" variant="primary" disabled={playing || recording} onClick={() => void play()}>{reduced ? 'Play it (it moves)' : 'Play it'}</Button>
            <Button icon="video" pending={recording} disabled={(playing && !recording) || marked === undefined} onClick={() => void record()}>Make a video</Button>
            <label className={styles.replayAloud}>
              <input type="checkbox" checked={aloud} onChange={(e) => setAloud(e.target.checked)} /> Read it aloud as it plays
            </label>
          </div>
          {problem !== undefined ? <p className={styles.muted} role="alert">{problem}</p> : null}
          {failed !== undefined ? <ErrorMessage error={failed} /> : null}
          {video !== undefined ? (
            <div className={styles.replayVideo}>
              <video src={video.url} controls className={styles.replayCanvas} aria-label={`The video of ${title}`} />
              <div className={styles.replayControls}>
                <a className={styles.replayDownload} href={video.url} download={fileName}>Download it ({formatNumber(Math.round(video.blob.size / 1024))} KB)</a>
                {onKeep !== undefined ? (
                  <Button icon="files" pending={keeping} blocked={video.blob.size > 5 * 1024 * 1024 ? 'It is larger than Files keeps (5 MB): download it instead' : undefined}
                    onClick={async () => { setKeeping(true); await onKeep(video.blob); setKeeping(false); }}>Keep it in Files</Button>
                ) : null}
              </div>
              <p className={styles.muted}>The video is silent: reading aloud is the browser&rsquo;s, as it plays here.</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
