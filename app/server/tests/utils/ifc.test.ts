// IFC building models read, drawn and written (D356). The fixtures were written by IfcOpenShell
// 0.8.4, an independent IFC library: tests/fixtures/buildings/pump-house-ifc4.ifc (IFC4) and
// pump-house-ifc2x3.ifc (IFC2X3), each a 10 by 6 metre pump house in millimetres: four walls
// (Pset_WallCommon), a floor slab with quantities, a round column, two pumps tagged P-101 and
// P-102 of one pump type (its geometry mapped to each), a space, and a door opening in the south
// wall. Every element's extent below is the one IfcOpenShell's own geometry engine computes for
// it, and both files validate against their schema in IfcOpenShell. Where IFC_PYTHON names a
// Python with IfcOpenShell, what Silo writes is validated by it too.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { decodeStepString, DERIVED, Enum, readStep, Ref, StepError, stepReal, stepString, Typed } from '../../src/utils/step.util.ts';
import { ifcMeshes, ifcTable, isIfc, readIfc } from '../../src/utils/ifc.util.ts';
import { augmentIfc, ifcGuid, ifcGuidHex, writeIfc } from '../../src/utils/ifcWrite.util.ts';
import { writeGlb } from '../../src/utils/glbWrite.util.ts';
import { checkGlb } from '../../src/utils/spatialAsset.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/buildings/${name}`, import.meta.url));
const ifc4 = fixture('pump-house-ifc4.ifc');
const ifc2x3 = fixture('pump-house-ifc2x3.ifc');

const python = (() => {
  const p = process.env['IFC_PYTHON'];
  if (p === undefined) return undefined;
  try {
    execFileSync(p, ['-I', '-c', 'import ifcopenshell.validate'], { stdio: 'pipe' });
    return p;
  } catch {
    return undefined;
  }
})();

/** Each drawn element's extent in metres, by name, as IfcOpenShell computes it. */
const EXTENTS: Readonly<Record<string, number[]>> = {
  'South wall': [0, 0, 0, 10, 0.2, 3], 'East wall': [9.8, 0, 0, 10, 6, 3], 'North wall': [0, 5.8, 0, 10, 6, 3], 'West wall': [0, 0, 0, 0.2, 6, 3],
  'Floor slab': [0, 0, -0.25, 10, 6, 0], 'Column C1': [4.85, 2.85, 0, 5.15, 3.15, 3], 'Pump P-101': [1.6, 1.7, 0, 2.4, 2.3, 0.8], 'Pump P-102': [6.6, 1.7, 0, 7.4, 2.3, 0.8],
};
const extentOf = (positions: readonly number[]) => {
  const at = (k: number) => positions.filter((_, i) => i % 3 === k);
  return [Math.min(...at(0)), Math.min(...at(1)), Math.min(...at(2)), Math.max(...at(0)), Math.max(...at(1)), Math.max(...at(2))].map((v) => Math.round(v * 1000) / 1000 + 0);
};

describe('a STEP file read and written (D356)', () => {
  test('strings as the standard spells them: a quote doubled, \\X2\\, \\X4\\, \\S\\, a backslash doubled', () => {
    assert.equal(decodeStepString("it''s \\X2\\00E900E8\\X0\\ \\X4\\0001F600\\X0\\ \\S\\i \\\\ end"), "it's éè \u{1F600} é \\ end");
    for (const s of ["Pump 'A' \\ € 漢 \u{1F600}", '']) assert.equal(decodeStepString(stepString(s).slice(1, -1)), s);
    assert.deepEqual([stepReal(1), stepReal(-0.25), stepReal(1e-7), stepReal(2.5e20)], ['1.', '-0.25', '1.E-07', '250000000000000000000.']);
  });

  test('instances split in one pass and parsed when read: references, enumerations, typed values, lists, $ and *; a complex instance by its parts', () => {
    const step = readStep([
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('View'),'2;1');", "FILE_NAME('x.ifc','2026-12-01T09:00:00',(''),(''),'Pre','Sys','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;',
      'DATA;', "#1=IFCLABELLED('a;b',#2,.T.,(1.,2.5E-03,-3),IFCLABEL('x'),$,*);", '/* a comment; with a semicolon */', '#2=(A(1)B(#1,\'y\'));', 'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n'));
    assert.deepEqual([step.header.schemas, step.header.originatingSystem, step.ids, step.typeOf(1), step.maxId], [['IFC4'], 'Sys', [1, 2], 'IFCLABELLED', 2]);
    const [text, reference, flag, list, typed, unset, derived] = step.get(1)!.args;
    assert.equal(text, 'a;b');
    assert.ok(reference instanceof Ref && reference.id === 2 && flag instanceof Enum && flag.value === 'T');
    assert.deepEqual(list, [1, 0.0025, -3]);
    assert.ok(typed instanceof Typed && typed.type === 'IFCLABEL' && typed.value === 'x');
    assert.deepEqual([unset, derived], [null, DERIVED]);
    assert.deepEqual(step.get(2)!.parts!.map((p) => p.type), ['A', 'B']);
    assert.throws(() => readStep('not a step file'), StepError);
  });

  test('GlobalIds compressed as IfcOpenShell compresses them, and back', () => {
    assert.equal(ifcGuid('0123456789abcdef0123456789abcdef'), '018qLdYQlDxm4ZHMU9gytl');
    assert.equal(ifcGuid('ffffffffffffffffffffffffffffffff'), '3$$$$$$$$$$$$$$$$$$$$$');
    assert.equal(ifcGuidHex('28CPZAIKH2iwKhSI6IqYmA'), '883198ca494442b3a52b712192d22c0a');
    assert.match(ifcGuid(), /^[0-3][0-9A-Za-z_$]{21}$/);
  });
});

