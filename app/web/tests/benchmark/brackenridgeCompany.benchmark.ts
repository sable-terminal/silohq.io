// The benchmark's second company (D417): Brackenridge Water Ltd, a fictional UK water utility, as the business it is,
// before any system holds it. A different industry from Harrowgate's factory, so the benchmark measures whether Silo
// understands a business it has never seen, not one it was tuned on: assets and work orders on treatment works and
// pumping stations, contractors who do the reactive work, chemicals and spares bought in, and customers with meters.
// brackenridgeRenderings.benchmark.ts puts it into systems (clean or legacy); the questions' right answers are computed
// from this (brackenridgeQuestions.benchmark.ts).
//
// The same every run (a seeded generator). Dates are fixed in 2026. What it holds:
//   1. Meter lot BM-2605-11 (Brandt Metering, the SM-20 smart meter) passed goods-in in May and was installed at about
//      400 premises since; it reads high, customers complain of high bills, and a critical defect notice is open.
// Meters are kept in the customer system's register of batches (every batch since 2019); goods-in holds only this year's.
//   2. Ryedale Civils, the main civils contractor, has finished jobs later each month since July, and since September
//      some of its jobs have stalled: still open long past their target date.
//   3. Moorside Chemicals' ferric sulphate rose from GBP 212.00 to 268.40 a tonne during the year.
//   4. Corrin Valves' PRV-150 pressure reducing valves fail goods-in inspection far more often than anything else.

import { addDays, seeded } from './company.benchmark.ts';

export interface WSupplier { code: string; name: string; kind: 'manufacturer' | 'contractor' | 'merchant'; country: string; city: string; email: string }
export interface Item { code: string; name: string; category: string; uom: string; supplier: string; basePrice: number; lotPrefix: string; perYear: number; quantity: number }
export interface WPurchaseOrder { po: string; supplier: string; item: string; quantity: number; unitPrice: number; orderValue: number; orderedOn: string; promisedOn: string; open: boolean }
export interface Receipt { id: string; po: string; supplier: string; item: string; lot: string; quantity: number; unitPrice: number; value: number; promisedOn: string; receivedOn: string }
export type Result = 'pass' | 'fail';
export interface WInspection { id: string; receipt: string; lot: string; item: string; supplier: string; inspectedOn: string; sampled: number; defects: number; result: Result }
export interface Notice { number: string; lot: string; item: string; supplier: string; raisedOn: string; severity: 'critical' | 'major' | 'minor'; open: boolean; description: string }
export interface Site { code: string; name: string; kind: string; area: string }
export interface Asset { id: string; site: string; kind: string; model: string; manufacturer: string; installedOn: string; critical: boolean }
export interface WorkOrder { number: string; asset: string; site: string; kind: 'planned' | 'reactive'; priority: 'high' | 'medium' | 'low'; raisedOn: string; dueOn: string; completedOn: string | null; description: string }
export interface Job { number: string; contractor: string; workOrder: string; raisedOn: string; targetOn: string; completedOn: string | null; cost: number }
export interface Customer { account: string; name: string; kind: 'domestic' | 'business'; area: string; since: string }
export interface Premise { id: string; account: string; address: string; postcode: string; zone: string }
export interface MeterLot { lot: string; item: string; supplier: string; receivedOn: string; quantity: number }
export interface Meter { serial: string; item: string; lot: string; premise: string; installedOn: string; smart: boolean }
export interface Complaint { number: string; account: string; meter: string; raisedOn: string; category: string; resolved: boolean; compensation: number }

export interface Water {
  asOf: string;
  suppliers: WSupplier[]; items: Item[]; purchaseOrders: WPurchaseOrder[]; receipts: Receipt[]; inspections: WInspection[]; notices: Notice[];
  sites: Site[]; assets: Asset[]; workOrders: WorkOrder[]; jobs: Job[];
  customers: Customer[]; premises: Premise[]; meterLots: MeterLot[]; meters: Meter[]; complaints: Complaint[];
}

export const BAD_METER_LOT = 'BM-2605-11';
export const HIGH_BILL = 'High bill';
const round2 = (n: number): number => Math.round(n * 100) / 100;

