// DICOM medical images read, drawn and de-identified (D359). The fixtures were written by pydicom
// 2.4.4, an independent DICOM library: ct-explicit.dcm (CT, explicit VR little endian, 16-bit signed,
// rescaled to Hounsfield units, windowed 40/400), mr-implicit.dcm (MR, implicit VR, 8-bit
// MONOCHROME1) and us-rle.dcm (ultrasound, three RGB frames, RLE Lossless), each carrying a patient's
// name, ID and birth date, an institution, a referring physician, a referenced study, a private
// attribute and instance UIDs. Where DICOM_PYTHON names a Python with pydicom, a de-identified copy is
// read by pydicom too.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, test } from 'node:test';
import { attributes, deidentify, DicomError, drawFrame, indexText, isDicom, PROFILE_ATTRIBUTES, readDicom, readDicomHeader, summary, text } from '../../src/utils/dicom.util.ts';
import { extractText } from '../../src/utils/documentText.util.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/medical/${name}`, import.meta.url));
const python = (() => {
  const p = process.env['DICOM_PYTHON'];
  if (p === undefined) return undefined;
  try { execFileSync(p, ['-I', '-c', 'import pydicom'], { stdio: 'pipe' }); return p; } catch { return undefined; }
})();

/** A PNG's pixel, as encodePng writes it (RGBA, unfiltered). */
function pixel(png: Buffer, x: number, y: number): number[] {
  const width = png.readUInt32BE(16);
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length;) { const n = png.readUInt32BE(at); if (png.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + n)); at += 12 + n; }
  const raw = inflateSync(Buffer.concat(chunks));
  const i = y * (width * 4 + 1) + 1 + x * 4;
  return [raw[i]!, raw[i + 1]!, raw[i + 2]!];
}
const IDENTITIES = ['Doe^Jane', 'MRN-12345', '19700101', 'St Example Hospital', 'Smith^John', 'ACC-0001', 'private secret'];

describe('a DICOM file read (D359)', () => {
  test('told apart by DICM after its preamble; one that is not, or ends early, refused', () => {
    assert.ok(isDicom(fixture('ct-explicit.dcm')));
    assert.throws(() => readDicom(Buffer.from('not dicom')), DicomError);
    assert.throws(() => readDicom(fixture('ct-explicit.dcm').subarray(0, 600)), DicomError);
    assert.equal(summary(readDicomHeader(fixture('ct-explicit.dcm').subarray(0, 1200))).rows, 64, 'a header read from the first bytes');
  });

  test('explicit, implicit and RLE: what each is, and every attribute named, the identifying ones marked', () => {
    const ct = readDicom(fixture('ct-explicit.dcm'));
    assert.deepEqual(summary(ct), {
      sopClass: '1.2.840.10008.5.1.4.1.1.2', modality: 'CT', transferSyntax: '1.2.840.10008.1.2.1', rows: 64, columns: 48, frames: 1, photometric: 'MONOCHROME2',
      bitsAllocated: 16, samplesPerPixel: 1, drawable: true, notDrawn: null, pixelsDeclaredClean: true,
    });
    const named = new Map(attributes(ct).map((a) => [a.keyword, a]));
    assert.deepEqual([named.get('PatientName')?.value, named.get('PatientName')?.identifying, named.get('Modality')?.identifying], ['Doe^Jane', true, false]);
    assert.deepEqual([named.get('ReferencedSOPInstanceUID')?.depth, named.get('ReferencedSOPInstanceUID')?.identifying], [1, true]);
    assert.ok(attributes(ct).some((a) => a.keyword === 'Private' && a.identifying));
    assert.deepEqual([summary(readDicom(fixture('mr-implicit.dcm'))).transferSyntax, summary(readDicom(fixture('us-rle.dcm'))).frames], ['1.2.840.10008.1.2', 3]);
    assert.equal(PROFILE_ATTRIBUTES, 118, 'the Basic Profile attributes Silo lists');
  });

  test('indexed for search by the attributes that identify no one', async () => {
    const index = indexText(readDicom(fixture('ct-explicit.dcm')));
    assert.ok(index.includes('Modality: CT') && index.includes('BodyPartExamined: HEAD'));
    for (const identity of IDENTITIES) assert.ok(!index.includes(identity), `${identity} not indexed`);
    const read = await extractText(fixture('mr-implicit.dcm'), 'x.dcm');
    assert.equal(read.format, 'dicom');
    assert.ok(read.text.includes('Modality: MR') && !read.text.includes('Doe^Jane'));
  });
});

