// The work engine's evaluation (8 Dec 2026, docs/siloWorkProgramme.doc.md J3), over a synthetic configuration control
// job: a production sheet's components and batches, each batch's lot and date code from an ERP, each part's PAD and
// variant from a PLM system, LAT evidence required, compared with the as-designed list. Every value is read from where
// the skill says, or flagged and why; a record is the one its keys find; nothing is guessed; people's decisions settle
// what is flagged, a blocking flag only by a value or by leaving the item out. Pure: records found by a stand-in.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { skillDefinition, type SkillDefinitionInput } from '../../src/contracts/workspace/skill.contract.ts';
import { checkSkill, evaluate, fillingOf, typed, type Decision, type FindRecords, type FoundRecord, type Table } from '../../src/services/workspace/workEngine.service.ts';
import { fillTemplate } from '../../src/utils/officeTemplate.util.ts';
import { zipFiles } from '../../src/utils/zipWrite.util.ts';
import { inflateRawSync } from 'node:zlib';

const definition: SkillDefinitionInput = {
  schemaVersion: '1',
  inputs: [
    { kind: 'table', key: 'production', label: 'Production sheet', required: true, columns: [
      { key: 'component', header: 'Component', type: 'text', required: true },
      { key: 'batch', header: 'Batch No.', type: 'text', required: true },
      { key: 'qty', header: 'Qty', type: 'number', required: true },
      { key: 'built', header: 'Built on', type: 'date', required: false },
    ] },
    { kind: 'table', key: 'as_designed', label: 'As-designed list', required: true, columns: [
      { key: 'component', header: 'Component', type: 'text', required: true },
      { key: 'pad_issue', header: 'PAD issue', type: 'text', required: true },
      { key: 'variant', header: 'Variant', type: 'text', required: true },
    ] },
    { kind: 'value', key: 'board_no', label: 'Board number', type: 'text', required: true },
  ],
  items: { from: 'production', label: 'component' },
  lookups: [
    { key: 'batch', label: 'The batch in the ERP', objectType: 'batch', match: [{ property: 'batch_no', field: 'batch' }] },
    { key: 'part', label: 'The part in the PLM system', objectType: 'part', match: [{ property: 'part_no', field: 'part_no' }], choose: 'latest', orderBy: 'pad_issue' },
    { key: 'lat', label: 'The lot\'s LAT', objectType: 'test', match: [{ property: 'lot', field: 'lot' }] },
  ],
  fields: [
    { key: 'component', label: 'Component', type: 'text', required: true, source: { kind: 'column', column: 'component' } },
    { key: 'batch', label: 'Batch', type: 'text', required: true, source: { kind: 'column', column: 'batch' } },
    { key: 'quantity', label: 'Quantity', type: 'number', required: true, source: { kind: 'column', column: 'qty' }, rules: [{ cel: 'value > 0', message: 'a quantity is more than nothing' }] },
    { key: 'built', label: 'Built on', type: 'date', required: false, source: { kind: 'column', column: 'built' } },
    { key: 'lot', label: 'Lot', type: 'text', required: true, source: { kind: 'record', lookup: 'batch', property: 'lot' } },
    { key: 'date_code', label: 'Date code', type: 'text', required: true, source: { kind: 'record', lookup: 'batch', property: 'date_code' },
      rules: [{ cel: 'size(value) == 4', message: 'a date code is four digits (YYWW)' }] },
    { key: 'part_no', label: 'Part', type: 'text', required: true, source: { kind: 'record', lookup: 'batch', property: 'part_no' } },
    { key: 'pad_issue', label: 'PAD issue', type: 'text', required: true, source: { kind: 'record', lookup: 'part', property: 'pad_issue' } },
    { key: 'variant', label: 'Variant', type: 'text', required: true, source: { kind: 'record', lookup: 'part', property: 'variant' } },
    { key: 'lat', label: 'LAT report', type: 'text', required: true, source: { kind: 'record', lookup: 'lat', property: 'report' } },
    { key: 'lot_and_code', label: 'Lot and date code', type: 'text', required: true, source: { kind: 'rule', cel: 'item.lot + " / " + item.date_code' } },
    { key: 'approved_by', label: 'Approved by', type: 'text', required: true, source: { kind: 'value', input: 'board_no' } },
  ],
  comparison: { label: 'as-designed list', against: 'as_designed', on: [{ field: 'component', column: 'component' }], compare: [{ field: 'pad_issue', column: 'pad_issue' }, { field: 'variant', column: 'variant' }] },
  deliverables: [{ key: 'as_built', name: 'As-built list', kind: 'spreadsheet', columns: ['component', 'batch', 'lot', 'date_code', 'pad_issue', 'variant', 'lat'] }],
};
const def = skillDefinition.parse(definition);

