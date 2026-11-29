// DXF drawings read (D355): an ASCII DXF file, as AutoCAD R12 to 2018 and other CAD programs
// write it, read into its header units, layers, block definitions and model-space entities,
// then flattened into what a plan draws: paths, fills, text and points in world coordinates, every
// block insert expanded. Pure: no I/O.
//
// Read: LINE, POINT, CIRCLE, ARC, LWPOLYLINE, POLYLINE (2D and 3D, with their VERTEX records and
// bulges), TEXT, MTEXT (its formatting codes taken out, its paragraphs and wrapping kept), INSERT
// (with its attributes, scale, rotation and rows and columns), DIMENSION (drawn from its block),
// ELLIPSE, SPLINE (a NURBS curve evaluated from its knots, weights and control points, or through
// its fit points), SOLID, TRACE and 3DFACE. Anything else (a hatch, an image, a viewport, a mesh) is
// counted by type and not drawn, so a plan says what it left out. Paper space is not drawn either:
// a site plan is the model.
//
// Coordinates follow the specification: entities defined in an object coordinate system (circles,
// arcs, 2D polylines, text, inserts, solids) are taken to world coordinates by the arbitrary axis
// algorithm from their extrusion; a plan is the world seen from above. An entity inside a block on
// layer 0 takes the layer of the insert drawing it, and a BYBLOCK colour the insert's colour; a
// frozen layer hides what is on it, inserts included, and a layer switched off hides what is on it.
//
// Text: R2007 and later files are UTF-8; earlier ones are in their $DWGCODEPAGE (Windows-1252 when
// not named), with \U+XXXX escapes for the rest. Binary DXF is refused (saved as ASCII DXF it is
// read), and a DWG is told apart (Silo's DWG reader is its own, D360).

export type Point2 = [number, number];
export type Point3 = [number, number, number];

export class DxfError extends Error {}

export interface DxfLayer { name: string; colour: number; trueColour: number | null; visible: boolean; frozen: boolean; linetype: string }

interface Common {
  handle: string | null;
  layer: string;
  /** ACI colour: 256 BYLAYER, 0 BYBLOCK. */
  colour: number;
  trueColour: number | null;
  extrusion: Point3;
}

export interface DxfText {
  at: Point3; align: Point3 | null; height: number; rotation: number; widthFactor: number; value: string;
  /** 0 left, 1 centre, 2 right, 3 aligned, 4 middle, 5 fit. */
  halign: number;
  /** 0 baseline, 1 bottom, 2 middle, 3 top. */
  valign: number;
}

export interface DxfAttribute extends DxfText { tag: string; invisible: boolean; handle: string | null; layer: string; colour: number; trueColour: number | null; extrusion: Point3 }

export type DxfEntity = Common & (
  | { kind: 'line'; a: Point3; b: Point3 }
  | { kind: 'point'; at: Point3 }
  | { kind: 'circle'; centre: Point3; radius: number }
  | { kind: 'arc'; centre: Point3; radius: number; start: number; end: number }
  | { kind: 'polyline'; vertices: { x: number; y: number; z: number; bulge: number }[]; closed: boolean; is3d: boolean; elevation: number }
  | ({ kind: 'text' } & DxfText)
  | { kind: 'mtext'; at: Point3; height: number; width: number; attachment: number; rotation: number; direction: Point3 | null; value: string; lineSpacing: number }
  | { kind: 'insert'; block: string; at: Point3; scale: Point3; rotation: number; columns: number; rows: number; columnSpacing: number; rowSpacing: number; attributes: DxfAttribute[] }
  | { kind: 'dimension'; block: string }
  | { kind: 'ellipse'; centre: Point3; major: Point3; ratio: number; start: number; end: number }
  | { kind: 'spline'; degree: number; closed: boolean; knots: number[]; weights: number[]; control: Point3[]; fit: Point3[] }
  | { kind: 'solid'; corners: Point3[] }
  | { kind: 'face'; corners: Point3[] }
);

export interface DxfBlock { name: string; base: Point3; flags: number; entities: DxfEntity[] }

export interface DxfUnits { code: number; name: string; metres: number | null }

export interface Drawing {
  /** $ACADVER: AC1009 (R12) to AC1032 (2018). */
  version: string;
  units: DxfUnits;
  layers: Map<string, DxfLayer>;
  blocks: Map<string, DxfBlock>;
  /** Model space. */
  entities: DxfEntity[];
  /** Entities in paper space, not drawn. */
  paperSpace: number;
  /** Entity types read and not drawn, with how many. */
  skipped: Record<string, number>;
}

// ----------------------------------------------------------------------------- units

const UNITS: Readonly<Record<number, [string, number | null]>> = {
  0: ['unitless', null], 1: ['inches', 0.0254], 2: ['feet', 0.3048], 3: ['miles', 1609.344], 4: ['millimetres', 0.001], 5: ['centimetres', 0.01],
  6: ['metres', 1], 7: ['kilometres', 1000], 8: ['microinches', 0.0000000254], 9: ['mils', 0.0000254], 10: ['yards', 0.9144], 11: ['angstroms', 1e-10],
  12: ['nanometres', 1e-9], 13: ['microns', 1e-6], 14: ['decimetres', 0.1], 15: ['decametres', 10], 16: ['hectometres', 100], 17: ['gigametres', 1e9],
  18: ['astronomical units', 149_597_870_700], 19: ['light years', 9_460_730_472_580_800], 20: ['parsecs', 30_856_775_814_913_673],
};

