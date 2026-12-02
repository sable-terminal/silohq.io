// The benchmark's company (D407): Harrowgate Precision Ltd, a fictional UK maker of actuators and gearboxes, as the
// business it is, before any system holds it. renderings.benchmark.ts puts it into systems (clean or legacy); the
// questions' right answers are computed from this, never written by hand (questions.benchmark.ts).
//
// The same every run (a seeded generator). Dates are fixed in 2026, so the questions name the year. What it holds:
//   1. Bolt lot TB-2610-17 (Altmark Fasteners, M6 titanium bolt) passed goods-in, went into builds of two products sold
//      to half the customers, and is failing in the field: a critical non-conformance is open.
//   2. Hoshida Bearing Co. is the only source of the 6203 bearing and has delivered later each month since July; one
//      order promised in November has not arrived.
//   3. Pennine Machining's aluminium housing price crept from GBP 42.50 to 51.80 during the year.
//   4. Calder Electronics' Hall sensor boards fail goods-in inspection far more often than anything else.
// At a factory's volume: about 3,500 builds and 33,000 traced parts, so a question that follows every build is refused
// by Silo's bounds unless it starts from what it was asked about.

export interface Supplier { code: string; name: string; country: string; city: string; category: string; approvedSince: string; email: string }
export interface Source { supplier: string; basePrice: number }
export interface Component {
  part: string; name: string; category: string; uom: string; lotPrefix: string; leadTimeDays: number; critical: boolean;
  sources: Source[]; perYear: number; quantity: number;
}
export interface ApprovedSource {
  supplier: string; part: string; preferred: boolean; singleSource: boolean; leadTimeDays: number; latestUnitPrice: number; approvedSince: string;
}
export interface PurchaseOrder {
  po: string; supplier: string; part: string; quantity: number; unitPrice: number; orderValue: number;
  orderedOn: string; promisedOn: string; open: boolean;
}
export interface Delivery {
  id: string; po: string; supplier: string; part: string; lot: string; quantity: number; unitPrice: number; lineValue: number;
  promisedOn: string; receivedOn: string; daysLate: number;
}
export type InspectionResult = 'pass' | 'conditional' | 'fail';
export interface Inspection {
  id: string; delivery: string; lot: string; part: string; supplier: string; inspectedOn: string; sampleSize: number;
  defects: number; result: InspectionResult; inspector: string;
}
export interface Ncr {
  number: string; lot: string; part: string; supplier: string; raisedOn: string; defectType: string; severity: 'major' | 'critical';
  open: boolean; quantityAffected: number; disposition: string; description: string;
}
export interface Product { code: string; name: string; family: string; listPrice: number }
export interface BomLine { line: number; product: string; position: number; part: string; quantityPer: number }
export interface Build { serial: string; product: string; workOrder: string; builtOn: string; customer: string; shippedOn: string | null }
export interface BuildPart { trace: number; serial: string; part: string; lot: string; quantity: number }
export interface FieldReturn {
  rma: string; serial: string; customer: string; returnedOn: string; failureMode: string; warrantyCost: number; underInvestigation: boolean;
}
export interface Company {
  asOf: string;
  suppliers: Supplier[]; components: Component[]; approved: ApprovedSource[]; purchaseOrders: PurchaseOrder[]; deliveries: Delivery[];
  inspections: Inspection[]; ncrs: Ncr[];
  products: Product[]; bom: BomLine[]; builds: Build[]; buildParts: BuildPart[]; returns: FieldReturn[]; customers: string[];
}

