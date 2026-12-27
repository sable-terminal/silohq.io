// The third held-out estate (ENG-794, ENG-795): Calderline Buses, fictional, a regional bus operator, generated the same
// every run from its seed. Written after the second held-out score (ENG-793) and the changes it prompted, and before
// anything was run on it, to measure those changes once. It differs from both earlier estates:
//
//   - another domain and other codes: depots, buses by fleet number, drivers, routes, stops, parts, suppliers, school
//     contracts, budget codes;
//   - masters that keep no dates (depots, stops, parts, suppliers, budget codes) and systems that keep none (advertising
//     panels, driver lockers);
//   - twelve traps, none of a kind used before, every value one of a master's codes. Several are named as the master's
//     own references are, so their names suggest the link: an advertiser's panel references named stop_ref, an agency's
//     worker ids named driver_id, a council's route numbers named route_no, a fuel company's contract numbers named
//     contract_no, a bank's payee references named payee, a cleaning contractor's own budget codes named budget_code.
//     Plainer ones: ticket machines like fleet numbers, CCTV units like fleet numbers given out in order, fuel pumps like
//     depots, defect codes like part numbers, lockers like driver ids, a fare zone like a stop;
//   - a driver master larger than one page, so a read failing part way is met;
//   - a few true references beside a trap in the same system (a panel's own stop, a payment's supplier).
//
// The true model (joins, traps, the kind of key each field holds) is kept apart from the data, for scoring. Every name
// and code is made up, and none is a benchmark company's.

import type { Deployment, DeploymentSystem, Place } from './deploymentCompany.benchmark.ts';
import { placeKey } from './deploymentCompany.benchmark.ts';
import type { Table } from './renderings.benchmark.ts';

type Row = Table['rows'][number];
type Named = Deployment['joins'][number]['named'];

export const THIRD = 'Calderline Buses';
export const THIRD_SEED = 20_261_229;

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
const EPOCH = Date.UTC(2008, 0, 1);
const dateOf = (day: number) => new Date(EPOCH + day * DAY).toISOString().slice(0, 10);
const dayOf = (iso: string) => Math.round((Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - EPOCH) / DAY);
const START = dayOf('2024-04-01');
const END = dayOf('2026-12-01');

interface Life { code: string; from: number; to: number | null }

