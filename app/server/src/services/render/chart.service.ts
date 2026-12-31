// An answer drawn as a chart outside the browser (ENG-861; Tommy, 31 Dec 2026: "claude can ... export images etc as PDFs
// DOCX PPTX i want it to be able to do this too"): the picture the answer is shown as (structure.service.ts chooses it, as
// the web client does), for a document's chart (PDF, PowerPoint, Word, a web page) and a picture of one (SVG, and the PNG
// the exporter's browser draws from that SVG). Pure: a result in, a drawing out, no I/O.
//
// Two steps, so every format draws the one chart:
// - drawingOf: what the chart says, every figure written as a reader reads it (in its currency, D401; a date as a date);
// - pictureOf: where each mark goes, in a 640-wide box: bars, lines, points, labels. SVG and PDF draw these marks; Word and
//   PowerPoint hold the drawing's own figures as a chart of theirs (officeChart.service.ts), which their reader can edit.
//
// As on screen: marks in the accent, the axis quiet, an outlier marked with a sign as well as colour, nothing a reader may
// not see (a masked or redacted value is never a mark). Comparison and Table are tables, so they are not drawn here.

import type { QueryResult } from '../../contracts/executor/result.contract.ts';
import { layout } from '../canvas-layout/canvasLayouts.service.ts';
import { chosenOf, countedOf, shapeOf, type Archetype, type Column, type Measure, type Shape } from './structure.service.ts';

type Result = QueryResult;
type Group = Result['page']['groups'][number];

/** Names the result does not hold itself: an object type's (for a count: "Number of suppliers") and an older answer's property. */
export interface ChartNames {
  type?: ((objectTypeId: string, plural?: boolean) => string | undefined) | undefined;
  property?: ((identityId: string) => string | undefined) | undefined;
}

/** The names a manifest gives: each type's (plural for a count) and each property's, by identity. */
export function namesOf(manifest: { objectTypes: readonly { id: string; displayName: string; pluralName: string; properties: readonly { identityId: string; displayName: string }[] }[] }): ChartNames {
  const types = new Map(manifest.objectTypes.map((t) => [t.id, t]));
  const properties = new Map(manifest.objectTypes.flatMap((t) => t.properties.map((q) => [q.identityId, q.displayName] as const)));
  return { type: (id, many) => (many === true ? types.get(id)?.pluralName : types.get(id)?.displayName), property: (id) => properties.get(id) };
}

interface Item { label: string; value: number; text: string }

/** What a chart says, before it is laid out. Texts are as a reader reads them; numbers are for placing marks. */
export type Drawing =
  | { kind: 'bars'; archetype: 'ranking' | 'composition'; title: string; note?: string | undefined; valueName: string; categoryName: string; items: (Item & { share?: number })[]; money: string | undefined }
  | { kind: 'line'; archetype: 'series'; title: string; note?: string | undefined; valueName: string; categoryName: string; items: (Item & { t: number })[]; lo: number; hi: number; low: string; high: string; money: string | undefined }
  | { kind: 'histogram'; archetype: 'distribution'; title: string; note?: string | undefined; valueName: string; bins: { label: string; from: number; to: number; count: number }[]; min: string; max: string; outliers: (Item & { at: number })[] }
  | { kind: 'figure'; archetype: 'figure'; title: string; note?: string | undefined; text: string }
  | { kind: 'graph'; archetype: 'chain' | 'hierarchy' | 'network'; title: string; note?: string | undefined; nodes: { label: string; x: number; y: number }[]; edges: { from: number; to: number; back: boolean }[]; directed: boolean };

/** At most this many bars a chart draws, the highest; the table beside it holds the rest. */
export const MOST_BARS = 25;
/** Beyond this many objects a graph is not legible on a page. */
const MOST_NODES = 60;

// ----------------------------------------------------------------------------- figures as a reader reads them

const LOCALE = 'en-GB';
const numbers = new Intl.NumberFormat(LOCALE);
const dates = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const moments = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

export function formatNumber(value: number | null | undefined, digits?: number): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return digits === undefined ? numbers.format(value) : new Intl.NumberFormat(LOCALE, { maximumFractionDigits: digits }).format(value);
}