const SUPPLIERS: WSupplier[] = [
  { code: 'SUP-01', name: 'Brandt Metering GmbH', kind: 'manufacturer', country: 'Germany', city: 'Hanover', email: 'orders@brandt-metering.example' },
  { code: 'SUP-02', name: 'Lindgren Meters AB', kind: 'manufacturer', country: 'Sweden', city: 'Malmo', email: 'sales@lindgren-meters.example' },
  { code: 'SUP-03', name: 'Corrin Valves Ltd', kind: 'manufacturer', country: 'United Kingdom', city: 'Sheffield', email: 'trade@corrin-valves.example' },
  { code: 'SUP-04', name: 'Tavistock Pumps Ltd', kind: 'manufacturer', country: 'United Kingdom', city: 'Plymouth', email: 'spares@tavistock-pumps.example' },
  { code: 'SUP-05', name: 'Moorside Chemicals Ltd', kind: 'merchant', country: 'United Kingdom', city: 'Runcorn', email: 'orders@moorside-chemicals.example' },
  { code: 'SUP-06', name: 'Halvard Fittings Ltd', kind: 'merchant', country: 'United Kingdom', city: 'Wolverhampton', email: 'sales@halvard-fittings.example' },
  { code: 'SUP-07', name: 'Ryedale Civils Ltd', kind: 'contractor', country: 'United Kingdom', city: 'Malton', email: 'jobs@ryedale-civils.example' },
  { code: 'SUP-08', name: 'Ashcombe Electrical Ltd', kind: 'contractor', country: 'United Kingdom', city: 'Exeter', email: 'service@ashcombe-electrical.example' },
  { code: 'SUP-09', name: 'Penhallow Mechanical Ltd', kind: 'contractor', country: 'United Kingdom', city: 'Truro', email: 'jobs@penhallow-mechanical.example' },
];

const item = (code: string, name: string, category: string, uom: string, supplier: string, basePrice: number, lotPrefix: string, perYear: number, quantity: number): Item =>
  ({ code, name, category, uom, supplier, basePrice, lotPrefix, perYear, quantity });

const ITEMS: Item[] = [
  item('IT-101', 'SM-20 smart water meter', 'Meters', 'each', 'SUP-01', 46.5, 'BM', 6, 420),
  item('IT-102', 'LX-15 smart water meter', 'Meters', 'each', 'SUP-02', 49.2, 'LM', 5, 420),
  item('IT-201', 'PRV-150 pressure reducing valve', 'Valves', 'each', 'SUP-03', 385, 'PV', 10, 6),
  item('IT-202', 'GV-100 gate valve', 'Valves', 'each', 'SUP-03', 212, 'GV', 8, 8),
  item('IT-301', 'Pump seal kit 80mm', 'Pump spares', 'kit', 'SUP-04', 118, 'SK', 10, 12),
  item('IT-302', 'Impeller 250mm', 'Pump spares', 'each', 'SUP-04', 640, 'IM', 4, 2),
  item('IT-401', 'Ferric sulphate', 'Chemicals', 'tonne', 'SUP-05', 212, 'FS', 12, 40),
  item('IT-402', 'Sodium hypochlorite', 'Chemicals', 'tonne', 'SUP-05', 168, 'SH', 12, 25),
  item('IT-501', 'Ductile iron coupling 150mm', 'Fittings', 'each', 'SUP-06', 74, 'DC', 9, 30),
  item('IT-502', 'Tapping saddle 100mm', 'Fittings', 'each', 'SUP-06', 31.5, 'TS', 9, 60),
];

const SITES: Site[] = [
  { code: 'HMT', name: 'Hollin Moor Treatment Works', kind: 'Treatment works', area: 'North' },
  { code: 'CBT', name: 'Calder Bridge Treatment Works', kind: 'Treatment works', area: 'South' },
  { code: 'FPS', name: 'Fenby Pumping Station', kind: 'Pumping station', area: 'North' },
  { code: 'WPS', name: 'Wrayton Pumping Station', kind: 'Pumping station', area: 'South' },
  { code: 'ASR', name: 'Ashby Service Reservoir', kind: 'Service reservoir', area: 'North' },
  { code: 'KSR', name: 'Kelda Service Reservoir', kind: 'Service reservoir', area: 'South' },
];

