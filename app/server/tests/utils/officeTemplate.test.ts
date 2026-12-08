// A person's own Word and Excel templates filled exactly (8 Dec 2026, docs/siloWorkProgramme.doc.md J1): placeholders
// found whole even where Word split them, a row repeated for each item, everything else untouched; in Excel the rows
// below, and the formulas, merges and tables that point at them, moved; a placeholder with no value refused by name.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { parseWorkbook } from '../../src/services/siloes-import/workbook.service.ts';
import { fillTemplate, readTemplate } from '../../src/utils/officeTemplate.util.ts';
import { zipFiles } from '../../src/utils/zipWrite.util.ts';

/** The parts of a zip, as text. */
function parts(bytes: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    const compressed = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const extra = bytes.readUInt16LE(at + 28);
    const name = bytes.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const start = at + 30 + nameLength + extra;
    out.set(name, inflateRawSync(bytes.subarray(start, start + compressed)).toString('utf8'));
    at = start + compressed;
  }
  return out;
}
const textOf = (xml: string) => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:br\/>/g)].map((m) => (m[0] === '<w:br/>' ? '\n' : m[1]!))
  .join('').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, bold = false) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const cell = (inner: string) => `<w:tc><w:p>${inner}</w:p></w:tc>`;
const wordTemplate = () => zipFiles([
  ['[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types/>')],
  ['word/document.xml', Buffer.from(`<?xml version="1.0"?><w:document ${W}><w:body>
<w:p>${run('Minutes of board ')}${run('{{boa', true)}${run('rd_no}}', true)}${run(' held on {{ held_on }}')}</w:p>
<w:tbl><w:tr>${cell(run('Component'))}${cell(run('Finding'))}</w:tr><w:tr>${cell(run('{{items.component}}'))}${cell(run('{{items.fin') + run('ding}} &amp; more'))}</w:tr></w:tbl>
<w:p>${run('Action: {{actions.text}}')}</w:p>
<w:p>${run('Chair: {{chair}}')}</w:p>
</w:body></w:document>`)],
  ['word/header1.xml', Buffer.from(`<?xml version="1.0"?><w:hdr ${W}><w:p>${run('Board {{board_no}}')}</w:p></w:hdr>`)],
  ['word/styles.xml', Buffer.from('<?xml version="1.0"?><w:styles/>')],
]);

const SHEET = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const excelTemplate = () => zipFiles([
  ['[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types><Override PartName="/xl/calcChain.xml" ContentType="calc"/></Types>')],
  ['xl/workbook.xml', Buffer.from(`<?xml version="1.0"?><workbook ${SHEET}><sheets><sheet name="DCL1" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">DCL1!$A$1:$C$6</definedName></definedNames><calcPr calcId="1"/></workbook>`)],
  ['xl/_rels/workbook.xml.rels', Buffer.from('<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Type="calcChain" Target="calcChain.xml"/></Relationships>')],
  ['xl/sharedStrings.xml', Buffer.from('<?xml version="1.0"?><sst><si><t>Batch {{batch}}</t></si><si><t>Component</t></si><si><t>{{rows.component}}</t></si><si><t>{{rows.qty}}</t></si><si><t>{{rows.note}}</t></si><si><t>Total</t></si><si><t>{{signed_by}}</t></si></sst>')],
  ['xl/worksheets/sheet1.xml', Buffer.from(`<?xml version="1.0"?><worksheet ${SHEET}><dimension ref="A1:C6"/><sheetData>
<row r="1"><c r="A1" s="3" t="s"><v>0</v></c></row>
<row r="2"><c r="A2" t="s"><v>1</v></c></row>
<row r="3"><c r="A3" s="5" t="s"><v>2</v></c><c r="B3" t="s"><v>3</v></c><c r="C3" t="s"><v>4</v></c><c r="D3"><f>B3*2</f><v>0</v></c></row>
<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4"><f>SUM(B3:B3)</f><v>0</v></c></row>
<row r="6"><c r="A6" t="s"><v>6</v></c></row>
</sheetData><mergeCells count="2"><mergeCell ref="A1:C1"/><mergeCell ref="C3:D3"/></mergeCells><conditionalFormatting sqref="B3:B4"><cfRule type="cellIs"/></conditionalFormatting></worksheet>`)],
  ['xl/worksheets/_rels/sheet1.xml.rels', Buffer.from('<?xml version="1.0"?><Relationships><Relationship Id="t1" Type="http://x/table" Target="../tables/table1.xml"/></Relationships>')],
  ['xl/tables/table1.xml', Buffer.from('<?xml version="1.0"?><table ref="A2:D3"><autoFilter ref="A2:D3"/></table>')],
  ['xl/calcChain.xml', Buffer.from('<?xml version="1.0"?><calcChain/>')],
]);

