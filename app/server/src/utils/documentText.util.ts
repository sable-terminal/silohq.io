// Text out of documents (D313): Word, PowerPoint and Excel (their zipped XML read directly), email
// (EML by utils/mime.util.ts, Outlook MSG by @kenjiuno/msgreader), HTML, RTF, plain text and PDF
// (pdf.js: each page's text layer), with OCR for what has no text: an image, or a PDF page with
// no text layer (a scan), whose images are decoded by pdf.js and read by the OCR given. The text
// is kept by page where the format has pages (PDF pages, slides, sheets), so a passage can say
// where it was read. Bounded: at most MAX_CHARS of text, MAX_PAGES pages and MAX_OCR_PAGES pages
// read by OCR; past a bound the text says it was cut (truncated), never silently.
//
// Nothing is fetched, no script runs, no macro is read: pdf.js runs without eval, font loading or
// a worker of its own; a document type in XML is refused by the parsers that never expand entities.

import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { htmlText, parseMessage } from './mime.util.ts';
import { indexText, isDicom, readDicom } from './dicom.util.ts';
import { zipContents, zipEntries, type ZipEntry } from './zip.util.ts';

export const DOC_FORMATS = ['pdf', 'docx', 'pptx', 'xlsx', 'eml', 'msg', 'html', 'rtf', 'txt', 'image', 'dicom'] as const;
export type DocFormat = (typeof DOC_FORMATS)[number];

export interface DocumentText {
  format: DocFormat;
  /** The whole text, pages separated by blank lines. */
  text: string;
  /** Pages, slides or sheets with their own text, in order; one page for a format without them. */
  pages: { n: number; label: string; text: string; ocr: boolean }[];
  /** native: read from the document's own text; ocr: all of it read from images; mixed: some pages each way. */
  method: 'native' | 'ocr' | 'mixed';
  /** The OCR's mean confidence (0 to 100) over the pages it read; null where none was. */
  ocrConfidence: number | null;
  truncated: boolean;
}

/** Reads text from an image (PNG, JPEG...): the cell's OCR. */
export type Ocr = (image: Buffer) => Promise<{ text: string; confidence: number }>;

export const MAX_CHARS = 2_000_000;
export const MAX_PAGES = 2_000;
export const MAX_OCR_PAGES = 200;
/** A PDF page with fewer characters than this in its text layer is read as a scan. */
const SCANNED_BELOW = 16;

export class DocumentTextError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

const startsWith = (bytes: Buffer, magic: number[]) => magic.every((b, i) => bytes[i] === b);

/** What a file is, by its bytes first and its name after; undefined for what Silo does not read text from. */
export function sniffDocument(bytes: Buffer, filename: string): DocFormat | undefined {
  const ext = filename.split('.').at(-1)?.toLowerCase() ?? '';
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  // D359: a DICOM image's attributes, the identifying ones left out.
  if (isDicom(bytes)) return 'dicom';
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return ext === 'msg' ? 'msg' : undefined;
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return ext === 'docx' || ext === 'pptx' || ext === 'xlsx' ? ext : undefined;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]) || startsWith(bytes, [0xff, 0xd8, 0xff]) || bytes.subarray(0, 2).toString('latin1') === 'BM'
    || startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return 'image';
  const head = bytes.subarray(0, 512).toString('latin1');
  if (head.startsWith('{\\rtf')) return 'rtf';
  if (ext === 'eml' || /^(Received|Return-Path|From|Message-ID|MIME-Version|Date|Subject|To|Delivered-To):/im.test(head.split('\n')[0] ?? '')) return 'eml';
  if (ext === 'html' || ext === 'htm' || /<(!doctype html|html|body)[\s>]/i.test(head)) return 'html';
  if (ext === 'txt' || ext === 'csv' || ext === 'md' || ext === 'log') return 'txt';
  return undefined;
}

// ----------------------------------------------------------------------------- text helpers

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') {
    const code = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