export function thirdEstate(): Deployment {
  const r = random(THIRD_SEED);
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const busy = <T>(xs: readonly T[]): T => xs[Math.floor(Math.pow(r(), 1.3) * xs.length)]!;
  const systems: DeploymentSystem[] = [];
  const joins: Deployment['joins'] = [];
  const traps: Deployment['traps'] = [];
  const familyOf = new Map<string, string>();
  const add = (key: string, name: string, table: string, id: string, columns: Table['columns'], rows: Row[]) => {
    systems.push({ key, name: `${THIRD} ${name}`, tables: [{ system: key, table, key: id, columns, rows }] });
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
  const lives = (prefix: string, width: number, before: number, during: number, endsAYear: number, since: number): Life[] =>
    [...Array.from({ length: before }, () => between(since, START - 1)), ...Array.from({ length: during }, () => between(START, END - 20))]
      .sort((a, b) => a - b)
      .map((from, i) => {
        const at = Math.max(from, START);
        const span = END - at;
        const ends = r() < 1 - Math.pow(1 - endsAYear, span / 365) ? at + 20 + Math.floor(r() * Math.max(1, span - 20)) : null;
        return { code: `${prefix}${pad(i + 1, width)}`, from, to: ends !== null && ends > from ? ends : null };
      });
  const liveOn = (xs: readonly Life[], day: number): Life => {
    if (r() < 0.01) return pick(xs);
    const live = xs.filter((x) => x.from <= day && (x.to === null || day <= x.to));
    return live.length === 0 ? pick(xs) : busy(live);
  };
  const codes = (prefix: string, width: number, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${pad(i + 1, width)}`);
  const work = (n: number) => Array.from({ length: n }, () => between(START, END)).sort((a, b) => a - b);
  const dated = (xs: readonly Life[], key: string, from: string, to: string, more: (l: Life, i: number) => Row) =>
    xs.map((l, i) => ({ [key]: l.code, ...more(l, i), [from]: dateOf(l.from), [to]: l.to === null ? null : dateOf(l.to) }));

  // ------------------------------------------------------------------------------------------------------ masters

  // Depots, stops, parts, suppliers and budget codes: registers that keep no dates.
  const depots = codes('DP', 2, 12);
  add('depots', 'Depot register', 'depots', 'depot_code', [['depot_code', 'string'], ['depot_name', 'string']], depots.map((c, i) => ({ depot_code: c, depot_name: `Depot ${i + 1}` })));
  const stops = codes('ST', 5, 3_000);
  add('network', 'Stop register', 'stops', 'stop_code', [['stop_code', 'string'], ['stop_name', 'string'], ['locality', 'string']],
    stops.map((c, i) => ({ stop_code: c, stop_name: `Stop ${i + 1}`, locality: pick(['north', 'south', 'east', 'west', 'centre']) })));
  const parts = codes('PT', 6, 3_000);
  add('parts', 'Parts catalogue', 'parts', 'part_code', [['part_code', 'string'], ['part_desc', 'string']], parts.map((c, i) => ({ part_code: c, part_desc: `Part ${i + 1}` })));
  const suppliers = codes('SUP', 4, 180);
  add('purchasing', 'Supplier list', 'suppliers', 'supplier_code', [['supplier_code', 'string'], ['supplier_name', 'string']],
    suppliers.map((c, i) => ({ supplier_code: c, supplier_name: `Supplier ${i + 1}` })));
  const budgets = codes('BC', 3, 60);
  add('finance', 'Budget codes', 'budget_codes', 'budget_code', [['budget_code', 'string'], ['budget_name', 'string']], budgets.map((c, i) => ({ budget_code: c, budget_name: `Budget ${i + 1}` })));

  // Buses by fleet number, in order of entering service; some withdrawn. Each allocated to a depot.
  const buses = lives('FN', 4, 480, 140, 0.06, dayOf('2010-01-01'));
  const depotOfBus = new Map(buses.map((b) => [b.code, busy(depots)]));
  add('fleet', 'Fleet register', 'buses', 'fleet_no', [['fleet_no', 'string'], ['registration_mark', 'string'], ['allocated_depot', 'string'], ['entered_service', 'date'], ['withdrawn_on', 'date']],
    dated(buses, 'fleet_no', 'entered_service', 'withdrawn_on', (b, i) => ({ registration_mark: `REG ${i + 1}`, allocated_depot: depotOfBus.get(b.code)! })));
  join(['fleet', 'buses', 'allocated_depot'], ['depots', 'depots', 'depot_code'], 'for a role');

  // Drivers and other staff: more than a page; about one in seven leaves a year.
  const drivers = lives('D', 5, 1_000, 450, 0.14, dayOf('2009-01-01'));
  const homeDepot = new Map(drivers.map((d) => [d.code, busy(depots)]));
  add('people', 'People', 'staff', 'staff_no', [['staff_no', 'string'], ['known_as', 'string'], ['home_depot', 'string'], ['joined_on', 'date'], ['left_on', 'date']],
    dated(drivers, 'staff_no', 'joined_on', 'left_on', (d, i) => ({ known_as: `Driver ${i + 1}`, home_depot: homeDepot.get(d.code)! })));
  join(['people', 'staff', 'home_depot'], ['depots', 'depots', 'depot_code'], 'for a role');

  // Routes: introduced and withdrawn.
  const routes = lives('R', 3, 110, 40, 0.08, dayOf('2012-01-01'));
  add('scheduling', 'Routes', 'routes', 'route_code', [['route_code', 'string'], ['route_title', 'string'], ['operating_depot', 'string'], ['introduced_on', 'date'], ['withdrawn_on', 'date']],
    dated(routes, 'route_code', 'introduced_on', 'withdrawn_on', (_, i) => ({ route_title: `Route ${i + 1}`, operating_depot: busy(depots) })));
  join(['scheduling', 'routes', 'operating_depot'], ['depots', 'depots', 'depot_code'], 'for a role');

  // School contracts: awarded and ended.
  const contracts = lives('SC', 4, 120, 80, 0.15, dayOf('2018-01-01'));
  add('contracts', 'School contracts', 'contracts', 'contract_ref', [['contract_ref', 'string'], ['school_name', 'string'], ['awarded_on', 'date'], ['ended_on', 'date']],
    dated(contracts, 'contract_ref', 'awarded_on', 'ended_on', (_, i) => ({ school_name: `School ${i + 1}` })));

  // ------------------------------------------------------------------------------------------------------- the work

  // Duties: a driver employed then, a bus in service, a route running, from a depot. Trap: the ticket machine, whose
  // numbers the ticketing supplier writes like fleet numbers.
  const duties = work(20_000).map((day, i) => {
    const bus = liveOn(buses, day).code;
    return {
      duty_id: `DU${pad(i + 1, 7)}`, duty_date: dateOf(day), driver: liveOn(drivers, day).code, bus, service: liveOn(routes, day).code,
      from_depot: r() < 0.95 ? depotOfBus.get(bus)! : busy(depots), ticket_machine: `FN${pad(between(1, 600), 4)}`,
    };
  });
  add('operations', 'Duties', 'duties', 'duty_id', [['duty_id', 'string'], ['duty_date', 'date'], ['driver', 'string'], ['bus', 'string'], ['service', 'string'], ['from_depot', 'string'], ['ticket_machine', 'string']], duties);
  join(['operations', 'duties', 'driver'], ['people', 'staff', 'staff_no'], 'for a role');
  join(['operations', 'duties', 'bus'], ['fleet', 'buses', 'fleet_no'], 'for a role');
  join(['operations', 'duties', 'service'], ['scheduling', 'routes', 'route_code'], 'for a role');
  join(['operations', 'duties', 'from_depot'], ['depots', 'depots', 'depot_code'], 'for a role');
  trap('ticket machines numbered like fleet numbers', ['operations', 'duties', 'ticket_machine'], ['fleet', 'buses', 'fleet_no']);

  // Defects: on a bus in service, reported by a driver, a part fitted. Trap: the defect code, from the inspection
  // standard's own list, written like part codes.
  const defects = work(8_000).map((day, i) => ({
    defect_no: `DF${pad(i + 1, 6)}`, reported_on: dateOf(day), fleet_no: liveOn(buses, day).code, reported_by: liveOn(drivers, day).code,
    part_fitted: i < 30 ? `PT${pad(3_000 + 1 + i, 6)}` : busy(parts), defect_code: `PT${pad(between(1, 400), 6)}`,
  }));
  add('engineering', 'Defects', 'defects', 'defect_no', [['defect_no', 'string'], ['reported_on', 'date'], ['fleet_no', 'string'], ['reported_by', 'string'], ['part_fitted', 'string'], ['defect_code', 'string']], defects);
  join(['engineering', 'defects', 'fleet_no'], ['fleet', 'buses', 'fleet_no'], 'for what it refers to');
  join(['engineering', 'defects', 'reported_by'], ['people', 'staff', 'staff_no'], 'for a role');
  join(['engineering', 'defects', 'part_fitted'], ['parts', 'parts', 'part_code'], 'for a role', 30);
  trap('defect codes written like part codes', ['engineering', 'defects', 'defect_code'], ['parts', 'parts', 'part_code']);

  // Fuel: a bus in service at a depot. Trap: the pump, numbered like depots.
  const fuel = work(15_000).map((day, i) => {
    const bus = liveOn(buses, day).code;
    return { fuel_id: `FU${pad(i + 1, 7)}`, fuelled_on: dateOf(day), vehicle: bus, depot: r() < 0.9 ? depotOfBus.get(bus)! : busy(depots), pump: `DP${pad(between(1, 12), 2)}`, litres: between(80, 300) };
  });
  add('fuel', 'Fuel', 'fuel_draws', 'fuel_id', [['fuel_id', 'string'], ['fuelled_on', 'date'], ['vehicle', 'string'], ['depot', 'string'], ['pump', 'string'], ['litres', 'integer']], fuel);
  join(['fuel', 'fuel_draws', 'vehicle'], ['fleet', 'buses', 'fleet_no'], 'for a role');
  join(['fuel', 'fuel_draws', 'depot'], ['depots', 'depots', 'depot_code'], 'for what it refers to');
  trap('fuel pumps numbered like depots', ['fuel', 'fuel_draws', 'pump'], ['depots', 'depots', 'depot_code']);

  // Ticket sales: on a route running, boarding at a stop. Trap: the fare zone, from the fare table, coded like stops.
  const sales = work(25_000).map((day, i) => ({
    sale_id: `TS${pad(i + 1, 8)}`, sold_on: dateOf(day), route: liveOn(routes, day).code, boarding_stop: busy(stops), fare_zone: `ST${pad(between(1, 40), 5)}`,
  }));
  add('ticketing', 'Ticket sales', 'sales', 'sale_id', [['sale_id', 'string'], ['sold_on', 'date'], ['route', 'string'], ['boarding_stop', 'string'], ['fare_zone', 'string']], sales);
  join(['ticketing', 'sales', 'route'], ['scheduling', 'routes', 'route_code'], 'for what it refers to');
  join(['ticketing', 'sales', 'boarding_stop'], ['network', 'stops', 'stop_code'], 'for a role');
  trap('fare zones coded like stops', ['ticketing', 'sales', 'fare_zone'], ['network', 'stops', 'stop_code']);

  // Advertising panels, with no dates: each at a stop. Trap: the advertiser's own panel reference, named stop_ref.
  const panels = stops.filter(() => r() < 0.25).map((s, i) => ({ panel_id: `AP${pad(i + 1, 5)}`, stop: s, stop_ref: `ST${pad(between(1, 3_000), 5)}`, size: pick(['6 sheet', '48 sheet']) }));
  add('advertising', 'Advertising panels', 'panels', 'panel_id', [['panel_id', 'string'], ['stop', 'string'], ['stop_ref', 'string'], ['size', 'string']], panels);
  join(['advertising', 'panels', 'stop'], ['network', 'stops', 'stop_code'], 'for what it refers to');
  trap('an advertiser\'s own panel references, named stop_ref', ['advertising', 'panels', 'stop_ref'], ['network', 'stops', 'stop_code']);

  // Agency timesheets: shifts covered by an agency's own workers, whose ids the agency writes like staff numbers. Trap.
  const agency = work(4_000).map((day, i) => ({
    shift_id: `AG${pad(i + 1, 6)}`, worked_on: dateOf(day), driver_id: `D${pad(between(1, 1_450), 5)}`, at_depot: busy(depots), hours: between(4, 11),
  }));
  add('agency', 'Agency timesheets', 'shifts', 'shift_id', [['shift_id', 'string'], ['worked_on', 'date'], ['driver_id', 'string'], ['at_depot', 'string'], ['hours', 'integer']], agency);
  join(['agency', 'shifts', 'at_depot'], ['depots', 'depots', 'depot_code'], 'for a role');
  trap('an agency\'s own worker ids, named driver_id', ['agency', 'shifts', 'driver_id'], ['people', 'staff', 'staff_no']);

  // School transport bookings: on one of our contracts running then. Trap: the council's own route number, route_no.
  const bookings = work(6_000).map((day, i) => ({
    booking_id: `SB${pad(i + 1, 6)}`, travel_on: dateOf(day), contract: liveOn(contracts, day).code, route_no: `R${pad(between(1, 150), 3)}`, pupils: between(5, 70),
  }));
  add('schools', 'School transport', 'bookings', 'booking_id', [['booking_id', 'string'], ['travel_on', 'date'], ['contract', 'string'], ['route_no', 'string'], ['pupils', 'integer']], bookings);
  join(['schools', 'bookings', 'contract'], ['contracts', 'contracts', 'contract_ref'], 'for a role');
  trap('a council\'s own route numbers, named route_no', ['schools', 'bookings', 'route_no'], ['scheduling', 'routes', 'route_code']);

  // Fuel statements: the fuel company's monthly lines. Trap: its own contract number for each depot, named contract_no.
  const theirs = new Map(depots.map((d) => [d, `SC${pad(between(1, 200), 4)}`]));
  const statements = work(2_000).map((day, i) => {
    const depot = busy(depots);
    return { line_id: `FS${pad(i + 1, 6)}`, statement_on: dateOf(day), delivered_to: depot, contract_no: theirs.get(depot)!, litres: between(5_000, 40_000) };
  });
  add('fuel-statements', 'Fuel statements', 'lines', 'line_id', [['line_id', 'string'], ['statement_on', 'date'], ['delivered_to', 'string'], ['contract_no', 'string'], ['litres', 'integer']], statements);
  join(['fuel-statements', 'lines', 'delivered_to'], ['depots', 'depots', 'depot_code'], 'for a role');
  trap('a fuel company\'s own contract numbers, named contract_no', ['fuel-statements', 'lines', 'contract_no'], ['contracts', 'contracts', 'contract_ref']);

  // Bank payments: to a supplier, against a budget. Trap: the bank's payee reference, written like supplier codes.
  const payments = work(5_000).map((day, i) => ({
    payment_id: `BP${pad(i + 1, 7)}`, paid_on: dateOf(day), supplier: busy(suppliers), budget: pick(budgets), payee: `SUP${pad(between(1, 180), 4)}`,
  }));
  add('banking', 'Bank payments', 'payments', 'payment_id', [['payment_id', 'string'], ['paid_on', 'date'], ['supplier', 'string'], ['budget', 'string'], ['payee', 'string']], payments);
  join(['banking', 'payments', 'supplier'], ['purchasing', 'suppliers', 'supplier_code'], 'for what it refers to');
  join(['banking', 'payments', 'budget'], ['finance', 'budget_codes', 'budget_code'], 'for what it refers to');
  trap('a bank\'s own payee references, named payee', ['banking', 'payments', 'payee'], ['purchasing', 'suppliers', 'supplier_code']);

  // A cleaning contractor's invoices: for a depot. Trap: the contractor's own budget code, named budget_code.
  const cleaning = work(1_500).map((day, i) => ({
    invoice_id: `CL${pad(i + 1, 6)}`, invoiced_on: dateOf(day), site: busy(depots), budget_code: `BC${pad(between(1, 60), 3)}`, amount: between(200, 4_000),
  }));
  add('cleaning', 'Cleaning invoices', 'invoices', 'invoice_id', [['invoice_id', 'string'], ['invoiced_on', 'date'], ['site', 'string'], ['budget_code', 'string'], ['amount', 'integer']], cleaning);
  join(['cleaning', 'invoices', 'site'], ['depots', 'depots', 'depot_code'], 'for a role');
  trap('a cleaning contractor\'s own budget codes, named budget_code', ['cleaning', 'invoices', 'budget_code'], ['finance', 'budget_codes', 'budget_code']);

  // CCTV downloads: from a bus in service, requested by staff. Trap: the CCTV unit, numbered like fleet numbers, fitted in
  // order, so its number follows the date as fleet numbers follow entering service.
  const cctv = work(3_000).map((day, i, all) => ({
    download_id: `CV${pad(i + 1, 6)}`, requested_on: dateOf(day), from_bus: liveOn(buses, day).code, requested_by: liveOn(drivers, day).code,
    cctv_unit: `FN${pad(1 + Math.floor((i / all.length) * 599), 4)}`,
  }));
  add('cctv', 'CCTV downloads', 'downloads', 'download_id', [['download_id', 'string'], ['requested_on', 'date'], ['from_bus', 'string'], ['requested_by', 'string'], ['cctv_unit', 'string']], cctv);
  join(['cctv', 'downloads', 'from_bus'], ['fleet', 'buses', 'fleet_no'], 'for a role');
  join(['cctv', 'downloads', 'requested_by'], ['people', 'staff', 'staff_no'], 'for a role');
  trap('CCTV units numbered like fleet numbers, fitted in order', ['cctv', 'downloads', 'cctv_unit'], ['fleet', 'buses', 'fleet_no']);

  // Driver lockers, with no dates: each at a depot, assigned to a driver. Trap: the locker number, written like staff
  // numbers.
  const lockers = depots.flatMap((dp, d) => Array.from({ length: 60 }, (_, k) => ({
    locker_id: `LK${pad(d + 1, 2)}${pad(k + 1, 3)}`, depot: dp, assigned_to: busy(drivers).code, locker_no: `D${pad(between(1, 900), 5)}`,
  })));
  add('lockers', 'Driver lockers', 'lockers', 'locker_id', [['locker_id', 'string'], ['depot', 'string'], ['assigned_to', 'string'], ['locker_no', 'string']], lockers);
  join(['lockers', 'lockers', 'depot'], ['depots', 'depots', 'depot_code'], 'for what it refers to');
  join(['lockers', 'lockers', 'assigned_to'], ['people', 'staff', 'staff_no'], 'for a role');
  trap('lockers numbered like staff numbers', ['lockers', 'lockers', 'locker_no'], ['people', 'staff', 'staff_no']);

  // Purchase orders: to a supplier, against a budget, for a part, raised by staff employed then.
  const pos = work(4_000).map((day, i) => ({
    po_id: `PO${pad(i + 1, 6)}`, raised_on: dateOf(day), vendor: busy(suppliers), cost_code: pick(budgets), item: busy(parts), raised_by: liveOn(drivers.filter((_, j) => j % 12 === 0), day).code,
  }));
  add('ordering', 'Purchase orders', 'orders', 'po_id', [['po_id', 'string'], ['raised_on', 'date'], ['vendor', 'string'], ['cost_code', 'string'], ['item', 'string'], ['raised_by', 'string']], pos);
  join(['ordering', 'orders', 'vendor'], ['purchasing', 'suppliers', 'supplier_code'], 'for a role');
  join(['ordering', 'orders', 'cost_code'], ['finance', 'budget_codes', 'budget_code'], 'for a role');
  join(['ordering', 'orders', 'item'], ['parts', 'parts', 'part_code'], 'for a role');
  join(['ordering', 'orders', 'raised_by'], ['people', 'staff', 'staff_no'], 'for a role');

  return {
    company: THIRD, systems, joins, traps, familyOf,
    faults: { offline: 'depots', rekey: 'parts', partial: 'people', twoHop: { system: 'fleet', field: 'allocated_depot' }, drift: 'scheduling', wronglyConfirm: 'pump' },
  };
}
