// Point clouds (D315): each format read into one shape. PLY and text and plain LAS are built here;
// LAZ and E57 come from independent writers (tests/fixtures/pointClouds: laspy with lazrs, and
// libE57Format through pye57), so the decoders are checked against the formats as others write them.
// Every fixture holds the same plane, z = 0.5x + 0.25y, or (scaled.e57) z = 0.1x - 0.2y + 0.5.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { PointCloudError, readPointCloud, sniffCloud } from '../../src/utils/pointCloud.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/pointClouds/${name}`, import.meta.url));
const refused = (reason: string) => (e: unknown) => e instanceof PointCloudError && e.reason === reason;
const plane = Array.from({ length: 100 }, (_, i) => [i % 10, Math.floor(i / 10), 0.5 * (i % 10) + 0.25 * Math.floor(i / 10)] as const);

/** Each point's z against the plane its x and y give, the worst difference. */
const worst = (positions: Float64Array, z: (x: number, y: number) => number, dx = 0, dy = 0) => {
  let w = 0;
  for (let i = 0; i < positions.length / 3; i++) w = Math.max(w, Math.abs(positions[i * 3 + 2]! - z(positions[i * 3]! - dx, positions[i * 3 + 1]! - dy)));
  return w;
};

function ply(format: 'ascii' | 'binary_little_endian' | 'binary_big_endian'): Buffer {
  const header = [
    'ply', `format ${format} 1.0`, 'comment a face element first, which the reader must step over', 'element face 1', 'property list uchar int vertex_indices',
    'element vertex 100', 'property double x', 'property double y', 'property float z', 'property uchar red', 'property uchar green', 'property uchar blue', 'end_header', '',
  ].join('\n');
  if (format === 'ascii') return Buffer.from(header + ['3 0 1 2', ...plane.map(([x, y, z], i) => `${x} ${y} ${z} ${i} 10 200`)].join('\n'));
  const le = format === 'binary_little_endian';
  const face = Buffer.alloc(1 + 12);
  face[0] = 3;
  for (let k = 0; k < 3; k++) le ? face.writeInt32LE(k, 1 + k * 4) : face.writeInt32BE(k, 1 + k * 4);
  const body = Buffer.alloc(100 * 23);
  plane.forEach(([x, y, z], i) => {
    const at = i * 23;
    if (le) { body.writeDoubleLE(x, at); body.writeDoubleLE(y, at + 8); body.writeFloatLE(z, at + 16); } else { body.writeDoubleBE(x, at); body.writeDoubleBE(y, at + 8); body.writeFloatBE(z, at + 16); }
    body[at + 20] = i; body[at + 21] = 10; body[at + 22] = 200;
  });
  return Buffer.concat([Buffer.from(header), face, body]);
}

/** A LAS 1.2 file of the plane: format 0 (no colour) or 2 (colour, here 8-bit values in its 16-bit fields). */
function las(format: 0 | 2): Buffer {
  const length = format === 0 ? 20 : 26;
  const header = Buffer.alloc(227);
  header.write('LASF', 0, 'latin1'); header[24] = 1; header[25] = 2;
  header.writeUInt16LE(227, 94); header.writeUInt32LE(227, 96); header[104] = format; header.writeUInt16LE(length, 105); header.writeUInt32LE(100, 107);
  [0.001, 0.001, 0.001].forEach((v, k) => header.writeDoubleLE(v, 131 + k * 8));
  [500000, 180000, 50].forEach((v, k) => header.writeDoubleLE(v, 155 + k * 8));
  const body = Buffer.alloc(100 * length);
  plane.forEach(([x, y, z], i) => {
    const at = i * length;
    body.writeInt32LE(Math.round(x * 1000), at); body.writeInt32LE(Math.round(y * 1000), at + 4); body.writeInt32LE(Math.round(z * 1000), at + 8);
    body.writeUInt16LE(i * 655, at + 12);
    if (format === 2) { body.writeUInt16LE(i, at + 20); body.writeUInt16LE(10, at + 22); body.writeUInt16LE(200, at + 24); }
  });
  return Buffer.concat([header, body]);
}

describe('what a file is', () => {
  test('by its bytes first, its name after', () => {
    assert.equal(sniffCloud(ply('ascii'), 'scan.bin'), 'ply');
    assert.equal(sniffCloud(las(0), 'scan.las'), 'las');
    assert.equal(sniffCloud(fixture('plane-pf3.laz'), 'renamed.las'), 'laz', 'the compression bit says LAZ whatever the name');
    assert.equal(sniffCloud(fixture('plane.e57'), 'scan'), 'e57');
    assert.equal(sniffCloud(Buffer.from('1.5 2.5 3.5\n'), 'scan.xyz'), 'xyz');
    assert.equal(sniffCloud(Buffer.from('3\n1 2 3 -100 1 2 3\n'), 'scan.pts'), 'pts');
    assert.equal(sniffCloud(Buffer.from('hello world'), 'notes.txt'), undefined);
  });
});