export function unitsOf(code: number): DxfUnits {
  const [name, metres] = UNITS[code] ?? ['unitless', null];
  return { code: UNITS[code] === undefined ? 0 : code, name, metres };
}

// ----------------------------------------------------------------------------- telling a DXF apart

const BINARY_SENTINEL = 'AutoCAD Binary DXF';

/** Whether the bytes begin as an ASCII DXF does: comments, then the first section. */
export function isDxf(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 2048).toString('latin1').replace(/^﻿|^ï»¿/, '');
  return /^\s*(?:999\s*\r?\n[^\r\n]*\r?\n\s*)*0\s*\r?\n\s*SECTION\s*\r?\n/.test(head) || head.startsWith(BINARY_SENTINEL);
}

/** A DWG file's version string, where the bytes are one (AC1015 and the like). */
export function dwgVersion(bytes: Buffer): string | undefined {
  const head = bytes.subarray(0, 6).toString('latin1');
  return /^AC10\d\d$/.test(head) || /^AC1\.\d\d$/.test(head) || head === 'AC2.10' ? head : undefined;
}

// ----------------------------------------------------------------------------- tags

type Tag = [number, string];
type Record_ = Tag[];

function decode(bytes: Buffer): string {
  const head = bytes.subarray(0, 64 * 1024).toString('latin1');
  const version = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/.exec(head)?.[1] ?? 'AC1009';
  let text: string;
  if (version >= 'AC1021') {
    text = bytes.toString('utf8');
  } else {
    const page = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*(\S+)/.exec(head)?.[1]?.toUpperCase() ?? 'ANSI_1252';
    const number = /^ANSI_(\d{3,4})$/.exec(page)?.[1];
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(number === undefined ? 'windows-1252' : number === '936' ? 'gbk' : number === '932' ? 'shift_jis' : number === '949' ? 'euc-kr'
        : number === '950' ? 'big5' : `windows-${number}`);
    } catch {
      decoder = new TextDecoder('windows-1252');
    }
    text = decoder.decode(bytes);
  }
  return text.replace(/^﻿/, '');
}

function tagsOf(text: string): Tag[] {
  const lines = text.split(/\r\n|\r|\n/);
  const tags: Tag[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const codeLine = lines[i]!.trim();
    if (codeLine === '' && i + 2 >= lines.length) break;
    const code = Number(codeLine);
    if (!Number.isInteger(code)) throw new DxfError(`not a DXF file: line ${i + 1} is not a group code`);
    const value = lines[i + 1]!;
    tags.push([code, code === 1 || code === 3 || code === 2 ? value.replace(/\s+$/, '') : value.trim()]);
    if (code === 0 && value.trim() === 'EOF') break;
  }
  return tags;
}

/** Records: a code-0 tag and everything up to the next. */
function recordsOf(tags: readonly Tag[], from: number, to: number): Record_[] {
  const out: Record_[] = [];
  let current: Record_ | undefined;
  for (let i = from; i < to; i++) {
    const tag = tags[i]!;
    if (tag[0] === 0) {
      current = [tag];
      out.push(current);
    } else current?.push(tag);
  }
  return out;
}

