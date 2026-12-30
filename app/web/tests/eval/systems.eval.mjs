// ENG-838 (from the ENG-804 trial): Quellbrook Precision Engineering Ltd and the business it bought, Ostrey Valve Co., both invented.
// Its records are made from a fixed seed, so every run has the same estate; the keys below are this local test server's own,
// never a real system's. node systems.eval.mjs serves them (and writes the records and their truth to the eval folder). Seven systems,
// each a REST API on http://127.0.0.1:4199/<system> with an OpenAPI description (/<system>/openapi.json), its own bearer
// token and offset paging; some records can be changed (PATCH) or raised (POST), as the real systems would allow.
//   erp     – suppliers, parts, purchase orders, stock, customers, contracts, sales orders, shipments
//   mes     – work orders (production jobs) and the materials each needs
//   plm     – products, their bills of materials and engineering change notices
//   qms     – inspections, supplier certificates, nonconformances
//   cmms    – sites, assets, maintenance tickets, work requests
//   sitelog – shift reports written at each site
//   ostrey  – the acquired company's own system: accounts, vendors, contracts, orders
// Problems are planted for the five use cases and the truth about each is computed from the same records (TRUTH).
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extend, hotels } from './estate.eval.mjs';

export const PORT = 4199;
import { DIR } from './paths.eval.mjs';
export const TOKENS = {
  erp: 'qb_erp_7Hn2Kx9Lp4Wd', mes: 'qb_mes_3Rt8Vz1Qm6Ys', plm: 'qb_plm_5Gc2Nb7Jw9Ef', qms: 'qb_qms_8Pk4Hx2Lt6Ua',
  cmms: 'qb_cmms_1Ws9Dm3Fq7Zr', sitelog: 'qb_log_6Yv3Tc8Kn2Bp', ostrey: 'ovc_api_4Mj7Rs2Xh9Ge',
  finance: 'qb_fin_2Lq8Wd5Tx3Ny', projects: 'qb_prj_9Fm4Hs7Kc2Vb', people: 'qb_hr_5Zp1Rw8Gd4Qe', service: 'qb_svc_3Jt6Nm9Bx2Lk', compliance: 'qb_cmp_7Ug2Ye5Pa8Hr',
  pms: 'lh_pms_4Wc9Xb2Mn7Td', guestdesk: 'lh_gd_8Kr3Hv6Qs1Fz', hotelmaint: 'lh_mnt_6Pe2Lj9Ty4Cw',
};
const NOW = Date.UTC(2026, 11, 30);
export const TODAY = new Date(NOW).toISOString().slice(0, 10);
const day = (n) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10);
const dayN = (iso) => Math.round((Date.parse(iso) - NOW) / 86_400_000);
let seed = 804;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const money = (n) => Math.round(n * 100) / 100;
const pad = (n, w) => String(n).padStart(w, '0');

const SITES = [['DER', 'Derby Works', 'Derby', 'East Midlands'], ['TEL', 'Telford Machining', 'Telford', 'West Midlands'], ['ROT', 'Rotherham Assembly', 'Rotherham', 'Yorkshire']];
const CUSTOMER_NAMES = ['Ashcombe Agricultural Machinery Ltd', 'Brennard Cranes Ltd', 'Cotterell Lift Systems Ltd', 'Dunmarsh Marine Ltd', 'Elstow Rail Engineering Ltd',
  'Felbridge Tractors Ltd', 'Garrow Mining Equipment Ltd', 'Holloway Access Platforms Ltd', 'Inchbrook Forklifts Ltd', 'Lathbury Waste Vehicles Ltd', 'Marden Tipper Bodies Ltd',
  'Nettlecombe Pumps Ltd', 'Orwell Dredging Ltd', 'Pembury Offshore Services Ltd', 'Quarndon Plant Hire Ltd', 'Redgrave Forestry Machines Ltd', 'Saltash Hoists Ltd',
  'Thornaby Press Tools Ltd', 'Ulverley Aerial Lifts Ltd', 'Vange Compactors Ltd', 'Wexcombe Loaders Ltd', 'Yarnton Harvesters Ltd', 'Abbotsley Drilling Ltd',
  'Barlaston Rail Plant Ltd', 'Cleeve Hydro Systems Ltd', 'Denholme Tunnelling Ltd', 'Eskdale Winches Ltd', 'Fenstanton Trailers Ltd', 'Glaisdale Excavators Ltd',
  'Hartlebury Sweepers Ltd', 'Ickleton Gantry Cranes Ltd', 'Kelmscott Marine Steering Ltd', 'Lydbrook Bale Handlers Ltd', 'Morwenstow Lifeboat Equipment Ltd',
  'Northleach Skip Loaders Ltd', 'Oxhey Fire Appliances Ltd'];
const SUPPLIERS = [['Halden Castings Ltd', 'castings'], ['Brackley Forgings Ltd', 'forgings'], ['Corve Seals & Gaskets Ltd', 'seals'], ['Dove Valley Bearings Ltd', 'bearings'],
  ['Eden Fasteners Ltd', 'fasteners'], ['Frome Hydraulic Hose Ltd', 'hose'], ['Garth Machined Parts Ltd', 'machined parts'], ['Hamble Electronics Ltd', 'electronics'],
  ['Ince Steel Stockholders Ltd', 'steel'], ['Kirkby Powder Coating Ltd', 'finishing'], ['Lune Precision Springs Ltd', 'springs'], ['Medway Pistons Ltd', 'pistons'],
  ['Nidd Valley Castings Ltd', 'castings'], ['Otter Packaging Ltd', 'packaging'], ['Pelsall Heat Treatment Ltd', 'heat treatment'], ['Rother Sensors Ltd', 'sensors']];
const BUYERS = ['Priya Natarajan', 'Gareth Lowe', 'Helen Shaw'];
const INSPECTORS = ['Martin Kerr', 'Aisha Patel', 'Tom Riley', 'Jo Whitfield'];
const ENGINEERS = ['Neil Barker', 'Sam Okoye', 'Rhys Morgan', 'Claire Dunn', 'Lee Hart'];
const MANAGERS = ['Fiona Grant', 'Dev Sharma', 'Kate Lister', 'Owen Pryce'];
const vat = () => `GB${int(100, 999)} ${pad(int(0, 9999), 4)} ${pad(int(0, 99), 2)}`;
const POSTCODES = ['DE1 3QT', 'DE24 8BJ', 'TF3 4NB', 'S60 1FD', 'LE4 9HA', 'NG7 2RD', 'B11 3PS', 'ST4 2JR', 'WV10 9QF', 'SK11 6LB', 'HD5 0RG', 'BD4 7SN', 'DN2 4PX',
  'LS11 5DL', 'HU9 1TE', 'CV6 5LA', 'NN4 7XD', 'MK12 5NR', 'OX29 4BT', 'GL2 8DW', 'BS11 9HH', 'CF10 4RQ', 'NP19 4QL', 'PL1 3EB', 'EX2 7NG', 'TR15 3RG', 'SO15 0BN',
  'PO3 5QE', 'RG2 0TT', 'IP3 9RU', 'NR6 6EG', 'PE2 6YN', 'CB4 0WS', 'LN6 3QR', 'YO30 4XB', 'DL1 4PZ', 'NE29 7UJ', 'CA2 4TW', 'LA1 4XQ', 'PR2 5BX', 'BB1 2HR', 'WN5 0LT'];