const STREETS = ['Mill Lane', 'Station Road', 'Church Street', 'Moor View', 'Beck Side', 'Hall Gardens', 'Quarry Road', 'Orchard Close', 'High Street', 'Brook Way'];
const TOWNS: [string, string, string][] = [['Brackenridge', 'BR1', 'North'], ['Hollin', 'BR2', 'North'], ['Fenby', 'BR3', 'North'], ['Calder', 'BR4', 'South'], ['Wrayton', 'BR5', 'South'], ['Kelda', 'BR6', 'South']];
const FIRST = ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'R', 'S', 'T'];
const SURNAMES = ['Ashworth', 'Barraclough', 'Carver', 'Dawson', 'Ellison', 'Firth', 'Greenwood', 'Holroyd', 'Ingham', 'Jagger', 'Kitson', 'Lumb', 'Marsden', 'Naylor', 'Oldroyd', 'Pickles', 'Rawnsley', 'Sutcliffe', 'Thackray', 'Whiteley'];
const BUSINESSES = ['Dairy', 'Garage', 'Hotel', 'Laundry', 'Brewery', 'School', 'Surgery', 'Bakery', 'Leisure Centre', 'Care Home'];
const CATEGORIES = ['Leak', 'Low pressure', 'Discoloured water', 'Billing error', 'Meter fault', 'Supply interruption'];