/** Plain text: UTF-8, or UTF-16 where its byte order mark says. */
function plainText(bytes: Buffer): string {
  if (startsWith(bytes, [0xff, 0xfe])) return bytes.subarray(2).toString('utf16le');
  if (startsWith(bytes, [0xfe, 0xff])) return Buffer.from(bytes.subarray(2)).swap16().toString('utf16le');
  return bytes.toString('utf8').replace(/^﻿/, '');
}

const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// ----------------------------------------------------------------------------- Office (zipped XML)

async function zipFiles(bytes: Buffer, wanted: (name: string) => boolean): Promise<Map<string, Buffer>> {
  const source = { size: bytes.length, read: async (start: number, end: number) => bytes.subarray(start, end) };
  const archive = await zipEntries(source);
  const picked = archive.entries.filter((e: ZipEntry) => wanted(e.name));
  const out = new Map<string, Buffer>();
  if (picked.length === 0) return out;
  for await (const { entry, body } of zipContents(source, { ...archive, entries: picked })) out.set(entry.name, body);
  return out;
}

/** Paragraphs of a WordprocessingML or DrawingML part: each paragraph a line, tabs and breaks kept. */
function ooxmlParagraphs(xml: string, paragraph: string, run: string): string {
  if (/<!DOCTYPE/i.test(xml)) throw new DocumentTextError('doctype', 'a document type in an Office part is refused');
  return xml.split(new RegExp(`</${paragraph}>`)).map((p) => {
    let line = '';
    for (const m of p.matchAll(new RegExp(`<${run}(?:\\s[^>]*)?>([^<]*)</${run}>|<(?:w:tab|a:tab)\\b[^>]*/>|<(?:w:br|a:br|w:cr)\\b[^>]*/>`, 'g'))) {
      if (m[1] !== undefined) line += decodeXml(m[1]);
      else line += /tab/.test(m[0]) ? '\t' : '\n';
    }
    return line;
  }).filter((l) => l.trim() !== '').join('\n');
}

const naturalOrder = (a: string, b: string) => Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0);

async function docxText(bytes: Buffer): Promise<DocumentText['pages']> {
  const parts = await zipFiles(bytes, (n) => n === 'word/document.xml' || /^word\/(header|footer)\d*\.xml$/.test(n) || n === 'word/footnotes.xml' || n === 'word/endnotes.xml');
  const body = parts.get('word/document.xml');
  if (body === undefined) throw new DocumentTextError('not_office', 'a Word document has its body in word/document.xml');
  const rest = [...parts].filter(([n]) => n !== 'word/document.xml').sort(([a], [b]) => (a < b ? -1 : 1)).map(([, b]) => ooxmlParagraphs(b.toString('utf8'), 'w:p', 'w:t'));
  return [{ n: 1, label: 'Document', text: [ooxmlParagraphs(body.toString('utf8'), 'w:p', 'w:t'), ...rest].filter(Boolean).join('\n\n'), ocr: false }];
}

async function pptxText(bytes: Buffer): Promise<DocumentText['pages']> {
  const parts = await zipFiles(bytes, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n) || /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
  const slides = [...parts.keys()].filter((n) => n.startsWith('ppt/slides/')).sort(naturalOrder);
  if (slides.length === 0) throw new DocumentTextError('not_office', 'a presentation has its slides in ppt/slides');
  return slides.map((name, i) => {
    const number = /(\d+)\.xml$/.exec(name)![1]!;
    const notes = parts.get(`ppt/notesSlides/notesSlide${number}.xml`);
    const text = [ooxmlParagraphs(parts.get(name)!.toString('utf8'), 'a:p', 'a:t'), notes === undefined ? '' : ooxmlParagraphs(notes.toString('utf8'), 'a:p', 'a:t')].filter(Boolean).join('\n\n');
    return { n: i + 1, label: `Slide ${i + 1}`, text, ocr: false };
  });
}