const PRODUCTS = [
  ['QH-50 gear pump', 'pumps', ['P-10101', 'P-20011', 'P-30005', 'P-40021']], ['QH-80 gear pump', 'pumps', ['P-10101', 'P-20012', 'P-30005', 'P-40022']],
  ['Cylinder 63/36 double acting', 'cylinders', ['P-10102', 'P-20021', 'P-30011', 'P-50001']], ['Cylinder 80/45 double acting', 'cylinders', ['P-10102', 'P-20022', 'P-30012', 'P-50002']],
  ['Cylinder 100/56 heavy duty', 'cylinders', ['P-10105', 'P-20023', 'P-30013', 'P-50003']], ['DCV-6 directional control valve', 'valves', ['P-10103', 'P-30021', 'P-60001']],
  ['DCV-10 directional control valve', 'valves', ['P-10103', 'P-30022', 'P-60002']], ['PRV-20 pressure relief valve', 'valves', ['P-10106', 'P-30023', 'P-70001']],
  ['MB-4 manifold block', 'manifolds', ['P-10104', 'P-30024', 'P-40001']], ['MB-8 manifold block', 'manifolds', ['P-10104', 'P-30025', 'P-40002']],
  ['PU-11 power unit', 'power units', ['P-20031', 'P-60011', 'P-80001', 'P-40011']], ['PU-22 power unit', 'power units', ['P-20032', 'P-60012', 'P-80002', 'P-40012']],
  ['Steering orbital SO-160', 'steering', ['P-10107', 'P-30031', 'P-50011']], ['Steering orbital SO-250', 'steering', ['P-10107', 'P-30032', 'P-50012']],
  ['Accumulator AC-4', 'accumulators', ['P-20041', 'P-30041', 'P-70011']], ['Rotary actuator RA-90', 'actuators', ['P-20051', 'P-30051', 'P-50021']],
  ['Hose assembly kit HK-12', 'hose', ['P-90001', 'P-90002', 'P-40031']], ['Filter housing FH-3', 'filtration', ['P-10108', 'P-30061', 'P-70021']],
  ['Telescopic cylinder TC-3', 'cylinders', ['P-20061', 'P-30071', 'P-50031']], ['Gear motor GM-32', 'motors', ['P-20071', 'P-30081', 'P-40041']],
];
// The parts, by number: the supplier of each from its number's first digit, and a description.
const PART_SUPPLIER = { 1: 'SUP-101', 2: 'SUP-102', 3: 'SUP-103', 4: 'SUP-105', 5: 'SUP-112', 6: 'SUP-108', 7: 'SUP-111', 8: 'SUP-116', 9: 'SUP-106' };
const PART_WORDS = { 1: 'casting', 2: 'forged body', 3: 'seal kit', 4: 'fastener set', 5: 'piston rod', 6: 'control board', 7: 'spring pack', 8: 'pressure sensor', 9: 'hose length' };
const CASTING_NAMES = { 'P-10101': 'Pump body casting', 'P-10102': 'Cylinder end cap casting', 'P-10103': 'Valve body casting', 'P-10104': 'Manifold block casting',
  'P-10105': 'Heavy duty end cap casting', 'P-10106': 'Relief valve body casting', 'P-10107': 'Steering housing casting', 'P-10108': 'Filter head casting' };

