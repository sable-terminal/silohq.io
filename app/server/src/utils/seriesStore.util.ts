// A series Silo's store (D311): copies of series held as Parquet files in the object store, by
// series and time, with roll-ups, so a range of any length is read in a bounded number of files
// and a billion points draw as a line. Pure: layout, encoding, merging and composition; the
// services read and write the files.
//
// Layout, under the Silo's prefix (org/<organisation>/series/<silo>/):
//   <key>/raw/<yyyy-mm-dd>.parquet   the day's points: t (epoch ms) and v, in time order, one per t
//   <key>/1h/<yyyy-mm>.parquet       the month's hours: t (the hour's start), n, sum, min, max
//   <key>/1d/<yyyy>.parquet          the year's days: t (the day's start), n, sum, min, max
// A series' key is the SHA-256 of the Silo and its name, so no name appears in a path. Days,
// months and years are UTC, the windows every read in Silo uses (utils/timeSeries.util.ts).
//
// Composition: a range's count, sum, minimum and maximum are those of its whole days (from the
// daily roll-up), its whole hours outside them (the hourly roll-up) and the points at its edges
// (the raw days), so every answer is exact, never an approximation from a coarser roll-up.

import { createHash } from 'node:crypto';
import { parquetReadObjects } from 'hyparquet';
import { parquetWriteBuffer } from 'hyparquet-writer';
import type { Point } from './timeSeries.util.ts';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** One window's measures: what a roll-up row holds, and what a range composes. */
export interface Measures { n: number; sum: number; min: number | null; max: number | null }
export interface RollUpRow extends Measures { t: number }

export const EMPTY: Measures = { n: 0, sum: 0, min: null, max: null };

export const seriesKey = (siloId: string, name: string): string => createHash('sha256').update(`${siloId}\u0000${name}`).digest('hex');
/** The Silo's folder, under its organisation's (org/<organisation>/...), so a tenant move or deletion carries it; ends with a slash. */
export const seriesPrefix = (organisationId: string, siloId: string): string => `org/${organisationId}/series/${siloId}/`;
/** A folder as the object store lists it: without its last slash. */
export const folderOf = (prefix: string): string => prefix.replace(/\/+$/, '');

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const dayName = (t: number) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const monthName = (t: number) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };

export const dayStart = (t: number): number => Math.floor(t / DAY_MS) * DAY_MS;
export const hourStart = (t: number): number => Math.floor(t / HOUR_MS) * HOUR_MS;
export const monthStart = (t: number): number => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
export const yearStart = (t: number): number => Date.UTC(new Date(t).getUTCFullYear(), 0, 1);

export const rawFile = (prefix: string, key: string, t: number): string => `${prefix}${key}/raw/${dayName(t)}.parquet`;
export const hourFile = (prefix: string, key: string, t: number): string => `${prefix}${key}/1h/${monthName(t)}.parquet`;
export const dayFile = (prefix: string, key: string, t: number): string => `${prefix}${key}/1d/${new Date(t).getUTCFullYear()}.parquet`;

/** The days, months or years touching [from, to), each by its start. */
export function startsIn(from: number, to: number, unit: 'day' | 'month' | 'year'): number[] {
  const out: number[] = [];
  const first = unit === 'day' ? dayStart(from) : unit === 'month' ? monthStart(from) : yearStart(from);
  for (let t = first; t < to;) {
    out.push(t);
    const d = new Date(t);
    t = unit === 'day' ? t + DAY_MS : unit === 'month' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) : Date.UTC(d.getUTCFullYear() + 1, 0, 1);
  }
  return out;
}

// ----------------------------------------------------------------------------- files

const asArrayBuffer = (bytes: Buffer): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer;

export function encodePoints(points: readonly Point[]): Buffer {
  return Buffer.from(parquetWriteBuffer({
    columnData: [
      { name: 't', data: points.map((p) => p.t), type: 'DOUBLE' },
      { name: 'v', data: points.map((p) => p.v), type: 'DOUBLE' },
    ],
  }));
}

export async function decodePoints(bytes: Buffer): Promise<Point[]> {
  const rows = await parquetReadObjects({ file: asArrayBuffer(bytes) }) as { t: number; v: number }[];
  return rows.map((r) => ({ t: Number(r.t), v: Number(r.v) }));
}