const str = (r: Record_, code: number): string | undefined => r.find((t) => t[0] === code)?.[1];
const num = (r: Record_, code: number, fallback = 0): number => {
  const value = str(r, code);
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const has = (r: Record_, code: number) => r.some((t) => t[0] === code);
const pt = (r: Record_, code: number): Point3 => [num(r, code), num(r, code + 10), num(r, code + 20)];

// ----------------------------------------------------------------------------- text values

const SPECIAL: Readonly<Record<string, string>> = { c: 'Ø', d: '°', p: '±', '%': '%' };

function unicodeEscapes(s: string): string {
  return s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\M\+[1-5]([0-9A-Fa-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** A TEXT or ATTRIB value: %% codes (diameter, degree, plus-minus, a character by number), underline and overline toggles taken out. */
export function textValue(raw: string): string {
  return unicodeEscapes(raw).replace(/%%(\d{3}|[cdpCDP%]|[uoUOkK])/g, (_, code: string) => {
    if (/^\d{3}$/.test(code)) return String.fromCharCode(Number(code));
    return SPECIAL[code.toLowerCase()] ?? '';
  });
}

/** An MTEXT value as plain lines: paragraphs kept, every formatting code taken out, a stacked fraction as a/b. */
export function mtextLines(raw: string): string[] {
  let s = unicodeEscapes(raw);
  s = s.replace(/\\\\/g, '\u0000').replace(/\\\{/g, '\u0001').replace(/\\\}/g, '\u0002');
  s = s.replace(/\\S([^;]*?)[#^/]([^;]*?);/g, '$1/$2');
  s = s.replace(/\\[PN]/g, '\n').replace(/\\~/g, ' ');
  s = s.replace(/\\[ACFfHQTWcp][^;]*;/g, '').replace(/\\[LlOoKkX]/g, '');
  s = s.replace(/[{}]/g, '');
  s = s.replace(/\u0000/g, '\\').replace(/\u0001/g, '{').replace(/\u0002/g, '}');
  return textValue(s).split('\n');
}

// ----------------------------------------------------------------------------- entities

const DEFAULT_EXTRUSION: Point3 = [0, 0, 1];

function common(r: Record_): Common {
  const colour = has(r, 62) ? num(r, 62) : 256;
  return {
    handle: str(r, 5) ?? null, layer: str(r, 8) ?? '0', colour, trueColour: has(r, 420) ? num(r, 420) & 0xffffff : null,
    extrusion: has(r, 210) || has(r, 220) || has(r, 230) ? [num(r, 210), num(r, 220), num(r, 230, 1)] : DEFAULT_EXTRUSION,
  };
}

/** TEXT's alignment: vertical in 73; an ATTRIB's in 74, as its 73 is a field length. */
function textOf(r: Record_, valignCode: 73 | 74 = 73): DxfText {
  const halign = num(r, 72);
  const valign = num(r, valignCode);
  return {
    at: pt(r, 10), align: has(r, 11) ? pt(r, 11) : null, height: num(r, 40, 1), rotation: num(r, 50), widthFactor: num(r, 41, 1),
    value: textValue(str(r, 1) ?? ''), halign, valign,
  };
}

/** A record's tags up to an embedded object (code 101), which repeats codes of its own. */
const own = (r: Record_): Record_ => {
  const at = r.findIndex((t) => t[0] === 101);
  return at < 0 ? r : r.slice(0, at);
};

/** Model or paper space entities from a run of records; POLYLINE and INSERT take what follows them to SEQEND. */
function entitiesOf(records: readonly Record_[], counts: { paper: number; skipped: Record<string, number> }, modelOnly: boolean): DxfEntity[] {
  const out: DxfEntity[] = [];
  for (let i = 0; i < records.length; i++) {
    const r = own(records[i]!);
    const type = r[0]![1];
    const following = (kind: string): Record_[] => {
      const taken: Record_[] = [];
      while (i + 1 < records.length && records[i + 1]![0]![1] === kind) taken.push(own(records[++i]!));
      if (i + 1 < records.length && records[i + 1]![0]![1] === 'SEQEND') i++;
      return taken;
    };
    let entity: DxfEntity | undefined;
    const c = common(r);
    switch (type) {
      case 'LINE': entity = { ...c, kind: 'line', a: pt(r, 10), b: pt(r, 11) }; break;
      case 'POINT': entity = { ...c, kind: 'point', at: pt(r, 10) }; break;
      case 'CIRCLE': entity = { ...c, kind: 'circle', centre: pt(r, 10), radius: num(r, 40) }; break;
      case 'ARC': entity = { ...c, kind: 'arc', centre: pt(r, 10), radius: num(r, 40), start: num(r, 50), end: num(r, 51) }; break;
      case 'LWPOLYLINE': {
        const vertices: { x: number; y: number; z: number; bulge: number }[] = [];
        const elevation = num(r, 38);
        for (const [code, value] of r) {
          if (code === 10) vertices.push({ x: Number(value), y: 0, z: elevation, bulge: 0 });
          else if (code === 20 && vertices.length > 0) vertices[vertices.length - 1]!.y = Number(value);
          else if (code === 42 && vertices.length > 0) vertices[vertices.length - 1]!.bulge = Number(value);
        }
        entity = { ...c, kind: 'polyline', vertices, closed: (num(r, 70) & 1) === 1, is3d: false, elevation };
        break;
      }
      case 'POLYLINE': {
        const flags = num(r, 70);
        const vertexRecords = has(r, 66) || records[i + 1]?.[0]?.[1] === 'VERTEX' ? following('VERTEX') : [];
        if ((flags & (16 | 64)) !== 0) {
          // A polygon or polyface mesh: not a plan's line work.
          counts.skipped[flags & 64 ? 'POLYFACE MESH' : 'POLYGON MESH'] = (counts.skipped[flags & 64 ? 'POLYFACE MESH' : 'POLYGON MESH'] ?? 0) + 1;
          continue;
        }
        const is3d = (flags & 8) !== 0;
        const elevation = num(r, 30);
        const vertices = vertexRecords.filter((v) => (num(v, 70) & 16) === 0)
          .map((v) => ({ x: num(v, 10), y: num(v, 20), z: is3d ? num(v, 30) : elevation, bulge: num(v, 42) }));
        entity = { ...c, kind: 'polyline', vertices, closed: (flags & 1) === 1, is3d, elevation };
        break;
      }
      case 'TEXT': entity = { ...c, kind: 'text', ...textOf(r) }; break;
      case 'MTEXT': {
        const chunks = r.filter((t) => t[0] === 3).map((t) => t[1]).join('') + (str(r, 1) ?? '');
        entity = {
          ...c, kind: 'mtext', at: pt(r, 10), height: num(r, 40, 1), width: num(r, 41), attachment: num(r, 71, 1), rotation: num(r, 50),
          direction: has(r, 11) ? pt(r, 11) : null, value: chunks, lineSpacing: num(r, 44, 1),
        };
        break;
      }
      case 'INSERT': {
        const attributeRecords = num(r, 66) === 1 ? following('ATTRIB') : [];
        entity = {
          ...c, kind: 'insert', block: str(r, 2) ?? '', at: pt(r, 10), scale: [num(r, 41, 1), num(r, 42, 1), num(r, 43, 1)], rotation: num(r, 50),
          columns: Math.max(1, num(r, 70, 1)), rows: Math.max(1, num(r, 71, 1)), columnSpacing: num(r, 44), rowSpacing: num(r, 45),
          attributes: attributeRecords.map((a) => ({ ...common(a), ...textOf(a, 74), tag: str(a, 2) ?? '', invisible: (num(a, 70) & 1) === 1 })),
        };
        break;
      }
      case 'DIMENSION': entity = { ...c, kind: 'dimension', block: str(r, 2) ?? '' }; break;
      case 'ELLIPSE': entity = { ...c, kind: 'ellipse', centre: pt(r, 10), major: pt(r, 11), ratio: num(r, 40, 1), start: num(r, 41), end: num(r, 42, Math.PI * 2) }; break;
      case 'SPLINE': {
        const control: Point3[] = [];
        const fit: Point3[] = [];
        const knots: number[] = [];
        const weights: number[] = [];
        let last: Point3 | undefined;
        let lastIsFit = false;
        for (const [code, value] of r) {
          const n = Number(value);
          if (code === 10 || code === 11) {
            last = [n, 0, 0];
            lastIsFit = code === 11;
            (lastIsFit ? fit : control).push(last);
          } else if ((code === 20 || code === 30) && last !== undefined && !lastIsFit) last[code === 20 ? 1 : 2] = n;
          else if ((code === 21 || code === 31) && last !== undefined && lastIsFit) last[code === 21 ? 1 : 2] = n;
          else if (code === 40) knots.push(n);
          else if (code === 41) weights.push(n);
        }
        entity = { ...c, kind: 'spline', degree: num(r, 71, 3), closed: (num(r, 70) & 1) === 1, knots, weights, control, fit };
        break;
      }
      case 'SOLID': case 'TRACE': {
        const [p1, p2, p3] = [pt(r, 10), pt(r, 11), pt(r, 12)];
        const p4 = has(r, 13) ? pt(r, 13) : p3;
        // The specification's order: the fourth corner before the third.
        entity = { ...c, kind: 'solid', corners: p4[0] === p3[0] && p4[1] === p3[1] ? [p1, p2, p3] : [p1, p2, p4, p3] };
        break;
      }
      case '3DFACE': entity = { ...c, kind: 'face', corners: [pt(r, 10), pt(r, 11), pt(r, 12), pt(r, 13)] }; break;
      // An attribute definition shows only through the inserts that fill it in.
      case 'SEQEND': case 'VERTEX': case 'ATTRIB': case 'ATTDEF': case 'ENDBLK': continue;
      default:
        counts.skipped[type] = (counts.skipped[type] ?? 0) + 1;
        continue;
    }
    if (modelOnly && num(r, 67) === 1) { counts.paper += 1; continue; }
    out.push(entity);
  }
  return out;
}

// ----------------------------------------------------------------------------- the file

export function readDxf(bytes: Buffer): Drawing {
  if (bytes.subarray(0, BINARY_SENTINEL.length).toString('latin1') === BINARY_SENTINEL) {
    throw new DxfError('a binary DXF is not read: save the drawing as an ASCII DXF');
  }
  const dwg = dwgVersion(bytes);
  if (dwg !== undefined) throw new DxfError(`the file is a DWG drawing (${dwg}), not a DXF`);
  const tags = tagsOf(decode(bytes));
  const drawing: Drawing = { version: 'AC1009', units: unitsOf(0), layers: new Map(), blocks: new Map(), entities: [], paperSpace: 0, skipped: {} };
  const counts = { paper: 0, skipped: drawing.skipped };
  let sawSection = false;
  for (let i = 0; i < tags.length; i++) {
    if (tags[i]![0] !== 0 || tags[i]![1] !== 'SECTION') continue;
    sawSection = true;
    const name = tags[i + 1]?.[0] === 2 ? tags[i + 1]![1] : '';
    let end = i + 2;
    while (end < tags.length && !(tags[end]![0] === 0 && (tags[end]![1] === 'ENDSEC' || tags[end]![1] === 'EOF'))) end++;
    if (name === 'HEADER') readHeader(tags, i + 2, end, drawing);
    else if (name === 'TABLES') readLayers(recordsOf(tags, i + 2, end), drawing);
    else if (name === 'BLOCKS') readBlocks(recordsOf(tags, i + 2, end), drawing, counts);
    else if (name === 'ENTITIES') drawing.entities.push(...entitiesOf(recordsOf(tags, i + 2, end), counts, true));
    i = end;
  }
  if (!sawSection) throw new DxfError('not a DXF file: it has no sections');
  drawing.paperSpace = counts.paper;
  if (!drawing.layers.has('0')) drawing.layers.set('0', { name: '0', colour: 7, trueColour: null, visible: true, frozen: false, linetype: 'CONTINUOUS' });
  return drawing;
}

function readHeader(tags: readonly Tag[], from: number, to: number, drawing: Drawing): void {
  let variable = '';
  for (let i = from; i < to; i++) {
    const [code, value] = tags[i]!;
    if (code === 9) { variable = value.trim(); continue; }
    if (variable === '$ACADVER' && code === 1) drawing.version = value.trim();
    if (variable === '$INSUNITS' && code === 70) drawing.units = unitsOf(Number(value));
  }
}

function readLayers(records: readonly Record_[], drawing: Drawing): void {
  let table = '';
  for (const r of records) {
    const type = r[0]![1];
    if (type === 'TABLE') { table = str(r, 2) ?? ''; continue; }
    if (type === 'ENDTAB') { table = ''; continue; }
    if (table !== 'LAYER' || type !== 'LAYER') continue;
    const name = str(r, 2) ?? '';
    const colour = num(r, 62, 7);
    drawing.layers.set(name, {
      name, colour: Math.abs(colour) || 7, trueColour: has(r, 420) ? num(r, 420) & 0xffffff : null, visible: colour >= 0, frozen: (num(r, 70) & 1) === 1,
      linetype: str(r, 6) ?? 'CONTINUOUS',
    });
  }
}

function readBlocks(records: readonly Record_[], drawing: Drawing, counts: { paper: number; skipped: Record<string, number> }): void {
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    if (r[0]![1] !== 'BLOCK') continue;
    let end = i + 1;
    while (end < records.length && records[end]![0]![1] !== 'ENDBLK') end++;
    const name = str(r, 2) ?? str(r, 3) ?? '';
    // Model and paper space blocks hold no drawing of their own here: model space is the ENTITIES section.
    if (!/^[*$](model|paper)_space/i.test(name)) {
      drawing.blocks.set(name, { name, base: pt(r, 10), flags: num(r, 70), entities: entitiesOf(records.slice(i + 1, end), counts, false) });
    }
    i = end;
  }
}

// ----------------------------------------------------------------------------- flattening

type Matrix = [number, number, number, number, number, number, number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** a then b: b(a(p)). */
function compose(b: Matrix, a: Matrix): Matrix {
  const out = new Array<number>(12) as Matrix;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] = b[r * 4]! * a[c]! + b[r * 4 + 1]! * a[4 + c]! + b[r * 4 + 2]! * a[8 + c]! + (c === 3 ? b[r * 4 + 3]! : 0);
    }
  }
  return out;
}
const apply = (m: Matrix, p: Point3): Point3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];
const translate = (x: number, y: number, z: number): Matrix => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const scaling = (x: number, y: number, z: number): Matrix => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0];
const rotationZ = (degrees: number): Matrix => {
  const a = (degrees * Math.PI) / 180;
  return [Math.cos(a), -Math.sin(a), 0, 0, Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0];
};
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalise = (v: Point3): Point3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

/** The object coordinate system of an extrusion, to world coordinates (the arbitrary axis algorithm). */
export function ocsMatrix(extrusion: Point3): Matrix {
  const n = normalise(extrusion);
  if (Math.abs(n[0]) < 1e-12 && Math.abs(n[1]) < 1e-12 && n[2] > 0) return IDENTITY;
  const ax = normalise(Math.abs(n[0]) < 1 / 64 && Math.abs(n[1]) < 1 / 64 ? cross([0, 1, 0], n) : cross([0, 0, 1], n));
  const ay = normalise(cross(n, ax));
  return [ax[0], ay[0], n[0], 0, ax[1], ay[1], n[1], 0, ax[2], ay[2], n[2], 0];
}

export type Primitive =
  | { kind: 'path'; points: Point2[]; closed: boolean; rgb: number; entity: number }
  | { kind: 'fill'; points: Point2[]; rgb: number; entity: number }
  | { kind: 'text'; at: Point2; height: number; rotation: number; widthFactor: number; value: string; halign: 'left' | 'centre' | 'right'; valign: 'baseline' | 'bottom' | 'middle' | 'top'; rgb: number; entity: number }
  | { kind: 'point'; at: Point2; rgb: number; entity: number };

/** A model-space entity as a plan lists it: what it is, on which layer, its text or block and attributes, and where it stands in the drawing. */
export interface DrawingEntity {
  index: number; handle: string | null; kind: DxfEntity['kind']; layer: string; visible: boolean;
  block: string | null; text: string | null; attributes: Record<string, string>;
  /** Where it stands: an insert's insertion point, a text's alignment point, a circle's centre, else the middle of its extent. */
  at: Point2;
  extent: [number, number, number, number] | null;
}

export interface Flattened {
  primitives: Primitive[];
  entities: DrawingEntity[];
  /** The extent of everything drawn: [minX, minY, maxX, maxY], or null for an empty drawing. */
  extent: [number, number, number, number] | null;
  /** Inserts not drawn: a block the file does not define, or nested past the depth a drawing may go. */
  missingBlocks: string[];
}

// The AutoCAD Color Index: the first nine named, 10 to 249 by hue, shade and saturation, then six greys.
const NAMED = [0x000000, 0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff, 0xffffff, 0x808080, 0xc0c0c0];
const GREYS = [0x333333, 0x505050, 0x696969, 0x828282, 0xbebebe, 0xffffff];
const SHADES = [1, 0.8, 0.6, 0.5, 0.3];

export function aciRgb(index: number): number {
  if (index >= 0 && index <= 9) return NAMED[index]!;
  if (index >= 250 && index <= 255) return GREYS[index - 250]!;
  if (index < 10 || index > 255) return 0xffffff;
  const hue = Math.floor((index - 10) / 10) * 15;
  const variant = (index - 10) % 10;
  const v = SHADES[Math.floor(variant / 2)]!;
  const s = variant % 2 === 0 ? 1 : 0.5;
  const k = (n: number) => (n + hue / 60) % 6;
  const channel = (n: number) => Math.round(255 * (v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1))));
  return (channel(5) << 16) | (channel(3) << 8) | channel(1);
}

