// Documents written in every format (D358): headings, text and tables as Word, PowerPoint, HTML,
// RTF, plain text and an email message, beside PDF, each carrying the markings first and each
// table's note. Pure: no cell. Where DOCUMENT_PYTHON names a Python with python-docx and
// python-pptx, the Word and PowerPoint files are read by those too.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { renderDocument, DOCUMENT_FILES, DOCUMENT_FORMATS, type DocumentInput } from '../../src/services/render/documents.service.ts';
import { zipContents, zipEntries } from '../../src/utils/zip.util.ts';

const python = (() => {
  const p = process.env['DOCUMENT_PYTHON'];
  if (p === undefined) return undefined;
  try { execFileSync(p, ['-I', '-c', 'import docx, pptx'], { stdio: 'pipe' }); return p; } catch { return undefined; }
})();

const rows = Array.from({ length: 30 }, (_, i) => [`P-${100 + i}`, i % 3 === 0 ? 'warning' : 'normal', `${i}.5 bar`, 'Café & <pump> “north”']);
const d: DocumentInput = {
  name: 'Pump house – weekly', markings: ['OFFICIAL-SENSITIVE'], computedAt: '2026-12-01T09:00:00.000Z', blocks: [
    { kind: 'heading', text: 'Summary', level: 1 },
    { kind: 'text', text: 'Three pumps ran hot.\nP-103 serviced; 漢字.' },
    { kind: 'table', caption: 'Pumps', header: ['Tag', 'State', 'Pressure', 'Note'], rows, note: 'The first 30 of 42 objects.' },
    { kind: 'heading', text: 'Next steps', level: 2 }, { kind: 'text', text: 'Order seals {x} \\ y.' },
  ],
};
const at = new Date('2026-12-01T09:00:00Z');

async function parts(bytes: Buffer): Promise<Map<string, string>> {
  const source = { size: bytes.length, read: async (s: number, e: number) => bytes.subarray(s, e) };
  const out = new Map<string, string>();
  for await (const { entry, body } of zipContents(source, await zipEntries(source))) out.set(entry.name, body.toString('utf8'));
  return out;
}

describe('documents written in every format (D358)', () => {
  test('every format named and typed, and a PDF as before', () => {
    assert.deepEqual([...DOCUMENT_FORMATS], ['pdf', 'docx', 'pptx', 'html', 'rtf', 'txt', 'eml']);
    assert.equal(renderDocument('pdf', d, at).toString('latin1', 0, 5), '%PDF-');
    assert.equal(DOCUMENT_FILES.docx.contentType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  });

  test('Word: the markings in every page\'s header and footer, the headings styled, the table whole with its note', async () => {
    const p = await parts(renderDocument('docx', d, at));
    assert.match(p.get('word/header1.xml')!, /Markings: OFFICIAL-SENSITIVE/);
    assert.match(p.get('word/footer1.xml')!, /Pump house – weekly - Markings: OFFICIAL-SENSITIVE/);
    const body = p.get('word/document.xml')!;
    assert.match(body, /<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t xml:space="preserve">Summary/);
    assert.equal((body.match(/<w:tr>/g) ?? []).length, 31, 'the header and every row');
    assert.ok(body.includes('Café &amp; &lt;pump&gt;') && body.includes('The first 30 of 42 objects.'));
    assert.match(p.get('docProps/core.xml')!, /<dc:subject>Markings: OFFICIAL-SENSITIVE<\/dc:subject>/);
  });

  test('PowerPoint: a title slide, a slide a heading, a long table carried on with its header, the markings on every slide', async () => {
    const p = await parts(renderDocument('pptx', d, at));
    const slides = [...p.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
    assert.equal(slides.length, 6, 'title, Summary, the table over three, Next steps');
    for (const s of slides) assert.match(p.get(s)!, /Markings: OFFICIAL-SENSITIVE/);
    assert.match(p.get(slides[2]!)!, /Pumps \(1 of 3\)/);
    assert.equal((p.get(slides[2]!)!.match(/<a:tr /g) ?? []).length, 13, 'the header and twelve rows');
    assert.match(p.get(slides[4]!)!, /The first 30 of 42 objects\./);
    assert.match(p.get('ppt/presentation.xml')!, /<p:sldId id="261" r:id="rId8"\/>/);
  });

  test('HTML, RTF and text: the markings above and below, the table and its note, nothing unescaped', () => {
    const html = renderDocument('html', d, at).toString('utf8');
    assert.equal(html.match(/<p class="marking">Markings: OFFICIAL-SENSITIVE<\/p>/g)?.length, 2);
    assert.ok(!/<script/i.test(html) && html.includes('Café &amp; &lt;pump&gt;') && html.includes('<caption>Pumps</caption>'));
    const rtf = renderDocument('rtf', d, at).toString('latin1');
    assert.ok(rtf.startsWith('{\\rtf1\\ansi') && rtf.endsWith('}'));
    assert.ok(rtf.includes('{\\header\\pard\\qc\\b\\fs16 Markings: OFFICIAL-SENSITIVE') && rtf.includes('Order seals \\{x\\} \\\\ y.') && rtf.includes('\\u28450?\\u23383?'));
    const text = renderDocument('txt', d, at).toString('utf8').split('\n');
    assert.equal(text[0], 'Markings: OFFICIAL-SENSITIVE');
    assert.equal(text.filter((l) => l === 'Markings: OFFICIAL-SENSITIVE').length, 2);
    assert.ok(text.includes('Tag   | State   | Pressure | Note'));
  });

  test('email: a message led by its markings, its text and HTML bodies, the PDF attached', () => {
    const eml = renderDocument('eml', d, at).toString('latin1');
    const subject = /^Subject: =\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/m.exec(eml)![1]!;
    assert.equal(Buffer.from(subject, 'base64').toString('utf8'), '[OFFICIAL-SENSITIVE] Pump house – weekly');
    assert.match(eml, /^Date: Tue, 01 Dec 2026 09:00:00 \+0000$/m);
    assert.deepEqual([...eml.matchAll(/^Content-Type: ([a-z/-]+)/gm)].map((m) => m[1]), ['multipart/mixed', 'multipart/alternative', 'text/plain', 'text/html', 'application/pdf']);
    const plain = /Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/.exec(eml)![1]!;
    assert.match(Buffer.from(plain.replace(/\r\n/g, ''), 'base64').toString('utf8'), /^Markings: OFFICIAL-SENSITIVE/);
  });

  test('Word and PowerPoint read by python-docx and python-pptx, where installed', { skip: python === undefined && 'set DOCUMENT_PYTHON to a Python with python-docx and python-pptx' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-docs-'));
    try {
      writeFileSync(path.join(dir, 'x.docx'), renderDocument('docx', d, at));
      writeFileSync(path.join(dir, 'x.pptx'), renderDocument('pptx', d, at));
      const script = 'import sys, os, docx, pptx\nw = docx.Document(os.path.join(sys.argv[1], "x.docx"))\n'
        + 'print(w.sections[0].header.paragraphs[0].text, len(w.tables[0].rows))\np = pptx.Presentation(os.path.join(sys.argv[1], "x.pptx"))\n'
        + 'print(len(p.slides), sum(1 for s in p.slides for sh in s.shapes if sh.has_table))';
      const lines = execFileSync(python!, ['-I', '-c', script, dir], { encoding: 'utf8' }).trim().split('\n');
      assert.deepEqual(lines, ['Markings: OFFICIAL-SENSITIVE 31', '6 3']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
