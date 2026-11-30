// IFC models and DXF drawings imported (D355, D356): told apart by their bytes, whatever their
// names. An IFC model reads as a table, a row an element with its property sets and quantities as
// columns, as Import reads a CSV; a DXF drawing is a site plan. Pure: no cell.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { buildingTable, sniff } from '../../src/services/siloes-import/tabular.service.ts';

const ifc = readFileSync(new URL('../fixtures/buildings/pump-house-ifc4.ifc', import.meta.url));
const dxf = readFileSync(new URL('../fixtures/drawings/site.dxf', import.meta.url));

describe('IFC and DXF imported (D355, D356)', () => {
  test('recognised by their bytes, whatever their names', () => {
    assert.deepEqual(sniff(ifc, 'model.txt'), { kind: 'building', contentType: 'application/x-step' });
    assert.deepEqual(sniff(dxf, 'plan.txt'), { kind: 'drawing', contentType: 'image/vnd.dxf' });
  });

  test('an IFC model a row an element: its class, names, storey, type and every property and quantity as a column; one that does not parse is refused', () => {
    const { header, rows } = buildingTable(ifc);
    assert.ok(['global_id', 'ifc_type', 'tag', 'storey', 'Pset_WallCommon.FireRating', 'Qto_SlabBaseQuantities.NetArea'].every((h) => header.includes(h)));
    const pumps = rows.filter((r) => r['ifc_type'] === 'IfcPump');
    assert.deepEqual(pumps.map((r) => [r['tag'], r['storey'], r['type_name'], r['Pset_PumpOccurrence.ImpellerDiameter']]),
      [['P-101', 'Ground floor', 'End suction pump', '0.25'], ['P-102', 'Ground floor', 'End suction pump', '0.25']]);
    assert.equal(rows.find((r) => r['name'] === 'Floor slab')?.['Qto_SlabBaseQuantities.NetArea'], '60');
    assert.throws(() => buildingTable(Buffer.from("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n")), { code: 'import.ifc_invalid' });
  });
});