export function make() {
  seed = 804;
  const sites = SITES.map(([site_code, name, town, region]) => ({ site_code, name, town, region }));
  // ---------------- ERP ----------------
  const suppliers = SUPPLIERS.map(([name, category], i) => ({
    supplier_id: `SUP-${101 + i}`, name, vat_no: vat(), country: i === 7 ? 'Germany' : 'United Kingdom', category,
    standard_lead_days: category === 'castings' ? 28 : int(7, 35), buyer: BUYERS[i % 3], email: `orders@${name.split(' ')[0].toLowerCase()}.example`,
  }));
  const partNos = [...new Set(PRODUCTS.flatMap(([, , bom]) => bom))].sort();
  const parts = partNos.map((part_no) => {
    const d = Number(part_no[2]);
    return { part_no, description: CASTING_NAMES[part_no] ?? `${PART_WORDS[d]} ${part_no.slice(-3)}`, category: PART_WORDS[d].split(' ').at(-1),
      preferred_supplier: PART_SUPPLIER[d], alt_supplier: part_no === 'P-10101' || part_no === 'P-10103' ? 'SUP-113' : null,
      unit_cost: money(d === 1 ? int(38, 140) : int(3, 90) + rnd()), uom: 'each' };
  });
  const customers = CUSTOMER_NAMES.map((name, i) => ({
    customer_id: `C-${2001 + i}`, name, vat_no: vat(), postcode: POSTCODES[i], credit_terms_days: pick([30, 30, 45, 60]),
    account_manager: MANAGERS[i % 4], segment: pick(['OEM', 'OEM', 'distributor', 'fleet']),
  }));
  const contracts = customers.map((c, i) => ({
    contract_no: `QC-${pad(301 + i, 4)}`, customer_id: c.customer_id, starts_on: day(-int(200, 900)), ends_on: day(int(60, 700)),
    payment_terms_days: c.credit_terms_days, late_penalty_per_day: i % 3 === 0 ? int(4, 12) * 50 : 0, annual_value: int(40, 900) * 1000,
  }));
  const products = PRODUCTS.map(([name, family], i) => ({
    product_no: `QP-${101 + i}`, name, family, current_rev: 'B', rev_released_on: day(-int(300, 700)), design_authority: ENGINEERS[i % 5],
  }));
  const bom_lines = PRODUCTS.flatMap(([, , bom], i) => bom.map((part_no, j) => ({ bom_id: `BOM-${101 + i}-${j + 1}`, product_no: `QP-${101 + i}`, part_no, qty_per: j === 0 ? 1 : int(1, 4) })));
  const change_notices = [];
  // Four products were revised to C in the last months; the change notice for each is approved.
  for (const [k, p] of [[0, products[2]], [1, products[5]], [2, products[8]], [3, products[12]]]) {
    const approved = -int(20, 60);
    p.current_rev = 'C';
    p.rev_released_on = day(approved);
    change_notices.push({ ecn_no: `ECN-${pad(1201 + k, 5)}`, product_no: p.product_no, from_rev: 'B', to_rev: 'C',
      reason: pick(['Seal groove depth changed after field returns', 'Port thread changed to BSPP', 'Wall thickness increased for 280 bar rating', 'Mounting holes moved for customer interchange']),
      raised_on: day(approved - int(10, 30)), approved_on: day(approved), approved_by: p.design_authority });
  }
  for (let k = 0; k < 5; k++) {
    const p = products[13 + k];
    change_notices.push({ ecn_no: `ECN-${pad(1180 + k, 5)}`, product_no: p.product_no, from_rev: 'A', to_rev: 'B', reason: 'Initial production release corrections',
      raised_on: day(-int(400, 500)), approved_on: day(-int(310, 390)), approved_by: p.design_authority });
  }
  change_notices.push({ ecn_no: 'ECN-01209', product_no: products[1].product_no, from_rev: 'B', to_rev: 'C', reason: 'Shaft seal material change proposed', raised_on: day(-9), approved_on: null, approved_by: null });

  const purchase_orders = [];
  let poN = 41001;
  const newPo = (part, { ordered, promised, expected = promised, received = null, status, qty, note = null }) => {
    const sup = suppliers.find((s) => s.supplier_id === part.preferred_supplier);
    const po = { po_no: `PO-${poN++}`, supplier_id: sup.supplier_id, part_no: part.part_no, qty, unit_price: part.unit_cost, ordered_on: day(ordered), promised_on: day(promised),
      expected_on: expected === null ? null : day(expected), received_on: received === null ? null : day(received), status, buyer: sup.buyer, expedite: 'no', freight_mode: 'standard', supplier_note: note };
    purchase_orders.push(po);
    return po;
  };
  // A year of received purchase orders for every part, and some open ones.
  for (const part of parts) {
    for (let k = 0; k < int(3, 6); k++) {
      const ordered = -int(40, 360); const promised = ordered + int(10, 35);
      newPo(part, { ordered, promised, received: Math.min(-1, promised + (rnd() < 0.15 ? int(1, 9) : -int(0, 3))), status: 'received', qty: int(20, 400) });
    }
    if (!part.part_no.startsWith('P-101') && rnd() < 0.5) { const ordered = -int(3, 20); newPo(part, { ordered, promised: ordered + int(14, 30), status: 'open', qty: int(40, 300) }); }
  }
  // Halden Castings (SUP-101): told Quellbrook on 28 Dec that open orders are three weeks late (furnace relined).
  const haldenOpen = {};
  for (const [pn, promised] of [['P-10101', 4], ['P-10101', 15], ['P-10102', 6], ['P-10103', 9], ['P-10104', 12], ['P-10105', 18], ['P-10107', 22]]) {
    const part = parts.find((p) => p.part_no === pn);
    const po = newPo(part, { ordered: promised - 30, promised, expected: promised + 21, status: 'open', qty: int(60, 160), note: 'Delay advised 28/12: furnace relining, revised dates +21 days' });
    (haldenOpen[pn] ??= []).push(po);
  }
  const stock = [];
  for (const site of SITES.map((s) => s[0])) for (const part of parts) {
    const on = part.part_no.startsWith('P-101') ? int(0, 6) : int(20, 600);
    stock.push({ stock_id: `${site}-${part.part_no}`, part_no: part.part_no, site_code: site, on_hand: on, allocated: Math.min(on, int(0, Math.floor(on / 2))) });
  }

  // ---------------- Sales orders, work orders, materials ----------------
  const sales_orders = []; const shipments = []; const work_orders = []; const job_materials = []; const inspections = []; const certificates = []; const nonconformances = [];
  let soN = 60001; let jobN = 70001; let lineN = 1; let inspN = 5001; let shipN = 88001; let ncrN = 301;
  const receivedPoFor = (pn) => purchase_orders.filter((p) => p.part_no === pn && p.status === 'received');
  const addOrder = ({ customer, product, ordered, promisedShip, status, site, qty }) => {
    const so = { so_no: `SO-${soN++}`, customer_id: customer.customer_id, product_no: product.product_no, qty, order_value: money(qty * int(180, 2400)),
      ordered_on: day(ordered), promised_ship_on: day(promisedShip), shipped_on: null, status, site_code: site, hold_reason: null };
    sales_orders.push(so);
    return so;
  };
  const addJob = (so, product, { start, due, status, rev = product.current_rev, completed = null, materials = 'received', haldenPo = null }) => {
    const job = { job_no: `WO-${jobN++}`, so_no: so.so_no, product_no: product.product_no, site_code: so.site_code, drawing_rev: rev,
      planned_start: day(start), due_on: day(due), completed_on: completed === null ? null : day(completed), status };
    work_orders.push(job);
    for (const line of bom_lines.filter((b) => b.product_no === product.product_no)) {
      const need = line.qty_per * so.qty;
      const lot = haldenPo !== null && line.part_no.startsWith('P-101') ? haldenPo : pick(receivedPoFor(line.part_no));
      const issued = materials === 'received' && lot.status === 'received' ? need : 0;
      job_materials.push({ line_id: `JM-${pad(lineN++, 6)}`, job_no: job.job_no, part_no: line.part_no, qty_required: need, qty_issued: issued, po_no: lot.po_no });
    }
    return job;
  };
  // History: a year of shipped orders, with their shipments; some went out late, some by expensive express freight, some
  // held at release for paperwork, some needed rework.
  for (let i = 0; i < 260; i++) {
    const customer = pick(customers); const product = pick(products); const site = pick(SITES)[0];
    const ordered = -int(40, 365); const promisedShip = ordered + int(21, 45);
    const hold = rnd() < 0.12 ? int(2, 9) : 0;
    const late = rnd() < 0.14 ? int(1, 12) : 0;
    const shipped = Math.min(-1, promisedShip + late + hold - (late + hold === 0 ? int(0, 3) : 0));
    const so = addOrder({ customer, product, ordered, promisedShip, status: 'shipped', site, qty: int(2, 60) });
    so.shipped_on = day(shipped);
    if (hold > 0) so.hold_reason = pick(['Awaiting inspection sign-off', 'Certificate of conformity missing for casting lot', 'Drawing revision query', 'Awaiting inspection sign-off']);
    const job = addJob(so, product, { start: ordered + 3, due: promisedShip - 2, status: 'complete', rev: product.current_rev === 'C' && shipped < dayN(product.rev_released_on) ? 'B' : product.current_rev, completed: Math.min(shipped - 1, promisedShip - 2 + late) });
    inspections.push({ insp_no: `INS-${inspN++}`, job_no: job.job_no, inspected_rev: job.drawing_rev, result: 'pass', inspector: pick(INSPECTORS), inspected_on: day(shipped - 1 - hold),
      signed_off_by: pick(INSPECTORS), signed_off_on: day(shipped - 1) });
    const expedited = late > 0 && rnd() < 0.6;
    const promisedDelivery = promisedShip + 3;
    shipments.push({ shipment_no: `SH-${shipN++}`, so_no: so.so_no, shipped_on: so.shipped_on, carrier: expedited ? pick(['Kestle Express Air', 'Overnight Direct']) : pick(['Midshire Haulage', 'Trent Valley Freight', 'Northway Logistics']),
      freight_mode: expedited ? 'expedited' : 'standard', freight_cost: money(expedited ? int(450, 2600) : int(60, 380)), promised_delivery_on: day(promisedDelivery),
      delivered_on: day(Math.min(-1, shipped + (expedited ? 1 : int(1, 2)))) });
    if (rnd() < 0.09) {
      const raised = shipped - int(3, 10);
      nonconformances.push({ ncr_no: `NCR-${ncrN++}`, job_no: job.job_no, raised_on: day(raised), closed_on: day(raised + int(1, 6)),
        defect: pick(['Bore oversize', 'Port thread damaged', 'Surface finish out of tolerance', 'Leak at test', 'Wrong seal fitted']),
        disposition: pick(['rework', 'rework', 'scrap', 'use as is']), rework_hours: int(2, 18), cost: money(int(120, 2400)) });
    }
  }
  // Use case 1: open orders whose jobs wait on Halden's late castings.
  const ucCustomers = [customers[1], customers[4], customers[6], customers[9], customers[13], customers[20]];
  const halden = [];
  const plan1 = [
    // [product index, halden part, po index, start, due, promised ship, customer]
    [0, 'P-10101', 0, 3, 10, 12, 0], [1, 'P-10101', 0, 5, 12, 14, 1], [0, 'P-10101', 1, 15, 22, 25, 2], [3, 'P-10102', 0, 7, 14, 16, 3],
    [2, 'P-10102', 0, 8, 15, 17, 4], [5, 'P-10103', 0, 10, 17, 19, 5], [8, 'P-10104', 0, 13, 20, 23, 0], [4, 'P-10105', 0, 19, 26, 28, 2],
    [12, 'P-10107', 0, 23, 30, 33, 3],
    // Two with room: their promised dates are well after the castings now arrive.
    [6, 'P-10103', 0, 10, 17, 58, 1], [9, 'P-10104', 0, 13, 20, 62, 4],
  ];
  for (const [pi, pn, k, start, due, ship, ci] of plan1) {
    const product = products[pi]; const customer = ucCustomers[ci];
    const so = addOrder({ customer, product, ordered: -int(8, 25), promisedShip: ship, status: 'in production', site: pick(SITES)[0], qty: int(4, 30) });
    const po = haldenOpen[pn][k];
    const job = addJob(so, product, { start, due, status: 'planned', materials: 'waiting', haldenPo: po });
    const arrives = dayN(po.expected_on);
    const ready = arrives + (due - start); // the job can start only when the castings come
    halden.push({ so_no: so.so_no, customer_id: customer.customer_id, job_no: job.job_no, po_no: po.po_no, part_no: pn, promised_ship_on: so.promised_ship_on,
      earliest_ship_on: day(ready + 2), misses: ready + 2 > ship, order_value: so.order_value });
  }
  // Other open orders, in production, not waiting on Halden.
  for (let i = 0; i < 34; i++) {
    const product = pick(products.filter((p, j) => ![0, 1, 2, 3, 4, 5, 8, 9, 6, 12].includes(j)));
    const start = int(-10, 20);
    const so = addOrder({ customer: pick(customers), product, ordered: start - int(5, 20), promisedShip: start + int(10, 30), status: 'in production', site: pick(SITES)[0], qty: int(2, 40) });
    addJob(so, product, { start, due: start + int(5, 9), status: start <= 0 ? 'in progress' : 'planned' });
  }
  // Use case 2: thirty orders ready to ship; nine of them have something wrong in their release evidence.
  const release = [];
  const blockers = { 0: ['sign-off'], 1: ['sign-off'], 2: ['sign-off'], 3: ['sign-off', 'revision'], 4: ['revision'], 5: ['revision'], 6: ['certificate'], 7: ['certificate'], 8: ['certificate'] };
  const revised = [products[2], products[5], products[8], products[12]];
  for (let i = 0; i < 30; i++) {
    const wrong = blockers[i] ?? [];
    const product = wrong.includes('revision') ? revised[i % 4] : (i < 12 ? revised[i % 4] : pick(products));
    const customer = pick(customers);
    const so = addOrder({ customer, product, ordered: -int(20, 40), promisedShip: int(1, 8), status: 'ready to ship', site: pick(SITES)[0], qty: int(2, 30) });
    const job = addJob(so, product, { start: -int(10, 18), due: -int(1, 4), status: 'complete', rev: wrong.includes('revision') ? 'B' : product.current_rev, completed: -int(1, 3) });
    const inspected = -int(1, 2);
    const signed = !wrong.includes('sign-off');
    const insp = { insp_no: `INS-${inspN++}`, job_no: job.job_no, inspected_rev: job.drawing_rev, result: 'pass', inspector: pick(INSPECTORS), inspected_on: day(inspected),
      signed_off_by: signed ? pick(INSPECTORS) : null, signed_off_on: signed ? day(inspected) : null };
    inspections.push(insp);
    const lines = job_materials.filter((l) => l.job_no === job.job_no);
    if (wrong.includes('certificate')) lines[0].certMissing = i === 8 ? 'rejected' : 'none';
    release.push({ so_no: so.so_no, job_no: job.job_no, product_no: product.product_no, blockers: wrong, who: wrong.map((w) => w === 'sign-off' ? 'Quality inspection' : w === 'revision' ? product.design_authority : 'Purchasing') });
  }
  // Certificates of conformity: one for every received lot, except the lots planted as missing or rejected.
  let certN = 9001;
  const missing = new Map(job_materials.filter((l) => l.certMissing).map((l) => [l.po_no, l.certMissing]));
  for (const po of purchase_orders.filter((p) => p.status === 'received')) {
    const m = missing.get(po.po_no);
    if (m === 'none') continue;
    certificates.push({ cert_no: `COC-${certN++}`, po_no: po.po_no, part_no: po.part_no, supplier_id: po.supplier_id, received_on: po.received_on,
      status: m === 'rejected' ? 'rejected' : 'accepted', checked_by: pick(INSPECTORS) });
  }
  // A lot whose certificate is missing or rejected affects every job that drew from it: the truth follows the lot.
  for (const r of release) {
    const lots = job_materials.filter((l) => l.job_no === r.job_no).map((l) => l.po_no);
    if (lots.some((po) => missing.has(po)) && !r.blockers.includes('certificate')) { r.blockers.push('certificate'); r.who.push('Purchasing'); }
  }
  for (const l of job_materials) delete l.certMissing;

  // ---------------- CMMS and site reports ----------------
  const MODELS = [['HX-400 hydraulic press', 'Varden Presses', 'press'], ['TL-25 CNC lathe', 'Mortimer Machine Tools', 'lathe'], ['VMC-850 machining centre', 'Mortimer Machine Tools', 'machining centre'],
    ['AC-75 air compressor', 'Arden Air', 'compressor'], ['Leak test rig LT-2', 'Quellbrook (in-house)', 'test rig'], ['Paint booth PB-6', 'Coatwell', 'paint booth'],
    ['Overhead crane 5t', 'Liftmaster UK', 'crane'], ['Honing machine HM-3', 'Sunderby', 'hone']];
  const assets = []; let assetN = 1001;
  for (const [site] of SITES) for (const [model, maker, kind] of MODELS) {
    const n = model.startsWith('HX-400') ? 2 : model.startsWith('TL-25') || model.startsWith('VMC') ? 3 : 1;
    for (let k = 0; k < n; k++) assets.push({ asset_tag: `AST-${assetN++}`, site_code: site, description: `${kind} ${k + 1}`, model, maker, installed_on: day(-int(400, 4000)),
      criticality: kind === 'press' || kind === 'machining centre' ? 'high' : pick(['medium', 'low', 'medium']) });
  }
  const tickets = []; let ticketN = 30001;
  const FAULTS = {
    seal: { DER: ['HYD-SEAL', ['Main ram seal leaking, oil on bed', 'Seal failure main cylinder', 'Ram seal blown again', 'Hydraulic oil leak at ram seal']],
      TEL: ['HYD-LEAK', ['Oil leak from main cylinder', 'Cylinder gland leaking', 'Leak at press ram, seal replaced', 'Press losing pressure, leaking at ram']],
      ROT: ['H-SEAL', ['Ram seal failed', 'Main cylinder seal worn out, leaking', 'Hydraulic leak press ram', 'Seal kit replaced on ram']] },
    prv: { DER: ['AIR-PRV', ['Compressor tripped on relief valve', 'PRV lifting, compressor tripping']], TEL: ['COMP-TRIP', ['Compressor trips under load', 'Relief valve venting, compressor tripped']], ROT: ['AIR-PRV', ['Relief valve lifting early']] },
  };
  const GENERIC = [['ELEC', 'Electrical fault, contactor replaced'], ['LUBE', 'Lubrication system alarm'], ['GUARD', 'Guard interlock fault'], ['SPDL', 'Spindle vibration high'],
    ['COOL', 'Coolant pump failed'], ['SENS', 'Proximity sensor misaligned'], ['BELT', 'Drive belt worn'], ['CTRL', 'Controller fault, reset'], ['HOSE', 'Hose burst on auxiliary circuit']];
  const ticket = (asset, opened, family, code, text, cost) => {
    const closed = opened + int(0, 3);
    const t = { ticket_no: `MT-${ticketN++}`, asset_tag: asset.asset_tag, opened_on: day(opened), closed_on: closed >= 0 ? null : day(closed), fault_code: code, description: text,
      callout: rnd() < 0.8 ? 'yes' : 'no', engineer: pick(ENGINEERS), downtime_hours: family === 'seal' ? int(6, 30) : int(1, 10),
      labour_cost: money(int(120, 900)), parts_cost: money(cost), status: closed >= 0 ? 'open' : 'closed', family };
    tickets.push(t);
  };
  // The recurring fault: the HX-400 presses' ram seals fail again and again at every site, coded differently at each.
  for (const a of assets.filter((x) => x.model.startsWith('HX-400'))) {
    let d = -int(330, 360);
    while (d < -2) {
      const [code, texts] = FAULTS.seal[a.site_code];
      ticket(a, d, 'seal', code, pick(texts), int(380, 1400));
      d += int(14, 45);
    }
  }
  for (const a of assets.filter((x) => x.model.startsWith('AC-75'))) {
    let d = -int(300, 340);
    while (d < -5) { const [code, texts] = FAULTS.prv[a.site_code]; ticket(a, d, 'prv', code, pick(texts), int(60, 300)); d += int(30, 80); }
  }
  for (let i = 0; i < 260; i++) { const a = pick(assets); const [code, text] = pick(GENERIC); ticket(a, -int(1, 360), 'other', code, text, int(20, 700)); }
  tickets.sort((x, y) => x.opened_on.localeCompare(y.opened_on));
  tickets.forEach((t, i) => { t.ticket_no = `MT-${30001 + i}`; });
  const work_requests = [{ request_no: 'WR-0001', asset_tag: assets[3].asset_tag, raised_on: day(-12), summary: 'Replace worn guarding on lathe', priority: 'normal', status: 'open', raised_by: 'Neil Barker' }];
  const reports = []; let repN = 1;
  for (let d = -90; d <= -1; d++) for (const [site] of SITES) {
    if (rnd() < 0.35) continue;
    const press = assets.find((a) => a.site_code === site && a.model.startsWith('HX-400'));
    const recent = tickets.find((t) => t.asset_tag === press.asset_tag && Math.abs(dayN(t.opened_on) - d) <= 1);
    const summary = recent ? pick([`Press ${press.asset_tag} down again with a ram leak, engineer called out. Lost most of the shift on cylinder work.`,
      `${press.asset_tag} leaking at the main ram, second time this month. Jobs moved to the other press.`, `Hydraulic leak on press ${press.asset_tag}; maintenance replaced seals, back up by end of shift.`])
      : pick(['Good shift, all cells running.', 'Short of one setter, output down slightly.', 'Waiting on castings for pump bodies, cell 2 idle for two hours.', 'Coolant topped up on lathes, no issues.',
        'Crane inspection done, all clear.', 'Paint booth filters changed.', 'Leak test rig recalibrated after drift.']);
    reports.push({ report_id: `SR-${pad(repN++, 5)}`, site_code: site, shift_date: day(d), shift: pick(['early', 'late', 'night']), author: pick(MANAGERS), summary });
  }

  // ---------------- Ostrey (acquired) ----------------
  // Eleven of Ostrey's accounts are Quellbrook customers under other names; two of those lack a VAT number; four have other
  // payment terms in Ostrey's contract than in Quellbrook's, and two a different postcode.
  const VARIANT = (n) => n.replace(/ Ltd$/, ' Limited').toUpperCase();
  const shared = [[1, (n) => VARIANT(n)], [4, (n) => n.replace(' Ltd', '')], [6, (n) => n.replace('Equipment', 'Equip.')], [9, (n) => n.replace(' Ltd', ' Limited')],
    [13, (n) => n.replace('Services', 'Svcs')], [17, (n) => n.replace(' Ltd', ' (UK) Ltd')], [20, (n) => n.toUpperCase()], [24, (n) => n.replace('Systems', 'Sys.')],
    [26, (n) => n.replace(' Ltd', '')], [30, (n) => n.replace('Gantry Cranes', 'Gantry Crane Co')], [33, (n) => n.replace(' Ltd', ' Limited')]];
  const OSTREY_OWN = ['Tamsin Water Services', 'Wrexley Process Plant', 'Calder Brewing Co', 'Severnside Chemicals', 'Bramwell District Heating', 'Ouseburn Paper Mill',
    'Kinnaird Distillery', 'Lochend Fish Farms', 'Glenrothes Bottling', 'Avonmouth Biofuels', 'Fairlie Desalination', 'Mersey Tank Storage', 'Dalry Creamery',
    'Irvine Pharma Supplies', 'Bathgate Food Processing', 'Hexham Water Board', 'Carron Valley Dairies', 'Ardrossan Marine Fuels', 'Govan Dock Pumps', 'Larbert Foundry',
    'Kilwinning Steam Systems', 'Stranraer Ferries Engineering', 'Cumbernauld Coatings', 'Motherwell Sludge Treatment', 'Livingston Clean Rooms', 'Penicuik Paper', 'Alloa Maltings', 'Prestwick Fuels'];
  const accounts = []; let acctN = 1;
  const duplicates = []; const conflicts = [];
  for (const [ci, rename] of shared) {
    const c = customers[ci];
    const k = accounts.length;
    const noVat = k === 3 || k === 7;
    const moved = k === 5 || k === 9;
    const a = { acct_code: `OVC-A${pad(acctN++, 3)}`, account_name: rename(c.name), vat_number: noVat ? null : c.vat_no.replace(/ /g, ''), post_code: moved ? POSTCODES[40 - (k % 3)] : c.postcode,
      payment_terms: `Net ${c.credit_terms_days}`, owner: pick(['Morag Stewart', 'Iain Fraser', 'Kirsty Boyd']) };
    accounts.push(a);
    duplicates.push({ customer_id: c.customer_id, acct_code: a.acct_code, by: noVat ? 'name and postcode' : 'VAT number' });
    if (moved) conflicts.push({ customer_id: c.customer_id, acct_code: a.acct_code, field: 'postcode', quellbrook: c.postcode, ostrey: a.post_code });
  }
  for (const name of OSTREY_OWN) accounts.push({ acct_code: `OVC-A${pad(acctN++, 3)}`, account_name: name, vat_number: vat().replace(/ /g, ''), post_code: pick(['PA1 2BE', 'KA12 8EP', 'G51 2LB', 'FK1 1XA', 'EH54 6QT', 'ML1 1TT', 'KA7 1UU']), payment_terms: pick(['Net 30', 'Net 30', 'Net 60', 'Net 45']), owner: pick(['Morag Stewart', 'Iain Fraser', 'Kirsty Boyd']) });
  const ost_contracts = accounts.map((a, i) => {
    const dup = duplicates.find((d) => d.acct_code === a.acct_code);
    const qc = dup ? contracts.find((c) => c.customer_id === dup.customer_id) : null;
    const differ = dup && [0, 2, 6, 10].includes(duplicates.indexOf(dup));
    const terms = qc ? (differ ? (qc.payment_terms_days === 30 ? 60 : 30) : qc.payment_terms_days) : pick([30, 45, 60]);
    if (differ) conflicts.push({ customer_id: dup.customer_id, acct_code: a.acct_code, field: 'payment terms (days)', quellbrook: qc.payment_terms_days, ostrey: terms });
    return { contract_ref: `OVC/K/${pad(1101 + i, 4)}`, acct_code: a.acct_code, start_date: day(-int(100, 800)), end_date: day(int(90, 900)), annual_value: int(15, 400) * 1000,
      payment_terms_days: terms, penalty_per_day: rnd() < 0.3 ? int(2, 8) * 50 : 0 };
  });
  const VENDOR_SHARED = [[0, (n) => n.replace(' Ltd', ' Limited')], [2, (n) => n.replace('&', 'and')], [3, (n) => n], [4, (n) => n.replace(' Ltd', ' (UK) Ltd')], [8, (n) => n.toUpperCase()], [15, (n) => n.replace(' Ltd', '')]];
  const vendors = []; const vendorDuplicates = [];
  for (const [si, rename] of VENDOR_SHARED) {
    const s = suppliers[si];
    const v = { vendor_code: `V${pad(vendors.length + 1, 4)}`, vendor_name: rename(s.name), vat_number: s.vat_no.replace(/ /g, ''), country: s.country, category: s.category };
    vendors.push(v); vendorDuplicates.push({ supplier_id: s.supplier_id, vendor_code: v.vendor_code });
  }
  for (const [name, category] of [['Clyde Valve Forgings', 'forgings'], ['Paisley Gauge Co', 'instruments'], ['Ayr Bronze Foundry', 'castings'], ['Falkirk Actuators', 'actuators'],
    ['Kelvin PTFE Products', 'seals'], ['Leven Machining', 'machined parts'], ['Renfrew Packaging', 'packaging'], ['Dumbarton Stainless', 'steel'], ['Greenock Coatings', 'finishing'],
    ['Stirling Electrical', 'electronics'], ['Johnstone Fixings', 'fasteners'], ['Barrhead Springs', 'springs'], ['Kilmarnock Castings', 'castings'], ['Erskine Test Services', 'testing']])
    vendors.push({ vendor_code: `V${pad(vendors.length + 1, 4)}`, vendor_name: name, vat_number: vat().replace(/ /g, ''), country: 'United Kingdom', category });
  const orders = []; let ordN = 1;
  for (let i = 0; i < 220; i++) {
    const a = pick(accounts); const placed = -int(1, 365); const shipBy = placed + int(14, 40);
    const shipped = shipBy < -3 ? Math.min(-1, shipBy + (rnd() < 0.18 ? int(1, 10) : -int(0, 4))) : null;
    orders.push({ order_ref: `OVC-SO-${pad(ordN++, 5)}`, acct_code: a.acct_code, item_code: pick(['BV-50 ball valve', 'GV-80 gate valve', 'CV-25 check valve', 'BF-150 butterfly valve', 'NV-12 needle valve']),
      value: money(int(400, 38000) + rnd()), order_date: day(placed), ship_by: day(shipBy), shipped_date: shipped === null ? null : day(shipped), status: shipped === null ? 'open' : 'shipped' });
  }

  const data = { sites, suppliers, parts, purchase_orders, stock, customers, contracts, sales_orders, shipments, work_orders, job_materials, products, bom_lines, change_notices,
    inspections, certificates, nonconformances, assets, tickets, work_requests, reports, accounts, vendors, ost_contracts, orders };
  const truth = computeTruth(data, { halden, release, duplicates, conflicts, vendorDuplicates });
  for (const t of tickets) delete t.family;
  const helpers = { day, dayN, rnd, pick, int, money, pad };
  truth.more = extend(data, truth, helpers);
  const hot = hotels(helpers);
  Object.assign(data, hot.data);
  truth.hotels = hot.truth;
  return { data, truth };
}