/** A small seeded generator (mulberry32): the same numbers every run. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  const random = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    random,
    int: (lo: number, hi: number): number => lo + Math.floor(random() * (hi - lo + 1)),
    choice: <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!,
    uniform: (lo: number, hi: number): number => lo + random() * (hi - lo),
  };
}

const DAY = 86_400_000;
export const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const weekday = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay();
const round2 = (n: number): number => Math.round(n * 100) / 100;

const SUPPLIERS: Supplier[] = [
  { code: 'SUP-01', name: 'Altmark Fasteners GmbH', country: 'Germany', city: 'Magdeburg', category: 'Bolts and fasteners', approvedSince: '2019-03-01', email: 'orders@altmark-fasteners.example' },
  { code: 'SUP-02', name: 'Hoshida Bearing Co.', country: 'Japan', city: 'Osaka', category: 'Bearings', approvedSince: '2017-06-15', email: 'export@hoshida-bearing.example' },
  { code: 'SUP-03', name: 'Pennine Machining Ltd', country: 'United Kingdom', city: 'Huddersfield', category: 'Machined parts', approvedSince: '2015-01-12', email: 'sales@pennine-machining.example' },
  { code: 'SUP-04', name: 'Voltaris Motors s.r.o.', country: 'Czech Republic', city: 'Brno', category: 'Motors', approvedSince: '2020-09-01', email: 'orders@voltaris.example' },
  { code: 'SUP-05', name: 'Calder Electronics Ltd', country: 'United Kingdom', city: 'Halifax', category: 'Electronics', approvedSince: '2021-02-08', email: 'orders@calder-electronics.example' },
  { code: 'SUP-06', name: 'Ostrava Gearworks a.s.', country: 'Czech Republic', city: 'Ostrava', category: 'Gears', approvedSince: '2018-11-20', email: 'sales@ostrava-gearworks.example' },
  { code: 'SUP-07', name: 'Midland Bearings & Seals Ltd', country: 'United Kingdom', city: 'Leicester', category: 'Bearings and seals', approvedSince: '2016-04-04', email: 'trade@midland-bearings.example' },
  { code: 'SUP-08', name: 'Lindqvist Motion AB', country: 'Sweden', city: 'Gothenburg', category: 'Linear motion', approvedSince: '2019-08-19', email: 'order@lindqvist-motion.example' },
];

const c = (part: string, name: string, category: string, uom: string, lotPrefix: string, leadTimeDays: number, critical: boolean,
  sources: [string, number][], perYear: number, quantity: number): Component =>
  ({ part, name, category, uom, lotPrefix, leadTimeDays, critical, sources: sources.map(([supplier, basePrice]) => ({ supplier, basePrice })), perYear, quantity });

const COMPONENTS: Component[] = [
  c('C-1001', 'M6 titanium bolt', 'Bolts and fasteners', 'each', 'TB', 21, true, [['SUP-01', 1.85]], 18, 4000),
  c('C-1002', 'M8 stainless hex bolt', 'Bolts and fasteners', 'each', 'SB', 14, false, [['SUP-01', 0.42]], 8, 6000),
  c('C-1101', '6203 sealed bearing', 'Bearings', 'each', 'BR', 56, true, [['SUP-02', 3.10]], 11, 1500),
  c('C-1102', '6205 sealed bearing', 'Bearings', 'each', 'BS', 42, false, [['SUP-02', 4.25], ['SUP-07', 4.60]], 10, 800),
  c('C-1201', 'Aluminium housing 6061, machined', 'Machined parts', 'each', 'AH', 28, true, [['SUP-03', 42.50]], 11, 260),
  c('C-1202', 'Steel output shaft', 'Machined parts', 'each', 'OS', 28, false, [['SUP-03', 18.70]], 11, 260),
  c('C-1301', 'Brushless DC motor 48V', 'Motors', 'each', 'BM', 49, true, [['SUP-04', 96.00]], 11, 180),
  c('C-1302', 'Hall sensor board', 'Electronics', 'each', 'HS', 35, true, [['SUP-05', 14.80]], 11, 200),
  c('C-1401', 'Planetary gear set 10:1', 'Gears', 'each', 'PG', 42, true, [['SUP-06', 61.50]], 10, 120),
  c('C-1402', 'Helical gear 32T', 'Gears', 'each', 'HG', 35, false, [['SUP-06', 12.40]], 10, 300),
  c('C-1501', 'Lip seal 25mm', 'Seals', 'each', 'LS', 21, false, [['SUP-07', 0.95]], 8, 1500),
  c('C-1502', 'O-ring kit', 'Seals', 'kit', 'OR', 14, false, [['SUP-07', 2.30]], 8, 600),
  c('C-1601', 'Wiring harness', 'Electronics', 'each', 'WH', 28, false, [['SUP-05', 9.60]], 11, 220),
  c('C-1602', 'M12 8-pin connector', 'Electronics', 'each', 'MC', 21, false, [['SUP-05', 6.10]], 9, 400),
  c('C-1701', 'Ball screw 16mm', 'Linear motion', 'each', 'BB', 42, true, [['SUP-08', 74.00]], 10, 100),
  c('C-1702', 'Linear guide rail', 'Linear motion', 'each', 'LG', 35, false, [['SUP-08', 38.50]], 10, 100),
];

const PRODUCTS: Product[] = [
  { code: 'AX-200', name: 'AX-200 linear actuator', family: 'Linear actuators', listPrice: 1450 },
  { code: 'AX-350', name: 'AX-350 heavy linear actuator', family: 'Linear actuators', listPrice: 2380 },
  { code: 'RT-10', name: 'RT-10 rotary actuator', family: 'Rotary actuators', listPrice: 1190 },
  { code: 'GB-40', name: 'GB-40 planetary gearbox', family: 'Gearboxes', listPrice: 860 },
];

const BOM: Record<string, [string, number][]> = {
  'AX-200': [['C-1001', 8], ['C-1101', 2], ['C-1201', 1], ['C-1202', 1], ['C-1301', 1], ['C-1302', 1], ['C-1501', 2], ['C-1601', 1], ['C-1602', 1], ['C-1701', 1], ['C-1702', 1]],
  'AX-350': [['C-1001', 12], ['C-1102', 2], ['C-1201', 1], ['C-1202', 1], ['C-1301', 1], ['C-1302', 1], ['C-1501', 2], ['C-1502', 1], ['C-1601', 1], ['C-1602', 2], ['C-1701', 1], ['C-1702', 2]],
  'RT-10': [['C-1002', 6], ['C-1101', 2], ['C-1201', 1], ['C-1301', 1], ['C-1302', 1], ['C-1402', 2], ['C-1502', 1], ['C-1601', 1]],
  'GB-40': [['C-1002', 8], ['C-1101', 1], ['C-1102', 1], ['C-1202', 1], ['C-1401', 1], ['C-1402', 1], ['C-1501', 1], ['C-1502', 1]],
};

/** Customers and how much of each product they buy: the bolt lot reaches only those buying linear actuators. */
const CUSTOMERS: [string, Record<string, number>][] = [
  ['Northbridge Rail', { 'AX-200': 3, 'AX-350': 1 }],
  ['Harland Marine', { 'AX-350': 2, 'RT-10': 1 }],
  ['Cotswold Automation', { 'AX-200': 2, 'RT-10': 2 }],
  ['Fenwick Agritech', { 'GB-40': 3 }],
  ['Tamar Defence Systems', { 'AX-350': 3, 'AX-200': 1 }],
  ['Solent Robotics', { 'RT-10': 3, 'GB-40': 1 }],
  ['Pembroke Packaging', { 'GB-40': 2, 'RT-10': 1 }],
  ['Kestrel Aerospace', { 'AX-200': 1, 'AX-350': 2 }],
  ['Wessex Water Services', { 'GB-40': 2 }],
  ['Ironbridge Conveyors', { 'GB-40': 3, 'RT-10': 1 }],
  ['Lune Valley Foods', { 'RT-10': 2 }],
  ['Severn Lift Systems', { 'AX-200': 2 }],
  ['Dunmore Medical', { 'RT-10': 1, 'AX-200': 1 }],
  ['Ashby Print Group', { 'GB-40': 1 }],
];
/** Builds a working day, on average. */
const RATE: Record<string, number> = { 'AX-200': 5.5, 'AX-350': 2.5, 'RT-10': 3, 'GB-40': 4 };
const MODES: Record<string, string[]> = {
  'AX-200': ['Motor overheating', 'Encoder signal loss', 'Seal leak', 'Connector corrosion'],
  'AX-350': ['Motor overheating', 'Encoder signal loss', 'Seal leak', 'Connector corrosion'],
  'RT-10': ['Motor overheating', 'Encoder signal loss', 'Gear noise', 'Bearing noise'],
  'GB-40': ['Gear noise', 'Bearing noise', 'Seal leak'],
};
export const BAD_LOT = 'TB-2610-17';
export const BOLT_SHEAR = 'Bolt shear at mounting flange';

