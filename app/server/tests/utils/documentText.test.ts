// Text out of documents (D313): each format read from a document built in code, scans and images
// read by the cell's own OCR (Tesseract, offline, the bundled English model), and the bounds.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { createOcr } from '../../src/infra/ocr.infra.ts';
import { extractText, greyPng, MAX_CHARS, rtfText, sniffDocument, DocumentTextError } from '../../src/utils/documentText.util.ts';
import { docx, msg, pdf, pptx, textImage, xlsx, zipOf } from '../fixtures/documents.fixture.ts';

const ocr = createOcr();
after(() => ocr.close());

/** The block-font text as a PNG, as a camera or scanner would hand it over. */
const png = (text: string) => {
  const { width, height, grey } = textImage(text);
  const rgb = new Uint8Array(width * height * 3);
  grey.forEach((g, i) => rgb.fill(g, i * 3, i * 3 + 3));
  return greyPng(width, height, rgb, 2);
};

const refused = (reason: string) => (e: unknown) => e instanceof DocumentTextError && e.reason === reason;

describe('what a file is', () => {
  test('by its bytes first, its name after', () => {
    assert.equal(sniffDocument(pdf([{ lines: ['x'] }]), 'scan.bin'), 'pdf');
    assert.equal(sniffDocument(docx(['x']), 'a.docx'), 'docx');
    assert.equal(sniffDocument(docx(['x']), 'a.zip'), undefined, 'a zip that is not an Office file is not read');
    assert.equal(sniffDocument(msg({ subject: 's', body: 'b', senderName: 'n', senderEmail: 'e@x' }), 'a.msg'), 'msg');
    assert.equal(sniffDocument(msg({ subject: 's', body: 'b', senderName: 'n', senderEmail: 'e@x' }), 'a.doc'), undefined, 'an old Word file is not an Outlook message');
    assert.equal(sniffDocument(png('HOTEL 21'), 'photo'), 'image');
    assert.equal(sniffDocument(Buffer.from('{\\rtf1 hello}'), 'a.txt'), 'rtf');
    assert.equal(sniffDocument(Buffer.from('From: a@b\r\nSubject: x\r\n\r\nhi'), 'mail'), 'eml');
    assert.equal(sniffDocument(Buffer.from('<!DOCTYPE html><html><body>x</body></html>'), 'page'), 'html');
    assert.equal(sniffDocument(Buffer.from('plain words'), 'notes.txt'), 'txt');
    assert.equal(sniffDocument(Buffer.from([0, 1, 2, 3]), 'blob.bin'), undefined);
  });

  test('what Silo does not read is refused by name', async () => {
    await assert.rejects(extractText(Buffer.from([0, 1, 2, 3]), 'blob.bin'), refused('format'));
  });
});

describe('Office', () => {
  test('Word: paragraphs as lines, tabs kept, entities read, the footer after the body', async () => {
    const out = await extractText(docx(['Master Services Agreement', 'Term\tTwo years', 'Fees & charges <net>'], 'Commercial in confidence'), 'msa.docx');
    assert.equal(out.format, 'docx');
    assert.equal(out.method, 'native');
    assert.equal(out.text, 'Master Services Agreement\nTerm\tTwo years\nFees & charges <net>\n\nCommercial in confidence');
    assert.deepEqual(out.pages.map((p) => p.label), ['Document']);
  });

  test('a document type in an Office part is refused', async () => {
    const hostile = zipOf({ 'word/document.xml': '<!DOCTYPE x [<!ENTITY e "boom">]><w:document><w:p><w:t>&e;</w:t></w:p></w:document>' });
    await assert.rejects(extractText(hostile, 'x.docx'), refused('doctype'));
  });

  test('PowerPoint: a page per slide, in slide order (10 after 2)', async () => {
    const slides = Array.from({ length: 10 }, (_, i) => [`Slide title ${i + 1}`]);
    const out = await extractText(pptx(slides), 'deck.pptx');
    assert.equal(out.pages.length, 10);
    assert.deepEqual(out.pages.slice(0, 2).map((p) => [p.label, p.text]), [['Slide 1', 'Slide title 1'], ['Slide 2', 'Slide title 2']]);
    assert.equal(out.pages[9]!.text, 'Slide title 10');
  });

  test('Excel: a page per sheet by its name, rows as tab-separated lines, shared strings and numbers', async () => {
    const out = await extractText(xlsx([
      { name: 'Prices', rows: [['Part', 'Price'], ['Valve', 12.5], ['Pump', 300]] },
      { name: 'Notes & terms', rows: [['Net 30']] },
    ]), 'book.xlsx');
    assert.deepEqual(out.pages.map((p) => p.label), ['Prices', 'Notes & terms']);
    assert.equal(out.pages[0]!.text, 'Part\tPrice\nValve\t12.5\nPump\t300');
    assert.equal(out.pages[1]!.text, 'Net 30');
  });
});

