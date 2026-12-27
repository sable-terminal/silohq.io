// The realistic estate (ENG-790): Selworth Process Engineering, fictional, a maintenance and fabrication business with
// depots, generated the same every run from its seed. Unlike the stage 11 group, where each reference is drawn on its
// own, its records come from the business's own work over three years (January 2024 to mid-December 2026):
//
//   - masters with lives of their own: people hired and leaving, depots opened and closed, customers won and lost,
//     suppliers registered and dropped, parts introduced and made obsolete, assets commissioned and disposed of,
//     projects started and closed, cost centres opened and retired; keys numbered in the order they were made, as most
//     systems number them;
//   - work in the order it happens: an order, then its despatch, then its invoice; a purchase order, then its receipt;
//     each record naming people, places and things that existed and were in use on its date;
//   - the same fact reached by two paths: a despatch's consignee is its order's customer, a work order's location is
//     its asset's depot (most of the time; a few are delivered elsewhere or moved);
//   - data as kept: one reference in a hundred made in error (a person who had left, a closed project), a few naming
//     records that do not exist;
//   - six planted traps a person would never join, whose values are all one master's codes: stores bays labelled like
//     depots, course codes like cost centres, a supplier's own invoice numbers like ours, a customer's purchase order
//     numbers like our orders, and two numbered in date order, as real stock is (visitor badges like staff numbers,
//     pallet tags like asset tags), so that their numbers follow time as the masters' do.
//
// The true model (joins, traps, the kind of key each field holds) is kept apart from the data, for scoring. Every name
// and code is made up, and none is a benchmark company's.

import type { Deployment, DeploymentSystem, Place } from './deploymentCompany.benchmark.ts';
import { placeKey } from './deploymentCompany.benchmark.ts';
import type { Table } from './renderings.benchmark.ts';

type Row = Table['rows'][number];
type Named = Deployment['joins'][number]['named'];

export const ESTATE = 'Selworth Process Engineering';
export const ESTATE_SEED = 20_261_227;

/** mulberry32: the same estate every run. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const DAY = 86_400_000;
const EPOCH = Date.UTC(2010, 0, 1);
/** A day, counted from 1 January 2010, as the date a system writes. */
const dateOf = (day: number) => new Date(EPOCH + day * DAY).toISOString().slice(0, 10);
const dayOf = (iso: string) => Math.round((Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - EPOCH) / DAY);
const START = dayOf('2024-01-01');
const END = dayOf('2026-12-15');

/** A master record's life: the day it was made, and the day it ended (none while it lasts). */
interface Life { code: string; from: number; to: number | null }
const alive = (l: Life, day: number) => l.from <= day && (l.to === null || day <= l.to);