describe('an IFC model read (D356)', () => {
  for (const [label, bytes, wall, pump] of [['IFC4', ifc4, 'IfcWall', 'IfcPump'], ['IFC2X3', ifc2x3, 'IfcWallStandardCase', 'IfcFlowMovingDevice']] as const) {
    test(`${label}: its elements, their storey, type, tags, property sets and quantities; a row each, openings left out`, () => {
      assert.ok(isIfc(bytes));
      const { model } = readIfc(bytes);
      assert.deepEqual([model.schema, model.lengthUnit, model.project?.name], [label, { name: 'millimetre', metres: 0.001 }, 'Pump house']);
      const byName = new Map(model.elements.map((e) => [e.name, e]));
      assert.equal(byName.get('South wall')?.type, wall);
      assert.deepEqual([byName.get('South wall')?.storey, byName.get('South wall')?.properties['Pset_WallCommon.FireRating'], byName.get('South wall')?.properties['Pset_WallCommon.IsExternal']],
        ['Ground floor', '2HR', true]);
      const p101 = byName.get('Pump P-101')!;
      assert.deepEqual([p101.type, p101.tag, p101.typeName], [pump, 'P-101', 'End suction pump']);
      assert.deepEqual(byName.get('Floor slab')?.quantities, { 'Qto_SlabBaseQuantities.NetArea': 60, 'Qto_SlabBaseQuantities.Depth': 0.25 });
      assert.deepEqual([byName.get('Plant room')?.type, byName.get('Plant room')?.spatial, byName.get('Plant room')?.storey], ['IfcSpace', true, 'Ground floor']);
      const table = ifcTable(model);
      assert.deepEqual(table.header.slice(0, 11), ['global_id', 'ifc_type', 'name', 'description', 'object_type', 'tag', 'long_name', 'predefined_type', 'storey', 'container', 'type_name']);
      assert.equal(table.rows.length, 12, 'the site, building, storey, four walls, slab, column, two pumps and the space; not the opening');
      assert.ok(!table.rows.some((r) => r['ifc_type'] === 'IfcOpeningElement'));
      const row = table.rows.find((r) => r['tag'] === 'P-102')!;
      assert.deepEqual([row['storey'], row['type_name']], ['Ground floor', 'End suction pump']);
    });

    test(`${label}: every element drawn where IfcOpenShell draws it, in metres; the opening not cut, and said`, () => {
      const { step, model } = readIfc(bytes);
      const g = ifcMeshes(step, model);
      assert.deepEqual([g.notDrawn, g.booleansUncut, g.openingsUncut, g.elementsWithout], [{}, 0, 1, 0]);
      assert.deepEqual(Object.fromEntries(g.meshes.map((m) => [m.element.name, extentOf(m.primitives.flatMap((p) => p.positions))])), EXTENTS);
      assert.ok(g.meshes.every((m) => m.primitives.every((p) => p.indices.length % 3 === 0 && Math.max(...p.indices) < p.positions.length / 3)));
    });
  }

  test('a model drawn as a glTF binary Silo checks and serves: a node an element, named by its GlobalId', async () => {
    const { step, model } = readIfc(ifc4);
    const g = ifcMeshes(step, model);
    const glb = await writeGlb(g.meshes.map((m) => ({ name: m.element.globalId, extras: { ifcType: m.element.type, tag: m.element.tag }, primitives: m.primitives })), 'Silo IFC reader');
    const checked = checkGlb(glb);
    assert.deepEqual(checked.nodeNames.sort(), g.meshes.map((m) => m.element.globalId).sort());
    const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as { nodes: { name: string; extras: { tag: string | null } }[] };
    assert.equal(json.nodes.find((n) => n.extras.tag === 'P-101')?.name, model.elements.find((e) => e.tag === 'P-101')?.globalId);
  });
});

