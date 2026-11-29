// A drawing as a site plan's image (D355): a flattened DXF (dxf.util.ts) drawn on white, fitted
// to at most LONG_SIDE pixels on its longer side, as a PNG the canvas serves as it serves any plan.
// Pure: no I/O.
//
// Lines are drawn with coverage at their edges, so they stay visible when the canvas shows the plan
// smaller; solids are filled; points are small crosses. Colours are the drawing's own, except that
// white (colour 7, white on a CAD program's dark screen) is drawn black and a colour too pale to
// see on white is darkened. Text is lettered in Silo's own stroke font: capitals, figures and the
// usual signs, small letters as small capitals, accents dropped; text too small to read at the
// plan's size is not drawn.

import { GLYPH_ADVANCE, type Flattened, type Point2 } from './dxf.util.ts';
import { encodePng } from './rasterTiles.util.ts';

export const LONG_SIDE = 4096;
const MARGIN = 32;

/** How drawing coordinates map to a plan's pixels: x right, y down, the drawing's extent inside a margin. */
export interface PlanTransform { scale: number; minX: number; maxY: number; margin: number; width: number; height: number }

export function planTransform(extent: [number, number, number, number] | null, longSide = LONG_SIDE): PlanTransform {
  const [minX, minY, maxX, maxY] = extent ?? [0, 0, 1, 1];
  const w = maxX - minX;
  const h = maxY - minY;
  const span = Math.max(w, h);
  const scale = span < 1e-9 ? 1 : (longSide - 2 * MARGIN) / span;
  return { scale, minX, maxY, margin: MARGIN, width: Math.max(1, Math.ceil(w * scale + 2 * MARGIN)), height: Math.max(1, Math.ceil(h * scale + 2 * MARGIN)) };
}

export const toPlan = (t: PlanTransform, x: number, y: number): Point2 => [t.margin + (x - t.minX) * t.scale, t.margin + (t.maxY - y) * t.scale];
export const fromPlan = (t: PlanTransform, px: number, py: number): Point2 => [t.minX + (px - t.margin) / t.scale, t.maxY - (py - t.margin) / t.scale];

// ----------------------------------------------------------------------------- lettering

