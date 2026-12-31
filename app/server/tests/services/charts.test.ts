// An answer drawn as a chart outside the browser (ENG-861): the chart the web client would choose, every figure as a
// reader reads it, nothing masked or redacted drawn; a picture of it with its markings at head and foot and no script;
// and documents that draw it (PDF marks, Word's and PowerPoint's own chart with its data embedded, a web page's SVG).
// Pure: no cell.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { QueryResult } from '../../src/contracts/executor/result.contract.ts';
import { drawingOf, pictureOf, pictureSvg, type Drawing } from '../../src/services/render/chart.service.ts';
import { renderDocument, type DocumentInput } from '../../src/services/render/documents.service.ts';
import { officeChartOf } from '../../src/services/render/officeChart.service.ts';
import { zipContents, zipEntries } from '../../src/utils/zip.util.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const column = (apiName: string, displayName: string, dataType: string, more: object = {}) =>
  ({ node: 0, property: uuid(apiName.length), apiName, displayName, dataType, effect: 'allow', ...more });
function result(over: Partial<QueryResult> & Pick<QueryResult, 'kind' | 'columns' | 'measures' | 'page' | 'total'>): QueryResult {
  return {
    queryId: uuid(1), planHash: '0'.repeat(64), ontologyVersionId: uuid(2), population: 10,
    coverage: { objects: 10, unmatched: 0, disputed: {}, empty: {}, unchecked: {}, excludedByDispute: 0 },
    lineage: [], periods: [], localFilters: [], reduced: false, aggregateForm: null, defaults: { timeFields: [], routes: [] }, cached: false,
    computedAt: '2026-12-31T15:04:00Z', ...over,
  } as QueryResult;
}
type Group = QueryResult['page']['groups'][number];
type Row = QueryResult['page']['objects'][number];
const group = (key: Record<string, string>, value: number | null, code?: string): Group =>
  ({ key, measures: { cost: value }, objects: 2, excluded: {}, ...(code === undefined ? {} : { currencies: { cost: { code, mixed: [] } } }) });
const object = (id: number, values: Record<string, string | number>, hidden: { masked?: string[]; redacted?: string[] } = {}): Row =>
  ({ id: uuid(100 + id), objectTypeId: uuid(3), values, states: {}, disputed: [], masked: hidden.masked ?? [], redacted: hidden.redacted ?? [], unmatched: false, links: {} });

const bySupplier = result({
  kind: 'groups', subjectTypeId: uuid(9), total: 3, columns: [column('supplier', 'Supplier', 'string')] as never,
  measures: [{ as: 'cost', fn: 'sum', node: 0, name: 'Cost' }],
  page: { index: 0, count: 1, objects: [], groups: [group({ supplier: 'Ashby' }, 900.5, 'EUR'), group({ supplier: 'Northwind' }, 4200, 'EUR'), group({ supplier: 'Kestrel' }, 1500, 'EUR')] },
});
const names = { type: (_: string, plural?: boolean) => (plural === true ? 'Orders' : 'Order') };

