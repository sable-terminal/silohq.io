// DWG drawings read by Silo's own reader (D360, D361). The fixtures were converted by LibreDWG
// 0.15's dxf2dwg, used only to make test files: site.dxf (written by ezdxf; see dxf.test.ts) saved
// as AutoCAD 2000 (AC1015), 2004 (AC1018), 2007 (AC1021), 2010 (AC1024), 2013 (AC1027) and 2018
// (AC1032); stress.dxf (400 random lines, circles, arcs, polylines and texts of every length, from
// ezdxf) as 2004 and 2007, so every literal run of the 2007 compression is met; and site-r12.dxf as
// R14, which Silo does not read. Each DWG Silo reads must give the drawing its DXF gives: the same
// layers, blocks and entities, drawn to the same places.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { decompress2004, DwgError, dwgVersionOf, readDwg } from '../../src/utils/dwg.util.ts';
import { flattenDrawing, readDxf } from '../../src/utils/dxf.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/drawings/${name}`, import.meta.url));
const original = flattenDrawing(readDxf(fixture('site.dxf')));

describe('DWG drawings read (D360)', () => {
  for (const [version, code] of [['r2000', 'AC1015'], ['r2004', 'AC1018'], ['r2007', 'AC1021'], ['r2010', 'AC1024'], ['r2013', 'AC1027'], ['r2018', 'AC1032']] as const) {
    test(`AutoCAD ${version.slice(1)} (${code}): the drawing the DXF gives, entity by entity`, () => {
      const bytes = fixture(`site-${version}.dwg`);
      assert.equal(dwgVersionOf(bytes), code);
      const d = readDwg(bytes);
      assert.equal(d.version, code);
      assert.deepEqual([d.layers.get('HIDDEN')?.visible, d.layers.get('FROZEN')?.frozen, d.layers.get('DOORS')?.colour, d.layers.get('EQUIPMENT')?.colour], [false, true, 3, 1]);
      assert.ok(d.blocks.has('PUMP') && d.blocks.has('*D1'), 'the pump and the dimension\'s block');
      assert.deepEqual([d.paperSpace, d.skipped], [1, { ATTDEF: 1, HATCH: 1 }]);
      const flat = flattenDrawing(d);
      assert.deepEqual(flat.entities.map((e) => e.kind), original.entities.map((e) => e.kind));
      assert.deepEqual(flat.extent, original.extent);
      assert.equal(flat.primitives.length, original.primitives.length);
      flat.entities.forEach((e, i) => {
        const o = original.entities[i]!;
        assert.deepEqual([e.layer, e.block, e.text, e.attributes, e.visible], [o.layer, o.block, o.text, o.attributes, o.visible], `${o.kind} ${i}`);
        assert.ok(Math.abs(e.at[0] - o.at[0]) < 1e-9 && Math.abs(e.at[1] - o.at[1]) < 1e-9, `${o.kind} ${i} where it stands`);
      });
      // Every point drawn where the DXF draws it.
      const points = (f: typeof flat) => f.primitives.flatMap((p) => (p.kind === 'path' || p.kind === 'fill' ? p.points : [p.at]));
      const a = points(original);
      const b = points(flat);
      assert.equal(b.length, a.length);
      assert.ok(b.every((p, k) => Math.abs(p[0] - a[k]![0]) < 1e-6 && Math.abs(p[1] - a[k]![1]) < 1e-6));
    });
  }

  test('400 entities of every kind and length, in 2004 and 2007: every one, and every point drawn, as the DXF has them', () => {
    const dxf = flattenDrawing(readDxf(fixture('stress.dxf')));
    for (const name of ['stress-r2004.dwg', 'stress-r2007.dwg']) {
      const flat = flattenDrawing(readDwg(fixture(name)));
      assert.deepEqual(flat.entities.map((e) => [e.kind, e.layer, e.text]), dxf.entities.map((e) => [e.kind, e.layer, e.text]), name);
      const points = (f: typeof flat) => f.primitives.flatMap((p) => (p.kind === 'path' ? p.points : []));
      const a = points(dxf);
      const b = points(flat);
      assert.equal(b.length, a.length);
      assert.ok(b.every((p, k) => Math.abs(p[0] - a[k]![0]) < 1e-6 && Math.abs(p[1] - a[k]![1]) < 1e-6), name);
    }
  });

  test('an older drawing named and refused; anything that is not a DWG refused', () => {
    assert.throws(() => readDwg(fixture('site-r14.dwg')), (e: unknown) => e instanceof DwgError && /R14 drawing \(AC1014\)/.test(e.message));
    assert.throws(() => readDwg(Buffer.from('not a drawing')), DwgError);
    const broken = Buffer.from(fixture('site-r2004.dwg'));
    broken.fill(0, 0x80, 0xec);
    assert.throws(() => readDwg(broken), (e: unknown) => e instanceof DwgError && /does not decrypt/.test(e.message));
  });

  test('the 2004 compression: literals, back references reaching over themselves, and its end', () => {
    // Ten literal bytes, then four bytes copied from five back (opcode 0x53 with 0x01: count 4, offset 4), three literals, the end (0x11).
    const out = decompress2004(Buffer.from([0x07, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0x53, 0x01, 11, 12, 13, 0x11, 0, 0]), 32);
    assert.deepEqual([...out], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 6, 7, 8, 9, 11, 12, 13]);
    assert.throws(() => decompress2004(Buffer.from([0x07, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0x53, 0x10, 0x11]), 32), DwgError, 'a back reference before the start');
  });
});