async function xlsxText(bytes: Buffer): Promise<DocumentText['pages']> {
  const parts = await zipFiles(bytes, (n) => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const shared = [...(parts.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => [...m[1]!.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1]!)).join(''));
  const names = [...(parts.get('xl/workbook.xml')?.toString('utf8') ?? '').matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => decodeXml(m[1]!));
  const sheets = [...parts.keys()].filter((n) => n.startsWith('xl/worksheets/')).sort(naturalOrder);
  if (sheets.length === 0) throw new DocumentTextError('not_office', 'a workbook has its sheets in xl/worksheets');
  return sheets.map((name, i) => {
    const xml = parts.get(name)!.toString('utf8');
    const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
      const attrs = c[1] ?? '';
      const inner = c[2] ?? '';
      const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
      if (/\bt="s"/.test(attrs)) return v === undefined ? '' : shared[Number(v)] ?? '';
      if (/\bt="inlineStr"/.test(attrs)) return [...inner.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1]!)).join('');
      return v === undefined ? '' : decodeXml(v);
    }).join('\t').replace(/\t+$/, '')).filter((r) => r !== '');
    return { n: i + 1, label: names[i] ?? `Sheet ${i + 1}`, text: rows.join('\n'), ocr: false };
  });
}

// ----------------------------------------------------------------------------- RTF

/** RTF's text: groups and control words read, destinations that hold no text skipped, \'hh in Windows-1252, \uN as Unicode. */
export function rtfText(source: string): string {
  const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'themedata', 'colorschememapping', 'datastore', 'latentstyles', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'mmathPr']);
  const cp1252 = new TextDecoder('windows-1252');
  const out: string[] = [];
  const stack: { skip: boolean; uc: number }[] = [];
  let skip = false;
  let uc = 1;
  let pendingSkip = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === '{') { stack.push({ skip, uc }); continue; }
    if (ch === '}') { const top = stack.pop(); skip = top?.skip ?? false; uc = top?.uc ?? 1; continue; }
    if (ch === '\\') {
      const next = source[i + 1] ?? '';
      if (next === '\\' || next === '{' || next === '}') { if (!skip) out.push(next); i++; continue; }
      if (next === '*') { skip = true; i++; continue; }
      if (next === "'") {
        const code = Number.parseInt(source.slice(i + 2, i + 4), 16);
        if (pendingSkip > 0) pendingSkip--; else if (!skip && Number.isFinite(code)) out.push(cp1252.decode(Uint8Array.of(code)));
        i += 3;
        continue;
      }
      if (next === '~') { if (!skip) out.push(' '); i++; continue; }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(source.slice(i + 1, i + 40));
      if (m === null) { i++; continue; }
      const [all, word, num] = m;
      i += all!.length;
      if (SKIP.has(word!)) skip = true;
      else if (word === 'uc') uc = Number(num ?? 1);
      else if (word === 'u') {
        let code = Number(num ?? 0);
        if (code < 0) code += 65_536;
        if (!skip) out.push(String.fromCharCode(code));
        pendingSkip = uc;
      } else if (!skip && (word === 'par' || word === 'line' || word === 'sect' || word === 'page')) out.push('\n');
      else if (!skip && word === 'tab') out.push('\t');
      continue;
    }
    if (ch === '\r' || ch === '\n') continue;
    if (pendingSkip > 0) { pendingSkip--; continue; }
    if (!skip) out.push(ch);
  }
  return out.join('');
}

// ----------------------------------------------------------------------------- Outlook MSG

function msgText(bytes: Buffer): string {
  const require = createRequire(import.meta.url);
  const MsgReader = (require('@kenjiuno/msgreader') as { default: new (buffer: ArrayBuffer) => { getFileData(): Record<string, unknown> } }).default;
  const data = new MsgReader(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer).getFileData();
  if (typeof data['error'] === 'string') throw new DocumentTextError('unreadable', 'the Outlook message does not read');
  const recipients = Array.isArray(data['recipients']) ? (data['recipients'] as { name?: string; email?: string }[]).map((r) => r.email ?? r.name ?? '').filter(Boolean) : [];
  const attachments = Array.isArray(data['attachments']) ? (data['attachments'] as { fileName?: string; name?: string }[]).map((a) => a.fileName ?? a.name ?? '').filter(Boolean) : [];
  const header = [
    data['senderName'] || data['senderEmail'] ? `From: ${String(data['senderName'] ?? '')} ${data['senderEmail'] ? `<${String(data['senderEmail'])}>` : ''}`.trim() : '',
    recipients.length > 0 ? `To: ${recipients.join(', ')}` : '', data['subject'] ? `Subject: ${String(data['subject'])}` : '',
    attachments.length > 0 ? `Attachments: ${attachments.join(', ')}` : '',
  ].filter(Boolean);
  const body = typeof data['body'] === 'string' && data['body'] !== '' ? data['body'] : typeof data['bodyHtml'] === 'string' ? htmlText(data['bodyHtml']) : '';
  return [...header, '', body].join('\n');
}

