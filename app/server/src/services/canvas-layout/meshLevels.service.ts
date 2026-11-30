// A 3D asset model's levels of detail and compression at upload (spec 29.5: "mesh compression
// applied where absent; up to three levels of detail generated at upload"; D249).
//
// The checked model (spatialAsset.util.ts) is read with glTF Transform and written again:
// - level 0, the full model, compressed with EXT_meshopt_compression where it has no mesh
//   compression (filters before lossless compression: positions, normals and texture
//   coordinates lose precision a viewer does not see);
// - levels 1 and 2, each triangle mesh simplified to a half and to a seventh of its triangles
//   (meshoptimizer: seams welded by position, then the precise simplifier, or a coarse one where
//   that cannot get there), its vertices compacted, compressed the same way.
// Nothing else changes: every node, its name and transform (anchors name nodes), materials and
// textures stay. A level is kept only where it is at least a quarter smaller than the one before.
// A primitive that is not a triangle list, or has morph targets, is kept whole in every level.
// A model compressed with Draco is served as it came: decoding it needs a library this build
// does not hold.

import { Accessor, NodeIO, Primitive, type Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

export interface ModelLevel {
  level: number;
  glb: Buffer;
  triangles: number;
  /** The share of the full model's triangles this level keeps, 1 for the full model. */
  ratio: number;
}

export interface ModelLevels {
  levels: ModelLevel[];
  /** applied: this build compressed it; kept: it came compressed (meshopt or Draco); none: nothing to compress, or compressing made it no smaller. */
  compression: 'meshopt_applied' | 'meshopt_kept' | 'draco_kept' | 'none';
}

/** The simplified levels: the share of triangles each keeps and the error it may reach, relative to the mesh's size. */
const LEVELS = [{ ratio: 0.5, error: 0.02 }, { ratio: 0.15, error: 0.08 }] as const;
const SMALLER_BY = 0.75;

let io: NodeIO | undefined;
async function reader(): Promise<NodeIO> {
  if (io === undefined) {
    await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
    io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  }
  return io;
}

const triangleLists = (doc: Document): Primitive[] => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives())
  .filter((p) => p.getMode() === Primitive.Mode.TRIANGLES && p.getAttribute('POSITION') !== null && p.listTargets().length === 0);

const trianglesOf = (doc: Document): number => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives())
  .filter((p) => p.getMode() === Primitive.Mode.TRIANGLES)
  .reduce((n, p) => n + Math.floor((p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0) / 3), 0);

/** An accessor's elements as 32-bit floats, whatever it stores. */
function floats(accessor: Accessor): Float32Array {
  const array = accessor.getArray();
  if (array instanceof Float32Array && !accessor.getNormalized()) return array;
  const size = accessor.getElementSize();
  const out = new Float32Array(accessor.getCount() * size);
  const element: number[] = [];
  for (let i = 0; i < accessor.getCount(); i++) {
    accessor.getElement(i, element);
    for (let k = 0; k < size; k++) out[i * size + k] = element[k]!;
  }
  return out;
}

