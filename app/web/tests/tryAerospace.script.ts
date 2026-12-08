// `npm run try:aerospace` (8 Dec 2026; docs/siloWorkProgramme.doc.md J7): the synthetic systems and files of the
// configuration control reference, beside a local Silo. A batch of an invented avionics unit (the ADIU-7) is built: its
// production sheet lists each position and the batch fitted there; the ERP holds each batch (its component, lot, date
// code and test results); the PLM holds each part's approval document, specifications and variant, and takes documents
// uploaded to it. The work is the as-built list, checked against the as-designed list, then the board's minutes in their
// template, uploaded to the PLM.
//
// Every system, company, part, number and template here is invented for Silo; nothing comes from a real manufacturer,
// programme or document. Two REST APIs with OpenAPI descriptions on http://127.0.0.1:4195 (/erp, /plm) and a bearer
// token; their records are kept in tests/tryData.local/aerospace/ (not committed), with the token, and the files a
// person would have (the production sheet, the as-designed list, and the two templates) written to files/ there.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipFiles } from '../../server/src/utils/zipWrite.util.ts';

type Value = string | number;
type Row = Record<string, Value>;

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tryData.local', 'aerospace');
const files = path.join(folder, 'files');
const stateFile = path.join(folder, 'records.json');
const tokenFile = path.join(folder, 'aerospace.token');
const PORT = Number(process.env['AEROSPACE_PORT'] ?? 4195);
mkdirSync(files, { recursive: true });

// ----------------------------------------------------------------------------- the records (invented)

const PARTS: [string, string, string, string, string, string, string, string, string][] = [
  // component, description, PAD, PAD issue, generic spec, detail spec, spec issue, variant, status
  ['CMP-1001', 'Thick film resistor 10k', 'PAD-20101', 'C', 'GS-RES-01', 'DS-RES-01-14', 'B', '-01', 'released'],
  ['CMP-1002', 'Ceramic capacitor 100n', 'PAD-20102', 'B', 'GS-CAP-02', 'DS-CAP-02-07', 'A', '-03', 'released'],
  ['CMP-1003', 'Circular connector 19-way', 'PAD-20103', 'D', 'GS-CON-05', 'DS-CON-05-22', 'C', '-01', 'released'],
  ['CMP-1004', 'Schottky diode', 'PAD-20104', 'A', 'GS-DIO-01', 'DS-DIO-01-03', 'A', '-02', 'released'],
  ['CMP-1005', 'Power MOSFET', 'PAD-20105', 'C', 'GS-TRN-03', 'DS-TRN-03-11', 'B', '-01', 'released'],
  ['CMP-1006', 'Crystal oscillator 16 MHz', 'PAD-20106', 'B', 'GS-OSC-01', 'DS-OSC-01-02', 'A', '-01', 'released'],
  // Two revisions of one part's approval: which applies is the person's to decide, never assumed.
  ['CMP-1007', 'Signal relay', 'PAD-20107', 'C', 'GS-REL-02', 'DS-REL-02-05', 'B', '-02', 'superseded'],
  ['CMP-1007', 'Signal relay', 'PAD-20107', 'D', 'GS-REL-02', 'DS-REL-02-05', 'C', '-02', 'released'],
  ['CMP-1008', 'Chip fuse 2A', 'PAD-20108', 'A', 'GS-FUS-01', 'DS-FUS-01-09', 'A', '-01', 'released'],
  ['CMP-1009', 'Power inductor 4.7u', 'PAD-20109', 'B', 'GS-IND-04', 'DS-IND-04-16', 'B', '-04', 'released'],
  ['CMP-1010', 'Linear regulator 3V3', 'PAD-20110', 'E', 'GS-REG-02', 'DS-REG-02-01', 'D', '-01', 'released'],
];

