// The trap company (ENG-640, C.H.A.O.S stage 4): Tarnwick Engineering, a fictional manufacturer generated the same every
// run, whose three systems hold the traps that fool a link found from the values. It has no questions and no planted
// problems: it measures links only (run it with --links-only). Every name and code here is made up.
//
// The true joins: a batch's part number and a purchase line's part number each name a part in the product system, and a
// purchase line names its supplier (declared by the purchasing database). The traps:
//   1. A sample that misleads: a batch's drawing reference is a part number in the first 5,000 batches (all discovery
//      reads) and a drawing number after. A wrong link that looks certain.
//   2. Codes that coincide: test stations ST-01 to ST-30 in the factory, stores ST-01 to ST-40 in the product system.
//      Thirty distinctive codes, every one a store's code, and nothing to do with stores. A wrong link.
//   3. A code that names two records: the product system's catalogue declares its item codes unique, but holds each one
//      once per site; a batch's consumable code names both. Followed as a link it counts each batch twice.
//   4. One supplier its own way: a supplier taken on this year (purchase lines after the first 5,000) writes its own
//      catalogue numbers where the others write part numbers. A true link, with one exception.
// Stage 5 (ENG-641) adds two true links a careful map follows through a mechanism, never by an exact match: goods
// receipts that write the part as a bare number ("204" for PN-0204), and batches stored at a site's bay (a location is
// its site and bay together).
// Stage 6 (ENG-642) adds meaning and time. A batch names two parts, the one planned and the one fitted: both true, each
// its own meaning. A tool's maker holds supplier codes: true, but its name says maker, not supplier, so like the station
// codes it waits for a person's word (the values cannot tell the two apart). And parts have revisions, each in effect
// from one date to the next: a batch's part names the revision in effect on the day it was made, never the latest.

import { understandingOf, type Rendering, type Table } from './renderings.benchmark.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');

/** A planted trap: the link it plants, whether that link is a true join, and the state a careful map leaves it in. */
export interface Trap {
  trap: string;
  from: [string, string, string];
  to: [string, string, string];
  /** True where the link is a real join a person would draw (with or without an exception). */
  real: boolean;
  /** What a careful map does with it. */
  expect: 'rejected' | 'validated with an exception' | 'validated, converted' | 'validated, both fields' | 'validated, needs a person\'s word' | 'validated, at a date' | 'validated';
}

export const TARNWICK_TRAPS: Trap[] = [
  { trap: 'A drawing reference that is a part number only in the first 5,000 batches', from: ['mes', 'batches', 'drawing_ref'], to: ['plm', 'parts', 'part_number'], real: false, expect: 'rejected' },
  // Stage 6: the values hold; only the meaning tells it is no link, so a person decides.
  { trap: 'Test station codes that coincide with store codes', from: ['mes', 'batches', 'station'], to: ['plm', 'stores', 'store_code'], real: false, expect: 'validated, needs a person\'s word' },
  { trap: 'A consumable code that names two catalogue records (one per site)', from: ['mes', 'batches', 'consumable'], to: ['plm', 'items', 'item_code'], real: false, expect: 'rejected' },
  { trap: 'One supplier writing its own catalogue numbers where the others write part numbers', from: ['purchasing', 'lines', 'part_no'], to: ['plm', 'parts', 'part_number'], real: true, expect: 'validated with an exception' },
  { trap: 'Goods receipts writing the part as a bare number (204 for PN-0204)', from: ['purchasing', 'receipts', 'part_number'], to: ['plm', 'parts', 'part_number'], real: true, expect: 'validated, converted' },
  { trap: 'Batches stored at a site\'s bay: a location is its site and bay together', from: ['mes', 'batches', 'site'], to: ['plm', 'locations', 'site'], real: true, expect: 'validated, both fields' },
  { trap: 'The part fitted beside the part planned: two true links to parts, each its own meaning', from: ['mes', 'batches', 'fitted_part'], to: ['plm', 'parts', 'part_number'], real: true, expect: 'validated' },
  { trap: 'A tool\'s maker holding supplier codes: true, but named for a maker', from: ['mes', 'tools', 'maker'], to: ['purchasing', 'suppliers', 'supplier_id'], real: true, expect: 'validated, needs a person\'s word' },
  { trap: 'Part revisions, each in effect for a period: a batch\'s at the day it was made', from: ['mes', 'batches', 'part_no'], to: ['plm', 'revisions', 'part_number'], real: true, expect: 'validated, at a date' },
  // Stage 7 (ENG-643): a report already written joins a batch's production line to the stores, wrongly: written down, then
  // rejected by the values. (Joined to a field of whole numbers, as a batch's bay is, a wrong join is left unproven
  // instead: whole numbers not named for what they refer to could match by chance.)
  { trap: 'A report joining a batch\'s production line to the stores, wrongly', from: ['mes', 'batches', 'line'], to: ['plm', 'stores', 'store_code'], real: false, expect: 'rejected' },
];