/** The nearest ACI colour (1 to 255) to an RGB colour. */
export function nearestAci(rgb: number): number {
  let best = 7;
  let distance = Infinity;
  for (let i = 1; i <= 255; i++) {
    const c = aciRgb(i);
    const d = ((c >> 16) - (rgb >> 16)) ** 2 + (((c >> 8) & 0xff) - ((rgb >> 8) & 0xff)) ** 2 + ((c & 0xff) - (rgb & 0xff)) ** 2;
    if (d < distance) { distance = d; best = i; }
  }
  return best;
}

const MAX_DEPTH = 16;
const MAX_PRIMITIVES = 2_000_000;

/** Points around an arc, counter-clockwise from start to end (radians), at most 5 degrees apart. */
function arcPoints(cx: number, cy: number, r: number, start: number, sweep: number): Point2[] {
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = start + (sweep * i) / steps;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Point2;
  });
}

/** A polyline's points, each bulge drawn as its arc. */
export function bulgePoints(vertices: readonly { x: number; y: number; bulge: number }[], closed: boolean): Point2[] {
  const out: Point2[] = [];
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const v = vertices[i]!;
    const next = vertices[(i + 1) % n]!;
    if (out.length === 0) out.push([v.x, v.y]);
    if (i === n - 1 && !closed) break;
    if (Math.abs(v.bulge) < 1e-12) { out.push([next.x, next.y]); continue; }
    const dx = next.x - v.x;
    const dy = next.y - v.y;
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-12) continue;
    const s = chord / 2;
    const h = v.bulge * s;
    const r = (s * s + h * h) / (2 * h);
    const mx = (v.x + next.x) / 2;
    const my = (v.y + next.y) / 2;
    const cx = mx + (-dy / chord) * (r - h);
    const cy = my + (dx / chord) * (r - h);
    const start = Math.atan2(v.y - cy, v.x - cx);
    out.push(...arcPoints(cx, cy, Math.abs(r), start, 4 * Math.atan(v.bulge)).slice(1));
  }
  return out;
}