const BATCHES: [string, string, string, string, number, string, string, string, string][] = [
  // batch, component, lot, date code (YYWW), quantity, LAT, RVT, DPA, received
  ['B26-0101', 'CMP-1001', 'L-5531', '2638', 500, 'pass', 'pass', 'pass', '2026-10-02'],
  ['B26-0102', 'CMP-1002', 'L-5532', '2640', 1000, 'pass', 'pass', 'pass', '2026-10-09'],
  ['B26-0103', 'CMP-1003', 'L-5533', '2635', 40, 'pass', 'pass', 'pass', '2026-09-18'],
  // DPA not done on this lot: the board decides.
  ['B26-0104', 'CMP-1004', 'L-5534', '2641', 250, 'pass', 'pass', 'not done', '2026-10-16'],
  ['B26-0105', 'CMP-1005', 'L-5535', '2629', 120, 'pass', 'fail', 'pass', '2026-08-07'],
  ['B26-0106', 'CMP-1006', 'L-5536', '2637', 60, 'pass', 'pass', 'pass', '2026-09-25'],
  ['B26-0107', 'CMP-1007', 'L-5537', '2639', 80, 'pass', 'pass', 'pass', '2026-10-05'],
  ['B26-0108', 'CMP-1008', 'L-5538', '2642', 300, 'pass', 'pass', 'pass', '2026-10-21'],
  ['B26-0109', 'CMP-1009', 'L-5539', '2636', 150, 'pass', 'pass', 'pass', '2026-09-21'],
];

// The production sheet: each position and the batch fitted. U2's batch is not in the ERP.
const PRODUCTION: [string, string][] = [
  ['R1', 'B26-0101'], ['C4', 'B26-0102'], ['J1', 'B26-0103'], ['D2', 'B26-0104'], ['Q3', 'B26-0105'],
  ['Y1', 'B26-0106'], ['K2', 'B26-0107'], ['F1', 'B26-0108'], ['L5', 'B26-0109'], ['U2', 'B26-0199'],
];

// The as-designed list for the unit, as exported from the PLM. J1's connector is designed at PAD issue C; U2's regulator
// is designed but its batch cannot be found.
const DESIGNED: [string, string, string, string, string][] = [
  ['R1', 'CMP-1001', 'PAD-20101', 'C', '-01'], ['C4', 'CMP-1002', 'PAD-20102', 'B', '-03'], ['J1', 'CMP-1003', 'PAD-20103', 'C', '-01'],
  ['D2', 'CMP-1004', 'PAD-20104', 'A', '-02'], ['Q3', 'CMP-1005', 'PAD-20105', 'C', '-01'], ['Y1', 'CMP-1006', 'PAD-20106', 'B', '-01'],
  ['K2', 'CMP-1007', 'PAD-20107', 'D', '-02'], ['F1', 'CMP-1008', 'PAD-20108', 'A', '-01'], ['L5', 'CMP-1009', 'PAD-20109', 'B', '-04'],
  ['U2', 'CMP-1010', 'PAD-20110', 'E', '-01'],
];

const seed = (): Record<string, Row[]> => ({
  batches: BATCHES.map(([batch_no, component_no, lot_no, date_code, quantity, lat, rvt, dpa, received_on]) => ({ batch_no, component_no, lot_no, date_code, quantity, lat, rvt, dpa, received_on })),
  parts: PARTS.map(([component_no, description, pad_no, pad_issue, generic_spec, detail_spec, spec_issue, variant, status], i) => ({
    part_id: `P-${String(i + 1).padStart(4, '0')}`, component_no, description, pad_no, pad_issue, generic_spec, detail_spec, spec_issue, variant, status,
  })),
  documents: [{ document_id: 'DOC-0001', title: 'ADIU-7 assembly drawing', file_name: 'adiu-7-assembly.pdf', assembly: 'ADIU-7', uploaded_on: '2026-06-01', content_base64: '' }],
});
if (!existsSync(stateFile)) writeFileSync(stateFile, JSON.stringify(seed(), null, 1));
if (!existsSync(tokenFile)) writeFileSync(tokenFile, `${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 });
const token = readFileSync(tokenFile, 'utf8').trim();
const rows = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, Row[]>;

// ----------------------------------------------------------------------------- the files a person has (invented)

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (text: string, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (text: string, bold = false) => `<w:tc><w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:tc>`;
const grid = '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders>';
const table = (head: string[], row: string[]) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>${grid}</w:tblPr><w:tr>${head.map((h) => cell(h, true)).join('')}</w:tr><w:tr>${row.map((c) => cell(c)).join('')}</w:tr></w:tbl>`;

/** The parts control board's minutes template: Kestrel Avionics' own layout (invented). */
function minutesTemplate(): Buffer {
  const body = [
    para('{{markings}}'),
    para('Kestrel Avionics, parts control board', 'Title'),
    para('Minutes of board {{board_number}}, held on {{meeting_date}}'),
    para('Unit: {{unit}}. Build: {{build}}. Chair: {{chair}}. Minutes by {{prepared_by}} on {{today}}.'),
    para('1. Parts reviewed', 'Heading1'),
    para('Each position of the build as fitted, against its approval and the as-designed list.'),
    table(['Position', 'Component', 'PAD', 'Issue', 'Batch', 'Lot', 'Date code', 'LAT', 'RVT', 'DPA'],
      ['{{items.position}}', '{{items.component_no}}', '{{items.pad_no}}', '{{items.pad_issue}}', '{{items.batch_no}}', '{{items.lot_no}}', '{{items.date_code}}', '{{items.lat}}', '{{items.rvt}}', '{{items.dpa}}']),
    para('2. Findings and the board’s decisions', 'Heading1'),
    para('{{flags.item_label}}, {{flags.field}}: {{flags.message}}. Decision: {{flags.decision}}.'),
    para('3. Summary', 'Heading1'),
    para('{{items}} positions reviewed; {{flagged}} raised findings; {{decided}} decided by the board.'),
  ].join('');
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style></w:styles>`;
  return zipFiles([
    ['[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>')],
    ['_rels/.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')],
    ['word/_rels/document.xml.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')],
    ['word/document.xml', Buffer.from(doc)],
    ['word/styles.xml', Buffer.from(styles)],
  ]);
}

const x = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const column = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : column(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

/** A plain workbook of one sheet, as a person's own file is: text cells, no head sheet. */
function plainXlsx(name: string, rows: readonly (readonly string[])[]): Buffer {
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, i) =>
    `<row r="${i + 1}">${r.map((v, j) => `<c r="${column(j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  return zipFiles([
    ['[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')],
    ['_rels/.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')],
    ['xl/_rels/workbook.xml.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')],
    ['xl/workbook.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${x(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`)],
    ['xl/worksheets/sheet1.xml', Buffer.from(sheet)],
  ]);
}