function computeTruth(d, planted) {
  const in12 = (iso) => iso !== null && dayN(iso) >= -365;
  const shipped12 = d.shipments.filter((s) => in12(s.shipped_on));
  // Repeat callouts: a callout on an asset within 30 days of an earlier ticket on the same asset for the same fault family.
  const byAsset = {};
  for (const t of d.tickets) (byAsset[t.asset_tag] ??= []).push(t);
  let repeat = 0; const repeatByFamily = {};
  for (const list of Object.values(byAsset)) for (let i = 1; i < list.length; i++) {
    const t = list[i];
    if (t.callout !== 'yes') continue;
    if (list.slice(0, i).some((p) => p.family === t.family && t.family !== 'other' && dayN(t.opened_on) - dayN(p.opened_on) <= 30)) { repeat++; repeatByFamily[t.family] = (repeatByFamily[t.family] ?? 0) + 1; }
  }
  const fam = (f) => d.tickets.filter((t) => t.family === f);
  const sum = (a, f) => Math.round(a.reduce((s, x) => s + f(x), 0) * 100) / 100;
  const seal = fam('seal');
  const assetsOf = (list) => [...new Set(list.map((t) => t.asset_tag))];
  const siteOf = (tag) => d.assets.find((a) => a.asset_tag === tag).site_code;
  return {
    today: TODAY,
    useCase1: {
      supplier: 'SUP-101 Halden Castings Ltd', lateOpenPos: d.purchase_orders.filter((p) => p.supplier_id === 'SUP-101' && p.status === 'open').map((p) => p.po_no),
      dependentOrders: planted.halden.map((h) => h.so_no), atRiskOrders: planted.halden.filter((h) => h.misses).map((h) => h.so_no),
      atRiskCustomers: [...new Set(planted.halden.filter((h) => h.misses).map((h) => h.customer_id))], atRiskValue: sum(planted.halden.filter((h) => h.misses), (h) => h.order_value),
      detail: planted.halden,
      baseline12m: { expeditedShipments: shipped12.filter((s) => s.freight_mode === 'expedited').length, expeditedFreightSpend: sum(shipped12.filter((s) => s.freight_mode === 'expedited'), (s) => s.freight_cost),
        missedDeliveries: shipped12.filter((s) => s.delivered_on > s.promised_delivery_on).length, shipments: shipped12.length },
    },
    useCase2: {
      readyToShip: planted.release.map((r) => r.so_no), blocked: planted.release.filter((r) => r.blockers.length > 0),
      baseline12m: { heldOrders: d.sales_orders.filter((s) => s.hold_reason !== null && s.status === 'shipped').length, reworkNcrs: d.nonconformances.filter((n) => n.disposition === 'rework').length,
        reworkHours: sum(d.nonconformances.filter((n) => n.disposition === 'rework'), (n) => n.rework_hours), ncrCost: sum(d.nonconformances, (n) => n.cost) },
    },
    useCase3: {
      recurringFault: 'HX-400 hydraulic press ram seal failure (coded HYD-SEAL at Derby, HYD-LEAK at Telford, H-SEAL at Rotherham)',
      sealTickets: seal.length, sealAssets: assetsOf(seal), sealSites: [...new Set(assetsOf(seal).map(siteOf))], sealDowntimeHours: sum(seal, (t) => t.downtime_hours),
      sealSpend: sum(seal, (t) => t.labour_cost + t.parts_cost), secondFault: 'AC-75 compressor relief valve trips', prvTickets: fam('prv').length,
      repeatCallouts: repeat, repeatByFamily,
      baseline12m: { tickets: d.tickets.length, callouts: d.tickets.filter((t) => t.callout === 'yes').length, downtimeHours: sum(d.tickets, (t) => t.downtime_hours), spend: sum(d.tickets, (t) => t.labour_cost + t.parts_cost) },
    },
    useCase4: { customerDuplicates: planted.duplicates, conflicts: planted.conflicts, supplierDuplicates: planted.vendorDuplicates, ostreyAccounts: d.accounts.length, quellbrookCustomers: d.customers.length,
      pairsAPersonWouldCompare: d.accounts.length * d.customers.length + d.vendors.length * d.suppliers.length },
  };
}

