// EDI (D352): X12 and EDIFACT read into a tree and rows, and written with their envelopes.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { controlNumber, ediRows, ediStandardOf, EdiError, parseEdi, writeEdi } from '../../src/utils/edi.util.ts';

const X12_850 = [
  'ISA*00*          *00*          *ZZ*BUYERCO        *ZZ*SUPPLIERCO     *261201*0930*U*00401*000000042*0*P*>~',
  'GS*PO*BUYERCO*SUPPLIERCO*20261201*0930*42*X*004010~',
  'ST*850*0001~',
  'BEG*00*SA*PO-1001**20261201~',
  'N1*ST*Depot North*92*DN01~',
  'N1*BT*Head Office*92*HO~',
  'PO1*1*10*EA*4.50**VP*PART-A~',
  'PID*F****Gearbox seal~',
  'PO1*2*3*EA*12.00**VP*PART-B~',
  'CTT*2~',
  'SE*9*0001~',
  'GE*1*42~',
  'IEA*1*000000042~',
].join('\n');

const EDIFACT_ORDERS = "UNA:+.? 'UNB+UNOC:3+BUYER:ZZ+SUPPLIER:ZZ+261201:0930+77'UNH+1+ORDERS:D:96A:UN'BGM+220+PO-2002+9'NAD+BY+5012345000001::9'NAD+SU+Smith?'s Parts:Ltd'LIN+1++PART-A:IN'QTY+21:10'LIN+2++PART-B:IN'QTY+21:3'UNS+S'UNT+10+1'UNZ+1+77'";

describe('EDI read (D352)', () => {
  test('which standard: ISA is X12; UNA or UNB is EDIFACT; anything else neither', () => {
    assert.deepEqual([ediStandardOf(X12_850), ediStandardOf(EDIFACT_ORDERS), ediStandardOf('UNB+UNOC:3'), ediStandardOf('order_id,qty')], ['x12', 'edifact', 'edifact', undefined]);
  });

  test('X12: the envelope, the group, the transaction and its segments; fields by position and by qualifier', () => {
    const i = parseEdi(X12_850);
    assert.deepEqual([i.standard, i.sender, i.receiver, i.control, i.groups[0]!.functional, i.groups[0]!.version],
      ['x12', { qualifier: 'ZZ', id: 'BUYERCO' }, { qualifier: 'ZZ', id: 'SUPPLIERCO' }, '000000042', 'PO', '004010']);
    const t = i.transactions[0]!;
    assert.deepEqual([t.type, t.control, t.segments.length], ['850', '0001', 9]);
    assert.equal(t.fields['BEG03'], 'PO-1001');
    assert.equal(t.fields['N1[ST]02'], 'Depot North');
    assert.equal(t.fields['N1[BT]04'], 'HO');
    assert.equal(t.fields['PO102'], '10', 'the first occurrence');
  });

  test('rows: one a transaction, or one a line with the transaction\'s fields beside it', () => {
    const i = parseEdi(X12_850);
    const [whole] = ediRows(i);
    assert.deepEqual([whole!['BEG03'], whole!['_type'], whole!['_sender']], ['PO-1001', '850', 'BUYERCO']);
    const lines = ediRows(i, 'PO1');
    assert.deepEqual(lines.map((r) => [r['_line'], r['BEG03'], r['PO107'], r['PO102'], r['PID05'] ?? null]), [
      ['1', 'PO-1001', 'PART-A', '10', 'Gearbox seal'], ['2', 'PO-1001', 'PART-B', '3', null],
    ]);
  });

  test('EDIFACT: the UNA marks; a released character is data; components; lines by LIN', () => {
    const i = parseEdi(EDIFACT_ORDERS);
    assert.deepEqual([i.standard, i.sender, i.control, i.transactions[0]!.type, i.transactions[0]!.version], ['edifact', { id: 'BUYER', qualifier: 'ZZ' }, '77', 'ORDERS', 'D:96A']);
    const t = i.transactions[0]!;
    assert.equal(t.fields['BGM02'], 'PO-2002');
    assert.equal(t.fields['NAD[SU]02-1'], "Smith's Parts", 'the released apostrophe is data, not a terminator');
    assert.equal(t.fields['NAD[SU]02-2'], 'Ltd');
    assert.deepEqual(ediRows(i, 'LIN').map((r) => [r['LIN03-1'], r['QTY01-2']]), [['PART-A', '10'], ['PART-B', '3']]);
  });

  test('refused, never guessed past: a count that does not match, a missing trailer, neither standard', () => {
    assert.throws(() => parseEdi(X12_850.replace('SE*9*0001', 'SE*8*0001')), (e: unknown) => e instanceof EdiError && e.code === 'edi.count_mismatch');
    assert.throws(() => parseEdi(X12_850.replace('IEA*1*000000042~', '')), (e: unknown) => e instanceof EdiError && e.code === 'edi.trailer_missing');
    assert.throws(() => parseEdi('hello'), (e: unknown) => e instanceof EdiError && e.code === 'edi.unrecognised');
  });
});