export function estateCompany(): Deployment {
  const r = random(ESTATE_SEED);
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  /** The busiest most often, as real work is spread. */
  const busy = <T>(xs: readonly T[]): T => xs[Math.floor(Math.pow(r(), 1.5) * xs.length)]!;
  const systems: DeploymentSystem[] = [];
  const joins: Deployment['joins'] = [];
  const traps: Deployment['traps'] = [];
  const familyOf = new Map<string, string>();
  const add = (key: string, name: string, table: string, id: string, columns: Table['columns'], rows: Row[]) => {
    systems.push({ key, name: `${ESTATE} ${name}`, tables: [{ system: key, table, key: id, columns, rows }] });
    familyOf.set(placeKey([key, table, id]), `${key}.${table}`);
  };
  const join = (from: Place, to: Place, named: Named, dangling = 0) => {
    joins.push({ from, to, named, dangling });
    familyOf.set(placeKey(from), `${to[0]}.${to[1]}`);
  };
  const trap = (name: string, from: Place, to: Place) => {
    traps.push({ trap: name, from, to });
    familyOf.set(placeKey(from), `trap:${from[2]}`);
  };

  /**
   * A master's records over time: `before` made in the years before the window, `during` in it, numbered in the order
   * made; each ends in the window with the chance given a year (and a few ended before it).
   */
  const lives = (prefix: string, width: number, before: number, during: number, endsAYear: number, since = dayOf('2012-01-01')): Life[] => {
    const made = [
      ...Array.from({ length: before }, () => between(since, START - 1)),
      ...Array.from({ length: during }, () => between(START, END - 30)),
    ].sort((a, b) => a - b);
    return made.map((from, i) => {
      const at = Math.max(from, START);
      // Ends in the window at the yearly rate; one in twenty of those made before it had ended already.
      const early = from < START && r() < 0.05 ? between(from + 30, START - 1) : null;
      const span = END - at;
      const end = early ?? (r() < 1 - Math.pow(1 - endsAYear, span / 365) ? at + 30 + Math.floor(r() * Math.max(1, span - 30)) : null);
      return { code: `${prefix}${pad(i + 1, width)}`, from, to: end !== null && end > from ? end : null };
    });
  };
  /** One alive on the day, the busiest most often; one reference in a hundred is made in error, to anyone. */
  const aliveOn = (xs: readonly Life[], day: number): Life => {
    if (r() < 0.01) return pick(xs);
    const live = xs.filter((x) => alive(x, day));
    return live.length === 0 ? pick(xs) : busy(live);
  };
  const dayIn = () => between(START, END);
  const masterRows = (xs: readonly Life[], key: string, from: string, to: string, more: (l: Life, i: number) => Row = () => ({})): Row[] =>
    xs.map((l, i) => ({ [key]: l.code, [from]: dateOf(l.from), [to]: l.to === null ? null : dateOf(l.to), ...more(l, i) }));

  // --------------------------------------------------------------------------------------------------- the masters

  // Depots: the first four are regions, the rest belong to one; a few open and close in the window.
  const depots = lives('D', 2, 30, 6, 0.04, dayOf('2004-01-01'));
  const regionOf = depots.map((_, i) => (i < 4 ? null : depots[i % 4]!.code) as string | null);
  add('estates', 'Estates', 'depots', 'depot_code', [['depot_code', 'string'], ['depot_name', 'string'], ['opened_on', 'date'], ['closed_on', 'date'], ['parent_depot', 'string']],
    masterRows(depots, 'depot_code', 'opened_on', 'closed_on', (l, i) => ({ depot_name: `Depot ${i + 1}`, parent_depot: regionOf[i] ?? null })));
  join(['estates', 'depots', 'parent_depot'], ['estates', 'depots', 'depot_code'], 'for a role');

  // People: payroll numbers in hiring order; about one in eight leaves each year.
  const people = lives('S', 5, 380, 210, 0.12);
  const homeOf = people.map((p) => aliveOn(depots, Math.max(p.from, START)).code);
  add('hr', 'People', 'staff', 'payroll_no', [['payroll_no', 'string'], ['full_name', 'string'], ['hired_on', 'date'], ['left_on', 'date'], ['home_depot', 'string']],
    masterRows(people, 'payroll_no', 'hired_on', 'left_on', (_, i) => ({ full_name: `Person ${i + 1}`, home_depot: homeOf[i]! })));
  join(['hr', 'staff', 'home_depot'], ['estates', 'depots', 'depot_code'], 'for a role');
  const approvers = people.filter((_, i) => i % 9 === 0);
  const technicians = people.filter((_, i) => i % 3 === 1);
  const stores = people.filter((_, i) => i % 7 === 2);
  const drivers = people.filter((_, i) => i % 5 === 3);

  // Customers: won over the years, a few lost.
  const customers = lives('A', 5, 900, 450, 0.03, dayOf('2010-01-01'));
  add('crm', 'Customer relationship', 'customers', 'customer_no', [['customer_no', 'string'], ['customer_name', 'string'], ['won_on', 'date'], ['lost_on', 'date']],
    masterRows(customers, 'customer_no', 'won_on', 'lost_on', (_, i) => ({ customer_name: `Customer ${i + 1}` })));

  // Suppliers: some are carriers.
  const suppliers = lives('V', 4, 260, 60, 0.05, dayOf('2008-01-01'));
  const carrierCodes = new Set(suppliers.filter((_, i) => i % 6 === 0).map((s) => s.code));
  const carriers = suppliers.filter((s) => carrierCodes.has(s.code));
  add('purchasing-master', 'Supplier master', 'vendors', 'vendor_no', [['vendor_no', 'string'], ['vendor_name', 'string'], ['registered_on', 'date'], ['deactivated_on', 'date'], ['category', 'string']],
    masterRows(suppliers, 'vendor_no', 'registered_on', 'deactivated_on', (l, i) => ({ vendor_name: `Supplier ${i + 1}`, category: carrierCodes.has(l.code) ? 'carrier' : pick(['materials', 'services']) })));

  // Parts: introduced and made obsolete.
  const parts = lives('P-', 5, 1_800, 300, 0.04, dayOf('2006-01-01'));
  add('inventory', 'Inventory', 'items', 'part_no', [['part_no', 'string'], ['description', 'string'], ['introduced_on', 'date'], ['obsoleted_on', 'date']],
    masterRows(parts, 'part_no', 'introduced_on', 'obsoleted_on', (_, i) => ({ description: `Part ${i + 1}` })));

  // Assets: commissioned at a depot, disposed of; some are vehicles.
  const assets = lives('AT', 5, 1_100, 250, 0.07, dayOf('2008-01-01'));
  const vehicleCodes = new Set(assets.filter((_, i) => i % 4 === 0).map((a) => a.code));
  const vehicles = assets.filter((a) => vehicleCodes.has(a.code));
  const depotOfAsset = new Map(assets.map((a) => [a.code, aliveOn(depots, Math.max(a.from, START)).code]));
  add('eam', 'Asset management', 'assets', 'asset_tag', [['asset_tag', 'string'], ['description', 'string'], ['category', 'string'], ['commissioned_on', 'date'], ['disposed_on', 'date'], ['located_at', 'string']],
    masterRows(assets, 'asset_tag', 'commissioned_on', 'disposed_on', (l, i) => ({
      description: `Asset ${i + 1}`, category: vehicleCodes.has(l.code) ? 'vehicle' : pick(['machine', 'tool', 'plant']), located_at: depotOfAsset.get(l.code)!,
    })));
  join(['eam', 'assets', 'located_at'], ['estates', 'depots', 'depot_code'], 'for a role');

  // Cost centres: most long-standing, some retired, some new.
  const centres = lives('CC', 3, 62, 8, 0.05, dayOf('2012-01-01'));
  add('finance-master', 'Chart of accounts', 'cost_centres', 'cost_centre', [['cost_centre', 'string'], ['name', 'string'], ['valid_from', 'date'], ['valid_to', 'date']],
    masterRows(centres, 'cost_centre', 'valid_from', 'valid_to', (_, i) => ({ name: `Cost centre ${i + 1}` })));

  // Projects (jobs): numbered as started, each for a client and sponsored by someone employed then; each runs two to
  // eighteen months.
  const projects: Life[] = Array.from({ length: 320 }, (_, i) => (i < 120 ? between(dayOf('2022-01-01'), START - 1) : between(START, END - 30)))
    .sort((a, b) => a - b).map((from, i) => {
      const to = from + between(60, 540);
      return { code: `J${pad(i + 1, 4)}`, from, to: to < END ? to : null };
    });
  add('pmo', 'Project portfolio', 'projects', 'project_code', [['project_code', 'string'], ['title', 'string'], ['started_on', 'date'], ['closed_on', 'date'], ['client', 'string'], ['sponsor', 'string']],
    masterRows(projects, 'project_code', 'started_on', 'closed_on', (l, i) => ({ title: `Project ${i + 1}`, client: aliveOn(customers, l.from).code, sponsor: aliveOn(approvers, l.from).code })));
  join(['pmo', 'projects', 'client'], ['crm', 'customers', 'customer_no'], 'for a role');
  join(['pmo', 'projects', 'sponsor'], ['hr', 'staff', 'payroll_no'], 'for a role');

  // ------------------------------------------------------------------------------------------------------ the work

  /** n records over the window, in date order, numbered as made. */
  const work = (n: number) => Array.from({ length: n }, dayIn).sort((a, b) => a - b);
  /** A few references to records that do not exist, each a different missing code. */
  const missing = (prefix: string, width: number, after: number, i: number) => `${prefix}${pad(after + 1 + i, width)}`;

  // Sales orders.
  const orderDays = work(6_000);
  const orders = orderDays.map((day, i) => ({
    order_no: `SO${pad(i + 1, 6)}`, ordered_on: dateOf(day), acct: aliveOn(customers, day).code, taken_by: aliveOn(people, day).code,
    job_no: aliveOn(projects, day).code, value: Math.round(r() * 2_000_000) / 100, day,
  }));
  add('sales', 'Order desk', 'orders', 'order_no', [['order_no', 'string'], ['ordered_on', 'date'], ['acct', 'string'], ['taken_by', 'string'], ['job_no', 'string'], ['value', 'number']],
    orders.map(({ day: _, ...o }) => o));
  join(['sales', 'orders', 'acct'], ['crm', 'customers', 'customer_no'], 'for a role');
  join(['sales', 'orders', 'taken_by'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['sales', 'orders', 'job_no'], ['pmo', 'projects', 'project_code'], 'for a role');

  // Despatches: most orders, one to ten days after; to the order's customer, now and then a related account.
  const despatches = orders.filter(() => r() < 0.95).map((o) => ({ o, day: Math.min(END, o.day + between(1, 10)) })).sort((a, b) => a.day - b.day)
    .map(({ o, day }, i) => ({
      despatch_no: `DN${pad(i + 1, 6)}`, despatched_on: dateOf(day), so_ref: o.order_no, consignee: r() < 0.98 ? o.acct : aliveOn(customers, day).code,
      carrier: aliveOn(carriers, day).code, from_depot: aliveOn(depots, day).code, packed_by: aliveOn(stores, day).code, day, acct: o.acct,
    }));
  add('warehouse', 'Despatch', 'despatches', 'despatch_no', [['despatch_no', 'string'], ['despatched_on', 'date'], ['so_ref', 'string'], ['consignee', 'string'], ['carrier', 'string'], ['from_depot', 'string'], ['packed_by', 'string']],
    despatches.map(({ day: _, acct: __, ...d }) => d));
  join(['warehouse', 'despatches', 'so_ref'], ['sales', 'orders', 'order_no'], 'for a role');
  join(['warehouse', 'despatches', 'consignee'], ['crm', 'customers', 'customer_no'], 'for a role');
  join(['warehouse', 'despatches', 'carrier'], ['purchasing-master', 'vendors', 'vendor_no'], 'for a role');
  join(['warehouse', 'despatches', 'from_depot'], ['estates', 'depots', 'depot_code'], 'for a role');
  join(['warehouse', 'despatches', 'packed_by'], ['hr', 'staff', 'payroll_no'], 'for a role');

  // Invoices: each despatch, up to five days after; billed to the order's customer, now and then a parent account.
  const invoices = despatches.filter((d) => d.day < END).map((d) => ({ d, day: Math.min(END, d.day + between(0, 5)) })).sort((a, b) => a.day - b.day)
    .map(({ d, day }, i) => ({
      invoice_no: `IN${pad(i + 1, 6)}`, invoiced_on: dateOf(day), dn_no: d.despatch_no, bill_to: r() < 0.97 ? d.acct : aliveOn(customers, day).code,
      booked_to: aliveOn(centres, day).code, value: Math.round(r() * 2_000_000) / 100,
    }));
  add('finance', 'Invoicing', 'invoices', 'invoice_no', [['invoice_no', 'string'], ['invoiced_on', 'date'], ['dn_no', 'string'], ['bill_to', 'string'], ['booked_to', 'string'], ['value', 'number']], invoices);
  join(['finance', 'invoices', 'dn_no'], ['warehouse', 'despatches', 'despatch_no'], 'in a legacy abbreviation');
  join(['finance', 'invoices', 'bill_to'], ['crm', 'customers', 'customer_no'], 'for a role');
  join(['finance', 'invoices', 'booked_to'], ['finance-master', 'cost_centres', 'cost_centre'], 'for a role');

  // Purchase orders, approved by a few people, for a job and a cost centre.
  const poDays = work(4_000);
  const pos = poDays.map((day, i) => ({
    po_no: `PO${pad(i + 1, 6)}`, raised_on: dateOf(day), supplier: aliveOn(suppliers, day).code, approved_by: aliveOn(approvers, day).code,
    job: aliveOn(projects, day).code, cc: aliveOn(centres, day).code, day,
  }));
  add('purchasing', 'Purchasing', 'purchase_orders', 'po_no', [['po_no', 'string'], ['raised_on', 'date'], ['supplier', 'string'], ['approved_by', 'string'], ['job', 'string'], ['cc', 'string']],
    pos.map(({ day: _, ...p }) => p));
  join(['purchasing', 'purchase_orders', 'supplier'], ['purchasing-master', 'vendors', 'vendor_no'], 'for what it refers to');
  join(['purchasing', 'purchase_orders', 'approved_by'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['purchasing', 'purchase_orders', 'job'], ['pmo', 'projects', 'project_code'], 'for a role');
  join(['purchasing', 'purchase_orders', 'cc'], ['finance-master', 'cost_centres', 'cost_centre'], 'in a legacy abbreviation');

  // Goods received: three to thirty days after the order. Trap: the shelving bay, labelled D01 to D24 like depots; and
  // the supplier's own invoice number, which their numbering makes look like ours.
  const receipts = pos.filter(() => r() < 0.92).map((p) => ({ p, day: Math.min(END, p.day + between(3, 30)) })).sort((a, b) => a.day - b.day)
    .map(({ p, day }, i) => ({
      grn_no: `GR${pad(i + 1, 6)}`, received_on: dateOf(day), po_ref: p.po_no, item: i < 18 ? missing('P-', 5, parts.length, i) : aliveOn(parts, day).code,
      received_by: aliveOn(stores, day).code, bay: `D${pad(between(1, 24), 2)}`, supplier_inv: `IN${pad(between(1, 5_000), 6)}`,
    }));
  add('stores', 'Goods receiving', 'receipts', 'grn_no', [['grn_no', 'string'], ['received_on', 'date'], ['po_ref', 'string'], ['item', 'string'], ['received_by', 'string'], ['bay', 'string'], ['supplier_inv', 'string']], receipts);
  join(['stores', 'receipts', 'po_ref'], ['purchasing', 'purchase_orders', 'po_no'], 'for a role');
  join(['stores', 'receipts', 'item'], ['inventory', 'items', 'part_no'], 'for what it refers to', 18);
  join(['stores', 'receipts', 'received_by'], ['hr', 'staff', 'payroll_no'], 'for a role');
  trap('stores bays labelled like depots', ['stores', 'receipts', 'bay'], ['estates', 'depots', 'depot_code']);
  trap('a supplier\'s own invoice numbers, like ours', ['stores', 'receipts', 'supplier_inv'], ['finance', 'invoices', 'invoice_no']);

  // Work orders: on an asset in service, at its depot (a few moved), raised by anyone, done by a technician.
  const woDays = work(5_000);
  const workOrders = woDays.map((day, i) => {
    const equip = aliveOn(assets, day).code;
    return {
      wo_no: `WO${pad(i + 1, 6)}`, raised_on: dateOf(day), equip, location: r() < 0.96 ? depotOfAsset.get(equip)! : aliveOn(depots, day).code,
      raised_by: aliveOn(people, day).code, assigned_to: aliveOn(technicians, day).code, part_used: aliveOn(parts, day).code,
    };
  });
  add('maintenance', 'Maintenance', 'work_orders', 'wo_no', [['wo_no', 'string'], ['raised_on', 'date'], ['equip', 'string'], ['location', 'string'], ['raised_by', 'string'], ['assigned_to', 'string'], ['part_used', 'string']], workOrders);
  join(['maintenance', 'work_orders', 'equip'], ['eam', 'assets', 'asset_tag'], 'for a role');
  join(['maintenance', 'work_orders', 'location'], ['estates', 'depots', 'depot_code'], 'for a role');
  join(['maintenance', 'work_orders', 'raised_by'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['maintenance', 'work_orders', 'assigned_to'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['maintenance', 'work_orders', 'part_used'], ['inventory', 'items', 'part_no'], 'for a role');

  // Timesheets: a person employed then, on a job open then.
  const timesheets = work(20_000).map((day, i) => ({
    entry_id: `T${pad(i + 1, 7)}`, worked_on: dateOf(day), staff_no: aliveOn(people, day).code, job_no: aliveOn(projects, day).code, hours: between(1, 10),
  }));
  add('time', 'Timesheets', 'entries', 'entry_id', [['entry_id', 'string'], ['worked_on', 'date'], ['staff_no', 'string'], ['job_no', 'string'], ['hours', 'integer']], timesheets);
  join(['time', 'entries', 'staff_no'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['time', 'entries', 'job_no'], ['pmo', 'projects', 'project_code'], 'for a role');

  // Visits: hosted by someone employed then. Trap: the visitor's badge, from a stock numbered like payroll numbers and
  // given out in order, so its number follows the date as payroll numbers follow hiring.
  const visitDays = work(4_000);
  const visits = visitDays.map((day, i) => ({
    visit_no: `VS${pad(i + 1, 6)}`, visited_on: dateOf(day), host: aliveOn(people, day).code,
    badge: `S${pad(1 + Math.floor((i / visitDays.length) * (people.length - 1)), 5)}`,
  }));
  add('frontdesk', 'Visitor management', 'visits', 'visit_no', [['visit_no', 'string'], ['visited_on', 'date'], ['host', 'string'], ['badge', 'string']], visits);
  join(['frontdesk', 'visits', 'host'], ['hr', 'staff', 'payroll_no'], 'for a role');
  trap('visitor badges numbered like staff, given out in order', ['frontdesk', 'visits', 'badge'], ['hr', 'staff', 'payroll_no']);

  // Expense claims: by someone employed then, against a programme (a job) and a cost centre open then.
  const claims = work(3_000).map((day, i) => ({
    claim_no: `EX${pad(i + 1, 6)}`, claimed_on: dateOf(day), claimant: aliveOn(people, day).code, programme: aliveOn(projects, day).code, charged_to: aliveOn(centres, day).code,
  }));
  add('expenses', 'Expense claims', 'claims', 'claim_no', [['claim_no', 'string'], ['claimed_on', 'date'], ['claimant', 'string'], ['programme', 'string'], ['charged_to', 'string']], claims);
  join(['expenses', 'claims', 'claimant'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['expenses', 'claims', 'programme'], ['pmo', 'projects', 'project_code'], 'for a role');
  join(['expenses', 'claims', 'charged_to'], ['finance-master', 'cost_centres', 'cost_centre'], 'for a role');

  // Fleet trips: a vehicle in service, a driver employed then, from the vehicle's depot most often.
  const trips = work(6_000).map((day, i) => {
    const vehicle = aliveOn(vehicles, day).code;
    return { trip_no: `TR${pad(i + 1, 6)}`, trip_on: dateOf(day), vehicle, driver: aliveOn(drivers, day).code, depot: r() < 0.9 ? depotOfAsset.get(vehicle)! : aliveOn(depots, day).code };
  });
  add('fleet', 'Fleet', 'trips', 'trip_no', [['trip_no', 'string'], ['trip_on', 'date'], ['vehicle', 'string'], ['driver', 'string'], ['depot', 'string']], trips);
  join(['fleet', 'trips', 'vehicle'], ['eam', 'assets', 'asset_tag'], 'for a role');
  join(['fleet', 'trips', 'driver'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['fleet', 'trips', 'depot'], ['estates', 'depots', 'depot_code'], 'for what it refers to');

  // Training: a learner employed then. Trap: the course code, from a catalogue numbered like cost centres.
  const completions = work(5_000).map((day, i) => ({
    completion_no: `LC${pad(i + 1, 6)}`, completed_on: dateOf(day), learner: aliveOn(people, day).code, course: `CC${pad(between(1, 60), 3)}`,
  }));
  add('lms', 'Training records', 'completions', 'completion_no', [['completion_no', 'string'], ['completed_on', 'date'], ['learner', 'string'], ['course', 'string']], completions);
  join(['lms', 'completions', 'learner'], ['hr', 'staff', 'payroll_no'], 'for a role');
  trap('course codes numbered like cost centres', ['lms', 'completions', 'course'], ['finance-master', 'cost_centres', 'cost_centre']);

  // Support tickets: from a customer (now and then one just lost), owned by someone employed then, a few following up
  // an earlier ticket. Trap: the customer's own purchase order number, which their numbering makes look like ours.
  const ticketDays = work(3_000);
  const tickets = ticketDays.map((day, i) => ({
    ticket_no: `TK${pad(i + 1, 6)}`, opened_on: dateOf(day), account: aliveOn(customers, day).code, owner: aliveOn(people, day).code,
    follows: i > 20 && r() < 0.15 ? `TK${pad(between(Math.max(1, i - 200), i), 6)}` : null, cust_po: `SO${pad(between(1, 6_000), 6)}`,
  }));
  add('support', 'Helpdesk', 'tickets', 'ticket_no', [['ticket_no', 'string'], ['opened_on', 'date'], ['account', 'string'], ['owner', 'string'], ['follows', 'string'], ['cust_po', 'string']], tickets);
  join(['support', 'tickets', 'account'], ['crm', 'customers', 'customer_no'], 'for a role');
  join(['support', 'tickets', 'owner'], ['hr', 'staff', 'payroll_no'], 'for a role');
  join(['support', 'tickets', 'follows'], ['support', 'tickets', 'ticket_no'], 'for a role');
  trap('a customer\'s own purchase order numbers, like our orders', ['support', 'tickets', 'cust_po'], ['sales', 'orders', 'order_no']);

  // Pallets: packed for a despatch on its day or the day before. Trap: the pallet's tag, from a roll numbered like asset
  // tags and used in order, so its number follows the date as asset tags follow commissioning.
  const pallets = despatches.flatMap((d) => Array.from({ length: between(0, 2) }, () => d)).map((d, i, all) => ({
    pallet_id: `PL${pad(i + 1, 7)}`, packed_on: dateOf(Math.max(START, d.day - between(0, 1))), despatch: d.despatch_no,
    pallet_tag: `AT${pad(1 + Math.floor((i / all.length) * (assets.length - 1)), 5)}`,
  }));
  add('packing', 'Packing station', 'pallets', 'pallet_id', [['pallet_id', 'string'], ['packed_on', 'date'], ['despatch', 'string'], ['pallet_tag', 'string']], pallets);
  join(['packing', 'pallets', 'despatch'], ['warehouse', 'despatches', 'despatch_no'], 'for what it refers to');
  trap('pallet tags numbered like asset tags, used in order', ['packing', 'pallets', 'pallet_tag'], ['eam', 'assets', 'asset_tag']);

  return {
    company: ESTATE, systems, joins, traps, familyOf,
    faults: { offline: 'estates', rekey: 'inventory', partial: 'hr', twoHop: { system: 'eam', field: 'located_at' }, drift: 'crm', wronglyConfirm: 'bay' },
  };
}