export function encodeRollUp(rows: readonly RollUpRow[]): Buffer {
  return Buffer.from(parquetWriteBuffer({
    columnData: [
      { name: 't', data: rows.map((r) => r.t), type: 'DOUBLE' },
      { name: 'n', data: rows.map((r) => r.n), type: 'DOUBLE' },
      { name: 'sum', data: rows.map((r) => r.sum), type: 'DOUBLE' },
      { name: 'min', data: rows.map((r) => r.min), type: 'DOUBLE' },
      { name: 'max', data: rows.map((r) => r.max), type: 'DOUBLE' },
    ],
  }));
}

export async function decodeRollUp(bytes: Buffer): Promise<RollUpRow[]> {
  const rows = await parquetReadObjects({ file: asArrayBuffer(bytes) }) as Record<string, number | null>[];
  return rows.map((r) => ({ t: Number(r['t']), n: Number(r['n']), sum: Number(r['sum']), min: r['min'] === null ? null : Number(r['min']), max: r['max'] === null ? null : Number(r['max']) }));
}

// ----------------------------------------------------------------------------- writing

/** Points merged by time: one per t, the incoming value replacing what was held; in time order. */
export function mergePoints(held: readonly Point[], incoming: readonly Point[]): Point[] {
  const byTime = new Map<number, number>();
  for (const p of held) byTime.set(p.t, p.v);
  for (const p of incoming) byTime.set(p.t, p.v);
  return [...byTime].sort(([a], [b]) => a - b).map(([t, v]) => ({ t, v }));
}

/** Points rolled up by fixed windows from the epoch (hours, days). */
export function rollUp(points: readonly Point[], width: number): RollUpRow[] {
  const rows = new Map<number, RollUpRow>();
  for (const p of points) {
    const t = Math.floor(p.t / width) * width;
    const r = rows.get(t) ?? { t, n: 0, sum: 0, min: null, max: null };
    r.n += 1;
    r.sum += p.v;
    r.min = r.min === null ? p.v : Math.min(r.min, p.v);
    r.max = r.max === null ? p.v : Math.max(r.max, p.v);
    rows.set(t, r);
  }
  return [...rows.values()].sort((a, b) => a.t - b.t);
}

/** A roll-up with the windows in [from, to) replaced by those given: a day written again changes its own hours only. */
export function replaceWindows(held: readonly RollUpRow[], from: number, to: number, fresh: readonly RollUpRow[]): RollUpRow[] {
  return [...held.filter((r) => r.t < from || r.t >= to), ...fresh.filter((r) => r.n > 0)].sort((a, b) => a.t - b.t);
}

// ----------------------------------------------------------------------------- reading

export function combine(a: Measures, b: Measures): Measures {
  return {
    n: a.n + b.n, sum: a.sum + b.sum,
    min: a.min === null ? b.min : b.min === null ? a.min : Math.min(a.min, b.min),
    max: a.max === null ? b.max : b.max === null ? a.max : Math.max(a.max, b.max),
  };
}

export function measuresOfPoints(points: readonly Point[], from: number, to: number): Measures {
  let m: Measures = EMPTY;
  for (const p of points) if (p.t >= from && p.t < to) m = combine(m, { n: 1, sum: p.v, min: p.v, max: p.v });
  return m;
}

export function measuresOfRows(rows: readonly RollUpRow[], from: number, to: number): Measures {
  let m: Measures = EMPTY;
  for (const r of rows) if (r.t >= from && r.t < to) m = combine(m, r);
  return m;
}

/** How [from, to) is read: its whole days from the daily roll-up, whole hours outside them from the hourly, and its edges from raw points. */
export function segments(from: number, to: number): { kind: 'raw' | 'hour' | 'day'; from: number; to: number }[] {
  if (!(to > from)) return [];
  const out: { kind: 'raw' | 'hour' | 'day'; from: number; to: number }[] = [];
  const add = (kind: 'raw' | 'hour' | 'day', a: number, b: number) => { if (b > a) out.push({ kind, from: a, to: b }); };
  const h0 = Math.ceil(from / HOUR_MS) * HOUR_MS;
  const h1 = Math.floor(to / HOUR_MS) * HOUR_MS;
  if (h0 >= h1) { add('raw', from, to); return out; }
  const d0 = Math.ceil(h0 / DAY_MS) * DAY_MS;
  const d1 = Math.floor(h1 / DAY_MS) * DAY_MS;
  add('raw', from, h0);
  if (d0 >= d1) {
    add('hour', h0, h1);
  } else {
    add('hour', h0, d0);
    add('day', d0, d1);
    add('hour', d1, h1);
  }
  add('raw', h1, to);
  return out;
}
