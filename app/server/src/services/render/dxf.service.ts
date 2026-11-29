// A canvas exported as a DXF drawing (D355; spec 29.10): what the PDF prints, as CAD line work on
// layers a CAD program can switch, in a file any CAD program opens (utils/dxfWrite.util.ts).
//
// - Over a plan registered from a drawing, the drawing itself comes first, whole, in its own
//   coordinates and units, and every object is placed in those coordinates, so the export lies
//   exactly over the original. Over an image plan, the plan's frame is drawn in its pixels. Any
//   other layout is drawn in its own units, y up.
// - Each object is its state's shape (a circle, a triangle, a square with a cross, a circle with
//   "?", a clock) on SILO_OBJECTS in its state's colour, with its label and state beside it on
//   SILO_LABELS: colour is never the only sign (28.4). Links are lines on SILO_LINKS, those closing
//   a cycle on SILO_LINKS_CYCLE; a hierarchy's containers, stage and lane names and the present on
//   a timeline have layers of their own.
// - What must travel with it travels inside it (invariants 7 and 10): its markings, when it was
//   computed, each source's state age and its flags are comments at the head of the file and text
//   on SILO_STAMP above the drawing, the markings first.

import type { Drawing } from '../../utils/dxf.util.ts';
import { fromPlan, type PlanTransform } from '../../utils/drawingRaster.util.ts';
import { drawingAsDxf, dxfBytes, writeDxf, type DxfOut, type OutEntity } from '../../utils/dxfWrite.util.ts';
import type { CanvasDrawing, DrawnState } from './pdf.service.ts';

export const DXF_CONTENT_TYPE = 'image/vnd.dxf';

export type CanvasDxf = Omit<CanvasDrawing, 'background'> & {
  plan?: { kind: 'drawing'; drawing: Drawing; transform: PlanTransform } | { kind: 'image'; width: number; height: number } | undefined;
};

/** ACI colours by state, as the PDF's fills: grey, orange, red, black (white on a dark screen), grey. */
const STATE_COLOUR: Readonly<Record<DrawnState, number>> = { normal: 8, warning: 30, failed: 1, unknown: 7, stale: 8 };

const LAYERS = [
  { name: 'SILO_STAMP', colour: 7 }, { name: 'SILO_OBJECTS', colour: 8 }, { name: 'SILO_LABELS', colour: 7 }, { name: 'SILO_LINKS', colour: 8 },
  { name: 'SILO_LINKS_CYCLE', colour: 5 }, { name: 'SILO_REGIONS', colour: 9 }, { name: 'SILO_GUIDES', colour: 7 }, { name: 'SILO_MARKS', colour: 7 },
  { name: 'SILO_PLAN', colour: 8 },
];

/** The state's shape at x, y with radius r, as the PDF draws it. */
function glyph(state: DrawnState, x: number, y: number, r: number): OutEntity[] {
  const layer = 'SILO_OBJECTS';
  const colour = STATE_COLOUR[state];
  const poly = (points: [number, number][]): OutEntity => ({ layer, colour, kind: 'polyline', vertices: points.map(([px, py]) => ({ x: px, y: py, z: 0, bulge: 0 })), closed: true, is3d: false, elevation: 0 });
  const line = (x1: number, y1: number, x2: number, y2: number): OutEntity => ({ layer, colour, kind: 'line', a: [x1, y1, 0], b: [x2, y2, 0] });
  switch (state) {
    case 'normal': return [{ layer, colour, kind: 'circle', centre: [x, y, 0], radius: r }];
    case 'warning': return [poly([[x, y + r * 1.15], [x + r * 1.1, y - r * 0.85], [x - r * 1.1, y - r * 0.85]])];
    case 'failed': return [poly([[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]]), line(x - r * 0.6, y - r * 0.6, x + r * 0.6, y + r * 0.6), line(x - r * 0.6, y + r * 0.6, x + r * 0.6, y - r * 0.6)];
    case 'unknown': return [{ layer, colour, kind: 'circle', centre: [x, y, 0], radius: r },
      { layer, colour, kind: 'text', at: [x, y, 0], align: [x, y, 0], height: r * 1.2, rotation: 0, widthFactor: 1, value: '?', halign: 4, valign: 0 }];
    case 'stale': return [{ layer, colour, kind: 'circle', centre: [x, y, 0], radius: r }, line(x, y, x, y + r * 0.62), line(x, y, x + r * 0.5, y - r * 0.1)];
  }
}

