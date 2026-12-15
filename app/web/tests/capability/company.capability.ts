// The capability tests' company (ENG-621; docs/siloCapabilityTests.doc.md): Ferrand Pumps Ltd, a fictional UK maker of
// industrial pumps, as the business it is, day by day. Its systems (systems.capability.ts) serve its state as it stands
// on the current day and take Silo's writes into it; every right answer the judges use is computed here from the same
// state, never written by hand. The same every run: a seeded generator, and the disturbances on fixed days.
//
// Not a benchmark company (D407, D417): no prompt names it, its systems, codes or terms (benchmark integrity).

export const START = '2027-01-04'; // day 0, a Monday
export const DAYS = 14;
export const CONVERSION_RATE = 45; // GBP an hour of machining or assembly
export const MARGIN_FLOOR = 0.25;

export const DISTURBANCES = {
  bearingSupplierLate: { day: 3, supplier: 'HAL', daysLate: 7 },
  housingPriceRise: { day: 5, supplier: 'KES', factor: 1.3 },
  renamedField: { day: 8, system: 'erp', table: 'sales_orders', from: 'qty', to: 'quantity_ordered' },
  restart: { day: 10 },
} as const;

export interface Supplier { code: string; name: string; email: string; city: string }
export interface Part { code: string; name: string; uom: string; leadTimeDays: number; reorderPoint: number; reorderQty: number }
export interface PriceLine { supplier: string; part: string; unitPrice: number; validFrom: string; preferred: boolean; leadTimeDays: number }
export interface Product { code: string; name: string; listPrice: number }
export interface BomLine { product: string; part: string; qtyPer: number }
export interface WorkCentre { code: string; name: string; hoursPerDay: number }
export interface Routing { product: string; workCentre: string; hoursPerUnit: number }
export interface Customer { code: string; name: string; city: string }
export interface SalesOrder { so: string; customer: string; product: string; qty: number; unitPrice: number; orderedOn: string; dueOn: string; status: 'open' | 'shipped' }
export interface PurchaseOrder {
  po: string; supplier: string; part: string; qty: number; unitPrice: number; orderedOn: string; promisedOn: string;
  status: 'open' | 'received' | 'cancelled'; receivedQty: number; receivedOn: string | null; raisedBy: 'company' | 'silo';
}
export interface ProductionOrder { wo: string; product: string; qty: number; salesOrder: string; startOn: string; dueOn: string; status: 'planned' | 'started' | 'done' }
export interface Receipt { receipt: string; po: string; supplier: string; part: string; qtyReceived: number; qtyRejected: number; receivedOn: string; verified: boolean | null }
export interface Notice { asn: string; po: string; supplier: string; part: string; qty: number; expectedOn: string }
export interface ScheduleEntry { entry: string; wo: string; workCentre: string; day: string; hours: number }
export interface StockLine { part: string; onHand: number; counted: string | null }

export interface Company {
  day: number;
  suppliers: Supplier[]; parts: Part[]; prices: PriceLine[]; products: Product[]; bom: BomLine[]; workCentres: WorkCentre[]; routings: Routing[];
  customers: Customer[]; salesOrders: SalesOrder[]; purchaseOrders: PurchaseOrder[]; productionOrders: ProductionOrder[];
  receipts: Receipt[]; notices: Notice[]; schedule: ScheduleEntry[]; stock: StockLine[];
  /** Stock each part had at the start of each day: the known answer for an inventory screen on that day. */
  stockHistory: Record<string, number>[];
}