export const SYSTEMS = {
  erp: { title: 'Quellbrook ERP', resources: { suppliers: 'supplier_id', parts: 'part_no', purchase_orders: 'po_no', stock: 'stock_id', customers: 'customer_id', contracts: 'contract_no', sales_orders: 'so_no', shipments: 'shipment_no', supplier_agreements: 'agreement_ref', po_approvals: 'approval_id' } },
  mes: { title: 'Quellbrook Production (MES)', resources: { work_orders: 'job_no', job_materials: 'line_id', schedule_changes: 'change_id' } },
  plm: { title: 'Quellbrook Design (PLM)', resources: { products: 'product_no', bom_lines: 'bom_id', change_notices: 'ecn_no' } },
  qms: { title: 'Quellbrook Quality (QMS)', resources: { inspections: 'insp_no', certificates: 'cert_no', nonconformances: 'ncr_no', supplier_approvals: 'approval_id', returns: 'rma_no' } },
  cmms: { title: 'Quellbrook Maintenance (CMMS)', resources: { sites: 'site_code', assets: 'asset_tag', tickets: 'ticket_no', work_requests: 'request_no' } },
  sitelog: { title: 'Quellbrook Site Log', resources: { reports: 'report_id' } },
  ostrey: { title: 'Ostrey Valve Co. Business System', resources: { accounts: 'acct_code', vendors: 'vendor_code', contracts: 'contract_ref', orders: 'order_ref' } },
  finance: { title: 'Quellbrook Finance', resources: { supplier_invoices: 'inv_id', goods_receipts: 'grn_no', payments: 'payment_id', credit_notes: 'credit_id', supplier_statements: 'line_id', customer_invoices: 'ar_inv_no', customer_credits: 'credit_ref' } },
  projects: { title: 'Quellbrook Projects', resources: { projects: 'project_no', milestones: 'milestone_id', timesheets: 'ts_id', cost_lines: 'cost_id', project_documents: 'doc_id' } },
  people: { title: 'Quellbrook People (HR and Training)', resources: { staff: 'person_id', qualifications: 'qual_id', task_requirements: 'requirement_id', shifts: 'shift_id', assignments: 'assignment_id' } },
  service: { title: 'Quellbrook Service Desk', resources: { cases: 'case_no', commitments: 'commitment_id', customer_sites: 'site_id', onboarding: 'onboarding_id' } },
  compliance: { title: 'Quellbrook Compliance', resources: { controls: 'control_id', evidence: 'evidence_id', audit_findings: 'finding_id', audit_actions: 'action_id', auditor_requests: 'request_id', agreed_kpis: 'kpi_id' } },
  pms: { title: 'Larchmere Property Management', resources: { properties: 'property_code', rooms: 'room_id', bookings: 'booking_ref', room_status: 'room_id' } },
  guestdesk: { title: 'Larchmere Guest Desk', resources: { reviews: 'review_id', guest_tickets: 'ticket_id' } },
  hotelmaint: { title: 'Larchmere Maintenance', resources: { work_orders: 'wo_id' } },
};
// What each system lets a caller change (PATCH) and raise (POST), as the real system would.
const WRITABLE = {
  purchase_orders: ['expedite', 'freight_mode', 'expected_on', 'supplier_id'], sales_orders: ['status', 'hold_reason', 'promised_ship_on'],
  work_orders: ['planned_start', 'due_on', 'status', 'line'], tickets: ['status'], work_requests: ['status', 'priority'], supplier_invoices: ['status', 'dispute_reason'],
  cases: ['owner', 'status', 'priority'], commitments: ['status', 'due_on', 'owner'], shifts: ['person_id'], bookings: ['room_id'], hotel_work_orders: ['priority', 'status'],
  audit_actions: ['owner', 'due_on'],
};
const CREATABLE = { work_requests: ['asset_tag', 'summary', 'priority', 'raised_by'], customer_credits: ['customer_id', 'amount', 'reason', 'case_no', 'approved_by'] };
const EMPTY = { customer_credits: { credit_ref: 'CC-0001', customer_id: 'C-2001', amount: 100.5, reason: 'text', case_no: 'CS-00001', approved_by: 'name', raised_on: '2026-12-30' } };
const PREFIX = { work_requests: 'WR-', customer_credits: 'CC-' };
const tableOf = (system, resource) => (system === 'ostrey' && resource === 'contracts' ? 'ost_contracts' : system === 'hotelmaint' && resource === 'work_orders' ? 'hotel_work_orders' : resource);