const record = (id: string, values: Record<string, unknown>, withheld: string[] = []): FoundRecord =>
  ({ id, values, withheld, records: [{ connectionId: '00000000-0000-4000-8000-000000000001', sourceObject: 'records', reference: id }] });
const SYSTEMS: Record<string, FoundRecord[]> = {
  batch: [
    record('b1', { batch_no: 'B24018', lot: 'L-901', date_code: '2448', part_no: 'P-100' }),
    record('b2', { batch_no: 'B24021', lot: 'L-902', date_code: '24-50', part_no: 'P-200' }),
    record('b4', { batch_no: 'B24032', lot: 'L-904', date_code: '2502', part_no: 'P-400' }),
  ],
  part: [
    record('p1', { part_no: 'P-100', pad_issue: 'C', variant: 'A' }),
    record('p2a', { part_no: 'P-200', pad_issue: 'D', variant: 'B' }), record('p2b', { part_no: 'P-200', pad_issue: 'F', variant: 'B' }),
    record('p4', { part_no: 'P-400', pad_issue: 'B', variant: 'C' }), record('p4b', { part_no: 'P-400', pad_issue: 'B', variant: 'C' }),
  ],
  test: [record('t1', { lot: 'L-901', report: 'LAT-7781' })],
};
const asked: { objectType: string; keys: readonly string[] }[] = [];
const find: FindRecords = async ({ objectType, property, keys }) => {
  asked.push({ objectType, keys });
  const out = new Map<string, FoundRecord[]>();
  for (const r of SYSTEMS[objectType] ?? []) {
    const k = String(r.values[property]);
    if (keys.includes(k)) out.set(k, [...(out.get(k) ?? []), r]);
  }
  return out;
};
const table = (name: string, header: string[], rows: string[][]): Table => ({ name, header, rows: rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']))), dateSystem: 1900 });
const tables = new Map([
  ['production', table('production.xlsx', ['Component', 'Batch No.', 'Qty', 'Built on'], [
    ['CMP-001', 'B24018', '4', '2026-11-30'],
    ['CMP-002', 'B24021', '6', '46000'],
    ['CMP-003', 'B24099', '1', '03/04/2026'],
    ['', '', '', ''],
    ['CMP-004', 'B24032', '0', ''],
  ])],
  ['as_designed', table('dcl.xlsx', ['Component', 'PAD issue', 'Variant'], [['CMP-001', 'C', 'A'], ['CMP-002', 'D', 'B'], ['CMP-009', 'A', 'A']])],
]);
const run = (decisions: Decision[] = []) => evaluate(def, { tables, values: { board_no: 'PCB-42' } }, find, undefined, decisions, { by: 'A. Engineer' });

describe('a skill\'s definition', () => {
  test('checked before it runs: names that are not there, rules that do not compile, fields that need each other', () => {
    assert.deepEqual(checkSkill(def), []);
    const broken = skillDefinition.parse({ ...definition, fields: [
      ...definition.fields.slice(0, 3),
      { key: 'a', label: 'A', type: 'text', required: false, source: { kind: 'rule', cel: 'item.b +' } },
      { key: 'b', label: 'B', type: 'text', required: false, source: { kind: 'rule', cel: 'item.c' } },
      { key: 'c', label: 'C', type: 'text', required: false, source: { kind: 'rule', cel: 'item.b' } },
      { key: 'd', label: 'D', type: 'text', required: false, source: { kind: 'column', column: 'colour' } },
    ] });
    assert.deepEqual(checkSkill(broken).map((f) => f.message), [
      'the expression does not compile', 'colour is not a column of production', 'part_no is not one of the fields', 'lot is not one of the fields',
      'some fields need one another in a circle',
      'pad_issue is not one of the fields', 'variant is not one of the fields',
      'lot is not one of the fields', 'date_code is not one of the fields', 'pad_issue is not one of the fields', 'variant is not one of the fields', 'lat is not one of the fields',
    ]);
  });

  test('values typed as their fields, never a format assumed', () => {
    assert.deepEqual(typed('2026-12-08', 'date'), { value: '2026-12-08' });
    assert.deepEqual(typed('46000', 'date'), { value: '2025-12-09' });
    assert.match((typed('03/04/2026', 'date') as { invalid: string }).invalid, /without assuming its format/);
    assert.deepEqual(typed('1,250.5', 'number'), { value: 1250.5 });
    assert.deepEqual(typed('Yes', 'boolean'), { value: true });
    assert.deepEqual(typed('  ', 'text'), { value: null });
  });
});

describe('a run worked out', () => {
  test('every value from where the skill says, or flagged with why; one lookup for every item of a type', async () => {
    asked.length = 0;
    const e = await run();
    assert.deepEqual(e.items.map((it) => it.label), ['CMP-001', 'CMP-002', 'CMP-003', 'CMP-004']);
    // The empty row is no item; rows keep their sheet row numbers.
    assert.deepEqual(e.items.map((it) => it.row), [2, 3, 4, 6]);
    // One query a lookup, for every item at once, whichever fields read it.
    assert.deepEqual(asked.map((a) => a.objectType), ['batch', 'part', 'test']);
    assert.deepEqual(asked[0]!.keys, ['B24018', 'B24021', 'B24099', 'B24032']);

    const [one, two, three, four] = e.items;
    // All found: each with its source system's record.
    assert.deepEqual(Object.fromEntries(Object.entries(one!.values).map(([k, v]) => [k, [v.value, v.flags.map((f) => f.code)]])), {
      component: ['CMP-001', []], batch: ['B24018', []], quantity: [4, []], built: ['2026-11-30', []], lot: ['L-901', []], date_code: ['2448', []],
      part_no: ['P-100', []], pad_issue: ['C', []], variant: ['A', []], lat: ['LAT-7781', []], lot_and_code: ['L-901 / 2448', []], approved_by: ['PCB-42', []],
    });
    assert.deepEqual(one!.values['lot']!.source, { kind: 'record', objectType: 'batch', objectId: 'b1', property: 'lot', records: [{ connectionId: '00000000-0000-4000-8000-000000000001', sourceObject: 'records', reference: 'b1' }] });
    assert.deepEqual(one!.values['component']!.source, { kind: 'column', table: 'production.xlsx', row: 2, header: 'Component' });
    assert.deepEqual(one!.flags, []);

    // The latest of two by the skill's order, said; a rule the value fails; no LAT for its lot; the PAD differs from design.
    assert.equal(two!.values['pad_issue']!.value, 'F');
    assert.equal((two!.values['pad_issue']!.source as { chosenFrom?: number }).chosenFrom, 2);
    assert.deepEqual(two!.values['date_code']!.flags.map((f) => f.message), ['a date code is four digits (YYWW)']);
    assert.deepEqual(two!.values['lat']!.flags.map((f) => [f.code, f.severity, f.message]), [['not_found', 'block', 'no test with lot L-902']]);
    assert.deepEqual(two!.values['pad_issue']!.flags.map((f) => [f.code, f.message]), [['differs', 'PAD issue is F; the as-designed list has D (row 3)']]);
    assert.equal(two!.values['built']!.value, '2025-12-09');

    // A batch the ERP does not have: what needs it is not looked up, and says why; a date in a format Silo will not guess.
    assert.deepEqual(three!.values['lot']!.flags.map((f) => [f.code, f.message]), [['not_found', 'no batch with batch_no B24099']]);
    assert.deepEqual(three!.values['pad_issue']!.flags.map((f) => f.code), ['blocked_by']);
    assert.deepEqual(three!.values['lot_and_code']!.flags.map((f) => f.message), ['not worked out: lot, date_code are not settled']);
    assert.match(three!.values['built']!.flags[0]!.message, /03\/04\/2026 is not a date Silo can read without assuming its format/);
    assert.deepEqual(three!.flags.map((f) => f.message), ['not in the as-designed list']);

    // Two records equally latest: Silo does not choose; a quantity of nothing fails the person's rule.
    assert.deepEqual(four!.values['pad_issue']!.flags.map((f) => [f.code, f.message]), [['ambiguous', '2 part records have part_no P-400 and the same pad_issue: Silo does not choose one']]);
    // The records it found, with the values the skill reads, for a person to choose between.
    assert.deepEqual(four!.choices?.map((c) => [c.lookup, c.candidates.map((x) => x.id)]), [['part', ['p4', 'p4b']]]);
    assert.equal(one!.choices, undefined);
    assert.deepEqual(four!.values['quantity']!.flags.map((f) => f.message), ['a quantity is more than nothing']);

    // A row of the reference with no item.
    assert.deepEqual(e.flags.map((f) => f.message), ['row 4 of the as-designed list (CMP-009) has no item']);
    assert.deepEqual(e.counts, { items: 4, ok: 1, flagged: 3, open: 4 });
  });

  test('nothing found where some records\' systems disagree on the key is said so, never taken for "none" (8 Dec 2026)', async () => {
    // The finder left out records whose systems disagree on batch_no: one of them may be the batch.
    const disputed: FindRecords = async (request) => Object.assign(await find(request), request.objectType === 'batch' ? { leftOutForDispute: 2, agreedOn: ['batch_no', 'serial'] } : {});
    const e = await evaluate(def, { tables, values: { board_no: 'PCB-42' } }, disputed, undefined, [], { by: 'A. Engineer' });
    assert.deepEqual(e.items[2]!.values['lot']!.flags.map((f) => [f.code, f.severity, f.message]), [['not_found', 'block',
      'no batch with batch_no B24099 that its systems agree on; 2 batch records\' systems disagree on batch_no, and one may be it: match on serial instead, or set the values here']]);
    // Where none is left out, none is none.
    assert.deepEqual(e.items[1]!.values['lat']!.flags.map((f) => f.message), ['no test with lot L-902']);
  });

  test('a reference without the columns it is compared on is said once, never every item flagged as missing from it', async () => {
    const wrong = new Map(tables);
    wrong.set('as_designed', table('dcl.xlsx', ['Markings: none'], []));
    const e = await evaluate(def, { tables: wrong, values: { board_no: 'PCB-42' } }, find, undefined, [], { by: 'A. Engineer' });
    assert.deepEqual(e.flags.map((f) => [f.code, f.severity, f.message]), [['missing', 'block',
      'the As-designed list given has no column "Component", "PAD issue", "Variant" (its first row reads "Markings: none"): give the right file, or the list as its first sheet']]);
    assert.ok(e.items.every((it) => !it.flags.some((f) => f.code === 'no_reference')));
  });

  test('settled by people: a value set, a difference accepted, an item left out; a blocking flag is not waved through', async () => {
    const at = '2026-12-08T10:00:00Z';
    const d = (item: number, field: string | null, decision: Decision['decision'], extra: Partial<Decision> = {}): Decision =>
      ({ item, field, decision, note: null, by: 'm1', at, ...extra });
    const e = await run([
      d(1, 'date_code', 'set', { value: '2450', note: 'Read from the batch label' }),
      d(1, 'lat', 'confirm'),
      d(1, 'lat', 'set', { value: 'LAT-7790', note: 'Report found in the archive' }),
      d(1, 'pad_issue', 'confirm', { note: 'Issue F is the approved issue' }),
      d(2, null, 'exclude', { note: 'Not fitted to this batch' }),
      d(3, 'quantity', 'set', { value: '2' }),
      d(3, 'pad_issue', 'confirm'),
      d(-1, '0', 'confirm', { note: 'CMP-009 is not fitted on this build' }),
    ]);
    const two = e.items[1]!;
    assert.deepEqual(two.values['date_code']!.source, { kind: 'person', by: 'm1', at, note: 'Read from the batch label' });
    assert.equal(two.values['lat']!.value, 'LAT-7790');
    assert.equal(two.values['pad_issue']!.flags[0]!.decided?.note, 'Issue F is the approved issue');
    assert.equal(e.items[2]!.excluded, true);
    // Confirming does not settle the ambiguous record: it blocks until a value is set or the item is left out.
    assert.equal(e.items[3]!.values['pad_issue']!.flags[0]!.decided, undefined);
    // Still open: the fourth item's part (two records equally latest), its missing LAT and its absence from the design.
    const open = e.items.flatMap((it) => (it.excluded ? [] : [...Object.entries(it.values).flatMap(([k, v]) => v.flags.filter((f) => f.decided === undefined).map((f) => `${it.label} ${k} ${f.code}`)),
      ...it.flags.filter((f) => f.decided === undefined).map((f) => `${it.label} ${f.code}`)]));
    assert.deepEqual(open, ['CMP-004 pad_issue ambiguous', 'CMP-004 variant ambiguous', 'CMP-004 lat not_found', 'CMP-004 no_reference']);
    assert.deepEqual(e.counts.open, 1);

    const settled = await run([
      d(1, 'date_code', 'set', { value: '2450' }), d(1, 'lat', 'set', { value: 'LAT-7790' }), d(1, 'pad_issue', 'confirm'),
      d(2, null, 'exclude'), d(3, 'quantity', 'set', { value: '2' }),
      // The person chooses which of the two part records it is: every field read from the part comes from that one.
      d(3, 'lookup:part', 'choose', { value: 'p4', note: 'p4b is a duplicate entry' }), d(3, 'lat', 'set', { value: 'LAT-7795' }), d(3, null, 'confirm'),
      d(-1, '0', 'confirm'),
    ]);
    assert.deepEqual(settled.items[3]!.values['variant']!.source, { kind: 'record', objectType: 'part', objectId: 'p4', property: 'variant',
      records: [{ connectionId: '00000000-0000-4000-8000-000000000001', sourceObject: 'records', reference: 'p4' }], chosenBy: { by: 'm1', at, note: 'p4b is a duplicate entry' } });
    assert.equal(settled.counts.open, 0);

    // The deliverable: each included item, every flag with how it was decided, the run's values.
    const filling = fillingOf(def, settled, { today: '2026-12-08', preparedBy: 'A. Engineer', skill: 'As-built list', version: 1 }, { board_no: 'PCB-42' }, {},
      { ...def.deliverables[0]!, values: [{ key: 'board', from: { kind: 'value', input: 'board_no' } }, { key: 'count', from: { kind: 'fact', fact: 'items' } }] });
    assert.deepEqual(filling.values, { board: 'PCB-42', count: 3 });
    assert.deepEqual(filling.lists.items.map((i) => [i['component'], i['pad_issue'], i['date_code']]), [['CMP-001', 'C', '2448'], ['CMP-002', 'F', '2450'], ['CMP-004', 'B', '2502']]);
    assert.ok(filling.lists.flags.some((f) => f.item_label === 'CMP-003' && f.decision === 'left out'));
    // The record a person chose where two were found is said, with why; no finding is left without what raised it.
    assert.deepEqual(filling.lists.flags.filter((f) => f.item_label === 'CMP-004' && f.field === 'The part in the PLM system'),
      [{ item_label: 'CMP-004', field: 'The part in the PLM system', message: 'several records were found; a person chose the one read', decision: 'chosen: p4b is a duplicate entry' }]);
    assert.ok(filling.lists.flags.every((f) => f.field !== ''));

    // Filled into the person's own template, exactly.
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const r = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
    const template = zipFiles([['word/document.xml', Buffer.from(`<w:document ${W}><w:body><w:p>${r('Board {{board}}: {{count}} components')}</w:p><w:tbl><w:tr><w:tc><w:p>${r('{{items.component}}')}</w:p></w:tc><w:tc><w:p>${r('{{items.lot_and_code}}')}</w:p></w:tc></w:tr></w:tbl><w:p>${r('{{flags.item_label}} {{flags.field}}: {{flags.message}} ({{flags.decision}})')}</w:p></w:body></w:document>`)]]);
    const out = fillTemplate(template, filling);
    const doc = inflateRawSync(out.subarray(30 + out.readUInt16LE(26) + out.readUInt16LE(28), 30 + out.readUInt16LE(26) + out.readUInt16LE(28) + out.readUInt32LE(18))).toString('utf8');
    const text = [...doc.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join('|');
    assert.match(text, /^Board PCB-42: 3 components\|CMP-001\|L-901 \/ 2448\|CMP-002\|L-902 \/ 2450\|CMP-004\|L-904 \/ 2502\|/);
    assert.match(text, /CMP-002 Date code: a date code is four digits \(YYWW\) \(set by a person\)/);
  });
});