/** Simplifies one triangle list to about `ratio` of its triangles, its vertices compacted; false where nothing was gained. */
function simplifyPrimitive(doc: Document, primitive: Primitive, ratio: number, error: number): boolean {
  const position = primitive.getAttribute('POSITION')!;
  const positions = floats(position);
  const vertices = position.getCount();
  const given = primitive.getIndices()?.getArray();
  const indices = given === undefined || given === null ? Uint32Array.from({ length: vertices - (vertices % 3) }, (_, i) => i) : Uint32Array.from(given);
  if (indices.length < 6) return false;
  // Seams welded by position, so the simplifier sees one surface; each corner then takes the welded vertex's attributes.
  const weld = MeshoptSimplifier.generatePositionRemap(positions, 3);
  const welded = indices.map((i) => weld[i]!);
  const target = Math.max(3, Math.floor((indices.length * ratio) / 3) * 3);
  let [simplified] = MeshoptSimplifier.simplify(welded, positions, 3, target, error, ['Prune']);
  if (simplified.length > target * 1.3) [simplified] = MeshoptSimplifier.simplifySloppy(welded, positions, 3, null, target, error * 4);
  if (simplified.length === 0 || simplified.length >= indices.length) return false;
  const [remap, unique] = MeshoptSimplifier.compactMesh(simplified);
  for (const semantic of primitive.listSemantics()) {
    const old = primitive.getAttribute(semantic)!;
    const size = old.getElementSize();
    const source = old.getArray()!;
    const out = new (source.constructor as new (n: number) => typeof source)(unique * size);
    for (let v = 0; v < remap.length; v++) {
      const to = remap[v]!;
      if (to === 0xffffffff) continue;
      for (let k = 0; k < size; k++) out[to * size + k] = source[v * size + k]!;
    }
    primitive.setAttribute(semantic, doc.createAccessor().setType(old.getType()).setArray(out).setNormalized(old.getNormalized()).setBuffer(old.getBuffer()));
  }
  const indexArray = unique <= 0xffff ? Uint16Array.from(simplified) : Uint32Array.from(simplified);
  primitive.setIndices(doc.createAccessor().setType('SCALAR').setArray(indexArray).setBuffer(position.getBuffer()));
  return true;
}

/** Disposes of accessors nothing uses any more (the ones a simplification replaced). */
function dropUnused(doc: Document): void {
  for (const accessor of doc.getRoot().listAccessors()) {
    if (accessor.listParents().every((p) => p === doc.getRoot())) accessor.dispose();
  }
}

async function compressed(doc: Document): Promise<Buffer> {
  const io = await reader();
  if (doc.getRoot().listExtensionsUsed().every((e) => e.extensionName !== EXTMeshoptCompression.EXTENSION_NAME)) {
    doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
    // The filters store normals and texture coordinates as normalised integers, which glTF allows under KHR_mesh_quantization.
    doc.createExtension(KHRMeshQuantization).setRequired(true);
  }
  return Buffer.from(await io.writeBinary(doc));
}

/** The levels a checked model is served at (see the header). */
export async function modelLevels(glb: Buffer): Promise<ModelLevels> {
  const io = await reader();
  const source = await io.readBinary(new Uint8Array(glb.buffer, glb.byteOffset, glb.byteLength));
  const used = source.getRoot().listExtensionsUsed().map((e) => e.extensionName);
  const total = trianglesOf(source);
  if (used.includes('KHR_draco_mesh_compression')) {
    return { levels: [{ level: 0, glb, triangles: total, ratio: 1 }], compression: 'draco_kept' };
  }
  const came = used.includes(EXTMeshoptCompression.EXTENSION_NAME);
  if (triangleLists(source).length === 0) {
    return { levels: [{ level: 0, glb, triangles: total, ratio: 1 }], compression: came ? 'meshopt_kept' : 'none' };
  }
  // The full model compressed where that makes it smaller (a model of a few boxes is not).
  const squeezed = came ? glb : await compressed(source);
  const applied = !came && squeezed.length < glb.length;
  const levels: ModelLevel[] = [{ level: 0, glb: applied ? squeezed : glb, triangles: total, ratio: 1 }];
  for (const { ratio, error } of LEVELS) {
    const doc = await io.readBinary(new Uint8Array(glb.buffer, glb.byteOffset, glb.byteLength));
    let changed = false;
    for (const primitive of triangleLists(doc)) changed = simplifyPrimitive(doc, primitive, ratio, error) || changed;
    if (!changed) break;
    dropUnused(doc);
    const bytes = await compressed(doc);
    const triangles = trianglesOf(doc);
    const before = levels.at(-1)!;
    if (bytes.length > before.glb.length * SMALLER_BY || triangles >= before.triangles) break;
    levels.push({ level: levels.length, glb: bytes, triangles, ratio: total === 0 ? 0 : Math.round((triangles / total) * 1000) / 1000 });
  }
  return { levels, compression: came ? 'meshopt_kept' : applied ? 'meshopt_applied' : 'none' };
}