/**
 * Stage 7: a report the company's own work already holds, its SQL given to Silo after connecting. One join is right
 * (a purchase line's part) and one is wrong (a batch's production line is no store): written down is never proven.
 */
export const TARNWICK_REPORT = {
  name: 'Weekly parts and stores',
  statements: [
    'select p.name, sum(l.qty) from lines l join parts p on p.part_number = l.part_no group by p.name',
    'select s.description, count(*) from batches b join stores s on s.store_code = b.line where b.made_on >= \'2026-01-01\' group by s.description',
  ],
};

const SITES_OF = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
const FAMILIES = ['Brackets', 'Housings', 'Shafts', 'Covers', 'Seals', 'Fasteners', 'Spacers', 'Plates', 'Clips', 'Guards', 'Bushes', 'Mounts'];
const COUNTRIES = ['GB', 'DE', 'FR', 'NL', 'PL', 'CZ', 'SE', 'IT', 'ES', 'IE'];
const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + (i % 340) * 86_400_000).toISOString().slice(0, 10);

export function tarnwickTables(): Table[] {
  const parts = Array.from({ length: 300 }, (_, i) => ({
    part_number: `PN-${pad(i + 1, 4)}`, name: `${FAMILIES[i % FAMILIES.length]!.slice(0, -1)} ${pad(i + 1, 3)}`, family: FAMILIES[i % FAMILIES.length]!, unit_cost: Math.round((4 + (i * 37) % 180) * 100) / 100,
  }));
  const stores = Array.from({ length: 40 }, (_, i) => ({ store_code: `ST-${pad(i + 1, 2)}`, site: i < 20 ? 'North' : 'South', description: `Store ${i + 1}` }));
  // The catalogue declares item codes unique; each is held once per site.
  const items = ['North', 'South'].flatMap((site, s) => Array.from({ length: 150 }, (_, i) => ({
    item_id: `ITM-${pad(s * 150 + i + 1, 5)}`, item_code: `IC-${pad(1001 + i, 4)}`, site, description: `Consumable ${i + 1}`,
  })));
  // Stage 6: each part's revisions, A until the end of June and B from July; the first thirty parts' first from February.
  const revisions = parts.flatMap((p, i) => [
    { revision_id: `RV-${pad(i * 2 + 1, 5)}`, part_number: p.part_number, rev: 'A', effective_from: i < 30 ? '2026-02-01' : '2026-01-01', effective_to: '2026-06-30', drawing: `D-${pad(i + 1, 4)}-A` },
    { revision_id: `RV-${pad(i * 2 + 2, 5)}`, part_number: p.part_number, rev: 'B', effective_from: '2026-07-01', effective_to: null, drawing: `D-${pad(i + 1, 4)}-B` },
  ]);
  const batches = Array.from({ length: 6_000 }, (_, i) => ({
    batch_id: `B-${pad(20_001 + i, 5)}`,
    part_no: parts[(i * 7) % parts.length]!.part_number,
    // The part fitted: the one planned, except in every ninth batch, where another was fitted.
    fitted_part: parts[(i * 7 + (i % 9 === 0 ? 1 : 0)) % parts.length]!.part_number,
    line: `L${(i % 4) + 1}`,
    drawing_ref: i < 5_000 ? parts[(i * 11) % parts.length]!.part_number : `DRG-${pad(40_000 + i, 5)}`,
    station: `ST-${pad((i % 30) + 1, 2)}`,
    consumable: `IC-${pad(1001 + (i % 150), 4)}`,
    made_on: day(i),
    site: SITES_OF[i % 4]!, bay: pad((i % 40) + 1, 3),
  }));
  const suppliers = Array.from({ length: 31 }, (_, i) => ({ supplier_id: `SUP-${pad(i + 1, 3)}`, name: `Supplier ${i + 1}`, country: COUNTRIES[i % COUNTRIES.length]! }));
  // Stage 6: each tool's maker, a supplier.
  const tools = Array.from({ length: 240 }, (_, i) => ({ tool_id: `T-${pad(i + 1, 4)}`, maker: suppliers[i % 30]!.supplier_id, kind: ['Jig', 'Fixture', 'Gauge'][i % 3]! }));
  const SITES = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
  const locations = SITES.flatMap((site, s) => Array.from({ length: 40 }, (_, b) => ({ location_id: `LOC-${pad(s * 40 + b + 1, 3)}`, site, bay: pad(b + 1, 3), label: `${site} bay ${b + 1}` })));
  const receipts = Array.from({ length: 900 }, (_, i) => ({ receipt_id: `GR-${pad(i + 1, 5)}`, part_number: String(((i * 17) % 300) + 1), received_on: day(i) }));
  // The 31st supplier, taken on this year, writes its own catalogue numbers (80 of them) in part_no.
  const lines = Array.from({ length: 7_000 }, (_, i) => {
    const late = i >= 5_000 && i % 2 === 0;
    return {
      line_id: `POL-${pad(i + 1, 6)}`,
      supplier_id: late ? 'SUP-031' : suppliers[i % 30]!.supplier_id,
      part_no: late ? `KX-${pad(5001 + ((i / 2) % 80), 4)}` : parts[(i * 13) % parts.length]!.part_number,
      qty: 1 + (i * 17) % 200,
      ordered_on: day(i),
    };
  });
  return [
    { system: 'plm', table: 'parts', key: 'part_number', columns: [['part_number', 'string'], ['name', 'string'], ['family', 'string'], ['unit_cost', 'number']], rows: parts },
    {
      system: 'plm', table: 'revisions', key: 'revision_id',
      columns: [['revision_id', 'string'], ['part_number', 'string'], ['rev', 'string'], ['effective_from', 'date'], ['effective_to', 'date'], ['drawing', 'string']], rows: revisions,
    },
    { system: 'mes', table: 'tools', key: 'tool_id', columns: [['tool_id', 'string'], ['maker', 'string'], ['kind', 'string']], rows: tools },
    { system: 'plm', table: 'stores', key: 'store_code', columns: [['store_code', 'string'], ['site', 'string'], ['description', 'string']], rows: stores },
    { system: 'plm', table: 'items', key: 'item_id', unique: ['item_code'], columns: [['item_id', 'string'], ['item_code', 'string'], ['site', 'string'], ['description', 'string']], rows: items },
    {
      system: 'mes', table: 'batches', key: 'batch_id',
      columns: [['batch_id', 'string'], ['part_no', 'string'], ['fitted_part', 'string'], ['line', 'string'], ['drawing_ref', 'string'], ['station', 'string'], ['consumable', 'string'], ['made_on', 'date'],
        ['site', 'string'], ['bay', 'string']], rows: batches,
    },
    { system: 'plm', table: 'locations', key: 'location_id', unique: ['site', 'bay'], columns: [['location_id', 'string'], ['site', 'string'], ['bay', 'string'], ['label', 'string']], rows: locations },
    { system: 'purchasing', table: 'suppliers', key: 'supplier_id', columns: [['supplier_id', 'string'], ['name', 'string'], ['country', 'string']], rows: suppliers },
    { system: 'purchasing', table: 'receipts', key: 'receipt_id', columns: [['receipt_id', 'string'], ['part_number', 'string'], ['received_on', 'date']], rows: receipts },
    {
      system: 'purchasing', table: 'lines', key: 'line_id', declares: [['supplier_id', 'suppliers', 'supplier_id']],
      columns: [['line_id', 'string'], ['supplier_id', 'string'], ['part_no', 'string'], ['qty', 'integer'], ['ordered_on', 'date']], rows: lines,
    },
  ];
}