describe('PLY', () => {
  for (const format of ['ascii', 'binary_little_endian', 'binary_big_endian'] as const) {
    test(`${format}: the vertices after a face element, with colour`, async () => {
      const c = await readPointCloud(ply(format), 'plane.ply');
      assert.deepEqual([c.format, c.count, c.total, c.thinnedBy], ['ply', 100, 100, 1]);
      assert.ok(worst(c.positions, (x, y) => 0.5 * x + 0.25 * y) < 1e-6);
      assert.deepEqual([...c.colors!.subarray(3, 6)], [1, 10, 200]);
      assert.deepEqual(c.bounds, { min: [0, 0, 0], max: [9, 9, 6.75] });
    });
  }
});

describe('XYZ and PTS', () => {
  test('x y z with colour; PTS with its count line and intensity from -2048 to 2047', async () => {
    const xyz = await readPointCloud(Buffer.from(plane.map(([x, y, z]) => `${x},${y},${z},255,0,0`).join('\n')), 'plane.xyz');
    assert.equal(xyz.count, 100);
    assert.deepEqual([...xyz.colors!.subarray(0, 3)], [255, 0, 0]);
    const pts = await readPointCloud(Buffer.from(`2\n1 2 3 -2048 9 9 9\n4 5 6 2047 8 8 8\n`), 'two.pts');
    assert.deepEqual([...pts.positions], [1, 2, 3, 4, 5, 6]);
    assert.deepEqual([...pts.intensity!], [0, 1]);
  });
});

describe('LAS and LAZ', () => {
  test('LAS: scale and offset applied (survey coordinates stay exact); 8-bit colour in 16-bit fields kept', async () => {
    const plain = await readPointCloud(las(0), 'plane.las');
    assert.deepEqual([plain.format, plain.count, plain.colors], ['las', 100, null]);
    assert.ok(worst(plain.positions, (x, y) => 50 + 0.5 * x + 0.25 * y, 500000, 180000) < 1e-9);
    assert.equal(plain.bounds.min[0], 500000);
    const coloured = await readPointCloud(las(2), 'plane.las');
    assert.deepEqual([...coloured.colors!.subarray(3, 6)], [1, 10, 200]);
  });

  test('LAZ by laz-perf: point formats 3 (LAS 1.2) and 7 (LAS 1.4), 16-bit colour brought to 8', async () => {
    for (const name of ['plane-pf3.laz', 'plane-pf7.laz']) {
      const c = await readPointCloud(fixture(name), name);
      assert.deepEqual([c.format, c.count], ['laz', 100], name);
      assert.ok(worst(c.positions, (x, y) => 0.5 * x + 0.25 * y, 1000, 2000) < 1e-9, name);
      assert.deepEqual([...c.colors!.subarray(3, 6)], [2, 3, 255], `${name}: 600, 1000, 65535 as 8 bits`);
      assert.ok(Math.abs(c.intensity![99]! - 99 / 65535) < 1e-7);
    }
  });

  test('a LAS file that ends before its points do is refused', async () => {
    await assert.rejects(readPointCloud(las(0).subarray(0, 500), 'cut.las'), refused('unreadable'));
  });
});

describe('E57', () => {
  test('Float fields and 8-bit integers, the scan\'s pose applied, intensity and colour by the scan\'s limits', async () => {
    const c = await readPointCloud(fixture('plane.e57'), 'plane.e57');
    assert.deepEqual([c.format, c.count, c.scans], ['e57', 100, 1]);
    assert.ok(worst(c.positions, (x, y) => 0.5 * x + 0.25 * y, 10) < 1e-5, 'translated by its pose, x + 10');
    assert.deepEqual(c.bounds.min, [10, 0, 0]);
    assert.deepEqual([...c.colors!.subarray(3, 6)], [2, 10, 255]);
    assert.ok(Math.abs(c.intensity![99]! - 1) < 1e-6, 'the largest intensity is the scan\'s maximum');
  });

  test('scaled integers (18 bits), a 10-bit integer, a spherical scan with an invalid point, merged', async () => {
    const c = await readPointCloud(fixture('scaled.e57'), 'scaled.e57');
    assert.deepEqual([c.scans, c.total], [2, 1007], '1000 + 8 points, one invalid');
    const first = c.positions.subarray(0, 3000);
    assert.ok(worst(first, (x, y) => 0.1 * x - 0.2 * y + 0.5) < 1e-4, 'to the scale\'s precision, 0.0001');
    // The spherical scan: range r along azimuth and elevation.
    const spherical = [...c.positions.subarray(3000)].map((v) => Math.round(v * 1e9) / 1e9);
    assert.deepEqual(spherical.slice(0, 15), [1, 0, 0, 0, 2, 0, -3, 0, 0, 0, -4, 0, 0, 0, 5]);
    assert.equal(c.intensity, null, 'the spherical scan has none, so the cloud has none');
  });

  test('a page that fails its checksum is refused', async () => {
    const bad = Buffer.from(fixture('plane.e57'));
    bad[100] = bad[100]! ^ 0xff;
    await assert.rejects(readPointCloud(bad, 'bad.e57'), refused('corrupt'));
  });
});

describe('bounds', () => {
  test('past the bound, every nth point kept and the extent still covered', async () => {
    const c = await readPointCloud(ply('binary_little_endian'), 'plane.ply', { maxPoints: 30 });
    assert.deepEqual([c.count, c.total, c.thinnedBy], [25, 100, 4]);
    assert.equal(c.bounds.max[1], 9, 'the last rows are still there');
  });
});
