// DXF drawings written (D355): ASCII DXF in the R12 layout (AC1009), which every CAD program
// opens, read back by dxf.util.ts as any DXF is. Pure: no I/O.
//
// What it writes: the header (version, code page, units, extent), a CONTINUOUS line type, the
// layers (colour, off, frozen), a STANDARD text style, block definitions, and entities: LINE,
// POINT, CIRCLE, ARC, POLYLINE with its VERTEX records (2D with bulges, or 3D), TEXT, INSERT with
// its ATTRIB records, SOLID and 3DFACE, each with its layer, colour and extrusion. Comments (999)
// open the file: what Silo says must travel with it, its markings first.
//
// A drawing Silo read is written back whole (drawingAsDxf): what R12 has no entity for is written
// as what it draws, so an LWPOLYLINE is a POLYLINE, an MTEXT is its lines of TEXT, an ellipse or a
// spline is a 3D POLYLINE through its points, and a dimension is an insert of its block. A true
// colour is written as the nearest ACI colour. R12 names allow capitals, figures, $, - and _ to 31
// characters: other names are written in those, kept apart where two would meet, and the mapping
// is returned. Text outside Windows-1252 is written as \U+XXXX, as AutoCAD reads it.

import { mtextAsText, nearestAci, splinePoints, type Drawing, type DxfEntity, type DxfText, type Point3 } from './dxf.util.ts';

export interface OutAttribute { tag: string; value: string; at: Point3; height: number; rotation: number; invisible: boolean; layer?: string | undefined; colour?: number | undefined }

export type OutEntity = { layer: string; colour?: number | undefined; extrusion?: Point3 | undefined } & (
  | { kind: 'line'; a: Point3; b: Point3 }
  | { kind: 'point'; at: Point3 }
  | { kind: 'circle'; centre: Point3; radius: number }
  | { kind: 'arc'; centre: Point3; radius: number; start: number; end: number }
  | { kind: 'polyline'; vertices: { x: number; y: number; z: number; bulge: number }[]; closed: boolean; is3d: boolean; elevation: number }
  | ({ kind: 'text' } & DxfText)
  | { kind: 'insert'; block: string; at: Point3; scale: Point3; rotation: number; columns?: number; rows?: number; columnSpacing?: number; rowSpacing?: number; attributes: OutAttribute[] }
  /** Corners in drawing order, around the shape (written in DXF's order, the fourth before the third). */
  | { kind: 'solid'; corners: Point3[] }
  | { kind: 'face'; corners: Point3[] }
);

export interface OutLayer { name: string; colour: number; visible?: boolean | undefined; frozen?: boolean | undefined }
export interface OutBlock { name: string; base: Point3; entities: OutEntity[] }

export interface DxfOut {
  /** $INSUNITS: 0 unitless, 4 millimetres, 6 metres and so on. */
  units: number;
  layers: OutLayer[];
  blocks: OutBlock[];
  entities: OutEntity[];
  /** Comment lines at the head of the file. */
  comments?: readonly string[] | undefined;
}

// ----------------------------------------------------------------------------- values

/** A number as DXF writes it: plain decimal, no exponent, at most ten places. */
export function dxfNumber(v: number): string {
  if (!Number.isFinite(v)) return '0.0';
  const rounded = Math.round(v * 1e10) / 1e10;
  if (Object.is(rounded, -0) || rounded === 0) return '0.0';
  let s = String(rounded);
  if (/e/i.test(s)) {
    // toFixed itself turns to an exponent from 1e21: a number that large is whole.
    s = Math.abs(rounded) >= 1e21 ? BigInt(Math.round(rounded)).toString() : rounded.toFixed(10).replace(/0+$/, '').replace(/\.$/, '.0');
  }
  return s.includes('.') ? s : `${s}.0`;
}