/** A NURBS curve's points, from its knots, weights and control points; through its fit points where it has no control points. */
export function splinePoints(s: { degree: number; knots: readonly number[]; weights: readonly number[]; control: readonly Point3[]; fit: readonly Point3[]; closed: boolean }): Point3[] {
  const p = s.degree;
  const n = s.control.length;
  if (n === 0) return [...s.fit];
  if (n <= p || s.knots.length !== n + p + 1) return [...s.control];
  const U = s.knots;
  const w = s.weights.length === n ? s.weights : new Array<number>(n).fill(1);
  const samples = Math.min(2_000, Math.max(16, n * 8));
  const lo = U[p]!;
  const hi = U[n]!;
  const out: Point3[] = [];
  for (let i = 0; i <= samples; i++) {
    const u = lo + ((hi - lo) * i) / samples;
    let k = p;
    while (k < n - 1 && U[k + 1]! <= u) k++;
    const d: [number, number, number, number][] = [];
    for (let j = 0; j <= p; j++) {
      const c = s.control[k - p + j]!;
      const wj = w[k - p + j]!;
      d.push([c[0] * wj, c[1] * wj, c[2] * wj, wj]);
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const left = U[j + k - p]!;
        const denominator = U[j + 1 + k - r]! - left;
        const alpha = denominator === 0 ? 0 : (u - left) / denominator;
        d[j] = [0, 1, 2, 3].map((q) => (1 - alpha) * d[j - 1]![q]! + alpha * d[j]![q]!) as [number, number, number, number];
      }
    }
    const h = d[p]!;
    out.push([h[0] / h[3], h[1] / h[3], h[2] / h[3]]);
  }
  return out;
}

