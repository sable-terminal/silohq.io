// A chart as Word and PowerPoint hold one (ENG-861): DrawingML's chart part with the drawing's own figures cached in it, and
// the workbook it was drawn from embedded beside it (its markings on its first sheet and in every page header), so the
// reader's Office draws it as its own chart and they can edit its data, restyle it or change its kind. Pure: no I/O.
//
// Ranking and composition are horizontal bars, highest at the top, each labelled with its figure (a composition's share in
// its category); a series is a line over real time (a scatter chart on dates, so uneven gaps stay uneven); a distribution is
// columns of how many fall in each range. A figure and a graph are not charts Office draws: PowerPoint draws their marks as
// shapes (marksAsShapes), and Word keeps the table beside them.

import type { Drawing, Picture } from './chart.service.ts';
import { TONES } from './chart.service.ts';

const xml = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
export const CHART_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';
export const PACKAGE_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package';
/** The sheet of the embedded workbook a chart reads (after the markings sheet). */
const SHEET = 'Data';

/** A number format for a chart's figures: money in its currency, whole numbers whole. */
function numberFormat(values: readonly number[], money: string | undefined): string {
  const whole = values.every((v) => Number.isInteger(v));
  const SIGNS: Record<string, string> = { GBP: '£', USD: '$', EUR: '€', JPY: '¥', INR: '₹' };
  if (money !== undefined) {
    const sign = SIGNS[money];
    const digits = money === 'JPY' ? '#,##0' : '#,##0.00';
    return sign !== undefined ? `"${sign}"${digits}` : `${digits} "${money}"`;
  }
  return whole ? '#,##0' : '#,##0.00';
}

const text = (size: number, colour: string = TONES.text, bold = false) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size * 100}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${colour}"/></a:solidFill>`
  + `<a:latin typeface="Arial"/></a:defRPr></a:pPr><a:endParaRPr lang="en-GB"/></a:p></c:txPr>`;
const line = (colour: string, w = 6350) => `<a:ln w="${w}"><a:solidFill><a:srgbClr val="${colour}"/></a:solidFill></a:ln>`;
const strCache = (f: string, values: readonly string[]) =>
  `<c:strRef><c:f>${f}</c:f><c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${xml(v)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
const numCache = (f: string, values: readonly number[], format: string) =>
  `<c:numRef><c:f>${f}</c:f><c:numCache><c:formatCode>${xml(format)}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef>`;
const range = (col: string, n: number) => `${SHEET}!$${col}$2:$${col}$${n + 1}`;
const labels = (format: string) => `<c:dLbls><c:numFmt formatCode="${xml(format)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(9, TONES.text, true)}`
  + '<c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>';
const catAx = (id: number, cross: number, position: 'l' | 'b', reversed: boolean) =>
  `<c:catAx><c:axId val="${id}"/><c:scaling><c:orientation val="${reversed ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${position}"/>`
  + '<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>'
  + `<c:spPr>${line(TONES.axis)}</c:spPr>${text(9)}<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
const valAx = (id: number, cross: number, position: 'l' | 'b', format: string, opts: { hidden?: boolean; grid?: boolean; between?: boolean } = {}) =>
  `<c:valAx><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="${opts.hidden === true ? 1 : 0}"/><c:axPos val="${position}"/>`
  + (opts.grid === true ? `<c:majorGridlines><c:spPr>${line('E5E5E7')}</c:spPr></c:majorGridlines>` : '')
  + `<c:numFmt formatCode="${xml(format)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>`
  + `<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${text(9, TONES.muted)}<c:crossAx val="${cross}"/><c:crosses val="autoZero"/>`
  + `${opts.between === false ? '' : '<c:crossBetween val="between"/>'}</c:valAx>`;