// Each glyph on a grid 4 wide and 6 high (the capital height), baseline at 0: strokes separated by
// '|', points by spaces.
const GLYPHS: Readonly<Record<string, string>> = {
  A: '0,0 0,4 2,6 4,4 4,0|0,3 4,3', B: '0,0 0,6 3,6 4,5 4,4 3,3 0,3|3,3 4,2 4,1 3,0 0,0', C: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1',
  D: '0,0 0,6 2,6 4,4 4,2 2,0 0,0', E: '4,0 0,0 0,6 4,6|0,3 3,3', F: '0,0 0,6 4,6|0,3 3,3', G: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,3 2,3',
  H: '0,0 0,6|4,0 4,6|0,3 4,3', I: '1,0 3,0|2,0 2,6|1,6 3,6', J: '0,1 1,0 2,0 3,1 3,6|2,6 4,6', K: '0,0 0,6|4,6 0,2|1,3 4,0', L: '0,6 0,0 4,0',
  M: '0,0 0,6 2,3 4,6 4,0', N: '0,0 0,6 4,0 4,6', O: '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0', P: '0,0 0,6 3,6 4,5 4,4 3,3 0,3',
  Q: '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0|2,2 4,0', R: '0,0 0,6 3,6 4,5 4,4 3,3 0,3|2,3 4,0', S: '4,5 3,6 1,6 0,5 0,4 1,3 3,3 4,2 4,1 3,0 1,0 0,1',
  T: '0,6 4,6|2,6 2,0', U: '0,6 0,1 1,0 3,0 4,1 4,6', V: '0,6 2,0 4,6', W: '0,6 1,0 2,3 3,0 4,6', X: '0,0 4,6|0,6 4,0', Y: '0,6 2,3 4,6|2,3 2,0',
  Z: '0,6 4,6 0,0 4,0',
  0: '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0|0,1 4,5', 1: '1,5 2,6 2,0|1,0 3,0', 2: '0,5 1,6 3,6 4,5 4,4 0,0 4,0',
  3: '0,5 1,6 3,6 4,5 4,4 3,3 4,2 4,1 3,0 1,0 0,1|1,3 3,3', 4: '3,0 3,6 0,2 4,2', 5: '4,6 0,6 0,3 3,3 4,2 4,1 3,0 1,0 0,1',
  6: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,2 3,3 0,3', 7: '0,6 4,6 1,0', 8: '1,3 0,4 0,5 1,6 3,6 4,5 4,4 3,3 1,3 0,2 0,1 1,0 3,0 4,1 4,2 3,3',
  9: '0,1 1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,4 1,3 4,3',
  '.': '1.7,0 2.3,0 2.3,0.6 1.7,0.6 1.7,0', ',': '2,0.6 2,0 1.2,-1', '-': '1,3 3,3', _: '0,-0.6 4,-0.6', '/': '0,0 4,6', '\\': '0,6 4,0',
  '(': '3,6 2,5 1.5,3 2,1 3,0', ')': '1,6 2,5 2.5,3 2,1 1,0', '[': '3,6 1,6 1,0 3,0', ']': '1,6 3,6 3,0 1,0', '{': '3,6 2,5 2,3.5 1,3 2,2.5 2,1 3,0',
  '}': '1,6 2,5 2,3.5 3,3 2,2.5 2,1 1,0', ':': '2,1 2,1.6|2,4 2,4.6', ';': '2,4 2,4.6|2,1.6 2,1 1.2,0', "'": '2,6 2,4.5', '"': '1.4,6 1.4,4.5|2.6,6 2.6,4.5',
  '#': '1,0 1,6|3,0 3,6|0,2 4,2|0,4 4,4', '&': '4,0 1,4 1,5 2,6 3,5 3,4 0,2 0,1 1,0 2,0 4,2', '+': '2,1 2,5|0,3 4,3', '=': '0,2 4,2|0,4 4,4',
  '%': '0,6 1,6 1,5 0,5 0,6|3,1 4,1 4,0 3,0 3,1|0,0 4,6', '*': '2,1 2,5|0.5,2 3.5,4|0.5,4 3.5,2', '!': '2,6 2,2|2,0 2,0.6',
  '?': '0,5 1,6 3,6 4,5 4,4 2,3 2,2|2,0 2,0.6', '<': '4,5 0,3 4,1', '>': '0,5 4,3 0,1', '@': '3,2 3,4 1,4 1,2 3,2 4,2 4,5 3,6 1,6 0,5 0,1 1,0 4,0',
  $: '4,5 3,6 1,6 0,5 0,4 1,3 3,3 4,2 4,1 3,0 1,0 0,1|2,7 2,-1', '^': '1,4 2,6 3,4', '~': '0,3 1,4 3,2 4,3', '|': '2,-1 2,7', '`': '1.5,6 2.5,5',
  '°': '1.5,6 2.5,6 2.5,5 1.5,5 1.5,6', 'Ø': '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0|0,0 4,6', '±': '2,2 2,5|0.5,3.5 3.5,3.5|0.5,1 3.5,1',
  '²': '1,6 2,6.5 3,6 3,5.5 1,4.5 3,4.5', '³': '1,6.3 3,6.3 2,5.6 3,5.2 2,4.5 1,4.8',
};
const UNKNOWN = '0,0 4,0 4,6 0,6 0,0';