describe('an answer drawn as its chart (ENG-861)', () => {
  test('a measure over a key is ranked, highest first, each figure in its currency', () => {
    const d = drawingOf(bySupplier, null, names)!;
    assert.equal(d.kind, 'bars');
    assert.equal(d.archetype, 'ranking');
    assert.equal(d.title, 'Total cost, highest first');
    if (d.kind !== 'bars') return;
    assert.deepEqual(d.items.map((i) => i.label), ['Northwind', 'Kestrel', 'Ashby']);
    assert.deepEqual(d.items.map((i) => i.text), ['€4,200.00', '€1,500.00', '€900.50']);
    assert.equal(d.money, 'EUR');
  });

  test('its author\'s composition, where its parts add up: each part\'s share', () => {
    const d = drawingOf(bySupplier, 'composition', names)!;
    assert.equal(d.archetype, 'composition');
    if (d.kind !== 'bars') return;
    assert.equal(d.title, 'Total cost: the parts of €6,600.50');
    assert.equal(Math.round(d.items[0]!.share! * 10) / 10, 63.6);
  });

  test('a measure over time is a line in time order, a count named by what it counts', () => {
    const months = ['2026-03-01', '2026-01-01', '2026-02-01'];
    const r = result({
      kind: 'groups', subjectTypeId: uuid(9), total: 3, columns: [column('month', 'Month', 'date')] as never, measures: [{ as: 'n', fn: 'count', node: 0, name: null }],
      page: { index: 0, count: 1, objects: [], groups: months.map((m, i) => ({ key: { month: m }, measures: { n: 10 + i }, objects: 1, excluded: {} })) },
    });
    const d = drawingOf(r, null, names)!;
    assert.equal(d.kind, 'line');
    if (d.kind !== 'line') return;
    assert.equal(d.title, 'Number of orders over month');
    assert.deepEqual(d.items.map((p) => p.label), ['1 Jan 2026', '1 Feb 2026', '1 Mar 2026']);
  });

  test('one figure is a figure; a list with nothing to draw, and an answer longer than its page, are tables', () => {
    const one = result({
      kind: 'groups', total: 1, columns: [], measures: [{ as: 'cost', fn: 'sum', node: 0, name: 'Cost' }],
      page: { index: 0, count: 1, objects: [], groups: [group({}, 12.5, 'GBP')] },
    });
    const f = drawingOf(one, null, names)!;
    assert.equal(f.kind, 'figure');
    assert.equal(f.kind === 'figure' && f.text, '£12.50');
    const list = result({
      kind: 'objects', total: 2, columns: [column('name', 'Name', 'string')] as never, measures: [],
      page: { index: 0, count: 1, groups: [], objects: [object(1, { name: 'A' }), object(2, { name: 'B' })] },
    });
    assert.equal(drawingOf(list, null, names), undefined);
    assert.equal(drawingOf({ ...bySupplier, page: { ...bySupplier.page, count: 3 } }, null, names), undefined);
  });

  test('a list with nothing to draw, counted as its Visual counts it, only where asked (a picture, a visual its author chose)', () => {
    const statuses = ['open', 'open', 'closed', 'open', 'held'];
    const r = result({
      kind: 'objects', subjectTypeId: uuid(9), total: statuses.length, columns: [column('ref', 'Reference', 'string'), column('status', 'Status', 'string')] as never, measures: [],
      page: { index: 0, count: 1, groups: [], objects: statuses.map((st, i) => object(i, { ref: `C-${i}`, status: st })) },
    });
    assert.equal(drawingOf(r, null, names), undefined);
    const d = drawingOf(r, null, names, { counted: true })!;
    assert.equal(d.kind, 'bars');
    if (d.kind !== 'bars') return;
    assert.equal(d.title, 'Number of orders, highest first');
    assert.deepEqual(d.items.map((i) => [i.label, i.value]), [['open', 3], ['closed', 1], ['held', 1]]);
  });

  test('a list sorted by a number is ranked by it, and a value the reader may not see is never a mark', () => {
    const r = result({
      kind: 'objects', total: 3, orderedBy: [{ apiName: 'score', direction: 'desc' }],
      columns: [column('name', 'Name', 'string'), column('score', 'Score', 'decimal')] as never, measures: [],
      page: { index: 0, count: 1, groups: [], objects: [object(1, { name: 'A', score: 3 }), object(2, { name: 'B', score: 9 }, { masked: ['score'] }), object(3, { name: 'C', score: 5 }, { redacted: ['name'] })] },
    });
    const d = drawingOf(r, null, names)!;
    assert.equal(d.kind, 'bars');
    if (d.kind !== 'bars') return;
    assert.deepEqual(d.items.map((i) => i.value), [5, 3]);
    assert.ok(!d.items.some((i) => i.label === 'C'), 'a redacted title is not printed');
  });
});

describe('a picture of a chart (ENG-861)', () => {
  test('its markings at its head and foot, its name, when and where it was read; no script, words escaped', () => {
    const d = drawingOf(bySupplier, null, names)!;
    const { svg, width, height } = pictureSvg(d, { name: 'Who costs <most> & why', markings: ['OFFICIAL-SENSITIVE'], computedAt: '2026-12-31T15:04:00Z', sources: ['Sage 200'] });
    assert.equal(svg.split('Markings: OFFICIAL-SENSITIVE').length - 1, 3, 'head, foot and title');
    assert.match(svg, /Who costs &lt;most&gt; &amp; why/);
    assert.match(svg, /Read 2026-12-31 15:04 UTC from Sage 200/);
    assert.doesNotMatch(svg, /<script|foreignObject|on[a-z]+=|href=/i);
    assert.ok(width > 640 && height > pictureOf(d).height);
  });
});

async function parts(bytes: Buffer): Promise<Map<string, Buffer>> {
  const source = { size: bytes.length, read: async (s: number, e: number) => bytes.subarray(s, e) };
  const out = new Map<string, Buffer>();
  for await (const { entry, body } of zipContents(source, await zipEntries(source))) out.set(entry.name, body);
  return out;
}

