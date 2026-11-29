// DXF drawings read, drawn and written (D355). The fixtures were written by ezdxf 1.4.2, an
// independent DXF library: tests/fixtures/drawings/site.dxf as AutoCAD 2018 (AC1032) and
// site-r12.dxf as R12, each a 20 by 10 metre plan in millimetres with walls, a bulged polyline, a
// door swing, two PUMP inserts tagged P-101 and P-102 (the second turned 30 degrees), text,
// MTEXT, an ellipse, a spline, a hatch, a dimension, a solid, a circle on a layer switched off,
// one on a frozen layer, a point, a circle with a reversed extrusion and a title in paper space.
// Where EZDXF_PYTHON names a Python with ezdxf, a file Silo writes is also opened and audited by it.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { aciRgb, bulgePoints, DxfError, flattenDrawing, isDxf, mtextLines, nearestAci, readDxf, splinePoints, textValue } from '../../src/utils/dxf.util.ts';
import { letter, onWhite, planTransform, rasteriseDrawing, toPlan } from '../../src/utils/drawingRaster.util.ts';
import { drawingAsDxf, dxfBytes, dxfNumber, dxfString, writeDxf } from '../../src/utils/dxfWrite.util.ts';
import { inflateSync } from 'node:zlib';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/drawings/${name}`, import.meta.url));
const site = fixture('site.dxf');
const r12 = fixture('site-r12.dxf');

const ezdxf = (() => {
  const python = process.env['EZDXF_PYTHON'];
  if (python === undefined) return undefined;
  try {
    execFileSync(python, ['-I', '-c', 'import ezdxf'], { stdio: 'pipe' });
    return python;
  } catch {
    return undefined;
  }
})();

/** A PNG's RGBA pixels (8-bit, colour type 6, unfiltered rows, as encodePng writes it). */
function pixels(png: Buffer): { width: number; at: (x: number, y: number) => [number, number, number] } {
  const width = png.readUInt32BE(16);
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  return { width, at: (x, y) => { const i = y * (width * 4 + 1) + 1 + x * 4; return [raw[i]!, raw[i + 1]!, raw[i + 2]!]; } };
}

describe('a DXF drawing read (D355)', () => {
  test('told apart from what it is not: a binary DXF refused, a DWG named, text that is not a drawing refused', () => {
    assert.ok(isDxf(site) && isDxf(r12));
    assert.ok(!isDxf(Buffer.from('name,score\nA,1\n')));
    assert.throws(() => readDxf(Buffer.from('AutoCAD Binary DXF\r\n\u001a\u0000rest', 'latin1')), (e: unknown) => e instanceof DxfError && /binary DXF/.test(e.message));
    assert.throws(() => readDxf(Buffer.from('AC1018\u0000\u0000\u0000\u0000', 'latin1')), (e: unknown) => e instanceof DxfError && /DWG drawing \(AC1018\)/.test(e.message));
    assert.throws(() => readDxf(Buffer.from('hello\nworld\n')), DxfError);
  });

  test('its header, layers, blocks and model space, as ezdxf wrote them in AutoCAD 2018', () => {
    const d = readDxf(site);
    assert.deepEqual([d.version, d.units], ['AC1032', { code: 4, name: 'millimetres', metres: 0.001 }]);
    assert.deepEqual([d.layers.get('HIDDEN')?.visible, d.layers.get('FROZEN')?.frozen, d.layers.get('DOORS')?.colour], [false, true, 3]);
    assert.ok(d.blocks.has('PUMP') && d.blocks.has('*D1'), 'the pump and the dimension\'s own block');
    assert.deepEqual(d.entities.map((e) => e.kind), ['polyline', 'polyline', 'line', 'arc', 'insert', 'insert', 'text', 'text', 'mtext', 'ellipse', 'spline', 'dimension', 'solid', 'circle', 'circle', 'point', 'circle']);
    assert.deepEqual([d.paperSpace, d.skipped], [1, { HATCH: 1 }], 'paper space and the hatch counted, not drawn');
    const pumps = d.entities.filter((e) => e.kind === 'insert');
    assert.deepEqual(pumps.map((p) => [p.block, p.at[0], p.at[1], p.rotation, p.attributes.map((a) => `${a.tag}=${a.value}`).join()]),
      [['PUMP', 5000, 5000, 0, 'TAG=P-101'], ['PUMP', 15000, 5000, 30, 'TAG=P-102']]);
  });

  test('R12 as ezdxf writes it: POLYLINE and VERTEX records, its $MODEL_SPACE block left out', () => {
    const d = readDxf(r12);
    assert.equal(d.version, 'AC1009');
    assert.deepEqual([...d.blocks.keys()].filter((k) => !k.startsWith('_')), ['PUMP']);
    const walls = d.entities[0]!;
    assert.ok(walls.kind === 'polyline' && walls.closed && walls.vertices.length === 4);
    const bulged = d.entities[1]!;
    assert.ok(bulged.kind === 'polyline' && Math.abs(bulged.vertices[0]!.bulge - 0.41421356) < 1e-9);
  });

  test('text as it shows: %% codes, \\U+ escapes; MTEXT without its formatting, its paragraphs kept', () => {
    assert.equal(textValue('20%%dC %%c50 %%p1 100%%% %%uunder%%u %%065 \\U+20AC'), '20°C Ø50 ±1 100% under A €');
    assert.deepEqual(mtextLines('{\\fArial|b1;Pump} bay\\PRoom {\\H1.5x;2}\\P\\S1/2; in\\~line \\\\ \\{x\\}'), ['Pump bay', 'Room 2', '1/2 in line \\ {x}']);
  });
});

describe('a DXF drawing flattened and drawn as a plan (D355)', () => {
  const d = readDxf(site);
  const flat = flattenDrawing(d);

  test('every insert expanded where it stands, turned as it is turned; hidden and frozen layers not drawn; the reversed extrusion mirrored', () => {
    const pumps = flat.entities.filter((e) => e.kind === 'insert');
    assert.deepEqual(pumps.map((p) => [p.at[0], p.at[1], p.attributes['TAG']]), [[5000, 5000, 'P-101'], [15000, 5000, 'P-102']]);
    // The pump's bar, a line from -300 to 300, turned 30 degrees about the second insert.
    const bar = flat.primitives.find((p) => p.kind === 'path' && p.entity === pumps[1]!.index && p.points.length === 2)!;
    assert.ok(bar.kind === 'path');
    const [a, b] = bar.points;
    assert.ok(Math.abs(a![0] - (15000 - 300 * Math.cos(Math.PI / 6))) < 1e-6 && Math.abs(b![1] - (5000 + 300 * Math.sin(Math.PI / 6))) < 1e-6);
    assert.ok(flat.primitives.some((p) => p.kind === 'text' && p.value === 'P-102' && Math.abs(p.rotation - Math.PI / 6) < 1e-9), 'its tag turned with it');
    const hidden = flat.entities.filter((e) => e.layer === 'HIDDEN' || e.layer === 'FROZEN');
    assert.deepEqual(hidden.map((e) => e.visible), [false, false]);
    assert.ok(!flat.primitives.some((p) => hidden.some((h) => h.index === p.entity)));
    const mirrored = flat.entities.at(-1)!;
    assert.deepEqual(mirrored.at, [6000, 3000], 'a centre of (-6000, 3000) under extrusion (0, 0, -1)');
    assert.deepEqual(flat.extent!.map((v) => Math.round(v) + 0), [0, -1000, 20000, 10000], 'the dimension below the walls');
  });

  test('a bulge is its arc; a clamped spline ends at its end control points', () => {
    const arc = bulgePoints([{ x: 2000, y: 2000, bulge: Math.tan(Math.PI / 8) }, { x: 3000, y: 3000, bulge: 0 }], false);
    assert.ok(arc.every(([x, y]) => Math.abs(Math.hypot(x - 2000, y - 3000) - 1000) < 1e-6), 'every point a radius from the centre');
    const s = readDxf(site).entities.find((e) => e.kind === 'spline')!;
    assert.ok(s.kind === 'spline');
    const points = splinePoints(s);
    assert.deepEqual([points[0]!.slice(0, 2), points.at(-1)!.slice(0, 2)].map((p) => p.map((v) => Math.round(v))), [[12000, 1000], [15000, 2000]]);
  });

  test('drawn on white at the plan\'s size: a wall dark, the solid red, an empty place white', () => {
    const t = planTransform(flat.extent);
    assert.equal(Math.max(t.width, t.height), 4096);
    const png = rasteriseDrawing(flat, t);
    const image = pixels(png);
    const at = (x: number, y: number) => { const [px, py] = toPlan(t, x, y); return image.at(Math.round(px), Math.round(py)); };
    const [wallX] = toPlan(t, 10000, 0);
    const [, wallY] = toPlan(t, 0, 5000);
    const wall = image.at(Math.floor(wallX), Math.round(wallY));
    assert.ok(wall.every((c) => c < 140), `the dividing wall drawn dark: ${wall}`);
    assert.deepEqual(at(18500, 8500), [255, 0, 0], 'the solid filled in its colour');
    assert.deepEqual(at(12000, 7000), [255, 255, 255]);
    assert.deepEqual(at(8000, 7000), [255, 255, 255], 'the circle on the frozen layer not drawn');
  });

  test('colours as CAD has them, white drawn black, the pale darkened; lettering aligned as asked', () => {
    assert.deepEqual([aciRgb(1), aciRgb(5), aciRgb(10), aciRgb(12), aciRgb(250)], [0xff0000, 0x0000ff, 0xff0000, 0xcc0000, 0x333333]);
    assert.equal(nearestAci(0xfe0101), 1);
    assert.equal(onWhite(0xffffff), 0);
    assert.ok(onWhite(0xffff00) < 0xffff00);
    const xs = (s: ReturnType<typeof letter>) => s.flat().map((p) => p[0]);
    assert.ok(Math.min(...xs(letter('AB', 'left', 'baseline', 1))) >= 0 && Math.max(...xs(letter('AB', 'right', 'baseline', 1))) <= 0);
    const centred = xs(letter('AB', 'centre', 'baseline', 1));
    assert.ok(Math.abs(Math.min(...centred) + Math.max(...centred)) < 1e-9);
  });
});

describe('a DXF drawing written (D355)', () => {
  test('values as DXF has them: plain numbers, Windows-1252 text and \\U+ for the rest, one line each', () => {
    assert.deepEqual([dxfNumber(1), dxfNumber(-0.5), dxfNumber(1e-12), dxfNumber(1e21), dxfNumber(Number.NaN)], ['1.0', '-0.5', '0.0', '1000000000000000000000.0', '0.0']);
    assert.equal(dxfString('Café €\nnext'), 'Café \\U+20AC next');
  });

  test('a drawing Silo read, written back as R12 and read again: the same extent, inserts, attributes and text', () => {
    const d = readDxf(site);
    const out = drawingAsDxf(d);
    out.comments = ['Markings: OFFICIAL'];
    out.entities.push({ layer: 'Silo objects', colour: 3, kind: 'text', at: [0, 11000, 0], align: null, height: 300, rotation: 0, widthFactor: 1, value: 'Pump € 漢', halign: 0, valign: 0 });
    const written = writeDxf(out);
    assert.ok(written.text.startsWith('999\r\nMarkings: OFFICIAL\r\n'), 'its comments first');
    assert.deepEqual(written.layers.find(([name]) => name === 'Silo objects'), ['Silo objects', 'SILO_OBJECTS']);
    assert.deepEqual(written.blocks.find(([name]) => name === '*D1'), ['*D1', '_D1'], 'the dimension\'s block named as R12 allows');
    const back = readDxf(dxfBytes(written.text));
    assert.equal(back.version, 'AC1009');
    assert.equal(back.units.code, 4);
    const [a, b] = [flattenDrawing(d), flattenDrawing(back)];
    assert.deepEqual(b.extent!.map((v) => Math.round(v) + 0), [0, -1000, 20000, 11000]);
    assert.deepEqual(a.extent!.map((v) => Math.round(v) + 0), [0, -1000, 20000, 10000]);
    assert.deepEqual(b.entities.filter((e) => e.kind === 'insert' && e.block === 'PUMP').map((e) => [e.at, e.attributes['TAG']]), [[[5000, 5000], 'P-101'], [[15000, 5000], 'P-102']]);
    assert.deepEqual(b.entities.filter((e) => e.kind === 'text').map((e) => e.text), ['Plant room 20°C', 'NORTH', 'Pump bay', 'Room 2', 'Pump € 漢'], 'MTEXT written as its lines');
    assert.equal(back.layers.get('SILO_OBJECTS')?.colour, 7);
  });

  test('opened and audited by ezdxf, where it is installed', { skip: ezdxf === undefined && 'set EZDXF_PYTHON to a Python with ezdxf' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-dxf-'));
    try {
      const file = path.join(dir, 'x.dxf');
      writeFileSync(file, dxfBytes(writeDxf(drawingAsDxf(readDxf(site))).text));
      const script = 'import sys, ezdxf\ndoc = ezdxf.readfile(sys.argv[1])\na = doc.audit()\nprint(doc.dxfversion, len(a.errors), len(list(doc.modelspace())))';
      const [version, errors, entities] = execFileSync(ezdxf!, ['-I', '-c', script, file], { encoding: 'utf8' }).trim().split(' ');
      assert.deepEqual([version, errors], ['AC1009', '0']);
      assert.ok(Number(entities) >= 17);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