describe('IFC written (D356)', () => {
  const stamp = ['Markings: OFFICIAL-SENSITIVE', 'Pump house - computed at 2026-12-01T09:00:00Z', 'Flags: 0 not placed'];

  for (const [label, bytes] of [['IFC4', ifc4], ['IFC2X3', ifc2x3]] as const) {
    test(`${label} written back as it was, with Silo's property sets on the project and the elements`, () => {
      const { step, model } = readIfc(bytes);
      const pump = model.elements.find((e) => e.tag === 'P-101')!;
      const text = augmentIfc(bytes.toString('latin1'), step, { stamp, setName: 'Silo', elements: new Map([[pump.globalId, { Objects: 'P-101 (warning)' }]]) }, 'Pump house.ifc', new Date('2026-12-01T09:00:00Z'));
      assert.match(text, /FILE_DESCRIPTION\(\('ViewDefinition \[ReferenceView\]','Silo: Markings: OFFICIAL-SENSITIVE'/);
      const back = readIfc(Buffer.from(text, 'latin1'));
      assert.equal(back.model.schema, label);
      for (const id of step.ids) assert.equal(back.step.text(id), step.text(id), `#${id} unchanged`);
      assert.equal(back.model.elements.find((e) => e.tag === 'P-101')!.properties['Silo.Objects'], 'P-101 (warning)');
      const project = back.step.ofType('IFCRELDEFINESBYPROPERTIES').map((id) => back.step.get(id)!).find((r) => (r.args[4] as Ref[])[0]?.id === step.ofType('IFCPROJECT')[0]);
      assert.ok(project !== undefined, 'the stamp on the project');
      if (label === 'IFC2X3') assert.ok(back.step.get(project.id)!.args[1] instanceof Ref, 'with the owner history IFC2X3 needs');
    });
  }

  test('any model written as IFC4: a proxy a part, its triangles where they were, the stamp and the objects as property sets', () => {
    const { step, model } = readIfc(ifc4);
    const g = ifcMeshes(step, model);
    const parts = g.meshes.map((m) => {
      let offset = 0;
      const indices: number[] = [];
      for (const p of m.primitives) { indices.push(...p.indices.map((i) => i + offset)); offset += p.positions.length / 3; }
      return { name: m.element.name!, globalId: m.element.globalId, positions: m.primitives.flatMap((p) => p.positions), indices };
    });
    const pump = model.elements.find((e) => e.tag === 'P-101')!;
    const text = writeIfc({ name: 'Pump house', parts, additions: { stamp, setName: 'Silo', elements: new Map([[pump.globalId, { Objects: 'P-101 (normal)' }]]) }, at: new Date() });
    const back = readIfc(Buffer.from(text, 'latin1'));
    assert.deepEqual([back.model.schema, back.model.lengthUnit.metres], ['IFC4', 1]);
    const proxies = back.model.elements.filter((e) => e.type === 'IFCBUILDINGELEMENTPROXY' || e.type === 'IfcBuildingElementProxy');
    assert.equal(proxies.length, 8);
    assert.equal(proxies.find((e) => e.globalId === pump.globalId)?.properties['Silo.Objects'], 'P-101 (normal)', 'a part keeps its GlobalId');
    const redrawn = ifcMeshes(back.step, back.model);
    assert.deepEqual(Object.fromEntries(redrawn.meshes.map((m) => [m.element.name, extentOf(m.primitives.flatMap((p) => p.positions))])), EXTENTS);
  });

  test('validated by IfcOpenShell, where it is installed', { skip: python === undefined && 'set IFC_PYTHON to a Python with IfcOpenShell' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-ifc-'));
    try {
      const { step, model } = readIfc(ifc2x3);
      const files = [
        ['augmented.ifc', augmentIfc(ifc2x3.toString('latin1'), step, { stamp, setName: 'Silo', elements: new Map([[model.elements[4]!.globalId, { Objects: 'x' }]]) }, 'x.ifc', new Date())],
        ['written.ifc', writeIfc({ name: 'x', parts: [{ name: 'box', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3] }], additions: { stamp, setName: 'Silo', elements: new Map() }, at: new Date() })],
      ] as const;
      for (const [name, text] of files) writeFileSync(path.join(dir, name), Buffer.from(text, 'latin1'));
      const script = 'import sys, ifcopenshell, ifcopenshell.validate\nfor p in sys.argv[1:]:\n  l = ifcopenshell.validate.json_logger()\n  ifcopenshell.validate.validate(ifcopenshell.open(p), l)\n  print(len(l.statements))';
      const counts = execFileSync(python!, ['-I', '-c', script, ...files.map(([name]) => path.join(dir, name))], { encoding: 'utf8' }).trim().split('\n');
      assert.deepEqual(counts, ['0', '0']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