type Strokes = Point2[][];
const parsed = new Map<string, Strokes>();
function strokesOf(ch: string): { strokes: Strokes; small: boolean } {
  const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const upper = base.toUpperCase();
  const small = base !== upper && base.length === 1;
  const key = GLYPHS[base] !== undefined ? base : GLYPHS[upper] !== undefined ? upper : ch.trim() === '' ? ' ' : '\u0000';
  let strokes = parsed.get(key);
  if (strokes === undefined) {
    const source = key === ' ' ? '' : key === '\u0000' ? UNKNOWN : GLYPHS[key]!;
    strokes = source === '' ? [] : source.split('|').map((s) => s.split(' ').map((p) => p.split(',').map(Number) as Point2));
    parsed.set(key, strokes);
  }
  return { strokes, small: small && GLYPHS[base] === undefined };
}

/** Text's strokes in its own frame (x along the line, y up, in units of its height), aligned as asked. */
export function letter(value: string, halign: 'left' | 'centre' | 'right', valign: 'baseline' | 'bottom' | 'middle' | 'top', widthFactor: number): Strokes {
  const unit = 1 / 6;
  const chars = [...value];
  const advance = GLYPH_ADVANCE * widthFactor;
  const width = chars.length * advance;
  const dx = halign === 'left' ? 0 : halign === 'centre' ? -width / 2 : -width;
  const dy = valign === 'baseline' ? 0 : valign === 'bottom' ? 2 * unit : valign === 'middle' ? -3 * unit : -6 * unit;
  const out: Strokes = [];
  chars.forEach((ch, i) => {
    const { strokes, small } = strokesOf(ch);
    const sy = small ? 0.72 : 1;
    const x0 = dx + i * advance + (advance - 4 * unit * widthFactor) / 2;
    for (const stroke of strokes) out.push(stroke.map(([x, y]) => [x0 + x * unit * widthFactor, dy + y * unit * sy] as Point2));
  });
  return out;
}

// ----------------------------------------------------------------------------- drawing