describe('PDF', () => {
  test('each page from its text layer', async () => {
    const out = await extractText(pdf([{ lines: ['Master Services Agreement', '1. Term. Two years.'] }, { lines: ['2. Payment within 30 days.'] }]), 'msa.pdf', { ocr: ocr.read });
    assert.equal(out.method, 'native');
    assert.equal(out.ocrConfidence, null);
    assert.deepEqual(out.pages.map((p) => p.label), ['Page 1', 'Page 2']);
    assert.match(out.pages[0]!.text, /Master Services Agreement\s+1\. Term\. Two years\./);
    assert.match(out.pages[1]!.text, /2\. Payment within 30 days\./);
  });

  test('a scanned page read by OCR, beside a page with text; without OCR it has none', async () => {
    const bytes = pdf([{ lines: ['Cover page of the survey'] }, { image: textImage('HOTEL 21') }]);
    const out = await extractText(bytes, 'survey.pdf', { ocr: ocr.read });
    assert.equal(out.method, 'mixed');
    assert.deepEqual(out.pages.map((p) => p.ocr), [false, true]);
    assert.equal(out.pages[1]!.text, 'HOTEL 21');
    assert.ok(out.ocrConfidence !== null && out.ocrConfidence > 50, `confidence ${out.ocrConfidence}`);
    const bare = await extractText(bytes, 'survey.pdf');
    assert.equal(bare.pages[1]!.text, '');
    assert.equal(bare.method, 'native');
  });

  test('a PDF that does not read is refused', async () => {
    await assert.rejects(extractText(Buffer.from('%PDF-1.4\nnothing here'), 'broken.pdf'), refused('unreadable'));
  });
});

describe('images', () => {
  test('read by OCR; with none on the cell, refused', async () => {
    const out = await extractText(png('ICE COLE'), 'label.png', { ocr: ocr.read });
    assert.equal(out.format, 'image');
    assert.equal(out.method, 'ocr');
    assert.equal(out.text, 'ICE COLE');
    await assert.rejects(extractText(png('ICE COLE'), 'label.png'), refused('no_ocr'));
  });
});

describe('email, HTML, RTF and text', () => {
  test('an email: who from, its subject and date, then its text', async () => {
    const raw = 'From: "Ada Lovelace" <Ada@Example.com>\r\nTo: ops@example.com\r\nSubject: Renewal of the supply agreement\r\nDate: Thu, 26 Nov 2026 09:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlease find the renewal terms below.\r\nTerm: three years.\r\n';
    const out = await extractText(Buffer.from(raw), 'renewal.eml');
    assert.equal(out.format, 'eml');
    assert.match(out.text, /^From: ada@example\.com\nSubject: Renewal of the supply agreement\nDate: 2026-11-26T09:00:00\.000Z\n\nPlease find the renewal terms below\.\nTerm: three years\.$/);
  });

  test('an Outlook message: sender, subject and body', async () => {
    const out = await extractText(msg({ subject: 'Renewal of the supply agreement', body: 'Please find the renewal terms below.\r\nTerm: three years.', senderName: 'Ada Lovelace', senderEmail: 'ada@example.com' }), 'renewal.msg');
    assert.equal(out.format, 'msg');
    assert.equal(out.text, 'From: Ada Lovelace <ada@example.com>\nSubject: Renewal of the supply agreement\n\nPlease find the renewal terms below.\nTerm: three years.');
  });

  test('HTML: its words, never its script or style, and an entity out of range read as nothing', async () => {
    const out = await extractText(Buffer.from('<html><head><style>p{}</style></head><body><script>alert(1)</script><p>Clause 4 &amp; 5</p><p>Bad &#99999999; entity</p></body></html>'), 'page.html');
    assert.equal(out.text, 'Clause 4 & 5\nBad  entity');
  });

  test('RTF: its text, fonts and colours skipped, code page and Unicode escapes read', async () => {
    assert.equal(rtfText('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red0\\green0\\blue0;}\\f0 Caf\\\'e9 costs \\u8364? 5\\par Next line\\tab end}'), 'Café costs € 5\nNext line\tend');
    const out = await extractText(Buffer.from('{\\rtf1{\\*\\generator Writer;}Hello {\\b world}\\par}'), 'a.rtf');
    assert.equal(out.text, 'Hello world');
  });

  test('plain text in UTF-8 or UTF-16 by its byte order mark', async () => {
    assert.equal((await extractText(Buffer.from('Ünïcode notes\r\nline two'), 'notes.txt')).text, 'Ünïcode notes\nline two');
    assert.equal((await extractText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('wide text', 'utf16le')]), 'wide.txt')).text, 'wide text');
  });
});

describe('bounds', () => {
  test('text past the bound is cut and says so', async () => {
    const out = await extractText(Buffer.from('a'.repeat(MAX_CHARS + 10)), 'big.txt');
    assert.equal(out.truncated, true);
    assert.equal(out.text.length, MAX_CHARS);
  });
});