export function renderCanvasDxf(d: CanvasDxf): Buffer {
  const plan = d.plan;
  // Layout units (y down) to the file's coordinates: the drawing's own over a drawing plan, else y up.
  const at = (p: { x: number; y: number }): [number, number] => (plan?.kind === 'drawing' ? fromPlan(plan.transform, p.x, p.y) : [p.x, -p.y]);
  const base: DxfOut = plan?.kind === 'drawing' ? drawingAsDxf(plan.drawing) : { units: 0, layers: [], blocks: [], entities: [] };
  base.layers.push(...LAYERS);
  const entities = base.entities;

  // Sizes in the file's units: what the PDF's few points are on the page.
  const placed = d.nodes.map(at);
  const xs = [...placed.map((p) => p[0]), ...(plan?.kind === 'image' ? [0, plan.width] : []), ...(d.regions ?? []).flatMap((r) => [at({ x: r.x0, y: r.y0 })[0], at({ x: r.x1, y: r.y1 })[0]])];
  const ys = [...placed.map((p) => p[1]), ...(plan?.kind === 'image' ? [0, -plan.height] : []), ...(d.regions ?? []).flatMap((r) => [at({ x: r.x0, y: r.y0 })[1], at({ x: r.x1, y: r.y1 })[1]])];
  let extent: [number, number, number, number] = xs.length === 0 ? [0, 0, 1, 1] : [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  let unit: number;
  if (plan?.kind === 'drawing') {
    unit = 1 / plan.transform.scale;
    const t = plan.transform;
    const [x0, y0] = fromPlan(t, 0, t.height);
    const [x1, y1] = fromPlan(t, t.width, 0);
    extent = [Math.min(extent[0], x0), Math.min(extent[1], y0), Math.max(extent[2], x1), Math.max(extent[3], y1)];
  } else {
    unit = Math.max(extent[2] - extent[0], extent[3] - extent[1], 1) / 400;
  }
  const radius = 6 * unit;
  const textHeight = 9 * unit;

  if (plan?.kind === 'image') {
    entities.push({ layer: 'SILO_PLAN', kind: 'polyline', vertices: [[0, 0], [plan.width, 0], [plan.width, -plan.height], [0, -plan.height]].map(([x, y]) => ({ x: x!, y: y!, z: 0, bulge: 0 })), closed: true, is3d: false, elevation: 0 });
  }
  for (const r of d.regions ?? []) {
    const [x0, y0] = at({ x: r.x0, y: r.y0 });
    const [x1, y1] = at({ x: r.x1, y: r.y1 });
    entities.push({ layer: 'SILO_REGIONS', kind: 'polyline', vertices: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x!, y: y!, z: 0, bulge: 0 })), closed: true, is3d: false, elevation: 0 });
  }
  const back = new Set(d.backEdges ?? []);
  d.edges.forEach(([a, b], i) => {
    const from = placed[a];
    const to = placed[b];
    if (from === undefined || to === undefined) return;
    entities.push({ layer: back.has(i) ? 'SILO_LINKS_CYCLE' : 'SILO_LINKS', kind: 'line', a: [from[0], from[1], 0], b: [to[0], to[1], 0] });
  });
  for (const k of d.marks ?? []) {
    const [x1, y1] = at({ x: k.x0, y: k.y0 });
    const [x2, y2] = at({ x: k.x1, y: k.y1 });
    entities.push({ layer: 'SILO_MARKS', kind: 'line', a: [x1, y1, 0], b: [x2, y2, 0] },
      { layer: 'SILO_MARKS', kind: 'text', at: [x1 + unit * 2, y1 + unit * 3, 0], align: null, height: textHeight, rotation: 0, widthFactor: 1, value: k.text, halign: 0, valign: 0 });
  }
  for (const g of d.guides ?? []) {
    const [x, y] = at(g);
    entities.push({ layer: 'SILO_GUIDES', kind: 'text', at: [x, y + unit * 4, 0], align: null, height: textHeight, rotation: 0, widthFactor: 1, value: g.text, halign: 0, valign: 0 });
  }
  d.nodes.forEach((n, i) => {
    const [x, y] = placed[i]!;
    entities.push(...glyph(n.state, x, y, radius), {
      layer: 'SILO_LABELS', kind: 'text', at: [x + radius * 1.5, y - textHeight / 2, 0], align: null, height: textHeight, rotation: 0, widthFactor: 1,
      value: `${n.label} (${n.state}${n.expected === true ? ', expected' : ''})`, halign: 0, valign: 0,
    });
  });

  // What travels with it: above the drawing, the markings first.
  const markings = d.markings.length === 0 ? 'Markings: none' : `Markings: ${d.markings.join('; ')}`;
  const sources = d.sources.length === 0 ? 'Sources: none' : `State age by source: ${d.sources.map((s) => `${s.name} ${s.age}`).join('; ')}`;
  const flags = `Flags: ${[`${d.notPlaced} not placed`, ...d.flags, ...(back.size > 0 ? [`${back.size} links closing a cycle, on SILO_LINKS_CYCLE`] : [])].join('; ')}`;
  const stamp = [markings, `${d.name} - computed at ${d.computedAt}`, sources, flags, ...(d.note === undefined ? [] : [d.note])];
  const stampHeight = Math.max(textHeight * 1.4, (extent[3] - extent[1]) / 60);
  stamp.forEach((value, i) => {
    entities.push({
      layer: 'SILO_STAMP', kind: 'text', at: [extent[0], extent[3] + stampHeight * (1.8 * (stamp.length - i) + 1), 0], align: null, height: stampHeight, rotation: 0,
      widthFactor: 1, value, halign: 0, valign: 0,
    });
  });
  base.comments = ['Exported by Silo', ...stamp];
  return dxfBytes(writeDxf(base).text);
}