export function harrowgate(): Company {
  const r = seeded(20261202);
  const asOf = '2026-12-02';
  const start = '2026-01-05';
  const housingPrice = (d: string): number => {
    for (const [since, p] of [['2026-10-01', 51.8], ['2026-09-01', 50.1], ['2026-07-01', 48.4], ['2026-05-01', 46.9], ['2026-03-01', 44.2]] as const) {
      if (d >= since) return p;
    }
    return 42.5;
  };
  // Hoshida's 6203: on time to June, then later each month.
  const bearingLateness = (d: string): number => ({ 7: 5, 8: 9, 9: 14, 10: 21, 11: 27 } as Record<number, number>)[Number(d.slice(5, 7))] ?? r.choice([0, 0, 1, 2]);

  const purchaseOrders: PurchaseOrder[] = [];
  const deliveries: Delivery[] = [];
  let poSeq = 4100;
  let delSeq = 9000;
  const lots = new Set<string>();
  for (const comp of COMPONENTS) {
    for (let i = 0; i < comp.perYear; i++) {
      comp.sources.forEach((s, si) => {
        if (si === 1 && i % 2 === 1) return; // a second source gets every other order
        const ordered = addDays(start, Math.floor((i * 330) / comp.perYear) + r.int(0, 4) + si * 6);
        const promised = addDays(ordered, comp.leadTimeDays);
        const price = comp.part === 'C-1201' ? housingPrice(promised) : round2(s.basePrice * r.uniform(0.985, 1.02));
        const late = comp.part === 'C-1101' ? bearingLateness(promised) : s.supplier === 'SUP-08' ? r.choice([0, 0, 0, 2, 3]) : r.choice([0, 0, 0, 0, 1, 2, 3, 7]);
        const received = addDays(promised, late);
        poSeq += 1;
        const po: PurchaseOrder = {
          po: `PO-${poSeq}`, supplier: s.supplier, part: comp.part, quantity: comp.quantity, unitPrice: price, orderValue: round2(comp.quantity * price),
          orderedOn: ordered, promisedOn: promised, open: received > asOf,
        };
        purchaseOrders.push(po);
        if (received > asOf) return;
        delSeq += 1;
        const month = `${received.slice(2, 4)}${received.slice(5, 7)}`;
        let lot = `${comp.lotPrefix}-${month}-${r.int(10, 29)}`;
        while (lots.has(lot) || lot === BAD_LOT) lot = `${comp.lotPrefix}-${month}-${r.int(10, 49)}`;
        if (comp.part === 'C-1001' && received.startsWith('2026-10') && !lots.has(BAD_LOT)) lot = BAD_LOT;
        lots.add(lot);
        deliveries.push({
          id: `GRN-${delSeq}`, po: po.po, supplier: s.supplier, part: comp.part, lot, quantity: comp.quantity, unitPrice: price,
          lineValue: round2(comp.quantity * price), promisedOn: promised, receivedOn: received, daysLate: late,
        });
      });
    }
  }
  // One more 6203 order, promised 20 November, not arrived.
  poSeq += 1;
  purchaseOrders.push({ po: `PO-${poSeq}`, supplier: 'SUP-02', part: 'C-1101', quantity: 1500, unitPrice: 3.12, orderValue: 4680, orderedOn: '2026-09-25', promisedOn: '2026-11-20', open: true });
  deliveries.sort((a, b) => a.receivedOn.localeCompare(b.receivedOn) || a.id.localeCompare(b.id));
  purchaseOrders.sort((a, b) => a.orderedOn.localeCompare(b.orderedOn) || a.po.localeCompare(b.po));

  // Quality: one goods-in inspection per delivery; Calder's Hall boards fail far more often.
  const inspections: Inspection[] = [];
  const ncrs: Ncr[] = [];
  const inspectors = ['J. Okafor', 'S. Patel', 'M. Lindgren', 'R. Hughes'];
  let ncrSeq = 400;
  for (const d of deliveries) {
    const sampleSize = d.quantity >= 1000 ? 20 : d.quantity <= 150 ? 8 : 13;
    let defects = d.part === 'C-1302' ? r.choice([0, 0, 1, 2, 3]) : r.random() < 0.06 ? 1 : 0;
    if (d.lot === BAD_LOT) defects = 0;
    const result: InspectionResult = defects === 0 ? 'pass' : defects === 1 ? 'conditional' : 'fail';
    inspections.push({
      id: `INS-${d.id.slice(4)}`, delivery: d.id, lot: d.lot, part: d.part, supplier: d.supplier, inspectedOn: addDays(d.receivedOn, 1),
      sampleSize, defects, result, inspector: r.choice(inspectors),
    });
    if (result === 'fail') {
      ncrSeq += 1;
      ncrs.push({
        number: `NCR-0${ncrSeq}`, lot: d.lot, part: d.part, supplier: d.supplier, raisedOn: addDays(d.receivedOn, 2),
        defectType: d.part === 'C-1302' ? 'Solder bridging on sensor pads' : 'Dimensional out of tolerance', severity: 'major', open: false,
        quantityAffected: d.quantity, disposition: 'Returned to supplier', description: 'Lot rejected at goods-in inspection and returned to the supplier for replacement.',
      });
    }
  }

  // Production: builds, each using the lot of each part most recently received at least three days before.
  const byPart = new Map<string, Delivery[]>();
  for (const d of deliveries) byPart.set(d.part, [...(byPart.get(d.part) ?? []), d]);
  const lotFor = (part: string, day: string): string => {
    const ok = (byPart.get(part) ?? []).filter((d) => addDays(d.receivedOn, 3) <= day);
    return (ok[ok.length - 1] ?? byPart.get(part)![0]!).lot;
  };
  const builds: Build[] = [];
  const buildParts: BuildPart[] = [];
  const serial: Record<string, number> = { 'AX-200': 20000, 'AX-350': 35000, 'RT-10': 10000, 'GB-40': 40000 };
  const customerFor = (product: string): string => {
    const weighted = CUSTOMERS.flatMap(([name, w]) => Array.from({ length: w[product] ?? 0 }, () => name));
    return r.choice(weighted);
  };
  let wo = 7000;
  let trace = 100000;
  for (let day = '2026-01-12'; day <= '2026-11-27'; day = addDays(day, 1)) {
    if (weekday(day) === 0 || weekday(day) === 6) continue;
    for (const [product, rate] of Object.entries(RATE)) {
      const n = Math.floor(rate) + (r.random() < rate - Math.floor(rate) ? 1 : 0);
      for (let k = 0; k < n; k++) {
        serial[product]! += 1;
        wo += 1;
        const sn = `${product}-${serial[product]}`;
        const shipped = addDays(day, r.int(2, 6));
        builds.push({ serial: sn, product, workOrder: `WO-${wo}`, builtOn: day, customer: customerFor(product), shippedOn: shipped <= asOf ? shipped : null });
        for (const [part, q] of BOM[product]!) buildParts.push({ trace: trace++, serial: sn, part, lot: lotFor(part, day), quantity: q });
      }
    }
  }

  // Field returns: a background rate, and bolt shear on units with bolts from the bad lot.
  const returns: FieldReturn[] = [];
  let rma = 300;
  const badSerials = new Set(buildParts.filter((p) => p.lot === BAD_LOT).map((p) => p.serial));
  const bad = builds.filter((b) => badSerials.has(b.serial) && b.shippedOn !== null);
  for (const b of builds) {
    if (b.shippedOn !== null && r.random() < 0.012) {
      rma += 1;
      const back = addDays(b.shippedOn, r.int(20, 120));
      if (back > asOf) continue;
      returns.push({
        rma: `RMA-${rma}`, serial: b.serial, customer: b.customer, returnedOn: back, failureMode: r.choice(MODES[b.product]!),
        warrantyCost: round2(r.uniform(180, 900)), underInvestigation: r.random() < 1 / 3,
      });
    }
  }
  const shearDays = ['2026-11-03', '2026-11-08', '2026-11-12', '2026-11-16', '2026-11-19', '2026-11-23', '2026-11-26', '2026-11-30'];
  bad.filter((_, i) => i % 9 === 4).slice(0, shearDays.length).forEach((b, i) => {
    rma += 1;
    returns.push({
      rma: `RMA-${rma}`, serial: b.serial, customer: b.customer, returnedOn: shearDays[i]!, failureMode: BOLT_SHEAR,
      warrantyCost: b.product === 'AX-350' ? 1240 : 860, underInvestigation: true,
    });
  });
  returns.sort((a, b) => a.returnedOn.localeCompare(b.returnedOn) || a.rma.localeCompare(b.rma));
  ncrSeq += 1;
  ncrs.push({
    number: `NCR-0${ncrSeq}`, lot: BAD_LOT, part: 'C-1001', supplier: 'SUP-01', raisedOn: '2026-11-05', defectType: 'Hardness below specification',
    severity: 'critical', open: true, quantityAffected: 4000, disposition: 'Containment: lot quarantined, shipped units under review',
    description: 'Bolt shear on returned actuators. Lab hardness 29 HRC against 36 HRC minimum. Goods-in sample of 20 passed; hardness is not tested at goods-in.',
  });
  ncrs.sort((a, b) => a.raisedOn.localeCompare(b.raisedOn));

  // The approved supplier list: which supplier is approved for which part, preferred or second, and its latest price.
  const approved: ApprovedSource[] = COMPONENTS.flatMap((comp) => comp.sources.map((s, i) => {
    const last = deliveries.filter((d) => d.part === comp.part && d.supplier === s.supplier);
    return {
      supplier: s.supplier, part: comp.part, preferred: i === 0, singleSource: comp.sources.length === 1, leadTimeDays: comp.leadTimeDays,
      latestUnitPrice: last.length > 0 ? last[last.length - 1]!.unitPrice : s.basePrice, approvedSince: SUPPLIERS.find((x) => x.code === s.supplier)!.approvedSince,
    };
  }));
  let line = 0;
  const bom: BomLine[] = Object.entries(BOM).flatMap(([product, lines]) => lines.map(([part, quantityPer], i) => ({ line: ++line, product, position: (i + 1) * 10, part, quantityPer })));

  return {
    asOf, suppliers: SUPPLIERS, components: COMPONENTS, approved, purchaseOrders, deliveries, inspections, ncrs,
    products: PRODUCTS, bom, builds, buildParts, returns, customers: CUSTOMERS.map(([name]) => name),
  };
}