const space = (plot: string) => `${XML_HEAD}<c:chartSpace ${NS}><c:date1904 val="0"/><c:lang val="en-GB"/><c:roundedCorners val="0"/>`
  + `<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}</c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>`
  + `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(10)}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;

/** Days since 30 Dec 1899: a time as a spreadsheet holds a date. */
const serial = (t: number) => t / 86_400_000 + 25_569;

export interface OfficeChart {
  /** The chart part. Its relationship rId1 is the embedded workbook. */
  xml: string;
  /** The embedded workbook's data sheet: a header row, then a row a point. */
  sheet: { name: string; rows: unknown[][] };
  /** Height for width, as drawn here. */
  aspect: number;
}

/** The drawing as an Office chart, where Office draws its kind; undefined for a figure or a graph. */
export function officeChartOf(d: Drawing): OfficeChart | undefined {
  const series = (name: string, body: string) => `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx>${strCache(`${SHEET}!$B$1`, [name])}</c:tx>${body}</c:ser>`;
  switch (d.kind) {
    case 'bars': {
      // Office draws a bar chart's first category at the foot: lowest first, so the highest is at the top in every reader.
      const items = [...d.items].reverse();
      const values = items.map((r) => r.value);
      const format = numberFormat(values, d.money);
      const categories = items.map((r) => (r.share === undefined ? r.label : `${r.label} (${(Math.round(r.share * 10) / 10).toFixed(1)}%)`));
      const body = `<c:spPr><a:solidFill><a:srgbClr val="${TONES.mark}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>${labels(format)}`
        + `<c:cat>${strCache(range('A', categories.length), categories)}</c:cat><c:val>${numCache(range('B', values.length), values, format)}</c:val>`;
      const plot = `<c:barChart><c:barDir val="bar"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series(d.valueName, body)}<c:gapWidth val="50"/><c:axId val="501"/><c:axId val="502"/></c:barChart>`
        + catAx(501, 502, 'l', false) + valAx(502, 501, 'b', format, { hidden: true });
      return { xml: space(plot), sheet: { name: SHEET, rows: [[d.categoryName, d.valueName], ...categories.map((c, i) => [c, values[i]!])] }, aspect: Math.min(1.2, 0.12 + 0.055 * d.items.length) };
    }
    case 'line': {
      const xs = d.items.map((p) => serial(p.t));
      const ys = d.items.map((p) => p.value);
      const format = numberFormat(ys, d.money);
      const marker = d.items.length <= 60
        ? `<c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr><a:solidFill><a:srgbClr val="${TONES.line}"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr></c:marker>`
        : '<c:marker><c:symbol val="none"/></c:marker>';
      const body = `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${TONES.line}"/></a:solidFill><a:round/></a:ln></c:spPr>${marker}`
        + `<c:xVal>${numCache(range('A', xs.length), xs, 'd mmm yyyy')}</c:xVal><c:yVal>${numCache(range('B', ys.length), ys, format)}</c:yVal><c:smooth val="0"/>`;
      const plot = `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${series(d.valueName, body)}<c:axId val="601"/><c:axId val="602"/></c:scatterChart>`
        + valAx(601, 602, 'b', 'd mmm yyyy', { between: false }).replace('<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>', `<c:spPr>${line(TONES.axis)}</c:spPr>`)
        + valAx(602, 601, 'l', format, { grid: true, between: false });
      return { xml: space(plot), sheet: { name: SHEET, rows: [[d.categoryName, d.valueName], ...xs.map((x, i) => [x, ys[i]!])] }, aspect: 0.5 };
    }
    case 'histogram': {
      const counts = d.bins.map((b) => b.count);
      const categories = d.bins.map((b) => b.label);
      const body = `<c:spPr><a:solidFill><a:srgbClr val="${TONES.mark}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>`
        + `<c:cat>${strCache(range('A', categories.length), categories)}</c:cat><c:val>${numCache(range('B', counts.length), counts, '#,##0')}</c:val>`;
      const plot = `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series('Records', body)}<c:gapWidth val="8"/><c:axId val="701"/><c:axId val="702"/></c:barChart>`
        + catAx(701, 702, 'b', false) + valAx(702, 701, 'l', '#,##0', { grid: true });
      return { xml: space(plot), sheet: { name: SHEET, rows: [[d.valueName, 'Records'], ...categories.map((c, i) => [c, counts[i]!])] }, aspect: 0.5 };
    }
    default: return undefined;
  }
}