/** Brackenridge Water's year, generated the same every run. */
export function brackenridge(): Water {
  const r = seeded(20261203);
  const asOf = '2026-12-01';
  const ferricPrice = (d: string): number => {
    for (const [since, p] of [['2026-10-01', 268.4], ['2026-08-01', 255.1], ['2026-06-01', 243.6], ['2026-04-01', 229.8], ['2026-02-01', 219.5]] as const) {
      if (d >= since) return p;
    }
    return 212;
  };

  // Purchasing: each item ordered through the year, received in lots; Corrin's PRVs often fail goods-in.
  const purchaseOrders: WPurchaseOrder[] = [];
  const receipts: Receipt[] = [];
  const inspections: WInspection[] = [];
  let po = 7000;
  let rc = 0;
  for (const it of ITEMS) {
    for (let i = 0; i < it.perYear; i++) {
      const orderedOn = addDays('2026-01-06', Math.floor(((i + 0.9) * 325) / it.perYear) - r.int(0, 6));
      const promisedOn = addDays(orderedOn, it.category === 'Meters' ? 21 : 14);
      const unitPrice = it.code === 'IT-401' ? ferricPrice(orderedOn) : round2(it.basePrice * r.uniform(0.98, 1.03));
      const quantity = it.quantity + (it.category === 'Meters' ? 0 : r.int(0, 3) * (it.uom === 'tonne' ? 5 : 1));
      const open = promisedOn > asOf;
      const number = `PO-${++po}`;
      purchaseOrders.push({ po: number, supplier: it.supplier, item: it.code, quantity, unitPrice, orderValue: round2(quantity * unitPrice), orderedOn, promisedOn, open });
      if (open) continue;
      const receivedOn = addDays(promisedOn, r.int(-2, 3));
      const month = receivedOn.slice(2, 4) + receivedOn.slice(5, 7);
      const lot = it.code === 'IT-101' && i === 1 ? BAD_METER_LOT : `${it.lotPrefix}-${month}-${String(r.int(10, 98)).padStart(2, '0')}`;
      const id = `RC-${String(++rc).padStart(5, '0')}`;
      receipts.push({ id, po: number, supplier: it.supplier, item: it.code, lot, quantity, unitPrice, value: round2(quantity * unitPrice), promisedOn, receivedOn });
      const failing = it.code === 'IT-201' ? r.random() < 0.6 : r.random() < 0.04;
      const sampled = it.category === 'Chemicals' ? 1 : Math.min(quantity, it.category === 'Meters' ? 20 : 3);
      inspections.push({
        id: `GI-${String(rc).padStart(5, '0')}`, receipt: id, lot, item: it.code, supplier: it.supplier, inspectedOn: addDays(receivedOn, 1), sampled,
        defects: failing ? Math.max(1, Math.round(sampled * 0.4)) : 0, result: failing ? 'fail' : 'pass',
      });
    }
  }
  // The bad lot passed goods-in: its fault shows only in service.
  const badInspection = inspections.find((i) => i.lot === BAD_METER_LOT)!;
  Object.assign(badInspection, { result: 'pass', defects: 0 });

  const notices: Notice[] = [
    { number: 'DN-26001', lot: inspections.find((i) => i.item === 'IT-201' && i.result === 'fail')!.lot, item: 'IT-201', supplier: 'SUP-03', raisedOn: '2026-03-12', severity: 'major', open: false, description: 'Valve seat leaking at test pressure' },
    { number: 'DN-26002', lot: receipts.find((x) => x.item === 'IT-501')!.lot, item: 'IT-501', supplier: 'SUP-06', raisedOn: '2026-04-20', severity: 'minor', open: false, description: 'Coating damaged in transit' },
    { number: 'DN-26003', lot: inspections.filter((i) => i.item === 'IT-201' && i.result === 'fail')[1]!.lot, item: 'IT-201', supplier: 'SUP-03', raisedOn: '2026-07-02', severity: 'major', open: false, description: 'Pilot spring out of tolerance' },
    { number: 'DN-26004', lot: receipts.find((x) => x.item === 'IT-301')!.lot, item: 'IT-301', supplier: 'SUP-04', raisedOn: '2026-08-15', severity: 'minor', open: true, description: 'Seal faces scored on two kits' },
    { number: 'DN-26005', lot: BAD_METER_LOT, item: 'IT-101', supplier: 'SUP-01', raisedOn: '2026-11-04', severity: 'critical', open: true, description: 'Meters register 12 to 18 per cent above true flow' },
  ];

  // Assets and their work: planned maintenance and reactive repairs, the reactive ones done by contractors.
  const kinds: [string, string, string][] = [['Pump', 'TP-80 duty pump', 'SUP-04'], ['Pressure reducing valve', 'PRV-150', 'SUP-03'], ['Gate valve', 'GV-100', 'SUP-03'], ['Dosing pump', 'DP-12 dosing pump', 'SUP-04'], ['Kiosk', 'Control kiosk', 'SUP-08']];
  const assets: Asset[] = [];
  for (const s of SITES) {
    const count = s.kind === 'Treatment works' ? 28 : s.kind === 'Pumping station' ? 16 : 8;
    for (let i = 0; i < count; i++) {
      const [kind, model, manufacturer] = kinds[(i + s.code.length) % kinds.length]!;
      assets.push({ id: `${s.code}-${String(i + 1).padStart(3, '0')}`, site: s.code, kind, model, manufacturer, installedOn: addDays('2004-01-01', r.int(0, 7800)), critical: kind === 'Pump' || r.random() < 0.15 });
    }
  }
  const workOrders: WorkOrder[] = [];
  const jobs: Job[] = [];
  let wo = 0;
  let job = 0;
  const contractorFor = (kind: string): string => (kind === 'Kiosk' ? 'SUP-08' : kind === 'Pump' || kind === 'Dosing pump' ? (r.random() < 0.5 ? 'SUP-09' : 'SUP-07') : 'SUP-07');
  for (let day = 0; day < 330; day++) {
    const raisedOn = addDays('2026-01-05', day);
    const n = r.int(3, 6);
    for (let k = 0; k < n; k++) {
      const asset = r.choice(assets);
      const reactive = r.random() < 0.55;
      const priority = reactive ? (r.random() < 0.3 ? 'high' : 'medium') : 'low';
      const dueOn = addDays(raisedOn, priority === 'high' ? 3 : priority === 'medium' ? 10 : 28);
      const number = `WO-${String(++wo).padStart(6, '0')}`;
      let completedOn: string | null = null;
      if (reactive) {
        const contractor = contractorFor(asset.kind);
        // Ryedale finishes later each month from July; the others on time or near it.
        const month = Number(raisedOn.slice(5, 7));
        const late = contractor === 'SUP-07' && month >= 7 ? (month - 6) * 3 + r.int(0, 3) : r.int(-2, 2);
        const targetOn = dueOn;
        const done = addDays(targetOn, late);
        // And since September some of Ryedale's jobs have stalled altogether: still open.
        const stalled = contractor === 'SUP-07' && raisedOn >= '2026-09-01' && r.random() < 0.12;
        completedOn = done <= asOf && !stalled ? done : null;
        jobs.push({ number: `JB-${String(++job).padStart(5, '0')}`, contractor, workOrder: number, raisedOn, targetOn, completedOn, cost: round2((asset.kind === 'Pump' ? 1450 : 620) * r.uniform(0.7, 1.4)) });
      } else {
        const done = addDays(dueOn, r.int(-10, 4));
        completedOn = done <= asOf ? done : null;
      }
      workOrders.push({
        number, asset: asset.id, site: asset.site, kind: reactive ? 'reactive' : 'planned', priority, raisedOn, dueOn, completedOn,
        description: reactive ? `${asset.kind} fault` : `${asset.kind} planned maintenance`,
      });
    }
  }

  // Customers, their premises and meters; the bad lot installed from May, and the complaints that followed.
  const customers: Customer[] = [];
  const premises: Premise[] = [];
  const meters: Meter[] = [];
  for (let i = 0; i < 2400; i++) {
    const business = i % 16 === 0;
    const [town, postcode, area] = TOWNS[i % TOWNS.length]!;
    const account = `10${String(400000 + i * 7)}`;
    const name = business ? `${r.choice(SURNAMES)} ${r.choice(BUSINESSES)} Ltd` : `${r.choice(FIRST)}. ${r.choice(SURNAMES)}`;
    customers.push({ account, name, kind: business ? 'business' : 'domestic', area, since: addDays('1998-01-01', r.int(0, 10000)) });
    const places = business && r.random() < 0.4 ? 2 : 1;
    for (let p = 0; p < places; p++) {
      const id = `PR-${String(premises.length + 1).padStart(6, '0')}`;
      premises.push({ id, account, address: `${r.int(1, 180)} ${r.choice(STREETS)}, ${town}`, postcode: `${postcode} ${r.int(1, 9)}${r.choice(['A', 'B', 'D', 'E', 'F', 'G'])}${r.choice(['H', 'J', 'L', 'N', 'P', 'Q'])}`, zone: area === 'North' ? 'HMT' : 'CBT' });
    }
  }
  // The register of meter batches: every batch since 2019 (older ones bought before goods-in was kept here), and this year's.
  const meterLots: MeterLot[] = [];
  for (let year = 2019; year <= 2025; year++) {
    for (const [code, supplier, prefix] of [['IT-101', 'SUP-01', 'BM'], ['IT-102', 'SUP-02', 'LM']] as const) {
      for (let q = 0; q < 4; q++) {
        const receivedOn = addDays(`${year}-01-10`, q * 91 + r.int(0, 20));
        meterLots.push({ lot: `${prefix}-${String(year).slice(2)}${receivedOn.slice(5, 7)}-${String(r.int(10, 98)).padStart(2, '0')}`, item: code, supplier, receivedOn, quantity: 420 });
      }
    }
  }
  for (const x of receipts.filter((y) => y.item === 'IT-101' || y.item === 'IT-102')) meterLots.push({ lot: x.lot, item: x.item, supplier: x.supplier, receivedOn: x.receivedOn, quantity: x.quantity });
  const bad = meterLots.find((x) => x.lot === BAD_METER_LOT)!;
  const older = meterLots.filter((x) => x.receivedOn < '2026-01-01');
  const recent = meterLots.filter((x) => x.receivedOn >= '2026-01-01' && x.lot !== BAD_METER_LOT && x.receivedOn <= addDays(asOf, -30));
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
  premises.forEach((p, i) => {
    // About one premise in six has the bad batch's meter (fitted since it arrived); some have this year's other batches; most older ones.
    const lot = i % 6 === 2 ? bad : i % 6 === 4 && recent.length > 0 ? r.choice(recent) : r.choice(older);
    const installedOn = addDays(lot.receivedOn, r.int(10, Math.max(11, Math.min(330, days(lot.receivedOn, asOf) - 1))));
    meters.push({ serial: `${lot.item === 'IT-101' ? 'BR' : 'LG'}${String(500000 + i * 3)}`, item: lot.item, lot: lot.lot, premise: p.id, installedOn, smart: true });
  });
  const premiseOf = new Map(premises.map((p) => [p.id, p]));
  const complaints: Complaint[] = [];
  let cm = 0;
  for (const m of meters) {
    const p = premiseOf.get(m.premise)!;
    const fromBad = m.lot === BAD_METER_LOT;
    // High bills from the bad lot's meters, after they were fitted; everyone else complains now and then.
    if (fromBad && r.random() < 0.3) {
      const raisedOn = addDays(m.installedOn, r.int(35, 120));
      if (raisedOn <= asOf) complaints.push({ number: `CM-${String(++cm).padStart(5, '0')}`, account: p.account, meter: m.serial, raisedOn, category: HIGH_BILL, resolved: r.random() < 0.3, compensation: r.random() < 0.5 ? 30 : 0 });
    }
    if (r.random() < 0.12) {
      const raisedOn = addDays('2026-01-03', r.int(0, 330));
      const category = r.random() < 0.06 ? HIGH_BILL : r.choice(CATEGORIES);
      complaints.push({ number: `CM-${String(++cm).padStart(5, '0')}`, account: p.account, meter: m.serial, raisedOn, category, resolved: r.random() < 0.8, compensation: category === 'Supply interruption' ? 40 : 0 });
    }
  }
  complaints.sort((a, b) => a.raisedOn.localeCompare(b.raisedOn));
  complaints.forEach((c, i) => { c.number = `CM-${String(i + 1).padStart(5, '0')}`; });

  return {
    asOf, suppliers: SUPPLIERS, items: ITEMS, purchaseOrders, receipts, inspections, notices,
    sites: SITES, assets, workOrders, jobs, customers, premises, meterLots, meters, complaints,
  };
}
