// The held-out estate (ENG-793): Penhallow Water, fictional, a regional water utility, generated the same every run from
// its seed. Written after C.H.A.O.S's rules were frozen (git tag chaos-rules-frozen-2026-12-27) and before anything was
// run on it, to be scored once. It differs from the realistic estate (estateCompany.benchmark.ts) on purpose:
//
//   - another domain and other codes;
//   - masters that keep no dates (sites, assets, properties, stock, the ledger), as older registers often do, and two
//     systems that keep none at all (site access, spares kits), so time cannot be read for much of it;
//   - ten traps of other kinds, every value one of a master's codes, several named so they suggest the link: a
//     contractor's own customer number for the utility (like account numbers), telemetry plant tags (like asset numbers),
//     an OEM's part numbers (like stock codes), a fuel card's job numbers (like capital schemes), sample points (like
//     sites); and plainer ones: stores bins, contractors' quote references, training modules, alarm codes, meter seals;
//   - a people master larger than one page, so a source failing part way through a read is met.
//
// The true model (joins, traps, the kind of key each field holds) is kept apart from the data, for scoring. Every name
// and code is made up, and none is a benchmark company's.

import type { Deployment, DeploymentSystem, Place } from './deploymentCompany.benchmark.ts';
import { placeKey } from './deploymentCompany.benchmark.ts';
import type { Table } from './renderings.benchmark.ts';

type Row = Table['rows'][number];
type Named = Deployment['joins'][number]['named'];

export const HELD_OUT = 'Penhallow Water';
export const HELD_OUT_SEED = 20_261_228;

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
const EPOCH = Date.UTC(2005, 0, 1);
const dateOf = (day: number) => new Date(EPOCH + day * DAY).toISOString().slice(0, 10);
const dayOf = (iso: string) => Math.round((Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - EPOCH) / DAY);
const START = dayOf('2023-07-01');
const END = dayOf('2026-11-30');

/** A dated master record: made, and ended (none while it lasts). */
interface Life { code: string; from: number; to: number | null }