/** The chart part's relationships: its embedded workbook. */
export const chartRels = (workbook: string) => `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + `<Relationship Id="rId1" Type="${PACKAGE_RELATIONSHIP}" Target="../embeddings/${workbook}"/></Relationships>`;

const EMU_PER_POINT = 12_700;

/**
 * A picture's marks as PowerPoint shapes in a box (points): a rectangle, line, circle, triangle or text box each, so a
 * figure or a graph is drawn on a slide as on screen, every shape the reader's to move or restyle.
 */
export function marksAsShapes(p: Picture, box: { x: number; y: number; w: number; h: number }, firstId: number): string[] {
  const scale = Math.min(box.w / p.width, box.h / p.height);
  const ox = box.x + (box.w - p.width * scale) / 2;
  const oy = box.y;
  const e = (v: number) => Math.round(v * EMU_PER_POINT);
  const X = (v: number) => e(ox + v * scale);
  const Y = (v: number) => e(oy + v * scale);
  const out: string[] = [];
  let id = firstId;
  const fill = (tone: keyof typeof TONES) => `<a:solidFill><a:srgbClr val="${TONES[tone]}"/></a:solidFill>`;
  const shape = (name: string, x: number, y: number, w: number, h: number, geom: string, props: string, body = '') =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${Math.max(1, w)}" cy="${Math.max(1, h)}"/></a:xfrm>`
    + `<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>${props}</p:spPr>${body}</p:sp>`;
  for (const m of p.marks) {
    switch (m.m) {
      case 'rect': out.push(shape('Bar', X(m.x), Y(m.y), e(m.w * scale), e(m.h * scale), 'rect', `${fill(m.tone)}<a:ln><a:noFill/></a:ln>`)); break;
      case 'circle': out.push(shape('Point', X(m.cx - m.r), Y(m.cy - m.r), e(2 * m.r * scale), e(2 * m.r * scale), 'ellipse', `${fill(m.tone)}<a:ln><a:noFill/></a:ln>`)); break;
      case 'triangle': out.push(shape('Outlier', X(m.cx - m.size / 2), Y(m.cy - m.size / 2), e(m.size * scale), e(m.size * scale), 'triangle', `${fill(m.tone)}<a:ln><a:noFill/></a:ln>`)); break;
      case 'line': case 'path': {
        const segments: [number, number, number, number, boolean][] = m.m === 'line' ? [[m.x1, m.y1, m.x2, m.y2, m.arrow === true]]
          : m.points.slice(1).map((pt, i) => [m.points[i]![0], m.points[i]![1], pt[0], pt[1], false]);
        const width = m.m === 'path' ? 28_575 : m.tone === 'edge' ? 19_050 : 9_525;
        const dashed = m.m === 'line' && m.dashed === true ? '<a:prstDash val="dash"/>' : '';
        for (const [x1, y1, x2, y2, arrow] of segments) {
          const flipH = x2 < x1 ? ' flipH="1"' : '';
          const flipV = y2 < y1 ? ' flipV="1"' : '';
          out.push(`<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id++}" name="Line"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm${flipH}${flipV}>`
            + `<a:off x="${Math.min(X(x1), X(x2))}" y="${Math.min(Y(y1), Y(y2))}"/><a:ext cx="${Math.abs(X(x2) - X(x1))}" cy="${Math.abs(Y(y2) - Y(y1))}"/></a:xfrm>`
            + `<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${width}"><a:solidFill><a:srgbClr val="${TONES[m.tone]}"/></a:solidFill>${dashed}`
            + `${arrow ? '<a:tailEnd type="triangle" w="med" len="med"/>' : ''}</a:ln></p:spPr></p:cxnSp>`);
        }
        break;
      }
      case 'text': {
        // A text box as wide as its words, its baseline where the mark's is.
        const size = m.size * scale;
        const w = Math.max(20, m.text.length * size * 0.6 + 12);
        const left = m.anchor === 'start' ? m.x * scale : m.anchor === 'end' ? m.x * scale - w : m.x * scale - w / 2;
        const algn = m.anchor === 'start' ? 'l' : m.anchor === 'end' ? 'r' : 'ctr';
        out.push(shape('Label', e(ox + left), e(oy + m.y * scale - size * 1.05), e(w), e(size * 1.4), 'rect', '<a:noFill/><a:ln><a:noFill/></a:ln>',
          `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="b"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${algn}"/>`
          + `<a:r><a:rPr lang="en-GB" sz="${Math.max(600, Math.round(size * 100))}"${m.bold === true ? ' b="1"' : ''} dirty="0">${fill(m.tone)}<a:latin typeface="Arial"/></a:rPr>`
          + `<a:t>${xml(m.text)}</a:t></a:r></a:p></p:txBody>`));
        break;
      }
    }
  }
  return out;
}