// ----------------------------------------------------------------------------- PDF

type PdfJs = {
  getDocument(options: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
  OPS: Record<string, number>;
};
interface PdfDocument { numPages: number; getPage(n: number): Promise<PdfPage> }
interface PdfPage {
  getTextContent(): Promise<{ items: { str?: string; hasEOL?: boolean }[] }>;
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
  objs: { get(name: string, callback?: (value: unknown) => void): unknown; has(name: string): boolean };
  cleanup(): void;
}

let pdfjs: Promise<PdfJs> | undefined;
const loadPdfJs = (): Promise<PdfJs> => {
  pdfjs ??= (async () => {
    const require = createRequire(import.meta.url);
    return await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')) as PdfJs;
  })();
  return pdfjs;
};

/** An image pdf.js decoded (kind 1: 1 bit grey, 2: RGB, 3: RGBA) as an 8-bit grey PNG, what OCR reads. */
export function greyPng(width: number, height: number, data: Uint8Array | Uint8ClampedArray, kind: number): Buffer {
  const grey = new Uint8Array(width * height);
  if (kind === 1) {
    const rowBytes = Math.ceil(width / 8);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) grey[y * width + x] = (data[y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 255 : 0;
  } else {
    const step = kind === 3 ? 4 : 3;
    for (let p = 0; p < width * height; p++) grey[p] = Math.round(0.299 * data[p * step]! + 0.587 * data[p * step + 1]! + 0.114 * data[p * step + 2]!);
  }
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(grey.subarray(y * width, (y + 1) * width)).copy(raw, y * (width + 1) + 1);
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(typed));
    return Buffer.concat([len, typed, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The largest image a page paints, as a grey PNG; undefined where it paints none pdf.js can decode. */
async function pageImage(lib: PdfJs, page: PdfPage): Promise<Buffer | undefined> {
  const ops = await page.getOperatorList();
  let best: { width: number; height: number; data: Uint8Array; kind: number } | undefined;
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] !== lib.OPS['paintImageXObject'] && ops.fnArray[i] !== lib.OPS['paintInlineImageXObject']) continue;
    const arg = ops.argsArray[i]?.[0];
    const image = typeof arg === 'string'
      ? await new Promise<unknown>((resolve) => { if (page.objs.has(arg)) resolve(page.objs.get(arg)); else page.objs.get(arg, resolve); })
      : arg;
    const img = image as { width?: number; height?: number; data?: Uint8Array; kind?: number } | null;
    if (img?.data === undefined || img.width === undefined || img.height === undefined || img.kind === undefined) continue;
    if (best === undefined || img.width * img.height > best.width * best.height) best = { width: img.width, height: img.height, data: img.data, kind: img.kind };
  }
  return best === undefined ? undefined : greyPng(best.width, best.height, best.data, best.kind);
}

async function pdfText(bytes: Buffer, ocr: Ocr | undefined, budget: { ocrPages: number; confidences: number[] }): Promise<{ pages: DocumentText['pages']; cut: boolean }> {
  const lib = await loadPdfJs();
  const task = lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0, stopAtErrors: false });
  let doc: PdfDocument;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => undefined);
    throw new DocumentTextError((error as { name?: string }).name === 'PasswordException' ? 'encrypted' : 'unreadable', 'the PDF does not read');
  }
  const pages: DocumentText['pages'] = [];
  try {
    const count = Math.min(doc.numPages, MAX_PAGES);
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = content.items.map((i) => (i.str ?? '') + (i.hasEOL === true ? '\n' : '')).join('');
      let read = false;
      if (text.replace(/\s/g, '').length < SCANNED_BELOW && ocr !== undefined && budget.ocrPages > 0) {
        const image = await pageImage(lib, page);
        if (image !== undefined) {
          const out = await ocr(image);
          budget.ocrPages -= 1;
          budget.confidences.push(out.confidence);
          text = out.text;
          read = true;
        }
      }
      page.cleanup();
      pages.push({ n, label: `Page ${n}`, text: tidy(text), ocr: read });
    }
    return { pages, cut: doc.numPages > MAX_PAGES };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

