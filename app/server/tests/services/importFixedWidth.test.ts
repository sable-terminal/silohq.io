// Fixed-width files for Import (spec 68.2; services/siloes-import/fixedWidth.service.ts): records
// at fixed positions, as older systems export them. Recognised from the columns blank on every
// line (never a CSV, a TSV or prose); drafted without a model, a header line naming the fields;
// read by position with padding trimmed, a decimal without its point, a compact date; one file
// holding several kinds of record read by its record type code. A definition reads an object one
// way only.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { definitionDocument } from '../../src/contracts/siloes/import.contract.ts';
import { decoded, draftFixedWidth, fixedWidthSpans, linesOf, positionedValue, recordsOf, textAt } from '../../src/services/siloes-import/fixedWidth.service.ts';
import { cellValue, sniff } from '../../src/services/siloes-import/tabular.service.ts';

const PARTS = [
  'PART_NO   DESCRIPTION          QTY   UNIT_COST  RECEIVED',
  'P-1001    Hydraulic pump       0004  000125050  20261103',
  'P-1002    Track link           0120  000004575  20261105',
  'P-1003    Gearbox seal         0016  000001299  20261107',
  'P-1004    Road wheel           0008  000039900  20261110',
  'P-1005    Fuel filter          0060  000000850  20261112',
].join('\n') + '\n';

describe('recognising a fixed-width file', () => {
  test('records in columns at fixed positions; a CSV, a TSV and prose are not', () => {
    assert.deepEqual(sniff(Buffer.from(PARTS), 'parts.dat'), { kind: 'fixed_width', contentType: 'text/plain', encoding: 'utf-8' });
    // An older system's Windows-1252 export (a pound sign is one byte, 0xA3): still records.
    const legacy = Buffer.from(PARTS.replace('Hydraulic pump      ', 'Pump \u00a3 supplied   '), 'latin1');
    assert.deepEqual(sniff(legacy, 'parts.dat'), { kind: 'fixed_width', contentType: 'text/plain', encoding: 'windows-1252' });
    assert.equal(decoded(legacy, 'utf-8'), undefined, 'not UTF-8, so never read as if it were');
    assert.match(decoded(legacy, 'windows-1252')!, /Pump £ supplied/);
    assert.equal(sniff(Buffer.from('id,name\n1,Acme\n2,Brill\n3,Cobalt\n4,Delta\n5,Echo\n'), 'suppliers.csv').kind, 'tabular');
    assert.equal(sniff(Buffer.from('id\tname\n1\tAcme\n2\tBrill\n'), 'suppliers.tsv').contentType, 'text/tab-separated-values');
    const prose = [
      'The vehicle returned from exercise with a fault in its hydraulic',
      'system, which the crew reported on arrival. A technician inspected',
      'the pump and found the seal worn beyond its service limit, and the',
      'part was ordered the same day from the regional depot, which holds',
      'two in stock and expects more at the end of the month as planned.',
    ].join('\n');
    assert.deepEqual(sniff(Buffer.from(prose), 'note.txt'), { kind: 'document', contentType: 'text/plain' });
    assert.equal(fixedWidthSpans(['a b', 'c d']), undefined, 'too few lines to tell');
  });
});

describe('drafting a definition from the file (no model)', () => {
  test('a header line names the fields; each field runs to where the next begins; types from the values; the key identifies', () => {
    const object = draftFixedWidth('Parts', PARTS)!;
    assert.deepEqual(object.fixedWidth, { skipLines: 1, skipTrailingLines: 0 });
    assert.deepEqual(object.fields.map((f) => [f.name, f.type, f.extraction]), [
      ['part_no', 'string', { kind: 'position', start: 1, width: 10 }],
      ['description', 'string', { kind: 'position', start: 11, width: 21 }],
      ['qty', 'integer', { kind: 'position', start: 32, width: 6 }],
      ['unit_cost', 'integer', { kind: 'position', start: 38, width: 11 }],
      ['received', 'date', { kind: 'position', start: 49, width: 8 }],
    ]);
    assert.equal(object.identifier, 'part_no');
    assert.ok(definitionDocument.safeParse({ objects: [object] }).success, 'a valid definition');
    assert.equal(draftFixedWidth('Parts', PARTS, 'windows-1252')!.fixedWidth?.encoding, 'windows-1252', 'the encoding it was found in is kept');
    assert.ok(!JSON.stringify(object).includes('Hydraulic'), 'structure only: no value');
  });

  test('without a header line, fields are numbered and every line is a record', () => {
    const object = draftFixedWidth('Parts', PARTS.split('\n').slice(1).join('\n'))!;
    assert.deepEqual(object.fixedWidth?.skipLines, 0);
    assert.deepEqual(object.fields.map((f) => f.name), ['field_1', 'field_2', 'field_3', 'field_4', 'field_5']);
  });
});

