// Documents written in every format (D358): a report, a process analysis or a dashboard (headings,
// text and tables, as renderReportPdf prints them) as PDF, Word, PowerPoint, HTML, RTF, plain text
// or an email message. Pure: no I/O.
//
// What must travel with a document travels in every format (invariants 7 and 10): its markings
// first, then when it was computed, and each table's note (what was withheld, what was cut short).
// - Word (.docx): headings and text as styled paragraphs, tables with a header row and borders, the
//   markings in every page's header and footer; a chart as Word's own (ENG-861), its data embedded.
// - PowerPoint (.pptx): a title slide, then a slide a heading with its text, and a slide a table (a
//   long table carried on over several, its header repeated), a slide a chart (PowerPoint's own, its
//   data embedded; a figure or a graph as shapes), the markings at the top and foot of every slide.
// - HTML: one self-contained page, no script, the markings above and below, a chart as inline SVG.
// - RTF: headings, text and bordered tables, the markings in the page header and footer.
// - Plain text: the markings above and below, tables in aligned columns.
// - Email (.eml): a message to send on, its subject led by the markings, the text and HTML bodies,
//   and the PDF attached.

import { randomUUID } from 'node:crypto';
import { zipFiles } from '../../utils/zipWrite.util.ts';
import { PDF_CONTENT_TYPE, renderReportPdf, type ReportBlock } from './pdf.service.ts';
import { chartSvg, pictureOf, type Drawing } from './chart.service.ts';
import { CHART_CONTENT_TYPE, CHART_RELATIONSHIP, chartRels, marksAsShapes, officeChartOf, type OfficeChart } from './officeChart.service.ts';
import { renderWorkbookXlsx } from './xlsx.service.ts';

import { DOCUMENT_FORMATS } from '../../contracts/workspace/documentExport.contract.ts';