describe('EDI written (D352)', () => {
  const at = new Date('2026-12-01T09:30:00Z');
  const lines = [['BEG', '00', 'SA', 'PO-1001', '', '20261201'], ['PO1', '1', 10, 'EA', 4.5, '', 'VP', 'PART-A']];

  test('X12: ISA to IEA around each transaction, the counts and control numbers written, read back the same', () => {
    const out = writeEdi({ standard: 'x12', sender: { qualifier: 'ZZ', id: 'SILO' }, receiver: { qualifier: 'ZZ', id: 'SUPPLIERCO' }, type: '850', version: '004010', functional: 'PO' },
      [lines, lines], 'write-1', at);
    assert.equal(out.split('\n')[0]!.length, 106, 'ISA is fixed width');
    const back = parseEdi(out);
    assert.deepEqual([back.sender.id, back.receiver.id, back.transactions.length, back.transactions[1]!.control, back.transactions[0]!.fields['PO104']],
      ['SILO', 'SUPPLIERCO', 2, '0002', '4.5']);
    assert.equal(back.control, controlNumber('write-1', 9));
    assert.equal(writeEdi({ standard: 'x12', sender: { qualifier: 'ZZ', id: 'SILO' }, receiver: { qualifier: 'ZZ', id: 'SUPPLIERCO' }, type: '850', version: '004010', functional: 'PO' },
      [lines, lines], 'write-1', at), out, 'the same write, the same interchange');
  });

  test('X12 refuses a separator in a value and a segment of the envelope; EDIFACT releases its separators', () => {
    const envelope = { standard: 'x12' as const, sender: { qualifier: 'ZZ', id: 'SILO' }, receiver: { qualifier: 'ZZ', id: 'S' }, type: '850', version: '004010', functional: 'PO' };
    assert.throws(() => writeEdi(envelope, [[['BEG', 'A*B']]], 'k', at), (e: unknown) => e instanceof EdiError && e.code === 'edi.value_separator');
    assert.throws(() => writeEdi(envelope, [[['ISA', 'x']]], 'k', at), (e: unknown) => e instanceof EdiError && e.code === 'edi.envelope_segment');
    const out = writeEdi({ standard: 'edifact', sender: { qualifier: 'ZZ', id: 'SILO' }, receiver: { qualifier: 'ZZ', id: 'SUPPLIER' }, type: 'ORDERS', version: 'D:96A' },
      [[['BGM', '220', 'PO-9', '9'], ['NAD', 'SU', ["Smith's Parts", 'Ltd: Leeds']]]], 'k', at);
    assert.match(out, /NAD\+SU\+Smith\?'s Parts:Ltd\?: Leeds'/);
    const back = parseEdi(out);
    assert.deepEqual([back.transactions[0]!.type, back.transactions[0]!.fields['NAD[SU]02-1'], back.transactions[0]!.fields['NAD[SU]02-2']], ['ORDERS', "Smith's Parts", 'Ltd: Leeds']);
  });
});