/** The as-built list's template: a header block and one row repeated for each position (Kestrel's own layout, invented). */
function asBuiltTemplate(): Buffer {
  return plainXlsx('As built', [
    ['{{markings}}'],
    ['As-built configuration list {{list_number}}'],
    ['Unit', '{{unit}}', 'Build', '{{build}}'],
    ['Prepared by', '{{prepared_by}}', 'On', '{{today}}'],
    [''],
    ['Position', 'Component', 'PAD', 'PAD issue', 'Generic spec', 'Detail spec', 'Spec issue', 'Variant', 'LAT', 'RVT', 'DPA', 'Batch', 'Lot', 'Date code'],
    ['{{items.position}}', '{{items.component_no}}', '{{items.pad_no}}', '{{items.pad_issue}}', '{{items.generic_spec}}', '{{items.detail_spec}}', '{{items.spec_issue}}',
      '{{items.variant}}', '{{items.lat}}', '{{items.rvt}}', '{{items.dpa}}', '{{items.batch_no}}', '{{items.lot_no}}', '{{items.date_code}}'],
  ]);
}

writeFileSync(path.join(files, 'production-sheet-ADIU-7-build-26.csv'), `Position,Batch\n${PRODUCTION.map((p) => p.join(',')).join('\n')}\n`);
writeFileSync(path.join(files, 'as-designed-ADIU-7.xlsx'), plainXlsx('As designed', [['Position', 'Component', 'PAD', 'PAD issue', 'Variant'], ...DESIGNED]));
writeFileSync(path.join(files, 'as-built-template.xlsx'), asBuiltTemplate());
writeFileSync(path.join(files, 'pcb-minutes-template.docx'), minutesTemplate());

// ----------------------------------------------------------------------------- the APIs

interface Resource { key: string; summary: string; writable: readonly string[]; creates?: readonly string[] }
const SYSTEMS: Readonly<Record<string, { title: string; resources: readonly string[] }>> = {
  erp: { title: 'Kestrel ERP', resources: ['batches'] },
  plm: { title: 'Kestrel PLM', resources: ['parts', 'documents'] },
};
const RESOURCES: Readonly<Record<string, Resource>> = {
  batches: { key: 'batch_no', summary: 'List batches received, with their lot, date code and test results', writable: [] },
  parts: { key: 'part_id', summary: 'List parts: each approval (PAD) issue, its specifications and variant', writable: [] },
  documents: { key: 'document_id', summary: 'List documents held against an assembly', writable: [], creates: ['title', 'file_name', 'assembly', 'content_base64'] },
};

const typeOf = (v: Value) => (typeof v === 'number' ? { type: Number.isInteger(v) ? 'integer' : 'number' }
  : /^\d{4}-\d{2}-\d{2}$/.test(v) ? { type: 'string', format: 'date' } : { type: 'string' });