/**
 * A served model's triangles a named part (D356; an IFC export of a model that did not come from
 * IFC): each node's meshes in world coordinates, glTF's Y up turned back to IFC's Z up.
 */
export async function modelTriangles(glb: Buffer): Promise<{ name: string; positions: number[]; indices: number[] }[]> {
  const doc = await (await reader()).readBinary(new Uint8Array(glb));
  const out: { name: string; positions: number[]; indices: number[] }[] = [];
  doc.getRoot().listNodes().forEach((node, i) => {
    const mesh = node.getMesh();
    if (mesh === null) return;
    const m = node.getWorldMatrix();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const p of mesh.listPrimitives()) {
      const position = p.getAttribute('POSITION');
      if (position === null || p.getMode() !== Primitive.Mode.TRIANGLES) continue;
      const base = positions.length / 3;
      const v = [0, 0, 0];
      for (let k = 0; k < position.getCount(); k++) {
        position.getElement(k, v);
        const [x, y, z] = [v[0]!, v[1]!, v[2]!];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        positions.push(wx, -wz, wy);
      }
      const idx = p.getIndices();
      if (idx === null) for (let k = 0; k < position.getCount(); k++) indices.push(base + k);
      else for (let k = 0; k < idx.getCount(); k++) indices.push(base + idx.getScalar(k));
    }
    if (indices.length > 0) out.push({ name: node.getName() || `part ${i + 1}`, positions, indices });
  });
  return out;
}

/** Base colours by state, as the canvas draws them; a part with no object keeps its own. */
const STATE_COLOUR: Readonly<Record<string, [number, number, number, number]>> = {
  normal: [0.42, 0.45, 0.49, 1], warning: [0.8, 0.52, 0, 1], failed: [0.71, 0.14, 0.09, 1], unknown: [0.11, 0.12, 0.14, 1], stale: [0.62, 0.64, 0.67, 1],
};
const WORST = ['failed', 'warning', 'unknown', 'stale', 'normal'];

/**
 * A served model as a 3D canvas exports it (D357): every part that objects stand on tinted by the
 * worst state among them and naming them in its extras; what must travel with it in the asset's
 * extras (its markings first) and its copyright line. Compressed as it was served.
 */
export async function annotatedModel(glb: Buffer, input: { stamp: readonly string[]; parts: ReadonlyMap<string, { label: string; state: string }[]> }): Promise<Buffer> {
  const io = await reader();
  const doc = await io.readBinary(new Uint8Array(glb));
  const asset = doc.getRoot().getAsset();
  asset.copyright = input.stamp[0] ?? '';
  asset.generator = 'Silo';
  asset.extras = { silo: { stamp: [...input.stamp] } };
  const materials = new Map<string, ReturnType<Document['createMaterial']>>();
  const uses = new Map<object, number>();
  for (const node of doc.getRoot().listNodes()) { const m = node.getMesh(); if (m !== null) uses.set(m, (uses.get(m) ?? 0) + 1); }
  for (const node of doc.getRoot().listNodes()) {
    const on = input.parts.get(node.getName());
    let mesh = node.getMesh();
    if (on === undefined || on.length === 0 || mesh === null) continue;
    const state = WORST.find((s) => on.some((o) => o.state === s)) ?? 'normal';
    node.setExtras({ ...node.getExtras(), siloObjects: on.map((o) => `${o.label} (${o.state})`), siloState: state });
    // A mesh another part shares is copied, so only this part is tinted.
    if ((uses.get(mesh) ?? 0) > 1) { mesh = mesh.clone(); node.setMesh(mesh); }
    let material = materials.get(state);
    if (material === undefined) {
      material = doc.createMaterial(`state ${state}`).setBaseColorFactor(STATE_COLOUR[state]!).setMetallicFactor(0).setRoughnessFactor(0.9).setDoubleSided(true);
      materials.set(state, material);
    }
    for (const p of mesh.listPrimitives()) p.setMaterial(material);
  }
  return Buffer.from(await io.writeBinary(doc));
}