/** D401: an amount in its currency ("£3,787.45"); the plain figure where none is known, with its code where Intl does not know it. */
export function formatAmount(value: number | null | undefined, code: string | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (code === null || code === undefined) return formatNumber(value, digits);
  try { return new Intl.NumberFormat(LOCALE, { style: 'currency', currency: code }).format(value); } catch { return `${formatNumber(value, digits)} ${code}`; }
}

const plural = (n: number, word: string) => `${formatNumber(n)} ${word}${n === 1 ? '' : 's'}`;
const humanise = (word: string) => {
  const spaced = word.replace(/[_.-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const SYMBOLS: Readonly<Record<string, string>> = { '£': 'GBP', $: 'USD', '€': 'EUR', '¥': 'JPY', '₹': 'INR', 'US$': 'USD', 'A$': 'AUD', 'C$': 'CAD' };
const codeOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  return SYMBOLS[v] ?? (/^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
};

/** A value as its column shows it: a referenced object by its title, money in its currency, a date as a date. */
export function valueText(column: Column | undefined, value: unknown, row?: Record<string, unknown>): string {
  if ((typeof value === 'string' || typeof value === 'number') && column?.references?.titles[String(value)] !== undefined) return column.references.titles[String(value)]!;
  if (typeof value === 'number' && column?.currency !== undefined) {
    const code = column.currency.code ?? (column.currency.from !== undefined ? codeOf(row?.[column.currency.from]) : undefined);
    if (code !== undefined) return formatAmount(value, code);
  }
  if (value === null || value === undefined || value === '') return '—';
  switch (column?.dataType) {
    case 'integer': case 'decimal': case 'money': case 'duration':
      return typeof value === 'number' ? numbers.format(value) : String(value);
    case 'boolean': return value === true ? 'Yes' : value === false ? 'No' : String(value);
    case 'date': {
      const t = typeof value === 'string' ? Date.parse(`${value.slice(0, 10)}T00:00:00Z`) : Number.NaN;
      return Number.isNaN(t) ? String(value) : dates.format(t);
    }
    case 'timestamp': {
      const t = typeof value === 'string' ? Date.parse(value) : Number.NaN;
      return Number.isNaN(t) ? String(value) : moments.format(t);
    }
    default: return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

const FN: Readonly<Record<Measure['fn'], string>> = { count: 'Number of', sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest', count_distinct: 'Distinct', share: 'Share' };

/** A measure's name, as the answer on screen says it: "Total amount", "Number of suppliers". */
export function measureName(m: Measure, names: ChartNames, subjectTypeId?: string): string {
  if (m.fn === 'count') return `Number of ${(subjectTypeId === undefined ? undefined : names.type?.(subjectTypeId, true))?.toLowerCase() ?? 'records'}`;
  if (m.fn === 'share') return m.name ?? `${humanise(m.as)} (%)`;
  const property = m.name ?? (m.property !== undefined ? names.property?.(m.property) : undefined) ?? humanise(m.as);
  return m.fn === 'count_distinct' ? `Distinct ${property.toLowerCase()}` : `${FN[m.fn]} ${property.toLowerCase()}`;
}

const mixedOf = (g: Group | undefined, as: string) => g?.currencies?.[as]?.mixed ?? [];
const codeIn = (g: Group | undefined, as: string) => g?.currencies?.[as]?.code ?? undefined;
const measureText = (g: Group | undefined, as: string) => {
  const mixed = mixedOf(g, as);
  if (mixed.length > 1) return `not added: amounts in ${mixed.join(', ')}`;
  return formatAmount(g?.measures[as] ?? null, codeIn(g, as));
};
/** The one currency every group's measure is in, where they share one. */
const sharedCode = (groups: readonly Group[], as: string): string | undefined => {
  const codes = new Set(groups.map((g) => codeIn(g, as) ?? ''));
  return codes.size === 1 && !codes.has('') ? [...codes][0]! : undefined;
};
const addable = (groups: readonly Group[], as: string) => !groups.some((g) => mixedOf(g, as).length > 1) && new Set(groups.map((g) => codeIn(g, as) ?? '')).size <= 1;

const keyText = (result: Result, key: Record<string, unknown>) => Object.entries(key).map(([api, v]) => {
  const column = result.columns.find((c) => c.apiName === api);
  return v === null || v === undefined ? 'None' : valueText(column, v);
}).join(' · ');

// ----------------------------------------------------------------------------- what the chart says

/**
 * The chart an answer is drawn as: its author's archetype where it still fits, else the one its shape chooses (31.4), as the
 * web client chooses it. Where that is a table (a comparison, a list with nothing to draw, an answer longer than its first
 * page): with counted, a list counted by the column that groups its records best, as the web client's Visual draws it;
 * else undefined.
 */
export function drawingOf(result: Result, archetype: Archetype | null, names: ChartNames = {}, options: { counted?: boolean } = {}): Drawing | undefined {
  const shape = shapeOf(result);
  const chosen = archetype !== null && shape.fits.includes(archetype) ? archetype : chosenOf(shape);
  const drawn = chartFor(result, shape, chosen, names);
  if (drawn !== undefined || options.counted !== true) return drawn;
  const counted = countedOf(result);
  return counted === undefined ? undefined : bars(counted.result, shapeOf(counted.result), names);
}

function chartFor(result: Result, shape: Shape, chosen: Archetype, names: ChartNames): Drawing | undefined {
  switch (chosen) {
    case 'ranking': return bars(result, shape, names);
    case 'composition': return addable(result.page.groups, result.measures[0]?.as ?? '') ? parts(result, names) : bars(result, shape, names);
    case 'series': return series(result, shape, names);
    case 'distribution': return distribution(result, shape);
    case 'figure': return figure(result, names);
    case 'chain': case 'hierarchy': case 'network': return graph(result, shape, chosen);
    default: return undefined;
  }
}

function bars(result: Result, shape: Shape, names: ChartNames): Drawing | undefined {
  let all: Item[];
  let valueName: string;
  let categoryName: string;
  let money: string | undefined;
  if (result.kind === 'groups') {
    const m = result.measures[0];
    if (m === undefined) return undefined;
    valueName = measureName(m, names, result.subjectTypeId);
    categoryName = result.columns.filter((c) => result.page.groups[0] !== undefined && c.apiName in result.page.groups[0].key).map((c) => c.displayName).join(' · ') || 'Group';
    money = sharedCode(result.page.groups, m.as);
    all = result.page.groups.flatMap((g) => {
      const value = g.measures[m.as];
      return value === null || value === undefined ? [] : [{ label: keyText(result, g.key), value, text: measureText(g, m.as) }];
    });
  } else {
    const n = shape.number;
    if (n === undefined) return undefined;
    const title = result.columns.find((c) => c !== n && c.effect === 'allow');
    valueName = n.displayName;
    categoryName = title?.displayName ?? 'Record';
    money = n.currency?.code;
    all = result.page.objects.filter((o) => typeof o.values[n.apiName] === 'number' && !o.disputed.includes(n.apiName) && !o.masked.includes(n.apiName) && !o.redacted.includes(n.apiName))
      .map((o) => ({
        label: title === undefined || o.redacted.includes(title.apiName) || o.masked.includes(title.apiName) ? o.id.slice(0, 8) : valueText(title, o.values[title.apiName], o.values),
        value: o.values[n.apiName] as number, text: valueText(n, o.values[n.apiName], o.values),
      }));
  }
  if (all.length === 0) return undefined;
  all.sort((a, b) => b.value - a.value);
  const items = all.slice(0, MOST_BARS);
  return {
    kind: 'bars', archetype: 'ranking', title: `${valueName}, highest first`, valueName, categoryName, items, money,
    note: all.length > items.length ? `The ${items.length} highest of ${formatNumber(all.length)}; the table holds them all.` : undefined,
  };
}

function parts(result: Result, names: ChartNames): Drawing | undefined {
  const m = result.measures[0]!;
  const valueName = measureName(m, names, result.subjectTypeId);
  const money = sharedCode(result.page.groups, m.as);
  const items = result.page.groups.flatMap((g) => {
    const value = g.measures[m.as];
    return value === null || value === undefined || value <= 0 ? [] : [{ label: keyText(result, g.key), value, text: measureText(g, m.as) }];
  }).sort((a, b) => b.value - a.value);
  const total = items.reduce((s, p) => s + p.value, 0);
  if (items.length === 0 || total <= 0) return undefined;
  const categoryName = result.columns.find((c) => result.page.groups[0] !== undefined && c.apiName in result.page.groups[0].key)?.displayName ?? 'Part';
  return {
    kind: 'bars', archetype: 'composition', title: `${valueName}: the parts of ${formatAmount(total, money)}`, valueName, categoryName, money,
    items: items.map((p) => ({ ...p, share: (100 * p.value) / total })),
  };
}

function series(result: Result, shape: Shape, names: ChartNames): Drawing | undefined {
  const time = shape.time;
  if (time === undefined) return undefined;
  let points: (Item & { t: number })[];
  let valueName: string;
  let money: string | undefined;
  const at = (v: unknown) => Date.parse(time.dataType === 'date' && typeof v === 'string' ? `${v.slice(0, 10)}T00:00:00Z` : String(v ?? ''));
  if (result.kind === 'groups') {
    const m = result.measures[0];
    if (m === undefined) return undefined;
    valueName = measureName(m, names, result.subjectTypeId);
    money = sharedCode(result.page.groups, m.as);
    points = result.page.groups.flatMap((g) => {
      const value = g.measures[m.as];
      return value === null || value === undefined ? [] : [{ label: valueText(time, g.key[time.apiName]), t: at(g.key[time.apiName]), value, text: measureText(g, m.as) }];
    });
  } else {
    const n = shape.number;
    if (n === undefined) return undefined;
    valueName = n.displayName;
    money = n.currency?.code;
    points = result.page.objects.filter((o) => typeof o.values[n.apiName] === 'number' && !o.disputed.includes(n.apiName) && !o.masked.includes(n.apiName) && !o.redacted.includes(n.apiName))
      .map((o) => ({ label: valueText(time, o.values[time.apiName]), t: at(o.values[time.apiName]), value: o.values[n.apiName] as number, text: valueText(n, o.values[n.apiName], o.values) }));
  }
  const total = result.kind === 'groups' ? result.page.groups.length : result.page.objects.length;
  const valid = points.filter((p) => !Number.isNaN(p.t)).sort((a, b) => a.t - b.t);
  if (valid.length < 2) return undefined;
  const lo = Math.min(0, ...valid.map((p) => p.value));
  const hi = Math.max(...valid.map((p) => p.value), lo + 1);
  const axis = (v: number) => (money !== undefined ? formatAmount(v, money) : formatNumber(v, 2));
  const missing = total - valid.length;
  return {
    kind: 'line', archetype: 'series', title: `${valueName} over ${time.displayName.toLowerCase()}`, valueName, categoryName: time.displayName,
    items: valid, lo, hi, low: axis(lo), high: axis(hi), money,
    note: missing > 0 ? `${plural(missing, 'point')} without a value or a time ${missing === 1 ? 'is' : 'are'} not drawn.` : undefined,
  };
}

/** Values beyond 1.5 interquartile ranges of the middle half: the outliers a distribution marks. */
function fences(values: number[]): { low: number; high: number } {
  const s = [...values].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]!;
  const iqr = q(0.75) - q(0.25);
  return { low: q(0.25) - 1.5 * iqr, high: q(0.75) + 1.5 * iqr };
}

function distribution(result: Result, shape: Shape): Drawing | undefined {
  const n = shape.number;
  if (n === undefined || result.kind !== 'objects') return undefined;
  const title = result.columns.find((c) => c !== n && c.effect === 'allow');
  const items = result.page.objects.filter((o) => typeof o.values[n.apiName] === 'number' && !o.disputed.includes(n.apiName) && !o.masked.includes(n.apiName) && !o.redacted.includes(n.apiName))
    .map((o) => ({ label: title !== undefined ? valueText(title, o.values[title.apiName], o.values) : o.id.slice(0, 8), value: o.values[n.apiName] as number, text: valueText(n, o.values[n.apiName], o.values) }));
  if (items.length === 0) return undefined;
  const values = items.map((i) => i.value);
  const { low, high } = fences(values);
  const min = Math.min(...values);
  const max = Math.max(...values, min + 1);
  const count = 20;
  const width = (max - min) / count;
  const bins = Array.from({ length: count }, (_, i) => ({ from: min + i * width, to: min + (i + 1) * width, count: 0, label: '' }));
  for (const v of values) bins[Math.min(count - 1, Math.floor((v - min) / width))]!.count += 1;
  for (const b of bins) b.label = `${formatNumber(b.from, 2)} to ${formatNumber(b.to, 2)}`;
  const outliers = items.filter((i) => i.value < low || i.value > high).sort((a, b) => b.value - a.value).map((o) => ({ ...o, at: (o.value - min) / (max - min) }));
  return {
    kind: 'histogram', archetype: 'distribution', title: `${n.displayName} across ${plural(values.length, 'record')}`, valueName: n.displayName, bins,
    min: valueText(n, min), max: valueText(n, max), outliers,
    note: outliers.length > 0 ? `${plural(outliers.length, 'outlier')}, beyond one and a half times the spread of the middle half, marked with a triangle.` : 'No outliers.',
  };
}

function figure(result: Result, names: ChartNames): Drawing | undefined {
  const m = result.measures[0];
  const group = result.page.groups[0];
  if (m === undefined || group === undefined) return undefined;
  const name = measureName(m, names, result.subjectTypeId);
  return { kind: 'figure', archetype: 'figure', title: m.fn === 'count' ? name : `${name}, over ${plural(group.objects, 'record')}`, text: mixedOf(group, m.as).length > 1 ? 'Not added' : measureText(group, m.as) };
}

function graph(result: Result, shape: Shape, archetype: 'chain' | 'hierarchy' | 'network'): Drawing | undefined {
  const ids = [...new Set(shape.edges.flat())];
  if (ids.length === 0 || ids.length > MOST_NODES) return undefined;
  const index = new Map(ids.map((id, i) => [id, i]));
  const out = layout({
    kind: archetype === 'network' ? 'graph_force' : archetype === 'hierarchy' ? 'hierarchy' : 'graph_layered',
    nodes: ids.map((id) => ({ id })), edges: shape.edges.map(([a, b]) => [index.get(a)!, index.get(b)!] as [number, number]),
  });
  const pts = out.positions.map((p): [number, number] => p ?? [0, 0]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs, Math.min(...xs) + 1), Math.min(...ys), Math.max(...ys, Math.min(...ys) + 1)];
  const titleColumn = result.columns.find((c) => c.effect === 'allow');
  const back = new Set(out.backEdges);
  return {
    kind: 'graph', archetype, title: `${plural(ids.length, 'record')} and ${plural(shape.edges.length, 'link')} between them`, directed: shape.structure.edgesDirected,
    nodes: ids.map((id, i) => {
      const o = result.page.objects.find((x) => x.id === id);
      const label = o !== undefined && titleColumn !== undefined && !o.redacted.includes(titleColumn.apiName) && !o.masked.includes(titleColumn.apiName)
        ? valueText(titleColumn, o.values[titleColumn.apiName], o.values) : id.slice(0, 8);
      return { label, x: (pts[i]![0] - x0) / (x1 - x0), y: (pts[i]![1] - y0) / (y1 - y0) };
    }),
    edges: shape.edges.map(([a, b], i) => ({ from: index.get(a)!, to: index.get(b)!, back: back.has(i) })),
  };
}

// ----------------------------------------------------------------------------- where the marks go

export type Tone = 'mark' | 'alt' | 'line' | 'axis' | 'edge' | 'text' | 'muted' | 'outlier';
export type Mark =
  | { m: 'rect'; x: number; y: number; w: number; h: number; tone: Tone }
  | { m: 'line'; x1: number; y1: number; x2: number; y2: number; tone: Tone; dashed?: boolean; arrow?: boolean }
  | { m: 'path'; points: [number, number][]; tone: Tone }
  | { m: 'circle'; cx: number; cy: number; r: number; tone: Tone }
  | { m: 'triangle'; cx: number; cy: number; size: number; tone: Tone }
  | { m: 'text'; x: number; y: number; text: string; anchor: 'start' | 'middle' | 'end'; size: number; tone: Tone; bold?: boolean };
export interface Picture { width: number; height: number; marks: Mark[] }

/** The colours each tone is drawn in, as the web client's light theme draws them (the accent at its marks' strengths). */
export const TONES: Readonly<Record<Tone, string>> = {
  mark: '8D57E1', alt: 'CCB4F2', line: '6D28D9', axis: 'C4C4C8', edge: 'A1A1AA', text: '1B1D21', muted: '5F6368', outlier: 'B45309',
};

export const W = 640;

export function pictureOf(d: Drawing): Picture {
  const marks: Mark[] = [];
  const text = (x: number, y: number, t: string, anchor: 'start' | 'middle' | 'end' = 'start', size = 12, tone: Tone = 'text', bold = false) =>
    marks.push({ m: 'text', x, y, text: t, anchor, size, tone, bold });
  switch (d.kind) {
    case 'bars': {
      const rowH = 26;
      const max = Math.max(...d.items.map((r) => Math.abs(r.value)), 1);
      d.items.forEach((r, i) => {
        const y = i * rowH + 4;
        const width = Math.max(1, ((W - 300) * Math.abs(r.value)) / max);
        text(186, y + 16, cut(r.label, 28), 'end');
        marks.push({ m: 'rect', x: 194, y: y + 3, w: width, h: 18, tone: d.archetype === 'composition' && i % 2 === 1 ? 'alt' : 'mark' });
        text(202 + width, y + 16, r.share === undefined ? r.text : `${r.text} (${formatNumber(r.share, 1)}%)`, 'start', 12, 'text', true);
      });
      return { width: W, height: d.items.length * rowH + 8, marks };
    }
    case 'line': {
      const H = 260;
      const pad = { l: 72, r: 20, t: 14, b: 34 };
      const t0 = d.items[0]!.t;
      const t1 = d.items.at(-1)!.t;
      const x = (t: number) => pad.l + ((W - pad.l - pad.r) * (t - t0)) / Math.max(1, t1 - t0);
      const y = (v: number) => H - pad.b - ((H - pad.t - pad.b) * (v - d.lo)) / (d.hi - d.lo);
      marks.push({ m: 'line', x1: pad.l, y1: pad.t, x2: W - pad.r, y2: pad.t, tone: 'axis', dashed: true });
      marks.push({ m: 'line', x1: pad.l, y1: H - pad.b, x2: W - pad.r, y2: H - pad.b, tone: 'axis' });
      marks.push({ m: 'line', x1: pad.l, y1: pad.t, x2: pad.l, y2: H - pad.b, tone: 'axis' });
      text(pad.l - 8, pad.t + 4, d.high, 'end', 11, 'muted');
      text(pad.l - 8, H - pad.b + 4, d.low, 'end', 11, 'muted');
      text(pad.l, H - 10, d.items[0]!.label, 'start', 11, 'muted');
      text(W - pad.r, H - 10, d.items.at(-1)!.label, 'end', 11, 'muted');
      marks.push({ m: 'path', points: d.items.map((p) => [x(p.t), y(p.value)]), tone: 'line' });
      if (d.items.length <= 60) for (const p of d.items) marks.push({ m: 'circle', cx: x(p.t), cy: y(p.value), r: 3.5, tone: 'line' });
      return { width: W, height: H, marks };
    }
    case 'histogram': {
      const H = 220;
      const pad = { l: 44, r: 16, t: 12, b: 34 };
      const top = Math.max(...d.bins.map((b) => b.count), 1);
      const bw = (W - pad.l - pad.r) / d.bins.length;
      d.bins.forEach((b, i) => {
        const h = ((H - pad.t - pad.b) * b.count) / top;
        if (h > 0) marks.push({ m: 'rect', x: pad.l + i * bw + 1, y: H - pad.b - h, w: Math.max(1, bw - 2), h, tone: 'mark' });
      });
      marks.push({ m: 'line', x1: pad.l, y1: H - pad.b, x2: W - pad.r, y2: H - pad.b, tone: 'axis' });
      text(pad.l, H - 10, d.min, 'start', 11, 'muted');
      text(W - pad.r, H - 10, d.max, 'end', 11, 'muted');
      text(pad.l - 8, pad.t + 8, formatNumber(top), 'end', 11, 'muted');
      for (const o of d.outliers) marks.push({ m: 'triangle', cx: pad.l + (W - pad.l - pad.r) * o.at, cy: H - pad.b + 8, size: 9, tone: 'outlier' });
      return { width: W, height: H, marks };
    }
    case 'figure': {
      text(0, 52, d.text, 'start', 44, 'text', true);
      return { width: W, height: 68, marks };
    }
    case 'graph': {
      const H = 360;
      const sx = (v: number) => 48 + (W - 96) * v;
      const sy = (v: number) => 30 + (H - 60) * v;
      for (const e of d.edges) {
        const a = d.nodes[e.from]!;
        const b = d.nodes[e.to]!;
        // The line stops at the node's edge, so an arrow's head is seen.
        const [x1, y1, x2, y2] = [sx(a.x), sy(a.y), sx(b.x), sy(b.y)];
        const len = Math.hypot(x2 - x1, y2 - y1) || 1;
        marks.push({ m: 'line', x1, y1, x2: x2 - ((x2 - x1) * 8) / len, y2: y2 - ((y2 - y1) * 8) / len, tone: 'edge', dashed: e.back, arrow: d.directed });
      }
      for (const n of d.nodes) {
        marks.push({ m: 'circle', cx: sx(n.x), cy: sy(n.y), r: 6, tone: 'mark' });
        text(sx(n.x), sy(n.y) - 11, cut(n.label, 20), 'middle', 11);
      }
      return { width: W, height: H, marks };
    }
  }
}

// ----------------------------------------------------------------------------- SVG

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();
export const FONT = 'Helvetica, Arial, sans-serif';

/** The marks as SVG elements, placed at (x, y). */
export function svgMarks(p: Picture, x = 0, y = 0): string {
  const out: string[] = [`<g transform="translate(${n2(x)} ${n2(y)})">`];
  const arrow = p.marks.some((m) => m.m === 'line' && m.arrow === true);
  if (arrow) out.push(`<defs><marker id="silo-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#${TONES.edge}"/></marker></defs>`);
  for (const m of p.marks) {
    switch (m.m) {
      case 'rect': out.push(`<rect x="${n2(m.x)}" y="${n2(m.y)}" width="${n2(m.w)}" height="${n2(m.h)}" rx="3" fill="#${TONES[m.tone]}"/>`); break;
      case 'line': out.push(`<line x1="${n2(m.x1)}" y1="${n2(m.y1)}" x2="${n2(m.x2)}" y2="${n2(m.y2)}" stroke="#${TONES[m.tone]}" stroke-width="${m.tone === 'edge' ? 1.5 : 1}"${m.dashed === true ? ' stroke-dasharray="4 3"' : ''}${m.arrow === true ? ' marker-end="url(#silo-arrow)"' : ''}/>`); break;
      case 'path': out.push(`<polyline points="${m.points.map(([a, b]) => `${n2(a)},${n2(b)}`).join(' ')}" fill="none" stroke="#${TONES[m.tone]}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`); break;
      case 'circle': out.push(`<circle cx="${n2(m.cx)}" cy="${n2(m.cy)}" r="${n2(m.r)}" fill="#${TONES[m.tone]}"/>`); break;
      case 'triangle': out.push(`<path d="M${n2(m.cx)} ${n2(m.cy - m.size / 2)}L${n2(m.cx + m.size / 2)} ${n2(m.cy + m.size / 2)}L${n2(m.cx - m.size / 2)} ${n2(m.cy + m.size / 2)}z" fill="#${TONES[m.tone]}"/>`); break;
      case 'text': out.push(`<text x="${n2(m.x)}" y="${n2(m.y)}" font-size="${m.size}"${m.bold === true ? ' font-weight="600"' : ''} fill="#${TONES[m.tone]}"${m.anchor === 'start' ? '' : ` text-anchor="${m.anchor}"`}>${esc(m.text)}</text>`); break;
    }
  }
  out.push('</g>');
  return out.join('');
}

/** A chart for a web page: its marks, as wide as the page allows, no script. */
export function chartSvg(d: Drawing): string {
  const p = pictureOf(d);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${p.width} ${p.height}" width="100%" style="max-width:${p.width}px" font-family="${FONT}" role="img" aria-label="${esc(d.title)}">${svgMarks(p)}</svg>`;
}

/** What a picture of a chart prints around it: its markings above all and below, its name, when it was read and from where. */
export interface PictureFrame { name: string; markings: readonly string[]; computedAt: string; sources?: readonly string[] | undefined }

/**
 * A picture of a chart, whole (ENG-861): the markings at its head and foot (invariant 7), its name, the chart and what the
 * chart says of itself, then when it was read and from which systems. Its own size, white behind, no script: the SVG an
 * exporter keeps, and the one their browser draws as a PNG.
 */
export function pictureSvg(d: Drawing, frame: PictureFrame): { svg: string; width: number; height: number } {
  const p = pictureOf(d);
  const pad = 32;
  const width = p.width + 2 * pad;
  const marking = frame.markings.length === 0 ? 'Markings: none' : `Markings: ${frame.markings.join('; ')}`;
  const wrapAt = (s: string, size: number) => {
    const max = Math.max(20, Math.floor(p.width / (size * 0.55)));
    const lines: string[] = [];
    let line = '';
    for (const word of s.split(/\s+/)) {
      if (line !== '' && line.length + 1 + word.length > max) { lines.push(line); line = word; } else line = line === '' ? word : `${line} ${word}`;
    }
    if (line !== '') lines.push(line);
    return lines;
  };
  const head = [
    `<text x="${width / 2}" y="26" font-size="12" font-weight="700" fill="#${TONES.text}" text-anchor="middle">${esc(marking)}</text>`,
    `<line x1="${pad}" y1="38" x2="${width - pad}" y2="38" stroke="#${TONES.axis}"/>`,
  ];
  let y = 66;
  const titles = wrapAt(frame.name, 18).map((line) => { const t = `<text x="${pad}" y="${y}" font-size="18" font-weight="700" fill="#${TONES.text}">${esc(line)}</text>`; y += 24; return t; });
  const subtitle = `<text x="${pad}" y="${y}" font-size="13" fill="#${TONES.muted}">${esc(d.title)}</text>`;
  y += 22;
  const chart = svgMarks(p, pad, y);
  y += p.height + 18;
  const notes = (d.note === undefined ? [] : wrapAt(d.note, 12)).map((line) => { const t = `<text x="${pad}" y="${y}" font-size="12" fill="#${TONES.muted}">${esc(line)}</text>`; y += 17; return t; });
  const read = `Read ${frame.computedAt.replace('T', ' ').slice(0, 16)} UTC${frame.sources !== undefined && frame.sources.length > 0 ? ` from ${frame.sources.join(', ')}` : ''}`;
  const foot = wrapAt(read, 11).map((line) => { y += 16; return `<text x="${pad}" y="${y}" font-size="11" fill="#${TONES.muted}">${esc(line)}</text>`; });
  y += 18;
  const bottom = [
    `<line x1="${pad}" y1="${y}" x2="${width - pad}" y2="${y}" stroke="#${TONES.axis}"/>`,
    `<text x="${width / 2}" y="${y + 22}" font-size="12" font-weight="700" fill="#${TONES.text}" text-anchor="middle">${esc(marking)}</text>`,
  ];
  const height = Math.ceil(y + 36);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${FONT}">`
    + `<title>${esc(`${frame.name} (${marking})`)}</title><rect width="100%" height="100%" fill="#FFFFFF"/>`
    + [...head, ...titles, subtitle, chart, ...notes, ...foot, ...bottom].join('') + '</svg>';
  return { svg, width, height };
}