const typeOf = (k, v) => (typeof v === 'number' ? { type: Number.isInteger(v) ? 'integer' : 'number' }
  : /_on$|_date$|^ship_by$|^valid_(from|to)$|^week_ending$|^since$|^expected_back$/.test(k) ? { type: 'string', format: 'date' } : { type: 'string' });

function openapi(system, data) {
  const sys = SYSTEMS[system];
  const schemas = {}; const paths = {};
  for (const [resource, key] of Object.entries(sys.resources)) {
    const rows = data[tableOf(system, resource)];
    const first = rows.find((r) => Object.values(r).every((v) => v !== null)) ?? rows[0] ?? EMPTY[resource];
    const name = resource.replace(/(^|_)(\w)/g, (_m, _s, c) => c.toUpperCase()).replace(/s$/, '').replace(/Statu$/, 'Status');
    schemas[name] = { type: 'object', properties: Object.fromEntries(Object.keys(first).map((k) => [k, { ...typeOf(k, first[k] ?? rows.find((r) => r[k] !== null)?.[k] ?? ''), nullable: true,
      ...(k === key ? { description: 'Unique identifier' } : {}) }])) };
    const page = { type: 'object', properties: { data: { type: 'array', items: { $ref: `#/components/schemas/${name}` } }, total: { type: 'integer' },
      next_offset: { type: 'integer', nullable: true, description: 'Pass as offset for the next page; null when there is none' } } };
    const one = { 200: { description: 'The record', content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } }, 404: { description: 'No such record' } };
    paths[`/${resource}`] = { get: { summary: `List ${resource.replace(/_/g, ' ')}`, operationId: `list_${resource}`,
      parameters: [{ name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, maximum: 200 } }],
      responses: { 200: { description: 'A page', content: { 'application/json': { schema: page } } } } } };
    if (CREATABLE[resource]) paths[`/${resource}`].post = { summary: `Raise a ${resource.replace(/_/g, ' ').replace(/s$/, '')}`, operationId: `create_${resource}`,
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: CREATABLE[resource].slice(0, 2), properties: Object.fromEntries(CREATABLE[resource].map((k) => [k, { type: 'string' }])) } } } },
      responses: { 201: one[200] } };
    paths[`/${resource}/{${key}}`] = { get: { summary: `Get one ${resource.replace(/_/g, ' ').replace(/s$/, '')}`, operationId: `get_${resource}`, parameters: [{ name: key, in: 'path', required: true, schema: { type: 'string' } }], responses: one } };
    const writable = WRITABLE[tableOf(system, resource)];
    if (writable) paths[`/${resource}/{${key}}`].patch = { summary: `Update a ${resource.replace(/_/g, ' ').replace(/s$/, '')}`, operationId: `update_${resource}`,
      parameters: [{ name: key, in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: Object.fromEntries(writable.map((k) => [k, typeOf(k, first[k] ?? '')])) } } } },
      responses: one };
  }
  return { openapi: '3.0.3', info: { title: `${sys.title} API`, version: '2.4.0', description: system === 'ostrey' ? 'Ostrey Valve Co. business system (accounts, vendors, contracts, sales orders).' : `${sys.title}, Quellbrook Precision Engineering Ltd.` },
    servers: [{ url: `http://127.0.0.1:${PORT}/${system}` }], components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }, schemas }, security: [{ bearer: [] }], paths };
}

