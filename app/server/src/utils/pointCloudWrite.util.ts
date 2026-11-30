// Point clouds written (D357): a cloud as read by pointCloud.util.ts written as PLY, XYZ, PTS, LAS,
// LAZ, E57 or a glTF binary, each read back by pointCloud.util.ts as any such file is. Pure but
// for LAZ, which is compressed by las-laz-js (a JavaScript translation of laz-rs, itself LASzip's
// Rust port).
//
// - PLY: binary little-endian; x, y, z as doubles (a survey's eastings stay exact), intensity as a
//   float from 0 to 1, colour as three bytes.
// - XYZ: text, a point a line: x y z, then intensity (0 to 1) and colour (0 to 255) where it has them.
// - PTS: its point count, then x y z, intensity as PTS has it (-2048 to 2047), and colour.
// - LAS 1.2: point format 0, or 2 with colour (16-bit, as 8-bit times 257); every point a single
//   first return, unclassified; scale 1 mm or coarser to fit the extent, offset at its centre
//   rounded. LAZ: the same records, LASzip-compressed in chunks of 50,000.
// - E57 (ASTM E2807): one scan, its points a compressed vector of double cartesian coordinates,
//   single-precision intensity and 8-bit colour, in data packets on checksummed 1024-byte pages.
// - glTF binary: the points as a POINTS primitive, about their centre (the node holds the centre,
//   so float positions keep their precision), Z up turned to glTF's Y up, colour where the cloud has
//   it (else its intensity as grey).
//
// The coordinate reference system is not written: Silo's reader does not keep one for a cloud.

import { Document, NodeIO } from '@gltf-transform/core';
import { randomUUID } from 'node:crypto';
import type { PointCloud } from './pointCloud.util.ts';

/** las-laz-js ships no type declarations: its writer, as Silo calls it. */
type LazWriter = (columns: Record<string, unknown>, options: Record<string, unknown>) => Promise<Uint8Array>;
let lazWriterOf: LazWriter | undefined;
async function lazWriter(): Promise<LazWriter> {
  lazWriterOf ??= ((await import('las-laz-js' as string)) as { writeLas: LazWriter }).writeLas;
  return lazWriterOf;
}

export const CLOUD_WRITE_FORMATS = ['ply', 'xyz', 'pts', 'las', 'laz', 'e57', 'glb'] as const;
export type CloudWriteFormat = (typeof CLOUD_WRITE_FORMATS)[number];

const numberText = (v: number) => (Number.isFinite(v) ? String(v) : '0');

export function writePly(c: PointCloud): Buffer {
  const header = ['ply', 'format binary_little_endian 1.0', 'comment Written by Silo', `element vertex ${c.count}`, 'property double x', 'property double y', 'property double z',
    ...(c.intensity !== null ? ['property float intensity'] : []), ...(c.colors !== null ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []), 'end_header', ''].join('\n');
  const stride = 24 + (c.intensity !== null ? 4 : 0) + (c.colors !== null ? 3 : 0);
  const body = Buffer.alloc(c.count * stride);
  for (let i = 0; i < c.count; i++) {
    let at = i * stride;
    body.writeDoubleLE(c.positions[i * 3]!, at); body.writeDoubleLE(c.positions[i * 3 + 1]!, at + 8); body.writeDoubleLE(c.positions[i * 3 + 2]!, at + 16);
    at += 24;
    if (c.intensity !== null) { body.writeFloatLE(c.intensity[i]!, at); at += 4; }
    if (c.colors !== null) { body[at] = c.colors[i * 3]!; body[at + 1] = c.colors[i * 3 + 1]!; body[at + 2] = c.colors[i * 3 + 2]!; }
  }
  return Buffer.concat([Buffer.from(header, 'latin1'), body]);
}

function textLines(c: PointCloud, intensity: (v: number) => string): string[] {
  const lines: string[] = [];
  for (let i = 0; i < c.count; i++) {
    let line = `${numberText(c.positions[i * 3]!)} ${numberText(c.positions[i * 3 + 1]!)} ${numberText(c.positions[i * 3 + 2]!)}`;
    if (c.intensity !== null) line += ` ${intensity(c.intensity[i]!)}`;
    if (c.colors !== null) line += ` ${c.colors[i * 3]} ${c.colors[i * 3 + 1]} ${c.colors[i * 3 + 2]}`;
    lines.push(line);
  }
  return lines;
}