describe('reading by position', () => {
  test('padding trimmed, a decimal without its point, a compact date, blank as nothing', () => {
    const line = 'P-1001    Hydraulic pump       0004  000125050  20261103';
    const cost = { name: 'unit_cost', type: 'decimal' as const, extraction: { kind: 'position' as const, start: 38, width: 11, impliedDecimals: 2 } };
    assert.equal(positionedValue(textAt(line, cost.extraction), cost), '1250.50');
    assert.equal(positionedValue('-00000050', cost), '-0.50');
    assert.equal(positionedValue('7', cost), '0.07');
    assert.equal(positionedValue('12.5', cost), undefined, 'a point where none is implied is not this field');
    const text = { name: 'description', type: 'string' as const, extraction: { kind: 'position' as const, start: 11, width: 21 } };
    assert.equal(positionedValue(textAt(line, text.extraction), text), 'Hydraulic pump');
    assert.equal(positionedValue('     ', text), null);
    const qty = { name: 'qty', type: 'integer' as const, extraction: { kind: 'position' as const, start: 32, width: 6 } };
    assert.deepEqual([positionedValue('0004', qty), positionedValue('-0012', qty), positionedValue('0000', qty), positionedValue('4x', qty)], ['4', '-12', '0', undefined]);
    assert.equal(cellValue('20261103', 'date'), '2026-11-03');
    assert.equal(cellValue('20261340', 'date'), undefined, 'not a calendar date');
    assert.equal(positionedValue(textAt('short', text.extraction), text), null, 'a short line reads empty past its end');
  });

  test('one file, several kinds of record: header, details and trailer told apart by their record type', () => {
    const file = [
      'H20261125DEPOT-SOUTH',
      'D0001P-1001  4',
      'D0002P-1002120',
      'C   cancelled ',
      'D0003P-1003 16',
      'T0003',
    ].join('\r\n');
    const lines = linesOf(file);
    const details = recordsOf(lines, { skipLines: 1, skipTrailingLines: 1, recordType: { start: 1, width: 1, code: 'D' } });
    assert.deepEqual(details, ['D0001P-1001  4', 'D0002P-1002120', 'D0003P-1003 16']);
    assert.deepEqual(recordsOf(lines, { skipLines: 0, skipTrailingLines: 0, recordType: { start: 1, width: 1, code: 'H' } }), ['H20261125DEPOT-SOUTH']);
    assert.equal(recordsOf(lines, { skipLines: 1, skipTrailingLines: 1 }).length, 4, 'without a record type, every line between');
  });
});

describe('a fixed-width definition', () => {
  const field = (extraction: object, type = 'string') => ({ name: 'f', type, extraction });
  const parses = (objects: unknown[]) => definitionDocument.safeParse({ objects }).success;
  test('reads an object one way, and only by position with a layout', () => {
    assert.ok(parses([{ name: 'Parts', fixedWidth: { skipLines: 1 }, fields: [field({ kind: 'position', start: 1, width: 10 })] }]));
    assert.ok(!parses([{ name: 'Parts', fields: [field({ kind: 'position', start: 1, width: 10 }), { name: 'g', type: 'string', extraction: { kind: 'column', column: 'g' } }] }]),
      'not by position and by column at once');
    assert.ok(!parses([{ name: 'Parts', fixedWidth: { skipLines: 1 }, fields: [field({ kind: 'column', column: 'f' })] }]), 'a layout needs fields by position');
    assert.ok(!parses([{ name: 'Parts', fields: [field({ kind: 'position', start: 1, width: 9, impliedDecimals: 2 }, 'integer')] }]), 'implied decimals for a decimal only');
    assert.ok(!parses([{ name: 'Parts', fixedWidth: { recordType: { start: 1, width: 1, code: 'DD' } }, fields: [field({ kind: 'position', start: 2, width: 4 })] }]),
      'a code no longer than its width');
  });
});
