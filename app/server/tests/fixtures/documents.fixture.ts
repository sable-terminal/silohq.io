// Documents for the text extraction tests (D313), built in code: Office files as zips of their
// XML parts, a PDF with a text layer and a scanned one (an image of text, no text layer), an
// Outlook message as a compound file, email, HTML and RTF, and images of text in a block font
// that the OCR reads exactly ("HOTEL 21", "ICE COLE").

import { createRequire } from 'node:module';
import { crc32, deflateSync } from 'node:zlib';

/** A zip of stored entries. */
export function zipOf(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const docx = (paragraphs: string[], footer?: string) => zipOf({
  '[Content_Types].xml': '<Types/>',
  'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${paragraphs.map((p) =>
    `<w:p><w:r><w:t xml:space="preserve">${esc(p).replace(/\t/g, '</w:t><w:tab/><w:t>')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  ...(footer === undefined ? {} : { 'word/footer1.xml': `<w:ftr xmlns:w="w"><w:p><w:r><w:t>${esc(footer)}</w:t></w:r></w:p></w:ftr>` }),
});

export const pptx = (slides: string[][]) => zipOf(Object.fromEntries(slides.map((lines, i) => [`ppt/slides/slide${i + 1}.xml`,
  `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${lines.map((l) => `<a:p><a:r><a:t>${esc(l)}</a:t></a:r></a:p>`).join('')}</p:spTree></p:cSld></p:sld>`])));

export const xlsx = (sheets: { name: string; rows: (string | number)[][] }[]) => {
  const strings: string[] = [];
  const index = (s: string) => { const at = strings.indexOf(s); if (at >= 0) return at; strings.push(s); return strings.length - 1; };
  const parts: Record<string, string> = {
    'xl/workbook.xml': `<workbook><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"/>`).join('')}</sheets></workbook>`,
  };
  sheets.forEach((s, i) => {
    parts[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData>${s.rows.map((r, y) => `<row r="${y + 1}">${r.map((c) =>
      (typeof c === 'number' ? `<c><v>${c}</v></c>` : `<c t="s"><v>${index(c)}</v></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  parts['xl/sharedStrings.xml'] = `<sst>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`;
  return zipOf(parts);
};

/** A PDF whose pages have a text layer (Helvetica), or an image in place of one (a scan). */
export function pdf(pages: ({ lines: string[] } | { image: { width: number; height: number; grey: Uint8Array } })[]): Buffer {
  const objs: (string | Buffer)[] = [];
  const add = (s: string | Buffer) => { objs.push(s); return objs.length; };
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];
  const pagesId = objs.length + 1 + pages.length * 3;
  for (const page of pages) {
    if ('lines' in page) {
      const content = `BT /F1 12 Tf 72 720 Td ${page.lines.map((l, i) => `${i === 0 ? '' : '0 -16 Td '}(${l.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj`).join(' ')} ET`;
      const c = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      add('<< >>');
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${c} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
    } else {
      const { width, height, grey } = page.image;
      const data = deflateSync(Buffer.from(grey));
      const img = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]));
      const content = `q ${width} 0 0 ${height} 0 0 cm /Im1 Do Q`;
      const c = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${c} 0 R /Resources << /XObject << /Im1 ${img} 0 R >> >> >>`));
    }
  }
  add(`<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let size = parts[0]!.length;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(size);
    const body = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(body);
    size += body.length;
  });
  parts.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${size}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

/** A 5x7 block font, enough for the words the OCR reads exactly. */
const GLYPHS: Record<string, string[]> = {
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'], O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'], E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'], I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'], '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'], ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

/** Grey pixels of text in the block font, black on white. */
export function textImage(text: string, scale = 6): { width: number; height: number; grey: Uint8Array } {
  const width = (text.length * 6 + 4) * scale;
  const height = 11 * scale;
  const grey = new Uint8Array(width * height).fill(255);
  [...text].forEach((ch, i) => GLYPHS[ch]!.forEach((row, y) => [...row].forEach((bit, x) => {
    if (bit !== '1') return;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) grey[((y + 2) * scale + dy) * width + (i * 6 + 2 + x) * scale + dx] = 0;
  })));
  return { width, height, grey };
}

/** An Outlook message: its properties as UTF-16 streams in a compound file, as Outlook writes them. */
export function msg(o: { subject: string; body: string; senderName: string; senderEmail: string }): Buffer {
  const require = createRequire(import.meta.url);
  const CFB = require('cfb') as { utils: { cfb_new(): unknown; cfb_add(c: unknown, path: string, data: Buffer): void }; write(c: unknown, o: { type: 'buffer' }): Uint8Array };
  const file = CFB.utils.cfb_new();
  const u16 = (s: string) => Buffer.from(s, 'utf16le');
  CFB.utils.cfb_add(file, '/__substg1.0_0037001F', u16(o.subject));
  CFB.utils.cfb_add(file, '/__substg1.0_1000001F', u16(o.body));
  CFB.utils.cfb_add(file, '/__substg1.0_0C1A001F', u16(o.senderName));
  CFB.utils.cfb_add(file, '/__substg1.0_0C1F001F', u16(o.senderEmail));
  CFB.utils.cfb_add(file, '/__properties_version1.0', Buffer.alloc(32));
  return Buffer.from(CFB.write(file, { type: 'buffer' }));
}