describe('a DICOM frame drawn, never for diagnosis (D359)', () => {
  test('CT through its rescale and window; MR inverted as MONOCHROME1; each RLE frame in its colours', async () => {
    const ct = await drawFrame(readDicom(fixture('ct-explicit.dcm')), 0);
    assert.deepEqual([ct.contentType, ct.window], ['image/png', { centre: 40, width: 400 }]);
    assert.deepEqual(pixel(ct.bytes, 0, 0), [0, 0, 0], 'air, -1000 HU, black');
    assert.deepEqual(pixel(ct.bytes, 24, 32), [143, 143, 143], '64 HU in a 40/400 window');
    const wide = await drawFrame(readDicom(fixture('ct-explicit.dcm')), 0, { centre: 0, width: 2000 });
    assert.deepEqual(pixel(wide.bytes, 0, 0), [0, 0, 0].map(() => Math.round(((-1000 + 0.5) / 1999 + 0.5) * 255)));
    const mr = await drawFrame(readDicom(fixture('mr-implicit.dcm')), 0);
    assert.deepEqual(pixel(mr.bytes, 0, 0), [255, 255, 255], 'the lowest value white');
    const us = readDicom(fixture('us-rle.dcm'));
    assert.deepEqual(pixel((await drawFrame(us, 0)).bytes, 10, 5), [0, 40, 25]);
    assert.deepEqual(pixel((await drawFrame(us, 2)).bytes, 0, 0), [80, 0, 0]);
    await assert.rejects(drawFrame(us, 3), DicomError);
  });
});

describe('a de-identified DICOM copy (D359)', () => {
  for (const name of ['ct-explicit.dcm', 'mr-implicit.dcm', 'us-rle.dcm']) {
    test(`${name}: the Basic Profile applied, every instance UID replaced, the pixels as they were`, () => {
      const original = readDicom(fixture(name));
      const out = deidentify(original);
      const copy = readDicom(out.bytes);
      const get = (keyword: string) => attributes(copy).find((a) => a.keyword === keyword && a.depth === 0);
      for (const identity of IDENTITIES) assert.ok(!out.bytes.includes(Buffer.from(identity, 'latin1')), `${identity} gone`);
      assert.deepEqual([get('PatientName')?.value, get('PatientID')?.value, get('StudyDate')?.value, get('InstitutionName'), get('ReferencedStudySequence')], ['', '', '', undefined, undefined]);
      assert.equal(get('PatientIdentityRemoved')?.value, 'YES');
      assert.ok(attributes(copy).some((a) => a.keyword === 'CodeValue' && a.value === '113100'));
      assert.ok(!attributes(copy).some((a) => a.keyword === 'Private'));
      const uid = (f: typeof copy, tag: number) => text(f.dataset.find((e) => e.tag === tag));
      assert.notEqual(uid(copy, 0x0020000d), uid(original, 0x0020000d));
      assert.match(uid(copy, 0x0020000d)!, /^2\.25\.\d+$/);
      assert.equal(text(copy.meta.find((e) => e.tag === 0x00020003)), uid(copy, 0x00080018), 'the file meta names the new instance');
      assert.equal(get('Modality')?.value, summary(original).modality, 'what identifies no one kept');
      const pixels = (f: typeof copy) => f.dataset.find((e) => e.tag === 0x7fe00010)!.value;
      assert.deepEqual(pixels(copy), pixels(original));
      assert.notEqual(uid(readDicom(deidentify(original).bytes), 0x0020000d), uid(copy, 0x0020000d), 'each copy its own identifiers');
      assert.equal(out.note, null, 'the file declares its pixels clean');
    });
  }

  test('read by pydicom, where installed', { skip: python === undefined && 'set DICOM_PYTHON to a Python with pydicom' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-dicom-'));
    try {
      for (const name of ['ct-explicit', 'us-rle']) writeFileSync(path.join(dir, `${name}.dcm`), deidentify(readDicom(fixture(`${name}.dcm`))).bytes);
      const script = 'import sys, os, pydicom\nfor n in ["ct-explicit", "us-rle"]:\n  d = pydicom.dcmread(os.path.join(sys.argv[1], n + ".dcm"))\n'
        + '  print(str(d.PatientName) == "", d.PatientIdentityRemoved, "InstitutionName" in d, any(e.tag.is_private for e in d), d.pixel_array.shape)';
      const lines = execFileSync(python!, ['-I', '-c', script, dir], { encoding: 'utf8' }).trim().split('\n');
      assert.deepEqual(lines, ['True YES False False (64, 48)', 'True YES False False (3, 24, 32, 3)']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