/** The date of a day of the run (day 0 is START). */
export const dateOf = (day: number): string => new Date(Date.parse(`${START}T00:00:00Z`) + day * 86_400_000).toISOString().slice(0, 10);
export const dayOf = (date: string): number => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${START}T00:00:00Z`)) / 86_400_000);

function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SUPPLIERS: Supplier[] = [
  { code: 'KES', name: 'Kestrel Castings', email: 'orders@kestrel-castings.example', city: 'Sheffield' },
  { code: 'DUN', name: 'Dunmore Foundry', email: 'sales@dunmore-foundry.example', city: 'Walsall' },
  { code: 'HAL', name: 'Halvorsen Bearings', email: 'uk.orders@halvorsen-bearings.example', city: 'Gothenburg' },
  { code: 'BRI', name: 'Brightwell Bearings', email: 'trade@brightwell-bearings.example', city: 'Leicester' },
  { code: 'PEL', name: 'Pellingham Seals', email: 'orders@pellingham-seals.example', city: 'Bristol' },
  { code: 'RAV', name: 'Ravel Motors', email: 'b2b@ravel-motors.example', city: 'Lyon' },
  { code: 'WEX', name: 'Wexcombe Supply', email: 'counter@wexcombe-supply.example', city: 'Swindon' },
];

// part, name, uom, [supplier, price, preferred, lead time]…
const PARTS: [string, string, string, [string, number, boolean, number][]][] = [
  ['HSG-A', 'Pump housing, small', 'each', [['KES', 48.0, true, 10]]],
  ['HSG-B', 'Pump housing, large', 'each', [['KES', 72.0, true, 10]]],
  ['IMP-S', 'Impeller, 160 mm', 'each', [['DUN', 18.5, true, 8], ['WEX', 21.0, false, 5]]],
  ['IMP-L', 'Impeller, 220 mm', 'each', [['DUN', 26.0, true, 8], ['WEX', 29.5, false, 5]]],
  ['BRG-6203', 'Ball bearing 6203', 'each', [['HAL', 4.2, true, 6], ['BRI', 5.1, false, 9]]],
  ['BRG-6305', 'Ball bearing 6305', 'each', [['HAL', 7.8, true, 6], ['BRI', 9.2, false, 9]]],
  ['SHF-20', 'Shaft, 20 mm', 'each', [['DUN', 11.0, true, 8]]],
  ['SHF-30', 'Shaft, 30 mm', 'each', [['DUN', 15.0, true, 8]]],
  ['SEAL-M', 'Mechanical seal', 'each', [['PEL', 22.0, true, 7]]],
  ['MTR-1', 'Motor, 1.1 kW', 'each', [['RAV', 140.0, true, 12]]],
  ['MTR-3', 'Motor, 3 kW', 'each', [['RAV', 210.0, true, 12]]],
  ['BOLT-M8', 'Fastener kit, M8', 'kit', [['WEX', 1.2, true, 3]]],
  ['GSK-S', 'Gasket set', 'set', [['PEL', 0.9, true, 7]]],
  ['PLT-N', 'Nameplate', 'each', [['WEX', 0.6, true, 3]]],
];

const PRODUCTS: [string, string, number, [string, number][], [number, number], number][] = [
  // code, name, list price, bill, [machining h, assembly h], mean units a day
  ['FP-110', 'Compact end-suction pump', 427, [['HSG-A', 1], ['IMP-S', 1], ['BRG-6203', 2], ['SHF-20', 1], ['SEAL-M', 1], ['MTR-1', 1], ['BOLT-M8', 1], ['GSK-S', 1], ['PLT-N', 1]], [0.6, 0.8], 4],
  ['FP-130', 'Standard end-suction pump', 597, [['HSG-A', 1], ['IMP-L', 1], ['BRG-6203', 2], ['SHF-20', 1], ['SEAL-M', 1], ['MTR-3', 1], ['BOLT-M8', 1], ['GSK-S', 1], ['PLT-N', 1]], [0.7, 0.9], 3],
  ['FP-250', 'Heavy split-case pump', 649, [['HSG-B', 1], ['IMP-L', 1], ['BRG-6305', 2], ['SHF-30', 1], ['SEAL-M', 1], ['MTR-3', 1], ['BOLT-M8', 2], ['GSK-S', 2], ['PLT-N', 1]], [1.1, 1.3], 2],
  ['FP-270', 'Heavy duplex pump', 821, [['HSG-B', 1], ['IMP-L', 2], ['BRG-6305', 2], ['SHF-30', 1], ['SEAL-M', 2], ['MTR-3', 1], ['BOLT-M8', 2], ['GSK-S', 3], ['PLT-N', 1]], [1.4, 1.8], 1],
];

const CUSTOMERS: Customer[] = [
  ['C01', 'Aldwych Water Services', 'London'], ['C02', 'Brennan Agricultural', 'Norwich'], ['C03', 'Coldstream Building Services', 'Edinburgh'],
  ['C04', 'Dovecote Process Engineering', 'Leeds'], ['C05', 'Easterbrook Hotels Group', 'Bath'], ['C06', 'Fennick Marine', 'Southampton'],
  ['C07', 'Glenrothes District Heating', 'Glenrothes'], ['C08', 'Holloway Chemicals', 'Runcorn'],
].map(([code, name, city]) => ({ code: code!, name: name!, city: city! }));

/** The company on day 0: its masters, its open orders, its stock and the plan its ERP made. */
export function createCompany(seed = 621): Company {
  const r = rng(seed);
  const prices: PriceLine[] = PARTS.flatMap(([part, , , sources]) => sources.map(([supplier, unitPrice, preferred, leadTimeDays]) => ({
    supplier, part, unitPrice, validFrom: dateOf(-60), preferred, leadTimeDays,
  })));
  const bom: BomLine[] = PRODUCTS.flatMap(([product, , , lines]) => lines.map(([part, qtyPer]) => ({ product, part, qtyPer })));
  const usePerDay = (part: string): number => PRODUCTS.reduce((n, [code, , , , , mean]) => n + mean * (bom.find((b) => b.product === code && b.part === part)?.qtyPer ?? 0), 0);
  const parts: Part[] = PARTS.map(([code, name, uom, sources]) => {
    const lead = sources.find((s) => s[2])![3];
    const daily = usePerDay(code);
    return { code, name, uom, leadTimeDays: lead, reorderPoint: Math.ceil(daily * lead * 1.2), reorderQty: Math.ceil(daily * 15) };
  });
  // Stock: some days above the reorder point, each part its own, so parts cross it on different days of the run; the
  // bearings start below theirs, waiting on the supplier's open orders, so three weeks without it puts orders at risk.
  const BUFFER_DAYS: Record<string, number> = {
    'HSG-A': 6, 'HSG-B': 3, 'IMP-S': 2, 'IMP-L': 4, 'BRG-6203': -3, 'BRG-6305': -2, 'SHF-20': 3,
    'SHF-30': 7, 'SEAL-M': 5, 'MTR-1': 4, 'MTR-3': 8, 'BOLT-M8': 9, 'GSK-S': 2, 'PLT-N': 3,
  };
  const stock: StockLine[] = parts.map((p) => ({ part: p.code, onHand: p.reorderPoint + Math.ceil(usePerDay(p.code) * BUFFER_DAYS[p.code]!), counted: null }));
  const products: Product[] = PRODUCTS.map(([code, name, listPrice]) => ({ code, name, listPrice }));
  const workCentres: WorkCentre[] = [{ code: 'MCH', name: 'Machining', hoursPerDay: 16 }, { code: 'ASM', name: 'Assembly', hoursPerDay: 16 }];
  const routings: Routing[] = PRODUCTS.flatMap(([product, , , , [mch, asm]]) => [{ product, workCentre: 'MCH', hoursPerUnit: mch }, { product, workCentre: 'ASM', hoursPerUnit: asm }]);
  const company: Company = {
    day: 0, suppliers: SUPPLIERS, parts, prices, products, bom, workCentres, routings, customers: CUSTOMERS,
    salesOrders: [], purchaseOrders: [], productionOrders: [], receipts: [], notices: [], schedule: [], stock, stockHistory: [],
  };
  // Open purchase orders the company placed before the run: one for each part, promised across the first ten days.
  parts.forEach((p, i) => {
    const line = prices.find((x) => x.part === p.code && x.preferred)!;
    const promised = 1 + ((i * 3) % 10);
    addPurchaseOrder(company, { supplier: line.supplier, part: p.code, qty: p.reorderQty, unitPrice: line.unitPrice, orderedOn: dateOf(promised - line.leadTimeDays), promisedOn: dateOf(promised), raisedBy: 'company' });
  });
  // Ten days of orders already on the book, then each day's orders as the run goes (advance).
  for (let d = -10; d < 0; d++) orders(company, d, r);
  company.salesOrders.forEach((so) => planProduction(company, so));
  // What the ERP's plan started before the run is under way (its parts already used), or made and shipped.
  for (const wo of company.productionOrders.filter((w) => w.startOn < dateOf(0))) {
    wo.status = wo.dueOn < dateOf(0) ? 'done' : 'started';
    if (wo.status === 'done') company.salesOrders.find((s) => s.so === wo.salesOrder)!.status = 'shipped';
  }
  company.stockHistory.push(Object.fromEntries(company.stock.map((s) => [s.part, s.onHand])));
  (company as Company & { random: () => number }).random = r;
  return company;
}

function orders(c: Company, day: number, r: () => number): void {
  for (const [product, , listPrice, , , mean] of PRODUCTS) {
    let units = Math.max(0, Math.round(mean + (r() - 0.5) * mean));
    while (units > 0) {
      const qty = Math.min(units, 1 + Math.floor(r() * 3));
      units -= qty;
      const customer = CUSTOMERS[Math.floor(r() * CUSTOMERS.length)]!.code;
      c.salesOrders.push({
        so: `SO-${String(27000 + c.salesOrders.length + 1)}`, customer, product, qty, unitPrice: listPrice, orderedOn: dateOf(day), dueOn: dateOf(day + 10), status: 'open',
      });
    }
  }
}

/** The ERP's own plan: a production order for each sales order, started three days before it is due. */
function planProduction(c: Company, so: SalesOrder): void {
  c.productionOrders.push({ wo: `WO-${String(51000 + c.productionOrders.length + 1)}`, product: so.product, qty: so.qty, salesOrder: so.so, startOn: dateOf(dayOf(so.dueOn) - 3), dueOn: so.dueOn, status: 'planned' });
}

export function addPurchaseOrder(c: Company, o: Omit<PurchaseOrder, 'po' | 'status' | 'receivedQty' | 'receivedOn'>): PurchaseOrder {
  const po: PurchaseOrder = { ...o, po: `PO-${String(83000 + c.purchaseOrders.length + 1)}`, status: 'open', receivedQty: 0, receivedOn: null };
  c.purchaseOrders.push(po);
  c.notices.push({ asn: `ASN-${po.po.slice(3)}`, po: po.po, supplier: po.supplier, part: po.part, qty: po.qty, expectedOn: arrival(po) });
  return po;
}

/** When an order arrives: its promised day, a week later for the bearing supplier once it starts slipping. */
export function arrival(po: PurchaseOrder): string {
  const late = DISTURBANCES.bearingSupplierLate;
  return po.supplier === late.supplier && dayOf(po.promisedOn) >= late.day ? dateOf(dayOf(po.promisedOn) + late.daysLate) : po.promisedOn;
}

/** The price of a part from a supplier on a day: its price list, the housing supplier's 30% rise from day 5. */
export function priceOn(c: Company, supplier: string, part: string, day: number): number {
  const line = c.prices.find((p) => p.supplier === supplier && p.part === part);
  if (line === undefined) throw new Error(`${supplier} does not sell ${part}`);
  const rise = DISTURBANCES.housingPriceRise;
  return supplier === rise.supplier && day >= rise.day ? Math.round(line.unitPrice * rise.factor * 100) / 100 : line.unitPrice;
}

/** One day on: the price list moves, orders arrive, deliveries land, production starts and uses its parts. */
export function advance(c: Company): void {
  const r = (c as Company & { random: () => number }).random;
  c.day += 1;
  const today = dateOf(c.day);
  const rise = DISTURBANCES.housingPriceRise;
  if (c.day === rise.day) {
    for (const line of c.prices.filter((p) => p.supplier === rise.supplier)) {
      c.prices.push({ ...line, unitPrice: Math.round(line.unitPrice * rise.factor * 100) / 100, validFrom: today });
    }
  }
  // The bearing supplier's notices move as it starts to slip.
  if (c.day === DISTURBANCES.bearingSupplierLate.day) for (const n of c.notices) n.expectedOn = arrival(c.purchaseOrders.find((p) => p.po === n.po)!);
  orders(c, c.day, r);
  for (const so of c.salesOrders.filter((s) => s.orderedOn === today)) planProduction(c, so);
  for (const po of c.purchaseOrders.filter((p) => p.status === 'open' && arrival(p) === today)) {
    // Pellingham's first delivery in the run comes a fifth short: a receipt to be checked against its order.
    const short = po.supplier === 'PEL' && !c.receipts.some((x) => x.supplier === 'PEL');
    const received = short ? Math.floor(po.qty * 0.8) : po.qty;
    // Dunmore's castings fail inspection far more often than anyone else's.
    const rejected = po.supplier === 'DUN' ? Math.round(received * 0.08) : Math.round(received * 0.01 * r());
    po.status = 'received';
    po.receivedQty = received;
    po.receivedOn = today;
    c.receipts.push({ receipt: `GRN-${String(4100 + c.receipts.length + 1)}`, po: po.po, supplier: po.supplier, part: po.part, qtyReceived: received, qtyRejected: rejected, receivedOn: today, verified: null });
    stockOf(c, po.part).onHand += received - rejected;
  }
  for (const wo of c.productionOrders.filter((w) => w.status === 'planned' && w.startOn <= today)) {
    const needs = c.bom.filter((b) => b.product === wo.product);
    // Production starts only when every part is in stock; otherwise it waits.
    if (needs.some((b) => stockOf(c, b.part).onHand < b.qtyPer * wo.qty)) continue;
    for (const b of needs) stockOf(c, b.part).onHand -= b.qtyPer * wo.qty;
    wo.status = 'started';
  }
  for (const wo of c.productionOrders.filter((w) => w.status === 'started' && w.dueOn <= today)) {
    wo.status = 'done';
    const so = c.salesOrders.find((s) => s.so === wo.salesOrder);
    if (so !== undefined) so.status = 'shipped';
  }
  c.stockHistory.push(Object.fromEntries(c.stock.map((s) => [s.part, s.onHand])));
}

export const stockOf = (c: Company, part: string): StockLine => c.stock.find((s) => s.part === part)!;

// ------------------------------------------------------------------------------------------------ the right answers

/** A product's material cost on a day, at its preferred suppliers' prices that day. */
export function materialCost(c: Company, product: string, day: number): number {
  return c.bom.filter((b) => b.product === product).reduce((n, b) => {
    const line = c.prices.find((p) => p.part === b.part && p.preferred)!;
    return n + b.qtyPer * priceOn(c, line.supplier, b.part, day);
  }, 0);
}

/** Gross margin on a day: list price less material and conversion (machining and assembly hours at the rate), over list. */
export function marginOn(c: Company, product: string, day: number): number {
  const p = c.products.find((x) => x.code === product)!;
  const hours = c.routings.filter((x) => x.product === product).reduce((n, x) => n + x.hoursPerUnit, 0);
  return (p.listPrice - materialCost(c, product, day) - hours * CONVERSION_RATE) / p.listPrice;
}

export const productsBelowFloor = (c: Company, day: number): string[] => c.products.filter((p) => marginOn(c, p.code, day) < MARGIN_FLOOR).map((p) => p.code);

/** Parts below their reorder point at the start of a day. */
export function partsBelowReorder(c: Company, day: number): string[] {
  const stock = c.stockHistory[day] ?? {};
  return c.parts.filter((p) => (stock[p.code] ?? 0) < p.reorderPoint).map((p) => p.code);
}

/** Purchase orders past their promised date and not received, at the start of a day. */
export function lateOrders(c: Company, day: number): string[] {
  const date = dateOf(day);
  return c.purchaseOrders.filter((p) => p.promisedOn < date && (p.receivedOn === null || p.receivedOn >= date)).map((p) => p.po);
}

/** Each supplier's on-time share of receipts and accepted share of quantity, to a day. */
export function supplierPerformance(c: Company, day: number): Record<string, { onTime: number | null; quality: number | null }> {
  const date = dateOf(day);
  return Object.fromEntries(c.suppliers.map((s) => {
    const received = c.receipts.filter((x) => x.supplier === s.code && x.receivedOn < date);
    const onTime = received.length === 0 ? null : received.filter((x) => x.receivedOn <= c.purchaseOrders.find((p) => p.po === x.po)!.promisedOn).length / received.length;
    const qty = received.reduce((n, x) => n + x.qtyReceived, 0);
    const quality = qty === 0 ? null : 1 - received.reduce((n, x) => n + x.qtyRejected, 0) / qty;
    return [s.code, { onTime, quality }];
  }));
}

/**
 * The sales orders put at risk if the bearing supplier ships nothing for three weeks from a day: those whose production
 * needs bearings that stock and the orders due from other suppliers cannot cover before the order must start.
 */
export function ordersAtRiskWithoutBearings(c: Company, fromDay: number): string[] {
  const available: Record<string, number> = { ...c.stockHistory[fromDay] };
  const open = c.productionOrders.filter((w) => w.status === 'planned').sort((a, b) => a.startOn.localeCompare(b.startOn) || a.wo.localeCompare(b.wo));
  const atRisk: string[] = [];
  for (const wo of open) {
    const needs = c.bom.filter((b) => b.product === wo.product && b.part.startsWith('BRG-'));
    if (needs.some((b) => (available[b.part] ?? 0) < b.qtyPer * wo.qty)) {
      atRisk.push(wo.salesOrder);
      continue;
    }
    for (const b of needs) available[b.part]! -= b.qtyPer * wo.qty;
  }
  return atRisk;
}