class Canvas {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.rgba = new Uint8Array(width * height * 4).fill(255);
  }

  blend(x: number, y: number, rgb: number, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    const k = Math.min(1, a);
    this.rgba[i] = Math.round(this.rgba[i]! * (1 - k) + (rgb >> 16) * k);
    this.rgba[i + 1] = Math.round(this.rgba[i + 1]! * (1 - k) + ((rgb >> 8) & 0xff) * k);
    this.rgba[i + 2] = Math.round(this.rgba[i + 2]! * (1 - k) + (rgb & 0xff) * k);
  }

  /** A segment of a given width, each pixel covered by how far its centre lies within the stroke. */
  segment(x0: number, y0: number, x1: number, y1: number, width: number, rgb: number): void {
    const hw = width / 2;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const distance = (px: number, py: number) => {
      if (len2 < 1e-12) return Math.hypot(px - x0, py - y0);
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2));
      return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    };
    const steep = Math.abs(dy) > Math.abs(dx);
    const [u0, u1] = steep ? [Math.min(y0, y1), Math.max(y0, y1)] : [Math.min(x0, x1), Math.max(x0, x1)];
    const slope = steep ? (Math.abs(dy) < 1e-12 ? 0 : dx / dy) : (Math.abs(dx) < 1e-12 ? 0 : dy / dx);
    const reach = hw * Math.sqrt(1 + slope * slope) + 1.5;
    const from = Math.max(0, Math.floor(u0 - hw - 1));
    const to = Math.min(steep ? this.height - 1 : this.width - 1, Math.ceil(u1 + hw + 1));
    for (let u = from; u <= to; u++) {
      const uc = Math.max(u0, Math.min(u1, u + 0.5));
      const v = steep ? x0 + (uc - y0) * slope : y0 + (uc - x0) * slope;
      for (let w = Math.floor(v - reach); w <= Math.ceil(v + reach); w++) {
        const [px, py] = steep ? [w, u] : [u, w];
        const coverage = hw + 0.5 - distance(px + 0.5, py + 0.5);
        if (coverage > 0) this.blend(px, py, rgb, coverage);
      }
    }
  }

  /** A polygon filled at pixel centres, even-odd. */
  fill(points: readonly Point2[], rgb: number): void {
    if (points.length < 3) return;
    const ys = points.map((p) => p[1]);
    const top = Math.max(0, Math.floor(Math.min(...ys)));
    const bottom = Math.min(this.height - 1, Math.ceil(Math.max(...ys)));
    for (let y = top; y <= bottom; y++) {
      const cy = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[(i + 1) % points.length]!;
        if ((ay <= cy && by > cy) || (by <= cy && ay > cy)) xs.push(ax + ((cy - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        for (let x = Math.max(0, Math.ceil(xs[i]! - 0.5)); x <= Math.min(this.width - 1, Math.floor(xs[i + 1]! - 0.5)); x++) this.blend(x, y, rgb, 1);
      }
    }
  }
}

/** The drawing's colour as drawn on white: white as black, anything too pale darkened. */
export function onWhite(rgb: number): number {
  if (rgb === 0xffffff) return 0x000000;
  const r = rgb >> 16;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (luminance <= 0.6) return rgb;
  const k = 0.55 / luminance;
  return (Math.round(r * k) << 16) | (Math.round(g * k) << 8) | Math.round(b * k);
}

/** The smallest text height, in pixels, worth lettering. */
const MIN_TEXT_PX = 4;

/** The flattened drawing as a PNG of the plan transform's size. */
export function rasteriseDrawing(flat: Flattened, t: PlanTransform): Buffer {
  const canvas = new Canvas(t.width, t.height);
  const line = Math.max(1, Math.round(Math.max(t.width, t.height) / 2048));
  const px = (p: Point2) => toPlan(t, p[0], p[1]);
  // Fills first, so lines and text stay on top of them.
  for (const p of flat.primitives) if (p.kind === 'fill') canvas.fill(p.points.map(px), onWhite(p.rgb));
  for (const p of flat.primitives) {
    switch (p.kind) {
      case 'path': {
        const points = p.points.map(px);
        const colour = onWhite(p.rgb);
        for (let i = 0; i + 1 < points.length; i++) canvas.segment(points[i]![0], points[i]![1], points[i + 1]![0], points[i + 1]![1], line, colour);
        if (p.closed && points.length > 2) canvas.segment(points[points.length - 1]![0], points[points.length - 1]![1], points[0]![0], points[0]![1], line, colour);
        break;
      }
      case 'fill': {
        const points = p.points.map(px);
        for (let i = 0; i < points.length; i++) {
          const a = points[i]!;
          const b = points[(i + 1) % points.length]!;
          canvas.segment(a[0], a[1], b[0], b[1], 1, onWhite(p.rgb));
        }
        break;
      }
      case 'point': {
        const [x, y] = px(p.at);
        const r = line * 2;
        canvas.segment(x - r, y, x + r, y, line, onWhite(p.rgb));
        canvas.segment(x, y - r, x, y + r, line, onWhite(p.rgb));
        break;
      }
      case 'text': {
        const height = p.height * t.scale;
        if (height < MIN_TEXT_PX) break;
        const cos = Math.cos(p.rotation);
        const sin = Math.sin(p.rotation);
        const width = Math.max(1, Math.min(line * 1.5, height / 10));
        const colour = onWhite(p.rgb);
        for (const stroke of letter(p.value, p.halign, p.valign, p.widthFactor)) {
          const points = stroke.map(([lx, ly]) => px([p.at[0] + (cos * lx - sin * ly) * p.height, p.at[1] + (sin * lx + cos * ly) * p.height]));
          if (points.length === 1) canvas.segment(points[0]![0], points[0]![1], points[0]![0], points[0]![1], width, colour);
          for (let i = 0; i + 1 < points.length; i++) canvas.segment(points[i]![0], points[i]![1], points[i + 1]![0], points[i + 1]![1], width, colour);
        }
        break;
      }
    }
  }
  return encodePng(t.width, t.height, canvas.rgba);
}