const HALIGN = ['left', 'centre', 'right', 'left', 'centre', 'left'] as const;
const VALIGN = ['baseline', 'bottom', 'middle', 'top'] as const;

/** The drawing as a plan draws it: model space, inserts expanded, in world coordinates seen from above. */
export function flattenDrawing(drawing: Drawing): Flattened {
  const primitives: Primitive[] = [];
  const entities: DrawingEntity[] = [];
  const missing = new Set<string>();
  const layerOf = (name: string) => drawing.layers.get(name);
  const colourOf = (e: { colour: number; trueColour: number | null }, layer: string, inherited: number): number => {
    if (e.colour === 0) return inherited;
    if (e.colour === 256 || e.colour < 0) {
      const l = layerOf(layer);
      return l?.trueColour ?? aciRgb(l?.colour ?? 7);
    }
    return e.trueColour ?? aciRgb(e.colour);
  };
  let bounds: [number, number, number, number] | null = null;
  let current: [number, number, number, number] | null = null;
  const grow = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    bounds = bounds === null ? [x, y, x, y] : [Math.min(bounds[0], x), Math.min(bounds[1], y), Math.max(bounds[2], x), Math.max(bounds[3], y)];
    current = current === null ? [x, y, x, y] : [Math.min(current[0], x), Math.min(current[1], y), Math.max(current[2], x), Math.max(current[3], y)];
  };
  const push = (p: Primitive) => {
    if (primitives.length >= MAX_PRIMITIVES) throw new DxfError(`the drawing has more than ${MAX_PRIMITIVES} lines and texts to draw`);
    primitives.push(p);
    if (p.kind === 'path' || p.kind === 'fill') for (const q of p.points) grow(q[0], q[1]);
    else grow(p.at[0], p.at[1]);
  };
  const xy = (m: Matrix, p: Point3): Point2 => {
    const w = apply(m, p);
    return [w[0], w[1]];
  };

  const textPrimitive = (t: DxfText, m: Matrix, rgb: number, entity: number, halign?: 'left' | 'centre' | 'right') => {
    if (t.value.trim() === '') return;
    const aligned = t.halign !== 0 || t.valign !== 0;
    const anchor: Point3 = aligned && t.align !== null && t.halign !== 3 && t.halign !== 5 ? t.align : t.at;
    let rotation = t.rotation;
    if ((t.halign === 3 || t.halign === 5) && t.align !== null) rotation = (Math.atan2(t.align[1] - t.at[1], t.align[0] - t.at[0]) * 180) / Math.PI;
    const origin = apply(m, anchor);
    const a = (rotation * Math.PI) / 180;
    const along = apply(m, [anchor[0] + Math.cos(a), anchor[1] + Math.sin(a), anchor[2]]);
    const up = apply(m, [anchor[0] - Math.sin(a), anchor[1] + Math.cos(a), anchor[2]]);
    const scale = Math.hypot(up[0] - origin[0], up[1] - origin[1]);
    push({
      kind: 'text', at: [origin[0], origin[1]], height: t.height * scale, rotation: Math.atan2(along[1] - origin[1], along[0] - origin[0]),
      widthFactor: t.widthFactor || 1, value: t.value, halign: halign ?? HALIGN[t.halign] ?? 'left', valign: t.halign === 4 ? 'middle' : VALIGN[t.valign] ?? 'baseline', rgb, entity,
    });
  };

  const draw = (e: DxfEntity, m: Matrix, inheritedLayer: string, inheritedRgb: number, entity: number, depth: number): void => {
    const layer = e.layer === '0' && depth > 0 ? inheritedLayer : e.layer;
    const l = layerOf(layer);
    // A frozen layer hides what is on it, and an insert on it hides its block.
    if (l?.frozen === true) return;
    const rgb = colourOf(e, layer, inheritedRgb);
    const ocs = compose(m, ocsMatrix(e.extrusion));
    const visible = l?.visible !== false;
    switch (e.kind) {
      case 'line': if (visible) push({ kind: 'path', points: [xy(m, e.a), xy(m, e.b)], closed: false, rgb, entity }); return;
      case 'point': if (visible) push({ kind: 'point', at: xy(m, e.at), rgb, entity }); return;
      case 'circle':
        if (visible) push({ kind: 'path', points: arcPoints(e.centre[0], e.centre[1], e.radius, 0, Math.PI * 2).map(([x, y]) => xy(ocs, [x, y, e.centre[2]])), closed: true, rgb, entity });
        return;
      case 'arc': {
        if (!visible) return;
        const start = (e.start * Math.PI) / 180;
        let sweep = ((e.end - e.start) * Math.PI) / 180;
        while (sweep <= 0) sweep += Math.PI * 2;
        push({ kind: 'path', points: arcPoints(e.centre[0], e.centre[1], e.radius, start, sweep).map(([x, y]) => xy(ocs, [x, y, e.centre[2]])), closed: false, rgb, entity });
        return;
      }
      case 'polyline': {
        if (!visible || e.vertices.length === 0) return;
        if (e.is3d) {
          push({ kind: 'path', points: e.vertices.map((v) => xy(m, [v.x, v.y, v.z])), closed: e.closed, rgb, entity });
        } else {
          push({ kind: 'path', points: bulgePoints(e.vertices, e.closed).map(([x, y]) => xy(ocs, [x, y, e.elevation])), closed: e.closed, rgb, entity });
        }
        return;
      }
      case 'text': if (visible) textPrimitive(e, ocs, rgb, entity); return;
      case 'mtext': {
        if (!visible) return;
        for (const line of mtextAsText(e)) textPrimitive(line, m, rgb, entity);
        return;
      }
      case 'insert': case 'dimension': {
        const block = drawing.blocks.get(e.block);
        if (block === undefined || depth >= MAX_DEPTH) { missing.add(e.block); return; }
        if (e.kind === 'dimension') {
          for (const child of block.entities) draw(child, m, layer, rgb, entity, depth + 1);
          return;
        }
        for (let col = 0; col < e.columns; col++) {
          for (let rowN = 0; rowN < e.rows; rowN++) {
            const local = compose(translate(e.at[0], e.at[1], e.at[2]), compose(rotationZ(e.rotation),
              compose(translate(col * e.columnSpacing, rowN * e.rowSpacing, 0), compose(scaling(e.scale[0], e.scale[1], e.scale[2]), translate(-block.base[0], -block.base[1], -block.base[2])))));
            const placed = compose(ocs, local);
            for (const child of block.entities) draw(child, placed, layer, rgb, entity, depth + 1);
          }
        }
        for (const attribute of e.attributes) {
          if (attribute.invisible) continue;
          const attributeLayer = attribute.layer === '0' ? layer : attribute.layer;
          if (layerOf(attributeLayer)?.frozen === true || layerOf(attributeLayer)?.visible === false) continue;
          textPrimitive(attribute, compose(m, ocsMatrix(attribute.extrusion)), colourOf(attribute, attributeLayer, rgb), entity);
        }
        return;
      }
      case 'ellipse': {
        if (!visible) return;
        const minor = cross(normalise(e.extrusion), e.major).map((v) => v * e.ratio) as Point3;
        let sweep = e.end - e.start;
        while (sweep <= 0) sweep += Math.PI * 2;
        const steps = Math.max(8, Math.ceil(sweep / (Math.PI / 36)));
        const points = Array.from({ length: steps + 1 }, (_, i) => {
          const t = e.start + (sweep * i) / steps;
          return xy(m, [e.centre[0] + e.major[0] * Math.cos(t) + minor[0] * Math.sin(t), e.centre[1] + e.major[1] * Math.cos(t) + minor[1] * Math.sin(t), e.centre[2]]);
        });
        push({ kind: 'path', points, closed: Math.abs(sweep - Math.PI * 2) < 1e-9, rgb, entity });
        return;
      }
      case 'spline': if (visible) push({ kind: 'path', points: splinePoints(e).map((p) => xy(m, p)), closed: e.closed, rgb, entity }); return;
      case 'solid': if (visible) push({ kind: 'fill', points: e.corners.map((p) => xy(ocs, p)), rgb, entity }); return;
      case 'face': if (visible) push({ kind: 'path', points: e.corners.map((p) => xy(m, p)), closed: true, rgb, entity }); return;
    }
  };

  drawing.entities.forEach((e, index) => {
    current = null;
    const before = primitives.length;
    draw(e, IDENTITY, e.layer, 0, index, 0);
    const layer = layerOf(e.layer);
    const extent = current as [number, number, number, number] | null;
    const ocs = ocsMatrix(e.extrusion);
    const own = (p: Point3): Point2 => xy(ocs, p);
    const at: Point2 | null = e.kind === 'insert' ? own(e.at) : e.kind === 'text' ? own(e.halign !== 0 || e.valign !== 0 ? e.align ?? e.at : e.at)
      : e.kind === 'mtext' || e.kind === 'point' ? [e.at[0], e.at[1]] : e.kind === 'circle' || e.kind === 'arc' ? own(e.centre)
      : e.kind === 'ellipse' ? [e.centre[0], e.centre[1]] : null;
    const centre: Point2 | null = extent === null ? null : [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2];
    const where = at ?? centre;
    if (where === null) return;
    entities.push({
      index, handle: e.handle, kind: e.kind, layer: e.layer, visible: primitives.length > before && layer?.visible !== false && layer?.frozen !== true,
      block: e.kind === 'insert' ? e.block : null,
      text: e.kind === 'text' ? e.value : e.kind === 'mtext' ? mtextLines(e.value).join('\n') : null,
      attributes: e.kind === 'insert' ? Object.fromEntries(e.attributes.map((a) => [a.tag, a.value])) : {},
      at: where, extent,
    });
  });
  return { primitives, entities, extent: bounds, missingBlocks: [...missing].sort() };
}

