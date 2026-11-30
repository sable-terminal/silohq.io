// Point clouds written (D357): each format read back by Silo's own reader as any such file is,
// every point where it was, intensity and colour kept as each format holds them. The LAZ is
// decoded by laz-perf, a different LASzip implementation from the one that wrote it. Where
// POINTCLOUD_PYTHON names a Python with pye57 (libE57Format) and laspy with lazrs, the E57, LAS and
// LAZ are read by those too.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { NodeIO } from '@gltf-transform/core';
import { readPointCloud, type PointCloud } from '../../src/utils/pointCloud.util.ts';
import { lasScaleOffset, writeCloudGlb, writeE57, writeLas, writeLaz, writePly, writePts, writeXyz } from '../../src/utils/pointCloudWrite.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/pointClouds/${name}`, import.meta.url));
const python = (() => {
  const p = process.env['POINTCLOUD_PYTHON'];
  if (p === undefined) return undefined;
  try {
    execFileSync(p, ['-I', '-c', 'import pye57, laspy, lazrs'], { stdio: 'pipe' });
    return p;
  } catch {
    return undefined;
  }
})();

const largest = (a: ArrayLike<number>, b: ArrayLike<number>) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!)); return m; };

describe('point clouds written (D357)', async () => {
  const plane = await readPointCloud(fixture('plane.e57'), 'plane.e57');
  // A survey's coordinates: large eastings and northings, kept to the millimetre.
  const survey: PointCloud = { ...plane, positions: plane.positions.map((v, i) => (i % 3 === 0 ? 431_250.125 + v : i % 3 === 1 ? 287_640.5 + v : v)) };
  survey.bounds = { min: [431_250.125 + plane.bounds.min[0], 287_640.5 + plane.bounds.min[1], plane.bounds.min[2]], max: [431_250.125 + plane.bounds.max[0], 287_640.5 + plane.bounds.max[1], plane.bounds.max[2]] };

  for (const [format, write, intensityWithin] of [
    ['ply', (c: PointCloud) => writePly(c), 0], ['xyz', (c: PointCloud) => writeXyz(c), 1e-6], ['pts', (c: PointCloud) => writePts(c), 1 / 4095],
    ['las', (c: PointCloud) => writeLas(c, new Date('2026-12-01T09:00:00Z')), 1 / 65535], ['laz', (c: PointCloud) => writeLaz(c), 1 / 65535],
    ['e57', (c: PointCloud) => writeE57(c, { name: 'plane', description: 'Markings: none' }), 1e-7],
  ] as const) {
    test(`${format.toUpperCase()}: every point where it was, its intensity and colour`, async () => {
      for (const cloud of [plane, survey]) {
        const back = await readPointCloud(await write(cloud), `x.${format}`);
        assert.deepEqual([back.format, back.count], [format, cloud.count]);
        assert.ok(largest(back.positions, cloud.positions) <= 0.0005, `${format}: within half a millimetre`);
        assert.ok(largest(back.intensity!, cloud.intensity!) <= intensityWithin, `${format}: intensity`);
        assert.deepEqual(Array.from(back.colors!), Array.from(cloud.colors!), `${format}: colour`);
      }
    });
  }

  test('a cloud with neither intensity nor colour writes only positions', async () => {
    const bare: PointCloud = { ...plane, intensity: null, colors: null };
    for (const [format, bytes] of [['ply', writePly(bare)], ['xyz', writeXyz(bare)], ['pts', writePts(bare)], ['las', writeLas(bare, new Date())], ['e57', writeE57(bare, { name: 'b', description: '' })]] as const) {
      const back = await readPointCloud(bytes, `x.${format}`);
      assert.deepEqual([back.intensity, back.colors, back.count], [format === 'las' ? back.intensity : null, null, bare.count], format);
    }
    assert.equal(writeXyz(bare).toString('latin1').split('\n')[0]!.split(' ').length, 3);
  });

  test('LAS scaled to the millimetre, offset at the rounded centre; a wide extent coarser', () => {
    assert.deepEqual(lasScaleOffset(survey), { scale: 0.001, offset: [431_300, 287_600, 0] });
    assert.equal(lasScaleOffset({ ...plane, bounds: { min: [0, 0, 0], max: [5_000_000, 1, 1] } }).scale, 0.01);
  });

  test('a glTF binary of points about their centre, the centre on the node, Z up turned to Y up', async () => {
    const doc = await new NodeIO().readBinary(new Uint8Array(await writeCloudGlb(survey, 'survey')));
    const node = doc.getRoot().listNodes()[0]!;
    const prim = node.getMesh()!.listPrimitives()[0]!;
    assert.equal(prim.getMode(), 0, 'points');
    assert.equal(prim.getAttribute('POSITION')!.getCount(), survey.count);
    const centre = [(survey.bounds.min[0] + survey.bounds.max[0]) / 2, (survey.bounds.min[1] + survey.bounds.max[1]) / 2, (survey.bounds.min[2] + survey.bounds.max[2]) / 2];
    assert.deepEqual(node.getTranslation(), [centre[0], centre[2], -centre[1]!]);
    const first = prim.getAttribute('POSITION')!.getElement(0, [0, 0, 0]);
    assert.ok(Math.abs(first[0]! + centre[0]! - survey.positions[0]!) < 1e-3 && Math.abs(-first[2]! + centre[1]! - survey.positions[1]!) < 1e-3);
    assert.deepEqual(Array.from(prim.getAttribute('COLOR_0')!.getElement(0, [0, 0, 0])).map((v) => Math.round(v * 255)), Array.from(survey.colors!.subarray(0, 3)));
  });

  test('read by libE57Format and laspy with lazrs, where they are installed', { skip: python === undefined && 'set POINTCLOUD_PYTHON to a Python with pye57, laspy and lazrs' }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-cloud-'));
    try {
      writeFileSync(path.join(dir, 'x.e57'), writeE57(survey, { name: 'survey', description: 'Markings: none' }));
      writeFileSync(path.join(dir, 'x.las'), writeLas(survey, new Date()));
      writeFileSync(path.join(dir, 'x.laz'), await writeLaz(survey));
      const script = [
        'import sys, os, pye57, laspy, numpy as np', 'd = pye57.E57(os.path.join(sys.argv[1], "x.e57")).read_scan_raw(0)',
        'print(len(d["cartesianX"]), round(float(d["cartesianX"].min()), 3))',
        'for e in ["las", "laz"]:', '  l = laspy.read(os.path.join(sys.argv[1], "x." + e))', '  print(l.header.point_count, round(float(np.min(l.x)), 3))',
      ].join('\n');
      const lines = execFileSync(python!, ['-I', '-c', script, dir], { encoding: 'utf8' }).trim().split('\n');
      const expected = `${survey.count} ${Math.round(survey.bounds.min[0] * 1000) / 1000}`;
      assert.deepEqual(lines, [expected, expected, expected]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