export function writeXyz(c: PointCloud): Buffer {
  return Buffer.from(`${textLines(c, (v) => numberText(Math.round(v * 1e6) / 1e6)).join('\n')}\n`, 'latin1');
}

export function writePts(c: PointCloud): Buffer {
  return Buffer.from(`${c.count}\n${textLines(c, (v) => String(Math.round(v * 4095 - 2048))).join('\n')}\n`, 'latin1');
}

/** A scale (1 mm, coarser where the extent needs it) and an offset at the extent's rounded centre. */
export function lasScaleOffset(c: PointCloud): { scale: number; offset: [number, number, number] } {
  const { min, max } = c.bounds;
  const range = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  let scale = 0.001;
  while (range / scale > 2_000_000_000) scale *= 10;
  scale = Number(scale.toPrecision(1));
  const unit = scale * 100_000;
  const snap = (v: number) => Number((Math.round(v / unit) * unit).toPrecision(15));
  return { scale, offset: [snap((min[0] + max[0]) / 2), snap((min[1] + max[1]) / 2), snap((min[2] + max[2]) / 2)] };
}

export function writeLas(c: PointCloud, at: Date): Buffer {
  const colour = c.colors !== null;
  const format = colour ? 2 : 0;
  const recordLength = colour ? 26 : 20;
  const { scale, offset } = lasScaleOffset(c);
  const header = Buffer.alloc(227);
  header.write('LASF', 0, 'latin1');
  header[24] = 1; header[25] = 2;
  header.write('Silo', 26, 'latin1'); header.write('Silo', 58, 'latin1');
  const start = Date.UTC(at.getUTCFullYear(), 0, 1);
  header.writeUInt16LE(Math.floor((at.getTime() - start) / 86_400_000) + 1, 90);
  header.writeUInt16LE(at.getUTCFullYear(), 92);
  header.writeUInt16LE(227, 94);
  header.writeUInt32LE(227, 96);
  header.writeUInt32LE(0, 100);
  header[104] = format;
  header.writeUInt16LE(recordLength, 105);
  header.writeUInt32LE(c.count, 107);
  header.writeUInt32LE(c.count, 111);
  for (let k = 0; k < 3; k++) { header.writeDoubleLE(scale, 131 + k * 8); header.writeDoubleLE(offset[k]!, 155 + k * 8); }
  const { min, max } = c.bounds;
  [max[0], min[0], max[1], min[1], max[2], min[2]].forEach((v, k) => header.writeDoubleLE(v, 179 + k * 8));
  const body = Buffer.alloc(c.count * recordLength);
  for (let i = 0; i < c.count; i++) {
    const p = i * recordLength;
    for (let k = 0; k < 3; k++) body.writeInt32LE(Math.round((c.positions[i * 3 + k]! - offset[k]!) / scale), p + k * 4);
    body.writeUInt16LE(c.intensity === null ? 0 : Math.round(c.intensity[i]! * 65535), p + 12);
    body[p + 14] = 0b00001001;
    body[p + 15] = 1;
    if (colour) for (let k = 0; k < 3; k++) body.writeUInt16LE(c.colors![i * 3 + k]! * 257, p + 20 + k * 2);
  }
  return Buffer.concat([header, body]);
}

export async function writeLaz(c: PointCloud): Promise<Buffer> {
  const { scale, offset } = lasScaleOffset(c);
  const x = new Float64Array(c.count);
  const y = new Float64Array(c.count);
  const z = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) { x[i] = c.positions[i * 3]!; y[i] = c.positions[i * 3 + 1]!; z[i] = c.positions[i * 3 + 2]!; }
  const ones = new Uint8Array(c.count).fill(1);
  const columns: Record<string, unknown> = {
    count: c.count, x, y, z, returnNumber: ones, numberOfReturns: ones, classification: ones,
    intensity: Uint16Array.from({ length: c.count }, (_, i) => (c.intensity === null ? 0 : Math.round(c.intensity[i]! * 65535))),
  };
  if (c.colors !== null) {
    columns['red'] = Uint16Array.from({ length: c.count }, (_, i) => c.colors![i * 3]! * 257);
    columns['green'] = Uint16Array.from({ length: c.count }, (_, i) => c.colors![i * 3 + 1]! * 257);
    columns['blue'] = Uint16Array.from({ length: c.count }, (_, i) => c.colors![i * 3 + 2]! * 257);
  }
  const bytes = await (await lazWriter())(columns, {
    version: '1.2', pointFormat: c.colors !== null ? 2 : 0, compress: true, threads: 1,
    scale: { x: scale, y: scale, z: scale }, offset: { x: offset[0], y: offset[1], z: offset[2] }, software: 'Silo', systemId: 'Silo',
  });
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// ----------------------------------------------------------------------------- E57