const schemaOf = (row: Row) => ({ type: 'object', required: Object.keys(row), properties: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeOf(v)])) });
const nameOf = (resource: string): string => resource.replace(/-/g, '_').replace(/ies$/, 'y').replace(/es$/, '').replace(/s$/, '').replace(/(^|_)(\w)/g, (_m, _s, c: string) => c.toUpperCase());

function specOf(system: string) {
  const sys = SYSTEMS[system]!;
  const schemas: Record<string, unknown> = {};
  const paths: Record<string, unknown> = {};
  for (const resource of sys.resources) {
    const r = RESOURCES[resource]!;
    const name = resource === 'batches' ? 'Batch' : nameOf(resource);
    const first = rows[resource]![0]!;
    schemas[name] = schemaOf(first);
    const json = (schema: unknown) => ({ 200: { description: 'ok', content: { 'application/json': { schema } } } });
    const keyParameter = [{ name: r.key, in: 'path', required: true, schema: { type: 'string' } }];
    paths[`/v1/${resource}`] = {
      get: { operationId: `list${name}s`, summary: r.summary, responses: json({ type: 'object', properties: { data: { type: 'array', items: { $ref: `#/components/schemas/${name}` } } } }) },
      ...(r.creates === undefined ? {} : {
        post: { operationId: `create${name}`, summary: `Upload a ${name.toLowerCase()}`, responses: { 201: { description: 'created', content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } } },
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: [...r.creates], properties: Object.fromEntries(r.creates.map((k) => [k, { type: 'string' }])) } } } } },
      }),
    };
    paths[`/v1/${resource}/{${r.key}}`] = { get: { operationId: `get${name}`, summary: 'Get one', parameters: keyParameter, responses: json({ $ref: `#/components/schemas/${name}` }) } };
  }
  return {
    openapi: '3.0.3',
    info: { title: `${sys.title} API`, version: '1.0.0', description: `Kestrel Avionics' ${sys.title} (synthetic).` },
    servers: [{ url: `http://127.0.0.1:${PORT}/${system}` }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } }, schemas },
    security: [{ bearerAuth: [] }],
    paths,
  };
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const spec = /^\/(erp|plm)\/openapi\.json$/.exec(url.pathname);
  if (spec) return send(res, 200, specOf(spec[1]!));
  if (req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { error: 'unauthorised' });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const m = /^\/(erp|plm)\/v1\/([a-z-]+)(?:\/([^/]+))?$/.exec(url.pathname);
  const resource = m !== null && SYSTEMS[m[1]!]!.resources.includes(m[2]!) ? m[2]! : undefined;
  if (resource === undefined) return send(res, 404, { error: 'not found' });
  const r = RESOURCES[resource]!;
  const list = rows[resource]!;
  if (m![3] === undefined && req.method === 'GET') return send(res, 200, { data: list.map((x) => (resource === 'documents' ? { ...x, content_base64: '' } : x)) });
  if (m![3] === undefined && req.method === 'POST' && r.creates !== undefined) {
    let body: Record<string, Value>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, Value>;
    } catch {
      return send(res, 400, { error: 'not JSON' });
    }
    for (const k of Object.keys(body)) if (!r.creates.includes(k)) return send(res, 422, { error: `${k} is not taken` });
    const made: Row = { document_id: `DOC-${String(list.length + 1).padStart(4, '0')}`, uploaded_on: new Date().toISOString().slice(0, 10), title: '', file_name: '', assembly: '', content_base64: '', ...body };
    list.push(made);
    writeFileSync(stateFile, JSON.stringify(rows, null, 1));
    console.log(new Date().toISOString(), 'POST', url.pathname, made['document_id'], made['file_name'], `${String(made['content_base64']).length} base64 characters`);
    return send(res, 201, { ...made, content_base64: '' });
  }
  const row = list.find((x) => x[r.key] === decodeURIComponent(m![3] ?? ''));
  if (row === undefined) return send(res, 404, { error: 'no such record' });
  if (req.method === 'GET') return send(res, 200, resource === 'documents' ? { ...row, content_base64: '' } : row);
  return send(res, 405, { error: 'method not allowed' });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Kestrel Avionics' synthetic systems: http://127.0.0.1:${PORT} (ERP: /erp/openapi.json, PLM: /plm/openapi.json)`);
  console.log(`Files a person has: ${files}`);
});