/** One rendering: the traps are in the values, not the naming, so clean and legacy are the same tables. */
export function renderTarnwick(name: 'clean' | 'legacy'): Rendering {
  return {
    name,
    tables: tarnwickTables(),
    shows: () => [],
    understanding: understandingOf({
      part: ['plm', 'parts', 'part_number'],
      supplier: ['purchasing', 'suppliers', 'supplier_id'],
      // Stage 6: a part's revision, followed at the holder's own date.
      revision: ['plm', 'revisions', 'part_number'],
      // A location's key is its site and bay together: the join is written by its first field.
      location: ['plm', 'locations', 'site'],
      holders: {
        part: [['mes', 'batches', 'part_no'], ['mes', 'batches', 'fitted_part'], ['purchasing', 'lines', 'part_no'], ['purchasing', 'receipts', 'part_number'], ['plm', 'revisions', 'part_number']],
        supplier: [['purchasing', 'lines', 'supplier_id'], ['mes', 'tools', 'maker']],
        revision: [['mes', 'batches', 'part_no'], ['mes', 'batches', 'fitted_part'], ['purchasing', 'lines', 'part_no']],
        location: [['mes', 'batches', 'site']],
      },
    }, {
      titles: { parts: ['name'], stores: ['description'], items: ['description'], suppliers: ['name'], locations: ['label'], revisions: ['revision_id', 'drawing'], tools: ['tool_id'] },
      dates: [['batches', 'made_on'], ['lines', 'ordered_on'], ['receipts', 'received_on'], ['revisions', 'effective_from'], ['revisions', 'effective_to']],
      money: [['parts', 'unit_cost']],
      flags: [],
    }),
  };
}