const CRC32C = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32c = (b: Uint8Array): number => {
  let c = 0xffffffff;
  for (const x of b) c = CRC32C[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const xmlText = (s: string) => `<![CDATA[${s.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
const physicalOf = (logical: number) => Math.floor(logical / 1020) * 1024 + (logical % 1020);
const PACKET_RECORDS = 2048;

export function writeE57(c: PointCloud, meta: { name: string; description: string }): Buffer {
  const hasI = c.intensity !== null;
  const hasC = c.colors !== null;
  // Logical layout: the 48-byte header, then the compressed vector section, then the XML.
  const sectionStart = 48;
  const packets: Buffer[] = [];
  for (let from = 0; from < c.count; from += PACKET_RECORDS) {
    const n = Math.min(PACKET_RECORDS, c.count - from);
    const streams: Buffer[] = [0, 1, 2].map((k) => {
      const b = Buffer.alloc(n * 8);
      for (let i = 0; i < n; i++) b.writeDoubleLE(c.positions[(from + i) * 3 + k]!, i * 8);
      return b;
    });
    if (hasI) { const b = Buffer.alloc(n * 4); for (let i = 0; i < n; i++) b.writeFloatLE(c.intensity![from + i]!, i * 4); streams.push(b); }
    if (hasC) for (let k = 0; k < 3; k++) { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = c.colors![(from + i) * 3 + k]!; streams.push(b); }
    const head = Buffer.alloc(6 + streams.length * 2);
    head[0] = 1;
    head.writeUInt16LE(streams.length, 4);
    streams.forEach((s, k) => head.writeUInt16LE(s.length, 6 + k * 2));
    let packet = Buffer.concat([head, ...streams]);
    if (packet.length % 4 !== 0) packet = Buffer.concat([packet, Buffer.alloc(4 - (packet.length % 4))]);
    packet.writeUInt16LE(packet.length - 1, 2);
    packets.push(packet);
  }
  const sectionHeader = Buffer.alloc(32);
  sectionHeader[0] = 1;
  const sectionLength = 32 + packets.reduce((a, p) => a + p.length, 0);
  sectionHeader.writeBigUInt64LE(BigInt(sectionLength), 8);
  sectionHeader.writeBigUInt64LE(BigInt(physicalOf(sectionStart + 32)), 16);
  sectionHeader.writeBigUInt64LE(0n, 24);
  const xmlStart = sectionStart + sectionLength;
  const { min, max } = c.bounds;
  const f = (v: number) => (Number.isFinite(v) ? String(v) : '0');
  const fields = [
    '<cartesianX type="Float"/>', '<cartesianY type="Float"/>', '<cartesianZ type="Float"/>',
    ...(hasI ? ['<intensity type="Float" precision="single" minimum="0" maximum="1"/>'] : []),
    ...(hasC ? ['<colorRed type="Integer" minimum="0" maximum="255"/>', '<colorGreen type="Integer" minimum="0" maximum="255"/>', '<colorBlue type="Integer" minimum="0" maximum="255"/>'] : []),
  ];
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<e57Root type="Structure" xmlns="http://www.astm.org/COMMIT/E57/2010-e57-v1.0">',
    `<formatName type="String">${xmlText('ASTM E57 3D Imaging Data File')}</formatName>`,
    `<guid type="String">${xmlText(`{${randomUUID().toUpperCase()}}`)}</guid>`,
    '<versionMajor type="Integer">1</versionMajor>', '<versionMinor type="Integer">0</versionMinor>',
    `<e57LibraryVersion type="String">${xmlText('Silo')}</e57LibraryVersion>`,
    `<coordinateMetadata type="String">${xmlText('')}</coordinateMetadata>`,
    '<data3D type="Vector" allowHeterogeneousChildren="1">', '<vectorChild type="Structure">',
    `<guid type="String">${xmlText(`{${randomUUID().toUpperCase()}}`)}</guid>`,
    `<name type="String">${xmlText(meta.name)}</name>`, `<description type="String">${xmlText(meta.description)}</description>`,
    '<cartesianBounds type="Structure">',
    `<xMinimum type="Float">${f(min[0])}</xMinimum><xMaximum type="Float">${f(max[0])}</xMaximum>`,
    `<yMinimum type="Float">${f(min[1])}</yMinimum><yMaximum type="Float">${f(max[1])}</yMaximum>`,
    `<zMinimum type="Float">${f(min[2])}</zMinimum><zMaximum type="Float">${f(max[2])}</zMaximum>`,
    '</cartesianBounds>',
    ...(hasI ? ['<intensityLimits type="Structure"><intensityMinimum type="Float">0</intensityMinimum><intensityMaximum type="Float">1</intensityMaximum></intensityLimits>'] : []),
    ...(hasC ? ['<colorLimits type="Structure"><colorRedMinimum type="Integer">0</colorRedMinimum><colorRedMaximum type="Integer">255</colorRedMaximum>'
      + '<colorGreenMinimum type="Integer">0</colorGreenMinimum><colorGreenMaximum type="Integer">255</colorGreenMaximum>'
      + '<colorBlueMinimum type="Integer">0</colorBlueMinimum><colorBlueMaximum type="Integer">255</colorBlueMaximum></colorLimits>'] : []),
    `<points type="CompressedVector" fileOffset="${physicalOf(sectionStart)}" recordCount="${c.count}">`,
    `<prototype type="Structure">${fields.join('')}</prototype>`, '<codecs type="Vector" allowHeterogeneousChildren="1"></codecs>', '</points>',
    '</vectorChild>', '</data3D>', '<images2D type="Vector" allowHeterogeneousChildren="1"></images2D>', '</e57Root>', '',
  ].join('\n');
  const xmlBytes = Buffer.from(xml, 'utf8');
  const logicalLength = xmlStart + xmlBytes.length;
  const pages = Math.ceil(logicalLength / 1020);
  const header = Buffer.alloc(48);
  header.write('ASTM-E57', 0, 'latin1');
  header.writeUInt32LE(1, 8);
  header.writeUInt32LE(0, 12);
  header.writeBigUInt64LE(BigInt(pages * 1024), 16);
  header.writeBigUInt64LE(BigInt(physicalOf(xmlStart)), 24);
  header.writeBigUInt64LE(BigInt(xmlBytes.length), 32);
  header.writeBigUInt64LE(1024n, 40);
  const logical = Buffer.alloc(pages * 1020);
  Buffer.concat([header, sectionHeader, ...packets, xmlBytes]).copy(logical, 0);
  const physical = Buffer.alloc(pages * 1024);
  for (let p = 0; p < pages; p++) {
    const page = logical.subarray(p * 1020, (p + 1) * 1020);
    page.copy(physical, p * 1024);
    physical.writeUInt32BE(crc32c(page), p * 1024 + 1020);
  }
  return physical;
}

// ----------------------------------------------------------------------------- glTF

export async function writeCloudGlb(c: PointCloud, name: string): Promise<Buffer> {
  const doc = new Document();
  doc.getRoot().getAsset().generator = 'Silo';
  const buffer = doc.createBuffer();
  const { min, max } = c.bounds;
  const centre = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const positions = new Float32Array(c.count * 3);
  for (let i = 0; i < c.count; i++) {
    const [x, y, z] = [c.positions[i * 3]! - centre[0]!, c.positions[i * 3 + 1]! - centre[1]!, c.positions[i * 3 + 2]! - centre[2]!];
    positions[i * 3] = x; positions[i * 3 + 1] = z; positions[i * 3 + 2] = -y;
  }
  const colours = new Uint8Array(c.count * 3);
  for (let i = 0; i < c.count; i++) {
    for (let k = 0; k < 3; k++) colours[i * 3 + k] = c.colors !== null ? c.colors[i * 3 + k]! : c.intensity !== null ? Math.round(c.intensity[i]! * 255) : 200;
  }
  const prim = doc.createPrimitive().setMode(0)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
    .setAttribute('COLOR_0', doc.createAccessor().setType('VEC3').setArray(colours).setNormalized(true).setBuffer(buffer))
    .setMaterial(doc.createMaterial('points').setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1));
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setTranslation([centre[0]!, centre[2]!, -centre[1]!]);
  doc.getRoot().setDefaultScene(doc.createScene('Cloud').addChild(node));
  return Buffer.from(await new NodeIO().writeBinary(doc));
}