describe('a Word template filled exactly', () => {
  test('what it asks for: one-value placeholders and each list with its fields, a split placeholder found whole', () => {
    assert.deepEqual(readTemplate(wordTemplate()), {
      kind: 'docx', values: ['board_no', 'held_on', 'chair'], lists: { items: ['component', 'finding'], actions: ['text'] },
    });
  });

  test('placeholders filled where they stand, a table row and a paragraph repeated per item, formatting kept', () => {
    const out = parts(fillTemplate(wordTemplate(), {
      values: { board_no: 'PCB-42', held_on: '8 December 2026', chair: 'A. Engineer' },
      lists: {
        items: [{ component: 'CMP-001', finding: 'Aligned' }, { component: 'CMP-002', finding: 'PAD issue <C> differs\nfrom design' }],
        actions: [{ text: 'Raise a concession' }, { text: 'Re-run DPA' }],
      },
    }));
    const doc = out.get('word/document.xml')!;
    assert.equal(textOf(doc), 'Minutes of board PCB-42 held on 8 December 2026ComponentFindingCMP-001Aligned & moreCMP-002PAD issue <C> differs\nfrom design & moreAction: Raise a concessionAction: Re-run DPAChair: A. Engineer');
    // The bold run that held the split placeholder keeps its bold; the value is escaped.
    assert.match(doc, /<w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">PCB-42<\/w:t><\/w:r>/);
    assert.match(doc, /PAD issue &lt;C&gt; differs<\/w:t><w:br\/>/);
    assert.equal((doc.match(/<w:tr>/g) ?? []).length, 3);
    assert.equal(textOf(out.get('word/header1.xml')!), 'Board PCB-42');
    assert.equal(out.get('word/styles.xml'), '<?xml version="1.0"?><w:styles/>');
  });

  test('a placeholder with no value is refused by name, never left in or emptied; an empty list removes its row', () => {
    assert.throws(() => fillTemplate(wordTemplate(), { values: { board_no: 'x', held_on: 'y' }, lists: { items: [], actions: [] } }), /names chair, and no value was given/);
    const out = parts(fillTemplate(wordTemplate(), { values: { board_no: 'x', held_on: 'y', chair: 'z' }, lists: { items: [], actions: [] } }));
    assert.equal((out.get('word/document.xml')!.match(/<w:tr>/g) ?? []).length, 1);
    assert.doesNotMatch(out.get('word/document.xml')!, /Action:/);
  });
});

describe('an Excel template filled exactly', () => {
  test('what it asks for, read from the shared strings', () => {
    assert.deepEqual(readTemplate(excelTemplate()), { kind: 'xlsx', values: ['batch', 'signed_by'], lists: { rows: ['component', 'qty', 'note'] } });
  });

  test('a row repeated per item; the rows below, their formulas, merges, formats, table and print range moved', () => {
    const filled = fillTemplate(excelTemplate(), {
      values: { batch: 'B24018', signed_by: 'A. Engineer' },
      lists: { rows: [{ component: 'CMP-001', qty: 4, note: null }, { component: 'CMP-002', qty: 6, note: 'LAT evidence missing' }, { component: 'CMP-003', qty: 1, note: '=HYPERLINK("x")' }] },
    });
    const out = parts(filled);
    const sheet = out.get('xl/worksheets/sheet1.xml')!;
    // Read back as Silo reads any workbook: the header row, then the records.
    const read = parseWorkbook(filled);
    assert.deepEqual(read.header, ['Batch B24018']);
    assert.match(sheet, /<c r="A3" s="5" t="inlineStr"><is><t xml:space="preserve">CMP-001<\/t><\/is><\/c><c r="B3"><v>4<\/v><\/c><c r="C3"\/>/);
    assert.match(sheet, /<c r="B4"><v>6<\/v><\/c><c r="C4" t="inlineStr"><is><t xml:space="preserve">LAT evidence missing<\/t><\/is><\/c><c r="D4"><f>B4\*2<\/f>/);
    // Text is never a formula: a value that looks like one is kept as text.
    assert.match(sheet, /<c r="C5" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK\(&quot;x&quot;\)<\/t><\/is><\/c>/);
    // The total moved below the copies and now sums all of them; the signature moved with it.
    assert.match(sheet, /<row r="6"><c r="A6" t="inlineStr">|<row r="6"><c r="A6"[^>]*><v>/);
    assert.match(sheet, /<c r="B6"><f>SUM\(B3:B5\)<\/f>/);
    assert.match(sheet, /<c r="A8" t="inlineStr"><is><t xml:space="preserve">A. Engineer<\/t>/);
    assert.match(sheet, /<mergeCells count="4"><mergeCell ref="A1:C1"\/><mergeCell ref="C3:D3"\/><mergeCell ref="C4:D4"\/><mergeCell ref="C5:D5"\/><\/mergeCells>/);
    assert.match(sheet, /<conditionalFormatting sqref="B3:B6">/);
    assert.match(sheet, /<dimension ref="A1:C8"\/>/);
    assert.match(out.get('xl/tables/table1.xml')!, /<table ref="A2:D5"><autoFilter ref="A2:D5"\/>/);
    assert.match(out.get('xl/workbook.xml')!, /DCL1!\$A\$1:\$C\$8/);
    assert.match(out.get('xl/workbook.xml')!, /<calcPr calcId="1" fullCalcOnLoad="1"\/>/);
    assert.equal(out.has('xl/calcChain.xml'), false);
    assert.doesNotMatch(out.get('[Content_Types].xml')!, /calcChain/);
  });

  test('refused by name where a value is missing', () => {
    assert.throws(() => fillTemplate(excelTemplate(), { values: { batch: 'B1' }, lists: { rows: [] } }), /names signed_by/);
    assert.throws(() => fillTemplate(excelTemplate(), { values: { batch: 'B1', signed_by: 'x' }, lists: { rows: [{ component: 'c', qty: 1 }] } }), /names rows.note/);
  });
});