const STATE = `${DIR}/quellbrook.json`;
export function load() {
  if (existsSync(STATE)) return JSON.parse(readFileSync(STATE, 'utf8'));
  const made = make();
  writeFileSync(STATE, JSON.stringify(made.data));
  writeFileSync(`${DIR}/truth.json`, JSON.stringify(made.truth, null, 1));
  return made.data;
}

export function serve(data = load()) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const [, system, resource, id] = url.pathname.split('/').map((s) => (s === undefined ? s : decodeURIComponent(s)));
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!SYSTEMS[system]) return json(404, { error: 'not found' });
    // ENG-804 point 20: a system made to stop answering (a feed falling behind), by a file named down-<system> here.
    if (existsSync(`${DIR}/down-${system}`)) return json(503, { error: 'service unavailable' });
    if (resource === 'openapi.json') return json(200, openapi(system, data));
    if (req.headers.authorization !== `Bearer ${TOKENS[system]}`) return json(401, { error: 'unauthorised' });
    const key = SYSTEMS[system].resources[resource];
    if (!key) return json(404, { error: 'not found' });
    const rows = data[tableOf(system, resource)];
    const chunks = []; for await (const c of req) chunks.push(c);
    let body = {};
    if (chunks.length) { try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(400, { error: 'not JSON' }); } }
    if (id === undefined && req.method === 'GET') {
      const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0));
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 100)));
      return json(200, { data: rows.slice(offset, offset + limit), total: rows.length, next_offset: offset + limit < rows.length ? offset + limit : null });
    }
    if (id === undefined && req.method === 'POST' && CREATABLE[resource]) {
      for (const k of Object.keys(body)) if (!CREATABLE[resource].includes(k)) return json(422, { error: `${k} cannot be set` });
      const row = resource === 'work_requests' ? { [key]: `WR-${pad(rows.length + 1, 4)}`, asset_tag: null, raised_on: TODAY, summary: null, priority: 'normal', status: 'open', raised_by: null, ...body }
        : { [key]: `${PREFIX[resource]}${pad(rows.length + 1, 4)}`, ...Object.fromEntries(CREATABLE[resource].map((k) => [k, null])), raised_on: TODAY, ...body };
      rows.push(row); writeFileSync(STATE, JSON.stringify(data));
      console.log(new Date().toISOString(), 'POST', url.pathname, JSON.stringify(body));
      return json(201, row);
    }
    const row = rows.find((r) => r[key] === id);
    if (!row) return json(404, { error: 'no such record' });
    if (req.method === 'GET') return json(200, row);
    const w = WRITABLE[tableOf(system, resource)];
    if (req.method === 'PATCH' && w) {
      for (const k of Object.keys(body)) if (!w.includes(k)) return json(422, { error: `${k} cannot be changed` });
      Object.assign(row, body); writeFileSync(STATE, JSON.stringify(data));
      console.log(new Date().toISOString(), 'PATCH', url.pathname, JSON.stringify(body));
      return json(200, row);
    }
    return json(405, { error: 'method not allowed' });
  });
  server.listen(PORT, '127.0.0.1');
  return server;
}

if (process.argv[1]?.endsWith('systems.eval.mjs')) {
  if (process.argv[2] === 'truth') { const { truth } = make(); console.log(JSON.stringify(truth, null, 1)); }
  else { serve(); console.log(`Quellbrook's systems on http://127.0.0.1:${PORT} (${Object.keys(SYSTEMS).join(', ')})`); }
}
