// EDI imported (D352): an X12 or EDIFACT interchange stored in an Import Silo is recognised by its
// envelope and read as a table, a row a transaction, its fields by position. Pure: no cell.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ediTable, sniff } from '../../src/services/siloes-import/tabular.service.ts';

const X12 = Buffer.from([
  'ISA*00*          *00*          *ZZ*BUYERCO        *ZZ*SUPPLIERCO     *261201*0930*U*00401*000000042*0*P*>~',
  'GS*PO*BUYERCO*SUPPLIERCO*20261201*0930*42*X*004010~',
  'ST*850*0001~', 'BEG*00*SA*PO-1001**20261201~', 'N1*ST*Depot North~', 'SE*4*0001~',
  'ST*850*0002~', 'BEG*00*SA*PO-1002**20261202~', 'SE*3*0002~',
  'GE*2*42~', 'IEA*1*000000042~',
].join('\n'));

describe('EDI imported (D352)', () => {
  test('recognised by its envelope, whatever its name; EDIFACT too', () => {
    assert.deepEqual(sniff(X12, 'orders.txt'), { kind: 'edi', contentType: 'application/EDI-X12' });
    assert.deepEqual(sniff(Buffer.from("UNA:+.? 'UNB+UNOC:3+A+B+261201:0930+1'UNZ+0+1'"), 'x.edi'), { kind: 'edi', contentType: 'application/EDIFACT' });
  });

  test('a row a transaction, every field any of them has in the header; one that does not hold together is refused', () => {
    const { header, rows } = ediTable(X12);
    assert.deepEqual(rows.map((r) => [r['BEG03'], r['N1[ST]02'] ?? null, r['_control']]), [['PO-1001', 'Depot North', '0001'], ['PO-1002', null, '0002']]);
    assert.ok(header.includes('BEG03') && header.includes('N1[ST]02') && header.includes('_sender'));
    assert.throws(() => ediTable(Buffer.from(X12.toString().replace('SE*3*0002', 'SE*9*0002'))), { code: 'import.edi_invalid' });
  });
});