export { DOCUMENT_FORMATS };
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];
export const DOCUMENT_FILES: Readonly<Record<DocumentFormat, { extension: string; contentType: string }>> = {
  pdf: { extension: 'pdf', contentType: PDF_CONTENT_TYPE },
  docx: { extension: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  pptx: { extension: 'pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  html: { extension: 'html', contentType: 'text/html' },
  rtf: { extension: 'rtf', contentType: 'application/rtf' },
  txt: { extension: 'txt', contentType: 'text/plain' },
  eml: { extension: 'eml', contentType: 'message/rfc822' },
};

export interface DocumentInput { name: string; markings: readonly string[]; computedAt: string; blocks: readonly ReportBlock[] }

const markingLine = (d: DocumentInput) => (d.markings.length === 0 ? 'Markings: none' : `Markings: ${d.markings.join('; ')}`);
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const utf8 = (s: string) => Buffer.from(s, 'utf8');

/** The document's charts Office draws, numbered from 1 in order, each with its embedded workbook. */
function officeCharts(d: DocumentInput): Map<ReportBlock, { n: number; chart: OfficeChart }> {
  const out = new Map<ReportBlock, { n: number; chart: OfficeChart }>();
  for (const b of d.blocks) {
    if (b.kind !== 'chart') continue;
    const chart = officeChartOf(b.drawing);
    if (chart !== undefined) out.set(b, { n: out.size + 1, chart });
  }
  return out;
}

/** A chart's parts in a package under a folder (word or ppt): the chart, its relationships and its workbook. */
const chartParts = (folder: string, d: DocumentInput, charts: Map<ReportBlock, { n: number; chart: OfficeChart }>): [string, Buffer][] =>
  [...charts.values()].flatMap(({ n, chart }): [string, Buffer][] => [
    [`${folder}/charts/chart${n}.xml`, utf8(chart.xml)],
    [`${folder}/charts/_rels/chart${n}.xml.rels`, utf8(chartRels(`Microsoft_Excel_Worksheet${n}.xlsx`))],
    [`${folder}/embeddings/Microsoft_Excel_Worksheet${n}.xlsx`, renderWorkbookXlsx([chart.sheet], d.markings)],
  ]);
const chartTypes = (folder: string, charts: Map<ReportBlock, { n: number; chart: OfficeChart }>) =>
  (charts.size === 0 ? '' : '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>')
  + [...charts.values()].map(({ n }) => `<Override PartName="/${folder}/charts/chart${n}.xml" ContentType="${CHART_CONTENT_TYPE}"/>`).join('');

export function renderDocument(format: DocumentFormat, d: DocumentInput, at = new Date()): Buffer {
  switch (format) {
    case 'pdf': return renderReportPdf(d);
    case 'docx': return writeDocx(d, at);
    case 'pptx': return writePptx(d, at);
    case 'html': return utf8(writeHtml(d));
    case 'rtf': return Buffer.from(writeRtf(d), 'latin1');
    case 'txt': return utf8(writeText(d));
    case 'eml': return Buffer.from(writeEml(d, at), 'latin1');
  }
}

const coreProps = (d: DocumentInput, at: Date) => `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" `
  + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
  + `<dc:title>${xml(d.name)}</dc:title><dc:subject>${xml(markingLine(d))}</dc:subject><dc:creator>Silo</dc:creator>`
  + `<dcterms:created xsi:type="dcterms:W3CDTF">${at.toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`;

// ----------------------------------------------------------------------------- Word

function writeDocx(d: DocumentInput, at: Date): Buffer {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
  const run = (text: string, props = '') => `<w:r>${props === '' ? '' : `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
  const para = (text: string, style?: string, props = '') => `<w:p>${style === undefined ? '' : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}${run(text, props)}</w:p>`;
  const body: string[] = [para(d.name, 'Title'), para(`Computed ${d.computedAt}`, undefined, '<w:sz w:val="16"/>')];
  const charts = officeCharts(d);
  // The page's width between its margins, in EMU (9638 twentieths of a point).
  const pageWidth = 9638 * 635;
  for (const b of d.blocks) {
    if (b.kind === 'heading') body.push(para(b.text, b.level === 1 ? 'Heading1' : 'Heading2'));
    else if (b.kind === 'text') for (const line of b.text.split(/\r?\n/)) body.push(para(line));
    else if (b.kind === 'chart') {
      if (b.caption !== undefined) body.push(para(b.caption, undefined, '<w:b/>'));
      if (b.drawing.kind === 'figure') body.push(para(b.drawing.text, undefined, '<w:b/><w:sz w:val="56"/>'));
      body.push(para(b.drawing.title, undefined, '<w:sz w:val="16"/><w:color w:val="5F6368"/>'));
      const office = charts.get(b);
      if (office !== undefined) {
        const height = Math.round(pageWidth * office.chart.aspect);
        body.push(`<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${pageWidth}" cy="${height}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>`
          + `<wp:docPr id="${office.n}" name="Chart ${office.n}" descr="${xml(b.drawing.title)}"/><wp:cNvGraphicFramePr/>`
          + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
          + `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdChart${office.n}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
      }
      if (b.drawing.note !== undefined) body.push(para(b.drawing.note, undefined, '<w:i/><w:sz w:val="16"/>'));
    } else {
      if (b.caption !== undefined) body.push(para(b.caption, undefined, '<w:b/>'));
      const cols = Math.max(1, b.header.length);
      const width = Math.floor(9638 / cols);
      const cell = (text: string, bold: boolean) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${para(text, undefined, bold ? '<w:b/><w:sz w:val="18"/>' : '<w:sz w:val="18"/>')}</w:tc>`;
      body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="' + width + '"/>'.repeat(cols)}</w:tblGrid>`
        + `<w:tr><w:trPr><w:tblHeader/></w:trPr>${b.header.map((h) => cell(h, true)).join('')}</w:tr>`
        + b.rows.map((r) => `<w:tr>${b.header.map((_, i) => cell(r[i] ?? '', false)).join('')}</w:tr>`).join('') + '</w:tbl>');
      if (b.note !== undefined) body.push(para(b.note, undefined, '<w:i/><w:sz w:val="16"/>'));
    }
  }
  const marking = markingLine(d);
  const banner = (tag: 'hdr' | 'ftr', text: string) => `${XML_HEAD}<w:${tag} ${W}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run(text, '<w:b/><w:sz w:val="16"/>')}</w:p></w:${tag}>`;
  const document = `${XML_HEAD}<w:document ${W}><w:body>${body.join('')}`
    + '<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/>'
    + '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>';
  const styles = `${XML_HEAD}<w:styles ${W}>`
    + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="20"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>'
    + '<w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:tblPr><w:tblBorders>'
    + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="A0A4A8"/>`).join('')
    + '</w:tblBorders></w:tblPr></w:style></w:styles>';
  return zipFiles([
    ['[Content_Types].xml', utf8(`${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
      + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
      + chartTypes('word', charts)
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>')],
    ['_rels/.rels', utf8(`${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>')],
    ['word/_rels/document.xml.rels', utf8(`${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
      + [...charts.values()].map(({ n }) => `<Relationship Id="rIdChart${n}" Type="${CHART_RELATIONSHIP}" Target="charts/chart${n}.xml"/>`).join('')
      + '</Relationships>')],
    ['word/document.xml', utf8(document)],
    ['word/styles.xml', utf8(styles)],
    ['word/header1.xml', utf8(banner('hdr', marking))],
    ['word/footer1.xml', utf8(banner('ftr', `${d.name} - ${marking}`))],
    ...chartParts('word', d, charts),
    ['docProps/core.xml', utf8(coreProps(d, at))],
  ]);
}

// ----------------------------------------------------------------------------- PowerPoint

const EMU = 914_400 / 72;
const SLIDE = { w: 12_192_000, h: 6_858_000 };
const TABLE_ROWS = 12;
const TEXT_LINES = 14;

const THEME = `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Silo"><a:themeElements>`
  + '<a:clrScheme name="Silo"><a:dk1><a:srgbClr val="1B1D21"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="2F3338"/></a:dk2><a:lt2><a:srgbClr val="F2F3F5"/></a:lt2>'
  + '<a:accent1><a:srgbClr val="2D5BD7"/></a:accent1><a:accent2><a:srgbClr val="6B7280"/></a:accent2><a:accent3><a:srgbClr val="CC8500"/></a:accent3><a:accent4><a:srgbClr val="B42318"/></a:accent4>'
  + '<a:accent5><a:srgbClr val="0E7C66"/></a:accent5><a:accent6><a:srgbClr val="7A5AF8"/></a:accent6><a:hlink><a:srgbClr val="2D5BD7"/></a:hlink><a:folHlink><a:srgbClr val="6941C6"/></a:folHlink></a:clrScheme>'
  + '<a:fontScheme name="Silo"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
  + '<a:fmtScheme name="Silo"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
  + '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'
  + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
  + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>'
  + '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';
const P = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';

function writePptx(d: DocumentInput, at: Date): Buffer {
  type Shape = (id: number) => string;
  const textBox = (x: number, y: number, w: number, h: number, paragraphs: { text: string; size: number; bold?: boolean; italic?: boolean }[]): Shape => (id) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(w * EMU)}" cy="${Math.round(h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square" rtlCol="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.map((p) => `<a:p><a:r><a:rPr lang="en-GB" sz="${p.size * 100}"${p.bold === true ? ' b="1"' : ''}${p.italic === true ? ' i="1"' : ''} dirty="0"/><a:t>${xml(p.text)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
  const table = (x: number, y: number, w: number, header: string[], rows: string[][]): Shape => (id) => {
    const cols = Math.max(1, header.length);
    const colW = Math.round((w * EMU) / cols);
    const rowH = Math.round(22 * EMU);
    const border = '<a:lnL w="6350"><a:solidFill><a:srgbClr val="C8CCD1"/></a:solidFill></a:lnL><a:lnR w="6350"><a:solidFill><a:srgbClr val="C8CCD1"/></a:solidFill></a:lnR>'
      + '<a:lnT w="6350"><a:solidFill><a:srgbClr val="C8CCD1"/></a:solidFill></a:lnT><a:lnB w="6350"><a:solidFill><a:srgbClr val="C8CCD1"/></a:solidFill></a:lnB>';
    const cell = (text: string, head: boolean) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB" sz="1100"${head ? ' b="1"' : ''} dirty="0"/><a:t>${xml(text)}</a:t></a:r></a:p></a:txBody>`
      + `<a:tcPr>${border}${head ? '<a:solidFill><a:srgbClr val="E6E8EB"/></a:solidFill>' : '<a:noFill/>'}</a:tcPr></a:tc>`;
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`
      + `<p:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${colW * cols}" cy="${rowH * (rows.length + 1)}"/></p:xfrm>`
      + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/>'
      + `<a:tblGrid>${`<a:gridCol w="${colW}"/>`.repeat(cols)}</a:tblGrid>`
      + `<a:tr h="${rowH}">${header.map((h) => cell(h, true)).join('')}</a:tr>`
      + rows.map((r) => `<a:tr h="${rowH}">${header.map((_, i) => cell(r[i] ?? '', false)).join('')}</a:tr>`).join('')
      + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
  };
  const marking = markingLine(d);
  const width = SLIDE.w / EMU;
  const height = SLIDE.h / EMU;
  const frame = (): Shape[] => [
    textBox(36, 8, width - 72, 22, [{ text: marking, size: 10, bold: true }]),
    textBox(36, height - 30, width - 72, 22, [{ text: `${d.name} - ${marking}`, size: 9 }]),
  ];
  const slides: Shape[][] = [[...frame(), textBox(36, 150, width - 72, 60, [{ text: d.name, size: 36, bold: true }]),
    textBox(36, 215, width - 72, 30, [{ text: `Computed ${d.computedAt}`, size: 14 }])]];
  // ENG-861: the chart a slide shows, by the slide's index: PowerPoint's own, through the slide's relationship rId2.
  const charts = officeCharts(d);
  const slideCharts = new Map<number, number>();
  const chartFrame = (x: number, y: number, w: number, h: number): Shape => (id) =>
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>`
    + `<p:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(w * EMU)}" cy="${Math.round(h * EMU)}"/></p:xfrm>`
    + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>';
  const drawnSlide = (b: Extract<ReportBlock, { kind: 'chart' }>) => {
    const d2: Drawing = b.drawing;
    const shapes: Shape[] = [...frame(), textBox(36, 40, width - 72, 40, [{ text: b.caption ?? d2.title, size: 22, bold: true }])];
    if (b.caption !== undefined) shapes.push(textBox(36, 76, width - 72, 22, [{ text: d2.title, size: 12 }]));
    const box = { x: 48, y: 104, w: width - 96, h: height - 104 - (d2.note === undefined ? 44 : 70) };
    const office = charts.get(b);
    if (office !== undefined) {
      slideCharts.set(slides.length, office.n);
      shapes.push(chartFrame(box.x, box.y, box.w, box.h));
    } else if (d2.kind === 'figure') {
      shapes.push(textBox(48, 150, width - 96, 90, [{ text: d2.text, size: 60, bold: true }]));
    } else {
      const drawn = marksAsShapes(pictureOf(d2), box, 100);
      shapes.push(() => drawn.join(''));
    }
    if (d2.note !== undefined) shapes.push(textBox(36, height - 60, width - 72, 24, [{ text: d2.note, size: 11, italic: true }]));
    slides.push(shapes);
  };
  let current: { title: string; lines: string[] } | undefined;
  const flush = () => {
    if (current === undefined) return;
    const pages = Math.max(1, Math.ceil(current.lines.length / TEXT_LINES));
    for (let p = 0; p < pages; p++) {
      const lines = current.lines.slice(p * TEXT_LINES, (p + 1) * TEXT_LINES);
      slides.push([...frame(), textBox(36, 40, width - 72, 44, [{ text: current.title + (pages > 1 ? ` (${p + 1} of ${pages})` : ''), size: 26, bold: true }]),
        ...(lines.length > 0 ? [textBox(36, 92, width - 72, height - 140, lines.map((text) => ({ text, size: 16 })))] : [])]);
    }
    current = undefined;
  };
  for (const b of d.blocks) {
    if (b.kind === 'heading') { flush(); current = { title: b.text, lines: [] }; continue; }
    if (b.kind === 'text') { current ??= { title: d.name, lines: [] }; current.lines.push(...b.text.split(/\r?\n/).filter((l) => l.trim() !== '')); continue; }
    flush();
    if (b.kind === 'chart') { drawnSlide(b); continue; }
    const pages = Math.max(1, Math.ceil(b.rows.length / TABLE_ROWS));
    for (let p = 0; p < pages; p++) {
      const rows = b.rows.slice(p * TABLE_ROWS, (p + 1) * TABLE_ROWS);
      const title = `${b.caption ?? 'Table'}${pages > 1 ? ` (${p + 1} of ${pages})` : ''}`;
      slides.push([...frame(), textBox(36, 40, width - 72, 40, [{ text: title, size: 22, bold: true }]), table(36, 90, width - 72, b.header, rows),
        ...(b.note !== undefined && p === pages - 1 ? [textBox(36, height - 60, width - 72, 24, [{ text: b.note, size: 11, italic: true }])] : [])]);
    }
  }
  flush();
  const slideXml = (shapes: Shape[]) => `${XML_HEAD}<p:sld ${P}><p:cSld><p:spTree>${GROUP}${shapes.map((s, i) => s(i + 2)).join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (items: string[]) => utf8(`${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`);
  const parts: [string, Buffer][] = [
    ['[Content_Types].xml', utf8(`${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
      + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
      + '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
      + '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
      + chartTypes('ppt', charts)
      + slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>')],
    ['_rels/.rels', utf8(`${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>')],
    ['ppt/presentation.xml', utf8(`${XML_HEAD}<p:presentation ${P} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>`
      + `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst>`
      + `<p:sldSz cx="${SLIDE.w}" cy="${SLIDE.h}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle/></p:presentation>`)],
    ['ppt/_rels/presentation.xml.rels', rels([rel('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'), rel('rId2', 'theme', 'theme/theme1.xml'),
      ...slides.map((_, i) => rel(`rId${i + 3}`, 'slide', `slides/slide${i + 1}.xml`))])],
    ['ppt/slideMasters/slideMaster1.xml', utf8(`${XML_HEAD}<p:sldMaster ${P}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld>`
      + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
      + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>')],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([rel('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'), rel('rId2', 'theme', '../theme/theme1.xml')])],
    ['ppt/slideLayouts/slideLayout1.xml', utf8(`${XML_HEAD}<p:sldLayout ${P} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`)],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([rel('rId1', 'slideMaster', '../slideMasters/slideMaster1.xml')])],
    ['ppt/theme/theme1.xml', utf8(THEME)],
    ...slides.flatMap((s, i): [string, Buffer][] => [[`ppt/slides/slide${i + 1}.xml`, utf8(slideXml(s))], [`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([
      rel('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'),
      ...(slideCharts.has(i) ? [`<Relationship Id="rId2" Type="${CHART_RELATIONSHIP}" Target="../charts/chart${slideCharts.get(i)}.xml"/>`] : []),
    ])]]),
    ...chartParts('ppt', d, charts),
    ['docProps/core.xml', utf8(coreProps(d, at))],
  ];
  return zipFiles(parts);
}

// ----------------------------------------------------------------------------- HTML, RTF, text, email

function writeHtml(d: DocumentInput): string {
  const marking = xml(markingLine(d));
  const body = d.blocks.map((b) => {
    if (b.kind === 'heading') return `<h${b.level + 1}>${xml(b.text)}</h${b.level + 1}>`;
    if (b.kind === 'text') return b.text.split(/\r?\n/).map((line) => `<p>${xml(line)}</p>`).join('\n');
    if (b.kind === 'chart') {
      return `<figure>${b.caption === undefined ? '' : `<p class="caption">${xml(b.caption)}</p>`}${chartSvg(b.drawing)}`
        + `<figcaption>${xml(b.drawing.title)}${b.drawing.note === undefined ? '' : `. ${xml(b.drawing.note)}`}</figcaption></figure>`;
    }
    return `<table>${b.caption === undefined ? '' : `<caption>${xml(b.caption)}</caption>`}<thead><tr>${b.header.map((h) => `<th>${xml(h)}</th>`).join('')}</tr></thead>`
      + `<tbody>${b.rows.map((r) => `<tr>${b.header.map((_, i) => `<td>${xml(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      + (b.note === undefined ? '' : `<p class="note">${xml(b.note)}</p>`);
  }).join('\n');
  return `<!doctype html>\n<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<meta name="silo-markings" content="${marking}"><title>${xml(d.name)}</title>`
    + '<style>body{font:14px/1.5 Arial,sans-serif;color:#1b1d21;max-width:960px;margin:24px auto;padding:0 16px}.marking{font-weight:bold;text-align:center;border:1px solid #1b1d21;padding:4px}'
    + 'table{border-collapse:collapse;margin:12px 0;width:100%}caption{text-align:left;font-weight:bold;padding:4px 0}th,td{border:1px solid #c8ccd1;padding:4px 6px;text-align:left;vertical-align:top}'
    + 'th{background:#e6e8eb}.note{font-style:italic;font-size:12px}.computed{font-size:12px;color:#4b5058}'
    + 'figure{margin:16px 0}figure .caption{font-weight:bold;margin:0 0 6px}figcaption{font-size:12px;color:#5f6368;margin-top:6px}</style></head>\n'
    + `<body><p class="marking">${marking}</p>\n<h1>${xml(d.name)}</h1>\n<p class="computed">Computed ${xml(d.computedAt)}</p>\n${body}\n<p class="marking">${marking}</p></body></html>\n`;
}

/** Text as RTF holds it: its specials escaped, anything past ASCII as \uN with a ? for readers that do not know it. */
const rtf = (s: string) => [...s].map((ch) => {
  const c = ch.codePointAt(0)!;
  if (ch === '\\' || ch === '{' || ch === '}') return `\\${ch}`;
  if (ch === '\t') return '\\tab ';
  if (c >= 0x20 && c < 0x80) return ch;
  if (c < 0x20) return '';
  if (c > 0xffff) { const s2 = String.fromCodePoint(c); return `\\u${s2.charCodeAt(0) - 65536}?\\u${s2.charCodeAt(1) - 65536}?`; }
  return `\\u${c > 32767 ? c - 65536 : c}?`;
}).join('');

function writeRtf(d: DocumentInput): string {
  const marking = rtf(markingLine(d));
  const out = ['{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{\\fonttbl{\\f0\\fswiss Arial;}}\\paperw11906\\paperh16838\\margl1134\\margr1134\\margt1134\\margb1134',
    `{\\header\\pard\\qc\\b\\fs16 ${marking}\\b0\\par}`, `{\\footer\\pard\\qc\\fs16 ${rtf(d.name)} - ${marking}\\par}`,
    `\\pard\\sa120\\b\\fs36 ${rtf(d.name)}\\b0\\par`, `\\pard\\sa120\\fs16 Computed ${rtf(d.computedAt)}\\par`];
  for (const b of d.blocks) {
    if (b.kind === 'heading') out.push(`\\pard\\sb240\\sa120\\keepn\\b\\fs${b.level === 1 ? 28 : 24} ${rtf(b.text)}\\b0\\par`);
    else if (b.kind === 'text') for (const line of b.text.split(/\r?\n/)) out.push(`\\pard\\sa120\\fs20 ${rtf(line)}\\par`);
    else if (b.kind === 'chart') {
      if (b.caption !== undefined) out.push(`\\pard\\sa60\\b\\fs20 ${rtf(b.caption)}\\b0\\par`);
      if (b.drawing.kind === 'figure') out.push(`\\pard\\sa60\\b\\fs48 ${rtf(b.drawing.text)}\\b0\\par`);
      out.push(`\\pard\\sa120\\i\\fs16 ${rtf(b.drawing.title)}\\i0\\par`);
    } else {
      if (b.caption !== undefined) out.push(`\\pard\\sa60\\b\\fs20 ${rtf(b.caption)}\\b0\\par`);
      const cols = Math.max(1, b.header.length);
      const width = Math.floor(9638 / cols);
      const rowDef = `\\trowd\\trgaph108\\trleft0${Array.from({ length: cols }, (_, i) => `\\clbrdrt\\brdrs\\brdrw10\\clbrdrl\\brdrs\\brdrw10\\clbrdrb\\brdrs\\brdrw10\\clbrdrr\\brdrs\\brdrw10\\cellx${width * (i + 1)}`).join('')}`;
      out.push(`${rowDef}\\trhdr${b.header.map((h) => `\\pard\\intbl\\b\\fs18 ${rtf(h)}\\b0\\cell`).join('')}\\row`);
      for (const r of b.rows) out.push(`${rowDef}${b.header.map((_, i) => `\\pard\\intbl\\fs18 ${rtf(r[i] ?? '')}\\cell`).join('')}\\row`);
      if (b.note !== undefined) out.push(`\\pard\\sa120\\i\\fs16 ${rtf(b.note)}\\i0\\par`);
    }
  }
  out.push('}');
  return out.join('\n');
}

function writeText(d: DocumentInput): string {
  const marking = markingLine(d);
  const out = [marking, '', d.name, '='.repeat(Math.min(80, d.name.length)), `Computed ${d.computedAt}`, ''];
  for (const b of d.blocks) {
    if (b.kind === 'heading') out.push(b.text, (b.level === 1 ? '=' : '-').repeat(Math.min(80, b.text.length)), '');
    else if (b.kind === 'text') out.push(...b.text.split(/\r?\n/), '');
    else if (b.kind === 'chart') {
      if (b.caption !== undefined) out.push(b.caption);
      if (b.drawing.kind === 'figure') out.push(b.drawing.text);
      out.push(b.drawing.title, '');
    } else {
      if (b.caption !== undefined) out.push(b.caption);
      const cell = (s: string) => s.replace(/\s+/g, ' ').slice(0, 40);
      const widths = b.header.map((h, i) => Math.max(cell(h).length, ...b.rows.map((r) => cell(r[i] ?? '').length), 1));
      const line = (cells: string[]) => cells.map((c, i) => cell(c).padEnd(widths[i]!)).join(' | ').trimEnd();
      out.push(line(b.header), widths.map((w) => '-'.repeat(w)).join('-+-'), ...b.rows.map((r) => line(b.header.map((_, i) => r[i] ?? ''))));
      if (b.note !== undefined) out.push(b.note);
      out.push('');
    }
  }
  out.push(marking, '');
  return out.join('\n');
}

/** A header value as RFC 2047 has it where it is not plain ASCII. */
const headerValue = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const base64Lines = (b: Buffer) => b.toString('base64').replace(/.{1,76}/g, '$&\r\n');

function writeEml(d: DocumentInput, at: Date): string {
  const boundary = `silo-${randomUUID()}`;
  const alternative = `silo-alt-${randomUUID()}`;
  const subject = d.markings.length === 0 ? d.name : `[${d.markings.join('; ')}] ${d.name}`;
  const fileName = `${d.name.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 120) || 'document'}.pdf`;
  return [
    'From: Silo <export@silo.invalid>', `Subject: ${headerValue(subject)}`, `Date: ${at.toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${randomUUID()}@silo.invalid>`,
    `X-Silo-Markings: ${headerValue(markingLine(d))}`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, `Content-Type: multipart/alternative; boundary="${alternative}"`, '',
    `--${alternative}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64Lines(utf8(writeText(d))),
    `--${alternative}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64Lines(utf8(writeHtml(d))),
    `--${alternative}--`, '',
    `--${boundary}`, `Content-Type: application/pdf; name="${headerValue(fileName)}"`, `Content-Disposition: attachment; filename="${headerValue(fileName)}"`,
    'Content-Transfer-Encoding: base64', '', base64Lines(renderReportPdf(d)),
    `--${boundary}--`, '',
  ].join('\r\n');
}