describe('documents that draw their charts (ENG-861)', () => {
  const ranked = drawingOf(bySupplier, null, names)!;
  const figure: Drawing = { kind: 'figure', archetype: 'figure', title: 'Total cost', text: '€6,600.50' };
  const doc: DocumentInput = {
    name: 'Costs', markings: ['OFFICIAL'], computedAt: '2026-12-31T15:04:00Z', blocks: [
      { kind: 'chart', caption: 'Who costs most?', drawing: ranked },
      { kind: 'table', caption: undefined, header: ['Supplier', 'Total cost'], rows: [['Northwind', '€4,200.00']], note: undefined },
      { kind: 'chart', caption: undefined, drawing: figure },
    ],
  };

  test('PDF: the bars drawn as marks, and the euro printed as WinAnsi holds it', async () => {
    const { inflateSync } = await import('node:zlib');
    const pdf = renderDocument('pdf', doc).toString('latin1');
    const streams = [...pdf.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((m) => { try { return inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1'); } catch { return ''; } }).join('\n');
    assert.ok((streams.match(/ re f/g) ?? []).length >= 3, 'a bar each');
    assert.match(streams, /\(\\2004,200\.00\) Tj/);
    assert.match(streams, /\(Who costs most\?\) Tj/);
  });

  test('Word and PowerPoint: their own chart, highest at the top, its data embedded under the markings', async () => {
    for (const format of ['docx', 'pptx'] as const) {
      const p = await parts(renderDocument(format, doc));
      const folder = format === 'docx' ? 'word' : 'ppt';
      const chart = p.get(`${folder}/charts/chart1.xml`)?.toString('utf8');
      assert.ok(chart !== undefined, `${format} holds a chart part`);
      assert.match(chart, /<c:barChart><c:barDir val="bar"\/>/);
      // Office draws the first category at the foot: lowest first.
      assert.ok(chart.indexOf('Ashby') < chart.indexOf('Northwind'));
      assert.match(chart, /formatCode="&quot;€&quot;#,##0\.00"/);
      assert.match(p.get(`${folder}/charts/_rels/chart1.xml.rels`)!.toString('utf8'), /Target="\.\.\/embeddings\/Microsoft_Excel_Worksheet1\.xlsx"/);
      const workbook = await parts(p.get(`${folder}/embeddings/Microsoft_Excel_Worksheet1.xlsx`)!);
      assert.match(workbook.get('xl/worksheets/sheet1.xml')!.toString('utf8'), /Markings: OFFICIAL/);
      assert.match(p.get('[Content_Types].xml')!.toString('utf8'), /\/charts\/chart1\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.drawingml\.chart\+xml"/);
      assert.ok(!p.has(`${folder}/charts/chart2.xml`), 'a figure is not an Office chart');
    }
    const slides = await parts(renderDocument('pptx', doc));
    assert.match(slides.get('ppt/slides/_rels/slide2.xml.rels')!.toString('utf8'), /Id="rId2" Type="[^"]+\/chart" Target="\.\.\/charts\/chart1\.xml"/);
    assert.match(slides.get('ppt/slides/slide2.xml')!.toString('utf8'), /<c:chart [^>]*r:id="rId2"\/>/);
    const last = [...slides.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).length;
    assert.match(slides.get(`ppt/slides/slide${last}.xml`)!.toString('utf8'), /€6,600\.50/);
  });

  test('a web page: the chart as SVG, no script', () => {
    const html = renderDocument('html', doc).toString('utf8');
    assert.match(html, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*role="img" aria-label="Total cost, highest first">/);
    assert.doesNotMatch(html, /<script/i);
  });

  test('a series is a scatter chart on dates, so uneven gaps stay uneven', () => {
    const office = officeChartOf({
      kind: 'line', archetype: 'series', title: 'Orders over day', valueName: 'Orders', categoryName: 'Day', lo: 0, hi: 3, low: '0', high: '3', money: undefined,
      items: [{ label: '1 Jan', t: Date.UTC(2026, 0, 1), value: 1, text: '1' }, { label: '9 Jan', t: Date.UTC(2026, 0, 9), value: 3, text: '3' }],
    })!;
    assert.match(office.xml, /<c:scatterChart>/);
    assert.match(office.xml, /<c:pt idx="0"><c:v>46023<\/c:v><\/c:pt><c:pt idx="1"><c:v>46031<\/c:v>/);
  });
});