/** MTEXT as the TEXT lines it shows, in world coordinates: its paragraphs, wrapped to its width, placed by its attachment point. */
export function mtextAsText(e: Extract<DxfEntity, { kind: 'mtext' }>): DxfText[] {
  const rotation = e.direction !== null && (e.direction[0] !== 0 || e.direction[1] !== 0)
    ? (Math.atan2(e.direction[1], e.direction[0]) * 180) / Math.PI : e.rotation;
  const lines = wrap(mtextLines(e.value), e.width, e.height);
  const spacing = e.height * (5 / 3) * (e.lineSpacing || 1);
  const attachment = Math.max(1, Math.min(9, e.attachment)) - 1;
  const row = Math.floor(attachment / 3);
  const column = attachment % 3;
  const total = e.height + (lines.length - 1) * spacing;
  const top = row === 0 ? 0 : row === 1 ? total / 2 : total;
  const a = (rotation * Math.PI) / 180;
  return lines.map((value, i) => {
    const dy = top - e.height - i * spacing;
    const at: Point3 = [e.at[0] - Math.sin(a) * dy, e.at[1] + Math.cos(a) * dy, e.at[2]];
    // Centred and right-aligned lines are aligned on their point, as TEXT is.
    return { at, align: column === 0 ? null : at, height: e.height, rotation, widthFactor: 1, value, halign: column, valign: 0 };
  });
}

/** MTEXT's lines wrapped to its reference width, at the width Silo's own lettering gives a character. */
function wrap(lines: readonly string[], width: number, height: number): string[] {
  if (width <= 0 || height <= 0) return [...lines];
  const perLine = Math.max(1, Math.floor(width / (height * GLYPH_ADVANCE)));
  return lines.flatMap((line) => {
    if (line.length <= perLine) return [line];
    const out: string[] = [];
    let current = '';
    for (const word of line.split(' ')) {
      const next = current === '' ? word : `${current} ${word}`;
      if (next.length > perLine && current !== '') { out.push(current); current = word; } else current = next;
    }
    if (current !== '') out.push(current);
    return out;
  });
}

/** A character's advance as a fraction of the text height, in Silo's lettering (drawingRaster.util.ts). */
export const GLYPH_ADVANCE = 0.85;