export function heldOutEstate(): Deployment {
  const r = random(HELD_OUT_SEED);
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const busy = <T>(xs: readonly T[]): T => xs[Math.floor(Math.pow(r(), 1.4) * xs.length)]!;
  const systems: DeploymentSystem[] = [];
  const joins: Deployment['joins'] = [];
  const traps: Deployment['traps'] = [];
  const familyOf = new Map<string, string>();
  const add = (key: string, name: string, table: string, id: string, columns: Table['columns'], rows: Row[]) => {
    systems.push({ key, name: `${HELD_OUT} ${name}`, tables: [{ system: key, table, key: id, columns, rows }] });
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
  /** Dated masters: made before or during the window, numbered as made; some end in the window at the yearly rate. */
  const lives = (prefix: string, width: number, before: number, during: number, endsAYear: number, since: number): Life[] =>
    [...Array.from({ length: before }, () => between(since, START - 1)), ...Array.from({ length: during }, () => between(START, END - 20))]
      .sort((a, b) => a - b)
      .map((from, i) => {
        const at = Math.max(from, START);
        const span = END - at;
        const ends = r() < 1 - Math.pow(1 - endsAYear, span / 365) ? at + 20 + Math.floor(r() * Math.max(1, span - 20)) : null;
        return { code: `${prefix}${pad(i + 1, width)}`, from, to: ends !== null && ends > from ? ends : null };
      });
  /** One in use on the day, the busiest most often; one reference in a hundred made in error, to any. */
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

  // Sites: treatment works, reservoirs, pumping stations and depots, in a register that keeps no dates.
  const sites = codes('SR', 3, 180);
  add('estate-register', 'Estate register', 'sites', 'site_ref', [['site_ref', 'string'], ['site_name', 'string'], ['site_type', 'string']],
    sites.map((c, i) => ({ site_ref: c, site_name: `Site ${i + 1}`, site_type: pick(['treatment works', 'reservoir', 'pumping station', 'depot']) })));

  // People: staff numbers in hiring order, more than a page of them; about one in ten leaves a year.
  const staff = lives('W', 5, 900, 400, 0.1, dayOf('2006-01-01'));
  add('workforce', 'Workforce', 'staff', 'staff_id', [['staff_id', 'string'], ['display_name', 'string'], ['hired_on', 'date'], ['left_on', 'date']],
    dated(staff, 'staff_id', 'hired_on', 'left_on', (_, i) => ({ display_name: `Colleague ${i + 1}` })));
  const fieldStaff = staff.filter((_, i) => i % 3 === 0);
  const managers = staff.filter((_, i) => i % 11 === 0);

  // Assets, in a legacy register with no dates: each at a site; some are vehicles.
  const assets = codes('A', 6, 4_000);
  const siteOfAsset = new Map(assets.map((a) => [a, busy(sites)]));
  const vehicles = assets.filter((_, i) => i % 9 === 0);
  add('asset-register', 'Asset register', 'assets', 'asset_no', [['asset_no', 'string'], ['asset_desc', 'string'], ['asset_class', 'string'], ['site_ref', 'string']],
    assets.map((a, i) => ({ asset_no: a, asset_desc: `Asset ${i + 1}`, asset_class: i % 9 === 0 ? 'vehicle' : pick(['pump', 'valve', 'main', 'kiosk', 'meter bank']), site_ref: siteOfAsset.get(a)! })));
  join(['asset-register', 'assets', 'site_ref'], ['estate-register', 'sites', 'site_ref'], 'for what it refers to');

  // Properties, with no dates.
  const properties = codes('PR', 8, 4_500);
  add('property-register', 'Property register', 'properties', 'property_ref', [['property_ref', 'string'], ['address_line', 'string']],
    properties.map((p, i) => ({ property_ref: p, address_line: `${i + 1} Example Street` })));

  // Customer accounts: opened over the years, a few closed.
  const accounts = lives('AC', 7, 3_500, 1_500, 0.04, dayOf('2005-01-01'));
  add('billing', 'Customer billing', 'accounts', 'account_no', [['account_no', 'string'], ['account_name', 'string'], ['opened_on', 'date'], ['closed_on', 'date']],
    dated(accounts, 'account_no', 'opened_on', 'closed_on', (_, i) => ({ account_name: `Customer ${i + 1}` })));

  // Contractors: approved, and now and then removed.
  const contractors = lives('K', 4, 180, 40, 0.05, dayOf('2008-01-01'));
  add('procurement', 'Approved contractors', 'contractors', 'contractor_id', [['contractor_id', 'string'], ['trading_name', 'string'], ['approved_on', 'date'], ['removed_on', 'date']],
    dated(contractors, 'contractor_id', 'approved_on', 'removed_on', (_, i) => ({ trading_name: `Contractor ${i + 1}` })));

  // Stock, in a catalogue with no dates.
  const stock = codes('SK', 6, 2_500);
  add('stores-catalogue', 'Stores catalogue', 'stock_items', 'stock_code', [['stock_code', 'string'], ['item_desc', 'string'], ['unit', 'string']],
    stock.map((c, i) => ({ stock_code: c, item_desc: `Stock item ${i + 1}`, unit: pick(['each', 'metre', 'litre', 'kg']) })));

  // Capital schemes: started and finished.
  const schemes: Life[] = Array.from({ length: 260 }, (_, i) => (i < 90 ? between(dayOf('2021-01-01'), START - 1) : between(START, END - 30)))
    .sort((a, b) => a - b).map((from, i) => { const to = from + between(90, 720); return { code: `CS${pad(i + 1, 4)}`, from, to: to < END ? to : null }; });
  add('capital-programme', 'Capital programme', 'schemes', 'scheme_code', [['scheme_code', 'string'], ['scheme_title', 'string'], ['start_on', 'date'], ['end_on', 'date']],
    dated(schemes, 'scheme_code', 'start_on', 'end_on', (_, i) => ({ scheme_title: `Scheme ${i + 1}` })));

  // The ledger's codes, with no dates.
  const ledger = codes('GL', 4, 90);
  add('ledger', 'General ledger', 'gl_codes', 'gl_code', [['gl_code', 'string'], ['gl_name', 'string']], ledger.map((c, i) => ({ gl_code: c, gl_name: `Ledger code ${i + 1}` })));

  // Meters: installed at a property, and now and then removed; a replacement names the meter it replaced.
  const meters = lives('MTR', 7, 3_200, 1_300, 0.03, dayOf('2006-01-01'));
  add('metering', 'Meter register', 'meters', 'meter_id', [['meter_id', 'string'], ['premise', 'string'], ['replaces', 'string'], ['installed_on', 'date'], ['removed_on', 'date']],
    meters.map((m, i) => ({
      meter_id: m.code, premise: busy(properties), replaces: i > 50 && r() < 0.1 ? meters[between(0, i - 1)]!.code : null,
      installed_on: dateOf(m.from), removed_on: m.to === null ? null : dateOf(m.to),
    })));
  join(['metering', 'meters', 'premise'], ['property-register', 'properties', 'property_ref'], 'for a role');
  join(['metering', 'meters', 'replaces'], ['metering', 'meters', 'meter_id'], 'for a role');

  // ------------------------------------------------------------------------------------------------------- the work

  // Work orders: on an asset, at its site (a few elsewhere), raised by anyone, led by field staff, some by a contractor.
  const woDays = work(9_000);
  const workOrders = woDays.map((day, i) => {
    const asset = busy(assets);
    return {
      wo_ref: `WO${pad(i + 1, 7)}`, work_summary: `Job ${i + 1}`, raised_on: dateOf(day), plant_item: asset,
      location: r() < 0.96 ? siteOfAsset.get(asset)! : busy(sites), requested_by: liveOn(staff, day).code, crew_lead: liveOn(fieldStaff, day).code,
      contractor_id: r() < 0.3 ? liveOn(contractors, day).code : null,
    };
  });
  add('maintenance', 'Maintenance', 'work_orders', 'wo_ref', [['wo_ref', 'string'], ['work_summary', 'string'], ['raised_on', 'date'], ['plant_item', 'string'], ['location', 'string'],
    ['requested_by', 'string'], ['crew_lead', 'string'], ['contractor_id', 'string']], workOrders);
  join(['maintenance', 'work_orders', 'plant_item'], ['asset-register', 'assets', 'asset_no'], 'for a role');
  join(['maintenance', 'work_orders', 'location'], ['estate-register', 'sites', 'site_ref'], 'for a role');
  join(['maintenance', 'work_orders', 'requested_by'], ['workforce', 'staff', 'staff_id'], 'for a role');
  join(['maintenance', 'work_orders', 'crew_lead'], ['workforce', 'staff', 'staff_id'], 'for a role');
  join(['maintenance', 'work_orders', 'contractor_id'], ['procurement', 'contractors', 'contractor_id'], 'for what it refers to');

  // Meter reads: a meter installed then, read by field staff, for the account billed there. Trap: the seal number,
  // from a supplier's numbering written like meter ids.
  const reads = work(12_000).map((day, i) => ({
    read_id: `RD${pad(i + 1, 8)}`, read_on: dateOf(day), meter: liveOn(meters, day).code, read_by: liveOn(fieldStaff, day).code,
    acct_no: liveOn(accounts, day).code, seal_no: `MTR${pad(between(1, 4_000), 7)}`,
  }));
  add('meter-reading', 'Meter reading', 'reads', 'read_id', [['read_id', 'string'], ['read_on', 'date'], ['meter', 'string'], ['read_by', 'string'], ['acct_no', 'string'], ['seal_no', 'string']], reads);
  join(['meter-reading', 'reads', 'meter'], ['metering', 'meters', 'meter_id'], 'for what it refers to');
  join(['meter-reading', 'reads', 'read_by'], ['workforce', 'staff', 'staff_id'], 'for a role');
  join(['meter-reading', 'reads', 'acct_no'], ['billing', 'accounts', 'account_no'], 'in a legacy abbreviation');
  trap('meter seal numbers written like meter ids', ['meter-reading', 'reads', 'seal_no'], ['metering', 'meters', 'meter_id']);

  // Bills: for an account open then, at a property, to a ledger code.
  const bills = work(10_000).map((day, i) => ({
    bill_no: `BL${pad(i + 1, 8)}`, billed_on: dateOf(day), billing_account: liveOn(accounts, day).code, supply_point: busy(properties), gl: pick(ledger),
  }));
  add('billing-runs', 'Billing runs', 'bills', 'bill_no', [['bill_no', 'string'], ['billed_on', 'date'], ['billing_account', 'string'], ['supply_point', 'string'], ['gl', 'string']], bills);
  join(['billing-runs', 'bills', 'billing_account'], ['billing', 'accounts', 'account_no'], 'for a role');
  join(['billing-runs', 'bills', 'supply_point'], ['property-register', 'properties', 'property_ref'], 'for a role');
  join(['billing-runs', 'bills', 'gl'], ['ledger', 'gl_codes', 'gl_code'], 'in a legacy abbreviation');

  // Customer contacts: from an account, about a property, handled by staff.
  const contacts = work(5_000).map((day, i) => ({
    contact_ref: `CT${pad(i + 1, 7)}`, logged_on: dateOf(day), customer: liveOn(accounts, day).code, premise: busy(properties), handled_by: liveOn(staff, day).code,
  }));
  add('customer-contact', 'Customer contact', 'contacts', 'contact_ref', [['contact_ref', 'string'], ['logged_on', 'date'], ['customer', 'string'], ['premise', 'string'], ['handled_by', 'string']], contacts);
  join(['customer-contact', 'contacts', 'customer'], ['billing', 'accounts', 'account_no'], 'for a role');
  join(['customer-contact', 'contacts', 'premise'], ['property-register', 'properties', 'property_ref'], 'for a role');
  join(['customer-contact', 'contacts', 'handled_by'], ['workforce', 'staff', 'staff_id'], 'for a role');

  // Purchase orders: from an approved contractor, for a scheme running then, to a ledger code, authorised by a manager.
  // Trap: the contractor's own quote reference, which their numbering writes like scheme codes.
  const poDays = work(4_000);
  const pos = poDays.map((day, i) => ({
    po_ref: `PO${pad(i + 1, 7)}`, po_title: `Order ${i + 1}`, raised_on: dateOf(day), vendor: liveOn(contractors, day).code, project: liveOn(schemes, day).code,
    gl_code: pick(ledger), authorised_by: liveOn(managers, day).code, quote_ref: `CS${pad(between(1, 260), 4)}`, day,
  }));
  add('procurement-orders', 'Purchase orders', 'purchase_orders', 'po_ref', [['po_ref', 'string'], ['po_title', 'string'], ['raised_on', 'date'], ['vendor', 'string'], ['project', 'string'],
    ['gl_code', 'string'], ['authorised_by', 'string'], ['quote_ref', 'string']], pos.map(({ day: _, ...p }) => p));
  join(['procurement-orders', 'purchase_orders', 'vendor'], ['procurement', 'contractors', 'contractor_id'], 'for a role');
  join(['procurement-orders', 'purchase_orders', 'project'], ['capital-programme', 'schemes', 'scheme_code'], 'for a role');
  join(['procurement-orders', 'purchase_orders', 'gl_code'], ['ledger', 'gl_codes', 'gl_code'], 'for what it refers to');
  join(['procurement-orders', 'purchase_orders', 'authorised_by'], ['workforce', 'staff', 'staff_id'], 'for a role');
  trap('a contractor\'s own quote references, like scheme codes', ['procurement-orders', 'purchase_orders', 'quote_ref'], ['capital-programme', 'schemes', 'scheme_code']);

  // Supplier invoices: against an order, from its contractor. Trap: the contractor's own customer number for the
  // utility, one each, from their numbering, which writes it like our account numbers.
  const theirRef = new Map(contractors.map((c) => [c.code, `AC${pad(between(1, 5_000), 7)}`]));
  const invoices = pos.filter(() => r() < 0.9).map((p) => ({ p, day: Math.min(END, p.day + between(7, 60)) })).sort((a, b) => a.day - b.day)
    .map(({ p, day }, i) => ({
      invoice_id: `SI${pad(i + 1, 7)}`, received_on: dateOf(day), supplier: r() < 0.97 ? p.vendor : liveOn(contractors, day).code, order_ref: p.po_ref,
      customer_ref: theirRef.get(p.vendor)!,
    }));
  add('accounts-payable', 'Accounts payable', 'supplier_invoices', 'invoice_id', [['invoice_id', 'string'], ['received_on', 'date'], ['supplier', 'string'], ['order_ref', 'string'], ['customer_ref', 'string']], invoices);
  join(['accounts-payable', 'supplier_invoices', 'supplier'], ['procurement', 'contractors', 'contractor_id'], 'for a role');
  join(['accounts-payable', 'supplier_invoices', 'order_ref'], ['procurement-orders', 'purchase_orders', 'po_ref'], 'for a role');
  trap('a contractor\'s own customer number for the utility, like account numbers', ['accounts-payable', 'supplier_invoices', 'customer_ref'], ['billing', 'accounts', 'account_no']);

  // Stock issues: an item, to a work order, collected by field staff. Trap: the stores bin, labelled like site refs.
  const issues = work(7_000).map((day, i) => ({
    issue_no: `IS${pad(i + 1, 7)}`, issued_on: dateOf(day), stock_code: i < 25 ? `SK${pad(2_500 + 1 + i, 6)}` : busy(stock), job: workOrders[Math.min(workOrders.length - 1, Math.floor(r() * workOrders.length))]!.wo_ref,
    collected_by: liveOn(fieldStaff, day).code, bin: `SR${pad(between(1, 60), 3)}`,
  }));
  add('stores', 'Stores', 'issues', 'issue_no', [['issue_no', 'string'], ['issued_on', 'date'], ['stock_code', 'string'], ['job', 'string'], ['collected_by', 'string'], ['bin', 'string']], issues);
  join(['stores', 'issues', 'stock_code'], ['stores-catalogue', 'stock_items', 'stock_code'], 'for what it refers to', 25);
  join(['stores', 'issues', 'job'], ['maintenance', 'work_orders', 'wo_ref'], 'for a role');
  join(['stores', 'issues', 'collected_by'], ['workforce', 'staff', 'staff_id'], 'for a role');
  trap('stores bins labelled like site refs', ['stores', 'issues', 'bin'], ['estate-register', 'sites', 'site_ref']);

  // Laboratory samples: taken at a works by an analyst. Trap: the sample point, from the laboratory's own list of taps
  // and hydrants, coded like site refs.
  const samples = work(6_000).map((day, i) => ({
    sample_id: `LS${pad(i + 1, 7)}`, sampled_on: dateOf(day), works: busy(sites.slice(0, 40)), analyst: liveOn(staff.filter((_, j) => j % 17 === 5), day).code,
    sample_point: `SR${pad(between(1, 120), 3)}`,
  }));
  add('laboratory', 'Laboratory', 'samples', 'sample_id', [['sample_id', 'string'], ['sampled_on', 'date'], ['works', 'string'], ['analyst', 'string'], ['sample_point', 'string']], samples);
  join(['laboratory', 'samples', 'works'], ['estate-register', 'sites', 'site_ref'], 'for a role');
  join(['laboratory', 'samples', 'analyst'], ['workforce', 'staff', 'staff_id'], 'for a role');
  trap('laboratory sample points coded like sites', ['laboratory', 'samples', 'sample_point'], ['estate-register', 'sites', 'site_ref']);

  // Telemetry events: at a site. Trap: the plant tag, the telemetry system's own tag numbers for its outstations,
  // written like asset numbers and given out in order.
  const events = work(15_000).map((day, i, all) => ({
    event_id: `EV${pad(i + 1, 8)}`, event_on: dateOf(day), site: busy(sites), alarm_class: pick(['low level', 'high level', 'pump trip', 'power fail']),
    plant_tag: `A${pad(1 + Math.floor((i / all.length) * 599), 6)}`,
  }));
  add('scada', 'Telemetry', 'events', 'event_id', [['event_id', 'string'], ['event_on', 'date'], ['site', 'string'], ['alarm_class', 'string'], ['plant_tag', 'string']], events);
  join(['scada', 'events', 'site'], ['estate-register', 'sites', 'site_ref'], 'for what it refers to');
  trap('telemetry plant tags written like asset numbers, given out in order', ['scada', 'events', 'plant_tag'], ['asset-register', 'assets', 'asset_no']);

  // Fuel cards: a vehicle, its driver. Trap: the fuel supplier's job number, which their numbering writes like schemes.
  const fuel = work(6_000).map((day, i) => ({
    txn_id: `FC${pad(i + 1, 7)}`, fuelled_on: dateOf(day), vehicle: busy(vehicles), card_holder: liveOn(fieldStaff, day).code, job_number: `CS${pad(between(1, 260), 4)}`,
  }));
  add('fuel-cards', 'Fuel cards', 'transactions', 'txn_id', [['txn_id', 'string'], ['fuelled_on', 'date'], ['vehicle', 'string'], ['card_holder', 'string'], ['job_number', 'string']], fuel);
  join(['fuel-cards', 'transactions', 'vehicle'], ['asset-register', 'assets', 'asset_no'], 'for a role');
  join(['fuel-cards', 'transactions', 'card_holder'], ['workforce', 'staff', 'staff_id'], 'for a role');
  trap('a fuel supplier\'s job numbers, like capital schemes', ['fuel-cards', 'transactions', 'job_number'], ['capital-programme', 'schemes', 'scheme_code']);

  // Training: a colleague employed then. Trap: the module code, from the course catalogue, coded like ledger codes.
  const training = work(5_000).map((day, i) => ({
    record_id: `TR${pad(i + 1, 7)}`, completed_on: dateOf(day), learner: liveOn(staff, day).code, module: `GL${pad(between(1, 45), 4)}`,
  }));
  add('competence', 'Training and competence', 'records', 'record_id', [['record_id', 'string'], ['completed_on', 'date'], ['learner', 'string'], ['module', 'string']], training);
  join(['competence', 'records', 'learner'], ['workforce', 'staff', 'staff_id'], 'for a role');
  trap('training modules coded like ledger codes', ['competence', 'records', 'module'], ['ledger', 'gl_codes', 'gl_code']);

  // Site access, with no dates: who holds the keys to each site. Trap: the alarm code, from the alarm company's
  // numbering, written like staff ids.
  const access = sites.flatMap((s, i) => Array.from({ length: between(1, 4) }, (_, k) => ({
    access_id: `SA${pad(i + 1, 3)}${k}`, site: s, keyholder: busy(staff).code, alarm_code: `W${pad(between(1, 400), 5)}`,
  })));
  add('site-access', 'Site access', 'keyholders', 'access_id', [['access_id', 'string'], ['site', 'string'], ['keyholder', 'string'], ['alarm_code', 'string']], access);
  join(['site-access', 'keyholders', 'site'], ['estate-register', 'sites', 'site_ref'], 'for what it refers to');
  join(['site-access', 'keyholders', 'keyholder'], ['workforce', 'staff', 'staff_id'], 'for a role');
  trap('alarm codes written like staff ids', ['site-access', 'keyholders', 'alarm_code'], ['workforce', 'staff', 'staff_id']);

  // Spares kits, with no dates: a kit for an asset. Trap: the manufacturer's own part number, written like stock codes.
  const kits = assets.filter(() => r() < 0.3).map((a, i) => ({ kit_id: `KT${pad(i + 1, 6)}`, for_asset: a, part_no: `SK${pad(between(1, 2_500), 6)}`, qty: between(1, 6) }));
  add('spares-kits', 'Spares kits', 'kits', 'kit_id', [['kit_id', 'string'], ['for_asset', 'string'], ['part_no', 'string'], ['qty', 'integer']], kits);
  join(['spares-kits', 'kits', 'for_asset'], ['asset-register', 'assets', 'asset_no'], 'for a role');
  trap('a manufacturer\'s own part numbers, like stock codes', ['spares-kits', 'kits', 'part_no'], ['stores-catalogue', 'stock_items', 'stock_code']);

  return {
    company: HELD_OUT, systems, joins, traps, familyOf,
    faults: { offline: 'estate-register', rekey: 'stores-catalogue', partial: 'workforce', twoHop: { system: 'asset-register', field: 'site_ref' }, drift: 'billing', wronglyConfirm: 'bin' },
  };
}