/** Text as Windows-1252 holds it, the rest as \U+XXXX; no line breaks, which would end the value. */
export function dxfString(s: string): string {
  let out = '';
  for (const ch of s.replace(/[\r\n]+/g, ' ')) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20) continue;
    if (code < 0x7f || (code >= 0xa0 && code <= 0xff)) out += ch;
    else if (code <= 0xffff) out += `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
    else out += '?';
  }
  return out;
}

/** A name as R12 allows it. */
function r12Name(name: string): string {
  const cleaned = name.toUpperCase().replace(/[^A-Z0-9_$-]/g, '_').slice(0, 31);
  return cleaned === '' ? '_' : cleaned;
}

/** Names mapped to R12's, distinct. */
export class NameMap {
  private readonly map = new Map<string, string>();
  private readonly taken = new Set<string>();
  name(original: string): string {
    const known = this.map.get(original);
    if (known !== undefined) return known;
    let candidate = r12Name(original);
    for (let n = 2; this.taken.has(candidate); n++) candidate = `${r12Name(original).slice(0, 31 - String(n).length - 1)}_${n}`;
    this.map.set(original, candidate);
    this.taken.add(candidate);
    return candidate;
  }
  entries(): [string, string][] {
    return [...this.map.entries()];
  }
}

// ----------------------------------------------------------------------------- writing

class Out {
  private readonly lines: string[] = [];
  tag(code: number, value: string | number): void {
    this.lines.push(String(code).padStart(3, ' '), typeof value === 'number' ? (Number.isInteger(value) && code >= 60 && code < 100 ? String(value) : dxfNumber(value)) : value);
  }
  int(code: number, value: number): void {
    this.lines.push(String(code).padStart(3, ' '), String(Math.trunc(value)));
  }
  point(code: number, p: Point3): void {
    this.tag(code, p[0]);
    this.tag(code + 10, p[1]);
    this.tag(code + 20, p[2]);
  }
  text(): string {
    return `${this.lines.join('\r\n')}\r\n`;
  }
}

const isDefault = (e: Point3 | undefined) => e === undefined || (Math.abs(e[0]) < 1e-12 && Math.abs(e[1]) < 1e-12 && e[2] > 0);

function common(out: Out, type: string, e: { layer: string; colour?: number | undefined }, layers: NameMap): void {
  out.tag(0, type);
  out.tag(8, layers.name(e.layer));
  if (e.colour !== undefined && e.colour !== 256) out.int(62, e.colour);
}

function extrusion(out: Out, e: Point3 | undefined): void {
  if (isDefault(e)) return;
  out.point(210, e!);
}

function textEntity(out: Out, t: DxfText, valignCode: 73 | 74): void {
  out.point(10, t.at);
  out.tag(40, t.height);
  out.tag(1, dxfString(t.value));
  if (t.rotation !== 0) out.tag(50, t.rotation);
  if (t.widthFactor !== 1) out.tag(41, t.widthFactor);
  if (t.halign !== 0) out.int(72, t.halign);
  if (t.halign !== 0 || t.valign !== 0) out.point(11, t.align ?? t.at);
  if (t.valign !== 0) out.int(valignCode, t.valign);
}

function writeEntity(out: Out, e: OutEntity, layers: NameMap, blocks: NameMap): void {
  switch (e.kind) {
    case 'line':
      common(out, 'LINE', e, layers);
      out.point(10, e.a);
      out.point(11, e.b);
      extrusion(out, e.extrusion);
      return;
    case 'point':
      common(out, 'POINT', e, layers);
      out.point(10, e.at);
      extrusion(out, e.extrusion);
      return;
    case 'circle':
      common(out, 'CIRCLE', e, layers);
      out.point(10, e.centre);
      out.tag(40, e.radius);
      extrusion(out, e.extrusion);
      return;
    case 'arc':
      common(out, 'ARC', e, layers);
      out.point(10, e.centre);
      out.tag(40, e.radius);
      out.tag(50, e.start);
      out.tag(51, e.end);
      extrusion(out, e.extrusion);
      return;
    case 'polyline':
      common(out, 'POLYLINE', e, layers);
      out.int(66, 1);
      out.point(10, [0, 0, e.is3d ? 0 : e.elevation]);
      out.int(70, (e.closed ? 1 : 0) | (e.is3d ? 8 : 0));
      extrusion(out, e.is3d ? undefined : e.extrusion);
      for (const v of e.vertices) {
        common(out, 'VERTEX', e, layers);
        out.point(10, [v.x, v.y, e.is3d ? v.z : e.elevation]);
        if (!e.is3d && v.bulge !== 0) out.tag(42, v.bulge);
        if (e.is3d) out.int(70, 32);
      }
      common(out, 'SEQEND', e, layers);
      return;
    case 'text':
      common(out, 'TEXT', e, layers);
      textEntity(out, e, 73);
      extrusion(out, e.extrusion);
      return;
    case 'insert':
      common(out, 'INSERT', e, layers);
      if (e.attributes.length > 0) out.int(66, 1);
      out.tag(2, blocks.name(e.block));
      out.point(10, e.at);
      if (e.scale[0] !== 1) out.tag(41, e.scale[0]);
      if (e.scale[1] !== 1) out.tag(42, e.scale[1]);
      if (e.scale[2] !== 1) out.tag(43, e.scale[2]);
      if (e.rotation !== 0) out.tag(50, e.rotation);
      if ((e.columns ?? 1) > 1) { out.int(70, e.columns!); out.tag(44, e.columnSpacing ?? 0); }
      if ((e.rows ?? 1) > 1) { out.int(71, e.rows!); out.tag(45, e.rowSpacing ?? 0); }
      extrusion(out, e.extrusion);
      for (const a of e.attributes) {
        common(out, 'ATTRIB', { layer: a.layer ?? e.layer, colour: a.colour }, layers);
        textEntity(out, { at: a.at, align: null, height: a.height, rotation: a.rotation, widthFactor: 1, value: a.value, halign: 0, valign: 0 }, 74);
        out.tag(2, r12Name(a.tag));
        out.int(70, a.invisible ? 1 : 0);
      }
      if (e.attributes.length > 0) common(out, 'SEQEND', e, layers);
      return;
    case 'solid': case 'face': {
      const c = e.corners;
      if (c.length < 3) return;
      common(out, e.kind === 'solid' ? 'SOLID' : '3DFACE', e, layers);
      const [p1, p2, p3] = [c[0]!, c[1]!, c[2]!];
      const p4 = c[3] ?? p3;
      if (e.kind === 'solid') {
        // DXF's order: the fourth corner before the third.
        out.point(10, p1); out.point(11, p2); out.point(12, p4); out.point(13, p3);
        extrusion(out, e.extrusion);
      } else {
        out.point(10, p1); out.point(11, p2); out.point(12, p3); out.point(13, p4);
      }
    }
  }
}

/** The DXF file's text, every name in R12's form; the names written are in the maps returned. */
export function writeDxf(d: DxfOut): { text: string; layers: [string, string][]; blocks: [string, string][] } {
  const out = new Out();
  const layers = new NameMap();
  const blocks = new NameMap();
  layers.name('0');
  for (const comment of d.comments ?? []) for (const line of comment.split(/\r?\n/)) out.tag(999, dxfString(line));
  // Every layer an entity names is in the table, as R12 readers expect.
  const declared = new Map(d.layers.map((l) => [l.name, l]));
  const used = (entities: readonly OutEntity[]) => {
    for (const e of entities) {
      if (!declared.has(e.layer)) declared.set(e.layer, { name: e.layer, colour: 7 });
      if (e.kind === 'insert') for (const a of e.attributes) if (a.layer !== undefined && !declared.has(a.layer)) declared.set(a.layer, { name: a.layer, colour: 7 });
    }
  };
  used(d.entities);
  for (const b of d.blocks) used(b.entities);
  if (!declared.has('0')) declared.set('0', { name: '0', colour: 7 });
  for (const b of d.blocks) blocks.name(b.name);

  out.tag(0, 'SECTION'); out.tag(2, 'HEADER');
  out.tag(9, '$ACADVER'); out.tag(1, 'AC1009');
  out.tag(9, '$DWGCODEPAGE'); out.tag(3, 'ANSI_1252');
  out.tag(9, '$INSUNITS'); out.int(70, d.units);
  out.tag(0, 'ENDSEC');

  out.tag(0, 'SECTION'); out.tag(2, 'TABLES');
  out.tag(0, 'TABLE'); out.tag(2, 'LTYPE'); out.int(70, 1);
  out.tag(0, 'LTYPE'); out.tag(2, 'CONTINUOUS'); out.int(70, 0); out.tag(3, 'Solid line'); out.int(72, 65); out.int(73, 0); out.tag(40, 0);
  out.tag(0, 'ENDTAB');
  out.tag(0, 'TABLE'); out.tag(2, 'LAYER'); out.int(70, declared.size);
  for (const l of declared.values()) {
    out.tag(0, 'LAYER'); out.tag(2, layers.name(l.name)); out.int(70, l.frozen === true ? 1 : 0);
    out.int(62, (l.visible === false ? -1 : 1) * Math.max(1, Math.min(255, Math.abs(l.colour) || 7)));
    out.tag(6, 'CONTINUOUS');
  }
  out.tag(0, 'ENDTAB');
  out.tag(0, 'TABLE'); out.tag(2, 'STYLE'); out.int(70, 1);
  out.tag(0, 'STYLE'); out.tag(2, 'STANDARD'); out.int(70, 0); out.tag(40, 0); out.tag(41, 1); out.tag(50, 0); out.int(71, 0); out.tag(42, 2.5); out.tag(3, 'txt'); out.tag(4, '');
  out.tag(0, 'ENDTAB');
  out.tag(0, 'ENDSEC');

  out.tag(0, 'SECTION'); out.tag(2, 'BLOCKS');
  for (const b of d.blocks) {
    out.tag(0, 'BLOCK'); out.tag(8, '0'); out.tag(2, blocks.name(b.name)); out.int(70, 0); out.point(10, b.base); out.tag(3, blocks.name(b.name)); out.tag(1, '');
    for (const e of b.entities) writeEntity(out, e, layers, blocks);
    out.tag(0, 'ENDBLK'); out.tag(8, '0');
  }
  out.tag(0, 'ENDSEC');

  out.tag(0, 'SECTION'); out.tag(2, 'ENTITIES');
  for (const e of d.entities) writeEntity(out, e, layers, blocks);
  out.tag(0, 'ENDSEC');
  out.tag(0, 'EOF');
  return { text: out.text(), layers: layers.entries(), blocks: blocks.entries() };
}

/** The file's bytes: Windows-1252, as the header says. */
export function dxfBytes(text: string): Buffer {
  return Buffer.from(text, 'latin1');
}

// ----------------------------------------------------------------------------- a drawing Silo read, written back

const colourOf = (e: { colour: number; trueColour: number | null }): number => (e.trueColour !== null ? nearestAci(e.trueColour) : e.colour);

/** A read entity as R12 entities: the same where R12 has it, else what it draws. */
export function asOutEntities(e: DxfEntity): OutEntity[] {
  const base = { layer: e.layer, colour: colourOf(e), extrusion: e.extrusion };
  switch (e.kind) {
    case 'line': return [{ ...base, kind: 'line', a: e.a, b: e.b }];
    case 'point': return [{ ...base, kind: 'point', at: e.at }];
    case 'circle': return [{ ...base, kind: 'circle', centre: e.centre, radius: e.radius }];
    case 'arc': return [{ ...base, kind: 'arc', centre: e.centre, radius: e.radius, start: e.start, end: e.end }];
    case 'polyline': return [{ ...base, kind: 'polyline', vertices: e.vertices, closed: e.closed, is3d: e.is3d, elevation: e.elevation }];
    case 'text': return [{ ...base, kind: 'text', at: e.at, align: e.align, height: e.height, rotation: e.rotation, widthFactor: e.widthFactor, value: e.value, halign: e.halign, valign: e.valign }];
    case 'mtext': return mtextAsText(e).map((t) => ({ layer: e.layer, colour: colourOf(e), kind: 'text' as const, ...t }));
    case 'insert': return [{
      ...base, kind: 'insert', block: e.block, at: e.at, scale: e.scale, rotation: e.rotation, columns: e.columns, rows: e.rows, columnSpacing: e.columnSpacing, rowSpacing: e.rowSpacing,
      attributes: e.attributes.map((a) => ({ tag: a.tag, value: a.value, at: a.halign !== 0 || a.valign !== 0 ? a.align ?? a.at : a.at, height: a.height, rotation: a.rotation, invisible: a.invisible, layer: a.layer, colour: colourOf(a) })),
    }];
    case 'dimension': return [{ layer: e.layer, colour: colourOf(e), kind: 'insert', block: e.block, at: [0, 0, 0], scale: [1, 1, 1], rotation: 0, attributes: [] }];
    case 'ellipse': {
      const n = e.extrusion;
      const len = Math.hypot(n[0], n[1], n[2]) || 1;
      const u: Point3 = [n[0] / len, n[1] / len, n[2] / len];
      const minor: Point3 = [(u[1] * e.major[2] - u[2] * e.major[1]) * e.ratio, (u[2] * e.major[0] - u[0] * e.major[2]) * e.ratio, (u[0] * e.major[1] - u[1] * e.major[0]) * e.ratio];
      let sweep = e.end - e.start;
      while (sweep <= 0) sweep += Math.PI * 2;
      const steps = Math.max(8, Math.ceil(sweep / (Math.PI / 36)));
      const closed = Math.abs(sweep - Math.PI * 2) < 1e-9;
      const vertices = Array.from({ length: closed ? steps : steps + 1 }, (_, i) => {
        const t = e.start + (sweep * i) / steps;
        return { x: e.centre[0] + e.major[0] * Math.cos(t) + minor[0] * Math.sin(t), y: e.centre[1] + e.major[1] * Math.cos(t) + minor[1] * Math.sin(t), z: e.centre[2] + e.major[2] * Math.cos(t) + minor[2] * Math.sin(t), bulge: 0 };
      });
      return [{ layer: e.layer, colour: colourOf(e), kind: 'polyline', vertices, closed, is3d: true, elevation: 0 }];
    }
    case 'spline':
      return [{ layer: e.layer, colour: colourOf(e), kind: 'polyline', vertices: splinePoints(e).map(([x, y, z]) => ({ x, y, z, bulge: 0 })), closed: e.closed, is3d: true, elevation: 0 }];
    case 'solid': return [{ ...base, kind: 'solid', corners: e.corners }];
    case 'face': return [{ layer: e.layer, colour: colourOf(e), kind: 'face', corners: e.corners }];
  }
}

/** A drawing Silo read, as a DXF to write: its layers, the blocks it uses, its model space. */
export function drawingAsDxf(drawing: Drawing): DxfOut {
  return {
    units: drawing.units.code,
    layers: [...drawing.layers.values()].map((l) => ({ name: l.name, colour: l.trueColour !== null ? nearestAci(l.trueColour) : l.colour, visible: l.visible, frozen: l.frozen })),
    blocks: [...drawing.blocks.values()].map((b) => ({ name: b.name, base: b.base, entities: b.entities.flatMap(asOutEntities) })),
    entities: drawing.entities.flatMap(asOutEntities),
  };
}