// ----------------------------------------------------------------------------- the reader

/** A document's text, by page where it has pages; OCR where it has no text of its own and an OCR is given. */
export async function extractText(bytes: Buffer, filename: string, options: { ocr?: Ocr | undefined } = {}): Promise<DocumentText> {
  const format = sniffDocument(bytes, filename);
  if (format === undefined) throw new DocumentTextError('format', 'Silo does not read text from this kind of file');
  const budget = { ocrPages: MAX_OCR_PAGES, confidences: [] as number[] };
  let pages: DocumentText['pages'];
  let cut = false;
  const one = (text: string, label = 'Document', ocr = false) => [{ n: 1, label, text: tidy(text), ocr }];
  switch (format) {
    case 'pdf': ({ pages, cut } = await pdfText(bytes, options.ocr, budget)); break;
    case 'docx': pages = await docxText(bytes); break;
    case 'pptx': pages = await pptxText(bytes); break;
    case 'xlsx': pages = await xlsxText(bytes); break;
    case 'eml': {
      const m = parseMessage(bytes.toString('latin1'));
      pages = one([`From: ${m.from}`, `Subject: ${m.subject}`, m.date === undefined ? '' : `Date: ${m.date}`, '', m.text].filter((l, i) => l !== '' || i === 3).join('\n'), 'Message');
      break;
    }
    case 'msg': pages = one(msgText(bytes), 'Message'); break;
    case 'html': pages = one(htmlText(plainText(bytes))); break;
    case 'rtf': pages = one(rtfText(bytes.toString('latin1'))); break;
    case 'txt': pages = one(plainText(bytes)); break;
    case 'dicom': {
      // D359: what Silo indexes of a medical image: its attributes that identify no one, by name.
      let read;
      try { read = readDicom(bytes); } catch (error) { throw new DocumentTextError('unreadable', error instanceof Error ? error.message : 'the DICOM file does not read'); }
      pages = one(indexText(read), 'DICOM attributes');
      break;
    }
    case 'image': {
      if (options.ocr === undefined) throw new DocumentTextError('no_ocr', 'an image is read by OCR, and none is here');
      const out = await options.ocr(bytes);
      budget.confidences.push(out.confidence);
      pages = one(out.text, 'Image', true);
      break;
    }
  }
  pages = pages.map((p) => ({ ...p, text: tidy(p.text) }));
  // Bounded: text past MAX_CHARS is cut at a page, never quietly.
  let total = 0;
  const kept: DocumentText['pages'] = [];
  for (const p of pages) {
    if (total + p.text.length > MAX_CHARS) {
      kept.push({ ...p, text: p.text.slice(0, Math.max(0, MAX_CHARS - total)) });
      cut = true;
      break;
    }
    total += p.text.length;
    kept.push(p);
  }
  const ocrPages = kept.filter((p) => p.ocr).length;
  return {
    format, pages: kept, text: kept.map((p) => p.text).filter(Boolean).join('\n\n'), truncated: cut,
    method: ocrPages === 0 ? 'native' : ocrPages === kept.length ? 'ocr' : 'mixed',
    ocrConfidence: budget.confidences.length === 0 ? null : Math.round(budget.confidences.reduce((a, b) => a + b, 0) / budget.confidences.length),
  };
}
