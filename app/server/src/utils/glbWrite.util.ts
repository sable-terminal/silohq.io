// A building model's meshes as a glTF 2.0 binary (D356): a node an element, named by its IFC
// GlobalId (what an anchor names), its class, name and tag in the node's extras, a material a
// colour (double-sided; blended where it is see-through). IFC is Z up, glTF Y up: (x, y, z) is
// written (x, z, -y). Written with glTF Transform, as the models Silo serves are read with it.

import { Document, NodeIO } from '@gltf-transform/core';

export interface GlbPrimitive { positions: readonly number[]; indices: readonly number[]; colour: readonly [number, number, number, number] }
export interface GlbNode { name: string; extras?: Record<string, string | number | boolean | null> | undefined; primitives: readonly GlbPrimitive[] }

export async function writeGlb(nodes: readonly GlbNode[], generator: string): Promise<Buffer> {
  const doc = new Document();
  doc.getRoot().getAsset().generator = generator;
  const buffer = doc.createBuffer();
  const scene = doc.createScene('Model');
  const materials = new Map<string, ReturnType<Document['createMaterial']>>();
  const materialOf = (c: readonly [number, number, number, number]) => {
    const key = c.map((v) => v.toFixed(3)).join(',');
    let m = materials.get(key);
    if (m === undefined) {
      m = doc.createMaterial(`colour ${key}`).setBaseColorFactor([c[0], c[1], c[2], c[3]]).setMetallicFactor(0).setRoughnessFactor(0.9).setDoubleSided(true)
        .setAlphaMode(c[3] < 1 ? 'BLEND' : 'OPAQUE');
      materials.set(key, m);
    }
    return m;
  };
  for (const n of nodes) {
    const mesh = doc.createMesh(n.name);
    for (const p of n.primitives) {
      if (p.indices.length === 0) continue;
      const positions = new Float32Array(p.positions.length);
      for (let i = 0; i < p.positions.length; i += 3) {
        positions[i] = p.positions[i]!;
        positions[i + 1] = p.positions[i + 2]!;
        positions[i + 2] = -p.positions[i + 1]!;
      }
      const vertexCount = p.positions.length / 3;
      const indices = vertexCount > 65_535 ? Uint32Array.from(p.indices) : Uint16Array.from(p.indices);
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer))
        .setMaterial(materialOf(p.colour));
      mesh.addPrimitive(prim);
    }
    if (mesh.listPrimitives().length === 0) { mesh.dispose(); continue; }
    const node = doc.createNode(n.name).setMesh(mesh);
    if (n.extras !== undefined) node.setExtras(n.extras);
    scene.addChild(node);
  }
  doc.getRoot().setDefaultScene(scene);
  return Buffer.from(await new NodeIO().writeBinary(doc));
}
