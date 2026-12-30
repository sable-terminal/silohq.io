// ENG-804: the rest of Quellbrook's estate (finance, projects, people, service desk, compliance and a few more records in
// the first systems) and Larchmere Hotels, a second invented company. Problems are planted for the hundred use cases, and
// the truth about each is worked out from the records by a stated rule, so whatever Silo says can be checked.
export function extend(d, truth, h) {
  const { day, dayN, rnd, pick, int, money, pad } = h;
  const T = {};
  const sum = (a, f) => Math.round(a.reduce((s, x) => s + f(x), 0) * 100) / 100;
  const sup = (id) => d.suppliers.find((s) => s.supplier_id === id);
  const cust = (id) => d.customers.find((c) => c.customer_id === id);
  const STAFF_FIRST = ['Adam', 'Bella', 'Chris', 'Dina', 'Ed', 'Farah', 'George', 'Hana', 'Ian', 'Jess', 'Karl', 'Lena', 'Mo', 'Nina', 'Oli', 'Pat', 'Rosa', 'Sunil', 'Tara', 'Uma'];
  const STAFF_LAST = ['Ashby', 'Brook', 'Carver', 'Doyle', 'Ellis', 'Fowler', 'Gill', 'Hughes', 'Iqbal', 'Jones', 'Khan', 'Lowry', 'Marsh', 'Nolan', 'Owens', 'Price', 'Quinn', 'Reed'];

  // ---------- More in the first systems ----------
  d.suppliers.forEach((s) => { s.status = 'active'; });
  const castings = new Set(['P-10101', 'P-10103']);
  for (const p of d.parts) {
    if (!castings.has(p.part_no) && !p.part_no.startsWith('P-101') && rnd() < 0.7) p.alt_supplier = pick(d.suppliers.filter((s) => s.supplier_id !== p.preferred_supplier && s.supplier_id !== 'SUP-101')).supplier_id;
    p.critical = /^P-(1|5|6|8)/.test(p.part_no) ? 'yes' : 'no';
  }
  // Obsolete parts: superseded at revision C, still on the shelves, used by nothing.
  for (const [pn, desc, site, qty] of [['P-10199', 'Pump body casting rev A (superseded)', 'DER', 46], ['P-30099', 'Seal kit DCV-6 rev A (superseded)', 'TEL', 310], ['P-50099', 'Piston rod 63 chrome (superseded)', 'ROT', 85],
    ['P-60099', 'Control board PU-11 v1 (superseded)', 'DER', 24], ['P-70099', 'Spring pack PRV-20 old rate', 'TEL', 140]]) {
    d.parts.push({ part_no: pn, description: desc, category: 'obsolete', preferred_supplier: 'SUP-101', alt_supplier: null, unit_cost: money(int(8, 120) + rnd()), uom: 'each', critical: 'no' });
    for (const s of ['DER', 'TEL', 'ROT']) d.stock.push({ stock_id: `${s}-${pn}`, part_no: pn, site_code: s, on_hand: s === site ? qty : 0, allocated: 0 });
  }
  // Where each purchase order is delivered, and the agreement it is placed under.
  const agreements = d.suppliers.map((s, i) => {
    const expired = s.supplier_id === 'SUP-105' || s.supplier_id === 'SUP-106';
    const renewing = ['SUP-103', 'SUP-104', 'SUP-115'].includes(s.supplier_id);
    const notice = pick([30, 60, 90]);
    return { agreement_ref: `AGR-${pad(501 + i, 4)}`, supplier_id: s.supplier_id, valid_from: day(-int(500, 900)),
      valid_to: expired ? day(-int(35, 50)) : renewing ? day(notice + int(5, 30)) : day(int(200, 700)), notice_period_days: notice, owner: s.buyer, annual_spend_cap: int(50, 900) * 1000 };
  });
  for (const po of d.purchase_orders) { po.deliver_to = pick(['DER', 'TEL', 'ROT']); po.agreement_ref = agreements.find((a) => a.supplier_id === po.supplier_id).agreement_ref; }
  let poN = Math.max(...d.purchase_orders.map((p) => Number(p.po_no.slice(3)))) + 1;
  const addPo = (pn, o) => {
    const part = d.parts.find((p) => p.part_no === pn); const s = sup(part.preferred_supplier);
    const po = { po_no: `PO-${poN++}`, supplier_id: s.supplier_id, part_no: pn, qty: o.qty ?? int(40, 200), unit_price: part.unit_cost, ordered_on: day(o.ordered), promised_on: day(o.promised),
      expected_on: day(o.expected ?? o.promised), received_on: o.received === undefined ? null : day(o.received), status: o.received === undefined ? 'open' : 'received', buyer: s.buyer,
      expedite: 'no', freight_mode: 'standard', supplier_note: null, deliver_to: o.site ?? pick(['DER', 'TEL', 'ROT']), agreement_ref: agreements.find((a) => a.supplier_id === s.supplier_id).agreement_ref };
    d.purchase_orders.push(po);
    return po;
  };
  // Medway Pistons and Halden are late far more often on critical parts than anyone else.
  for (const po of d.purchase_orders.filter((p) => p.status === 'received' && (p.supplier_id === 'SUP-112' || p.supplier_id === 'SUP-101'))) {
    if (rnd() < 0.65) po.received_on = day(Math.min(-1, dayN(po.promised_on) + int(4, 16)));
  }
  // Open orders placed after the supplier's agreement had expired (Eden Fasteners, Frome Hydraulic Hose).
  const expiredPos = [addPo('P-40021', { ordered: -12, promised: 9, site: 'DER' }), addPo('P-40031', { ordered: -6, promised: 12, site: 'TEL' }), addPo('P-90002', { ordered: -15, promised: 6, site: 'ROT' })];
  // Purchase approvals: every order over £5,000 needs one before it is placed.
  const approvals = []; let apN = 1;
  const unapproved = []; const approvedLate = [];
  for (const po of d.purchase_orders) {
    const value = po.qty * po.unit_price;
    if (value < 5000) continue;
    const k = approvals.length;
    if (k % 23 === 5 && unapproved.length < 2 && po.status === 'open') { unapproved.push(po.po_no); continue; }
    const late = k % 19 === 7 && approvedLate.length < 4;
    if (late) approvedLate.push(po.po_no);
    approvals.push({ approval_id: `APR-${pad(apN++, 5)}`, po_no: po.po_no, approved_by: pick(['Graham Webb (Ops Director)', 'Susan Clay (Finance Director)']), approved_on: day(dayN(po.ordered_on) + (late ? int(3, 9) : -int(0, 2))), limit: value > 20000 ? 'director' : 'manager' });
  }
  if (unapproved.length < 2) {
    for (const pn of ['P-60011', 'P-80002']) { const po = addPo(pn, { ordered: -int(2, 8), promised: int(10, 20), qty: 180 }); unapproved.push(po.po_no); }
  }
  const expiredRefs = agreements.filter((a) => dayN(a.valid_to) < 0);
  const afterExpiry = () => d.purchase_orders.filter((p) => expiredRefs.some((a) => a.agreement_ref === p.agreement_ref && p.ordered_on > a.valid_to)).map((p) => p.po_no);
  T.unapprovedPurchasing = { placedBeforeApproval: approvedLate, noApproval: unapproved, againstExpiredAgreement: afterExpiry(),
    rule: 'Orders over £5,000 placed before their approval date or with no approval; open orders placed after their supplier agreement expired.' };
  T.expiredAgreementPos = { openPos: d.purchase_orders.filter((p) => p.status === 'open' && ['SUP-105', 'SUP-106'].includes(p.supplier_id)).map((p) => p.po_no), agreements: agreements.filter((a) => dayN(a.valid_to) < 0).map((a) => a.agreement_ref) };
  T.renewalExposure = { agreements: agreements.filter((a) => dayN(a.valid_to) >= 0 && dayN(a.valid_to) - a.notice_period_days <= 45).map((a) => ({ ref: a.agreement_ref, supplier: sup(a.supplier_id).name, valid_to: a.valid_to, notice: a.notice_period_days, owner: a.owner })),
    rule: 'Agreements whose notice date (end date less notice period) falls in the next 45 days.' };

  // Brackley Forgings: five orders due next week feed six planned jobs (use case 61).
  let soN = Math.max(...d.sales_orders.map((s) => Number(s.so_no.slice(3)))) + 1;
  let jobN = Math.max(...d.work_orders.map((w) => Number(w.job_no.slice(3)))) + 1;
  let lineN = d.job_materials.length + 1;
  const LINES = { DER: ['DER-L1', 'DER-L2', 'DER-L3'], TEL: ['TEL-L1', 'TEL-L2'], ROT: ['ROT-L1', 'ROT-L2'] };
  for (const w of d.work_orders) w.line = pick(LINES[w.site_code]);
  const brackley = [];
  const forged = [['QP-101', 'P-20011'], ['QP-103', 'P-20021'], ['QP-104', 'P-20022'], ['QP-111', 'P-20031'], ['QP-115', 'P-20041'], ['QP-116', 'P-20051']];
  forged.forEach(([pno, pn], i) => {
    const site = ['DER', 'TEL', 'ROT'][i % 3];
    const po = addPo(pn, { ordered: -20, promised: 5 + (i % 5), qty: int(30, 60), site });
    const c = d.customers[[2, 7, 11, 15, 18, 22][i]];
    const qty = int(6, 18);
    const so = { so_no: `SO-${soN++}`, customer_id: c.customer_id, product_no: pno, qty, order_value: money(qty * int(400, 1800)), ordered_on: day(-int(10, 20)), promised_ship_on: day(16 + i), shipped_on: null, status: 'in production', site_code: site, hold_reason: null };
    d.sales_orders.push(so);
    const job = { job_no: `WO-${jobN++}`, so_no: so.so_no, product_no: pno, site_code: site, drawing_rev: d.products.find((p) => p.product_no === pno).current_rev, planned_start: day(8 + (i % 4)), due_on: day(14 + i), completed_on: null, status: 'planned', line: pick(LINES[site]) };
    d.work_orders.push(job);
    for (const b of d.bom_lines.filter((x) => x.product_no === pno)) {
      const lot = b.part_no === pn ? po : pick(d.purchase_orders.filter((p) => p.part_no === b.part_no && p.status === 'received'));
      d.job_materials.push({ line_id: `JM-${pad(lineN++, 6)}`, job_no: job.job_no, part_no: b.part_no, qty_required: b.qty_per * qty, qty_issued: 0, po_no: lot.po_no });
    }
    d.stock.filter((s) => s.part_no === pn && s.site_code === site).forEach((s) => { s.on_hand = int(0, 3); s.allocated = s.on_hand; });
    brackley.push({ so_no: so.so_no, customer_id: c.customer_id, job_no: job.job_no, po_no: po.po_no, part_no: pn });
  });
  T.brackleyNextWeek = { supplier: 'SUP-102 Brackley Forgings Ltd', posDueNextWeek: brackley.map((b) => b.po_no), atRiskOrders: brackley.map((b) => b.so_no), detail: brackley,
    rule: 'Planned jobs whose forged bodies come only from Brackley orders due 4–8 Jan 2027, with no free stock at their site.' };

  // A late order with a clear cause (use cases 41, 45): Medway's piston rods came eight days late, so the job started late.
  const lateSo = d.sales_orders.find((s) => s.status === 'shipped' && s.product_no === 'QP-103' && dayN(s.shipped_on) > -60) ?? d.sales_orders.find((s) => s.status === 'shipped' && s.product_no === 'QP-103');
  const lateJob = d.work_orders.find((w) => w.so_no === lateSo.so_no);
  const rodLine = d.job_materials.find((l) => l.job_no === lateJob.job_no && l.part_no === 'P-50001');
  const rodPo = addPo('P-50001', { ordered: dayN(lateJob.planned_start) - 20, promised: dayN(lateJob.planned_start) - 1, received: dayN(lateJob.planned_start) + 7, site: lateSo.site_code, qty: rodLine.qty_required + 10 });
  rodLine.po_no = rodPo.po_no;
  lateJob.completed_on = day(dayN(lateJob.due_on) + 8);
  lateSo.shipped_on = day(Math.min(-1, dayN(lateSo.promised_ship_on) + 9));
  const lateShip = d.shipments.find((s) => s.so_no === lateSo.so_no);
  Object.assign(lateShip, { shipped_on: lateSo.shipped_on, freight_mode: 'expedited', carrier: 'Overnight Direct', freight_cost: 1840, delivered_on: day(Math.min(-1, dayN(lateSo.shipped_on) + 1)) });
  lateSo.hold_reason = null;
  T.lateOrder = { so_no: lateSo.so_no, customer_id: lateSo.customer_id, job_no: lateJob.job_no, cause: `Piston rods (P-50001) on ${rodPo.po_no} from Medway Pistons arrived ${rodPo.received_on}, 8 days after the job's planned start, so the job finished 8 days late and the order shipped 9 days late by expedited freight (£1,840).` };

  // Schedule revision SR-2026-52 (29 Dec) moved seven jobs; four of them now finish after their orders' promised dates.
  const schedule_changes = []; const movedPast = [];
  const movable = d.work_orders.filter((w) => w.status === 'planned' && !brackley.some((b) => b.job_no === w.job_no) && !truth.useCase1.dependentOrders.includes(w.so_no)).slice(0, 7);
  movable.forEach((w, i) => {
    const so = d.sales_orders.find((s) => s.so_no === w.so_no);
    const old = w.due_on;
    const newDue = i < 4 ? dayN(so.promised_ship_on) + int(2, 6) : dayN(so.promised_ship_on) - int(4, 8);
    w.due_on = day(Math.max(newDue, dayN(w.planned_start) + 2));
    schedule_changes.push({ change_id: `SC-${pad(i + 1, 4)}`, revision: 'SR-2026-52', job_no: w.job_no, field: 'due_on', old_value: old, new_value: w.due_on, changed_on: day(-1), changed_by: 'Planning (R. Okafor)' });
    if (dayN(w.due_on) > dayN(so.promised_ship_on) - 1) movedPast.push({ so_no: so.so_no, customer_id: so.customer_id, account_manager: cust(so.customer_id).account_manager });
  });
  T.scheduleRevision = { revision: 'SR-2026-52', jobsMoved: schedule_changes.map((c) => c.job_no), ordersNowLate: movedPast, rule: 'Jobs moved by SR-2026-52 whose new due date leaves less than a day before the order\'s promised ship date.' };

  // Production line offline on Friday 8 January.
  const friday = 9;
  const onLine = d.work_orders.filter((w) => w.line === 'DER-L2' && w.status !== 'complete' && dayN(w.planned_start) <= friday && dayN(w.due_on) >= friday);
  for (const a of d.assets) a.line = a.site_code === 'DER' ? pick(LINES.DER) : pick(LINES[a.site_code]);
  T.lineOffline = { line: 'DER-L2', date: day(friday), jobs: onLine.map((w) => w.job_no), orders: onLine.map((w) => w.so_no), assets: d.assets.filter((a) => a.line === 'DER-L2').map((a) => a.asset_tag),
    rule: 'Unfinished jobs on line DER-L2 whose planned start is on or before 8 Jan 2027 and due date on or after it.' };

  // Nonconformances name the part, supplier and line; Corve's DCV-10 seal kits have failed far more in the last six weeks.
  for (const n of d.nonconformances) {
    const lines = d.job_materials.filter((l) => l.job_no === n.job_no);
    const l = pick(lines); const job = d.work_orders.find((w) => w.job_no === n.job_no);
    Object.assign(n, { part_no: l.part_no, supplier_id: d.purchase_orders.find((p) => p.po_no === l.po_no).supplier_id, line: job.line });
  }
  let ncrN = Math.max(...d.nonconformances.map((n) => Number(n.ncr_no.slice(4)))) + 1;
  const recentJobs = d.work_orders.filter((w) => w.status === 'complete' && dayN(w.completed_on ?? w.due_on) > -42 && d.job_materials.some((l) => l.job_no === w.job_no && l.part_no === 'P-30022'));
  const spike = [];
  for (let k = 0; k < 9; k++) {
    const w = recentJobs[k % Math.max(1, recentJobs.length)] ?? d.work_orders.find((x) => x.status === 'complete');
    const raised = -int(2, 40);
    const n = { ncr_no: `NCR-${ncrN++}`, job_no: w.job_no, raised_on: day(raised), closed_on: rnd() < 0.5 ? day(Math.min(-1, raised + int(1, 5))) : null, defect: pick(['Leak at test', 'Seal extruded at test pressure', 'Internal leak across spool']),
      disposition: pick(['rework', 'rework', 'scrap']), rework_hours: int(3, 12), cost: money(int(300, 1900)), part_no: 'P-30022', supplier_id: 'SUP-103', line: w.line };
    d.nonconformances.push(n); spike.push(n.ncr_no);
  }
  T.reworkSpike = { part: 'P-30022', supplier: 'SUP-103 Corve Seals & Gaskets Ltd', recentNcrs: spike, rule: 'Nine nonconformances on P-30022 (Corve) in the last six weeks against about one a quarter before.' };

  // Supplier credentials, kept by quality: two have lapsed while orders are open.
  const supplier_approvals = []; let saN = 1;
  for (const s of d.suppliers) for (const credential of ['ISO 9001 certificate', 'Product liability insurance']) {
    const lapsed = (s.supplier_id === 'SUP-110' && credential.startsWith('Product')) || (s.supplier_id === 'SUP-111' && credential.startsWith('ISO'));
    supplier_approvals.push({ approval_id: `SA-${pad(saN++, 4)}`, supplier_id: s.supplier_id, credential, valid_from: day(-int(300, 700)), expires_on: lapsed ? day(-int(8, 26)) : day(int(40, 600)),
      status: lapsed ? 'lapsed' : s.supplier_id === 'SUP-114' ? 'suspended' : 'approved' });
  }
  for (const pn of ['P-70001', 'P-70011']) addPo(pn, { ordered: -5, promised: 10 });
  addPo('P-90001', { ordered: -4, promised: 8 }); // finishing is a service; an open order with Kirkby
  d.purchase_orders.at(-1).supplier_id = 'SUP-110';
  T.lapsedCredentials = { suppliers: ['SUP-110 Kirkby Powder Coating Ltd (product liability insurance)', 'SUP-111 Lune Precision Springs Ltd (ISO 9001)'],
    openPos: d.purchase_orders.filter((p) => p.status === 'open' && ['SUP-110', 'SUP-111'].includes(p.supplier_id)).map((p) => p.po_no) };
  T.disagreements = { supplierStatus: [{ supplier_id: 'SUP-114', erp: 'active', quality: 'suspended' }], revisions: truth.useCase2.blocked.filter((b) => b.blockers.includes('revision')).map((b) => b.job_no) };

  // ---------- Finance ----------
  const goods_receipts = []; let grnN = 1;
  for (const po of d.purchase_orders.filter((p) => p.status === 'received')) goods_receipts.push({ grn_no: `GRN-${pad(grnN++, 5)}`, po_no: po.po_no, received_on: po.received_on, qty_received: po.qty, received_by: pick(['Stores DER', 'Stores TEL', 'Stores ROT']) });
  const supplier_invoices = []; let invN = 1;
  const refOf = (s, n) => `${s.name.slice(0, 2).toUpperCase()}-${pad(n, 5)}`;
  const addInv = (po, o = {}) => {
    const s = sup(po.supplier_id);
    const date = o.date ?? Math.min(-1, dayN(po.received_on ?? po.ordered_on) + int(0, 5));
    const net = money(o.amount ?? po.qty * (o.price ?? po.unit_price));
    const inv = { inv_id: `AP-${pad(invN++, 6)}`, supplier_id: s.supplier_id, supplier_invoice_ref: o.ref ?? refOf(s, int(10000, 99999)), po_no: po.po_no, invoice_date: day(date), net_amount: net, vat_amount: money(net * 0.2),
      due_date: day(date + 30), status: o.status ?? (date + 30 < -10 ? 'paid' : pick(['approved', 'received'])), approved_by: null, paid_on: null, dispute_reason: o.dispute ?? null, unit_price: o.price ?? po.unit_price };
    if (inv.status === 'paid') inv.paid_on = day(Math.min(-1, date + int(25, 34)));
    if (inv.status !== 'received') inv.approved_by = pick(['Susan Clay', 'Marcus Ingle']);
    supplier_invoices.push(inv);
    return inv;
  };
  for (const po of d.purchase_orders.filter((p) => p.status === 'received')) addInv(po);
  const unpaid = supplier_invoices.filter((i) => i.status !== 'paid');
  // Duplicates before the payment run: the same supplier invoice entered twice, its reference typed differently.
  const dupPairs = [];
  for (const [k, variant] of [[0, (r) => r.replace('-', '')], [2, (r) => r.toLowerCase()], [4, (r) => r.split('-')[1]], [6, (r) => `${r} `.trim().replace('-', '/')], [8, (r) => r]]) {
    const orig = unpaid[k];
    const po = d.purchase_orders.find((p) => p.po_no === orig.po_no);
    const copy = addInv(po, { ref: variant(orig.supplier_invoice_ref), amount: orig.net_amount, date: dayN(orig.invoice_date) + int(0, 6), status: 'received' });
    dupPairs.push([orig.inv_id, copy.inv_id]);
  }
  // Two look-alikes that are not duplicates: a repeat order of the same size from the same supplier, its own reference and order.
  const lookalikes = [];
  for (const k of [10, 12]) {
    const orig = unpaid[k]; const po = d.purchase_orders.find((p) => p.po_no === orig.po_no);
    const repeat = addPo(po.part_no, { ordered: dayN(po.ordered_on) + 9, promised: dayN(po.promised_on) + 9, received: Math.min(-1, dayN(po.received_on ?? po.promised_on) + 9), qty: po.qty });
    goods_receipts.push({ grn_no: `GRN-${pad(grnN++, 5)}`, po_no: repeat.po_no, received_on: repeat.received_on, qty_received: repeat.qty, received_by: 'Stores DER' });
    lookalikes.push([orig.inv_id, addInv(repeat, { amount: orig.net_amount, status: 'received' }).inv_id]);
  }
  // Price mismatches, disputes, holds, and invoices for goods not yet received.
  const mismatches = [];
  for (const k of [1, 3, 5, 7]) { const i = unpaid[k]; i.unit_price = money(i.unit_price * (1 + int(8, 15) / 100)); i.net_amount = money(i.net_amount * (i.unit_price / d.purchase_orders.find((p) => p.po_no === i.po_no).unit_price)); i.vat_amount = money(i.net_amount * 0.2); mismatches.push(i.inv_id); }
  const disputed = []; for (const k of [9, 11, 13]) { unpaid[k].status = 'disputed'; unpaid[k].dispute_reason = pick(['Short delivery, 10 short', 'Price not as agreed', 'Damaged on arrival']); disputed.push(unpaid[k].inv_id); }
  const held = []; for (const k of [14, 15, 16]) { unpaid[k].status = 'on hold'; held.push(unpaid[k].inv_id); }
  const noReceipt = [];
  for (const po of d.purchase_orders.filter((p) => p.status === 'open' && !p.supplier_note).slice(0, 3)) noReceipt.push(addInv(po, { date: -int(1, 4), status: 'received' }).inv_id);
  const payments = supplier_invoices.filter((i) => i.status === 'paid').map((i, k) => ({ payment_id: `PAY-${pad(k + 1, 5)}`, supplier_id: i.supplier_id, inv_id: i.inv_id, paid_on: i.paid_on, amount: money(i.net_amount + i.vat_amount), run_id: `PR-${i.paid_on.slice(0, 7)}` }));
  const credit_notes = []; for (let k = 0; k < 6; k++) { const i = pick(supplier_invoices.filter((x) => x.status === 'paid')); credit_notes.push({ credit_id: `CN-${pad(k + 1, 4)}`, supplier_id: i.supplier_id, supplier_ref: `CR-${int(1000, 9999)}`, against_inv: i.inv_id, amount: money(i.net_amount * 0.1), issued_on: day(Math.min(-1, dayN(i.invoice_date) + int(10, 40))) }); }
  T.payables = { duplicatePairs: dupPairs, notDuplicates: lookalikes, priceMismatches: mismatches, disputed, onHold: held, receiptMissing: noReceipt, nextRun: 'PR-2027-01 on 2027-01-05',
    rule: 'A duplicate is the same supplier, the same amount and the same invoice reference once punctuation and case are ignored. The look-alikes share supplier and amount but have their own order, receipt and reference.' };
  // Corve Seals' statement of 24 Dec: four lines disagree with Quellbrook's ledger.
  const corve = supplier_invoices.filter((i) => i.supplier_id === 'SUP-103' && dayN(i.invoice_date) > -120);
  const statement = []; let stN = 1;
  const stmtExceptions = [];
  for (const i of corve) {
    const wrongAmount = statement.length === 2;
    statement.push({ line_id: `ST-${pad(stN++, 4)}`, supplier_id: 'SUP-103', statement_date: day(-6), doc_type: 'invoice', doc_ref: i.supplier_invoice_ref, doc_date: i.invoice_date, amount: money(i.net_amount + i.vat_amount + (wrongAmount ? 240 : 0)) });
    if (wrongAmount) stmtExceptions.push({ kind: 'amount differs', ref: i.supplier_invoice_ref, by: 240 });
    if (i.paid_on && statement.length !== 4) statement.push({ line_id: `ST-${pad(stN++, 4)}`, supplier_id: 'SUP-103', statement_date: day(-6), doc_type: 'payment', doc_ref: `PAYMENT ${i.supplier_invoice_ref}`, doc_date: i.paid_on, amount: -money(i.net_amount + i.vat_amount) });
    else if (i.paid_on) stmtExceptions.push({ kind: 'payment not on statement', ref: i.supplier_invoice_ref });
  }
  statement.push({ line_id: `ST-${pad(stN++, 4)}`, supplier_id: 'SUP-103', statement_date: day(-6), doc_type: 'invoice', doc_ref: 'CO-77120', doc_date: day(-19), amount: 1428.6 });
  stmtExceptions.push({ kind: 'invoice not in ledger', ref: 'CO-77120' });
  statement.push({ line_id: `ST-${pad(stN++, 4)}`, supplier_id: 'SUP-103', statement_date: day(-6), doc_type: 'credit', doc_ref: 'CR-5512', doc_date: day(-11), amount: -312 });
  stmtExceptions.push({ kind: 'credit not in ledger', ref: 'CR-5512' });
  T.statement = { supplier: 'SUP-103 Corve Seals & Gaskets Ltd', exceptions: stmtExceptions };

  // Customer invoices: every shipped order is invoiced, except six in the last two months.
  const customer_invoices = []; let arN = 1; const notInvoiced = [];
  const recentShipped = d.sales_orders.filter((s) => s.status === 'shipped').sort((a, b) => b.shipped_on.localeCompare(a.shipped_on));
  for (const so of d.sales_orders.filter((s) => s.status === 'shipped')) {
    if (recentShipped.indexOf(so) % 9 === 4 && notInvoiced.length < 6 && dayN(so.shipped_on) > -60) { notInvoiced.push({ so_no: so.so_no, value: so.order_value }); continue; }
    customer_invoices.push({ ar_inv_no: `SI-${pad(arN++, 6)}`, customer_id: so.customer_id, so_no: so.so_no, milestone_id: null, amount: so.order_value, issued_on: day(Math.min(-1, dayN(so.shipped_on) + int(0, 2))),
      due_on: day(dayN(so.shipped_on) + cust(so.customer_id).credit_terms_days), status: dayN(so.shipped_on) + cust(so.customer_id).credit_terms_days < -5 ? 'paid' : 'issued' });
  }
  const customer_credits = [];

  // ---------- Projects ----------
  const PM = ['Hannah Cole', 'Victor Lane', 'Imogen Shah'];
  const projects = []; const milestones = []; const timesheets = []; const cost_lines = []; const project_documents = [];
  const staff = []; let pN = 1;
  for (const site of ['DER', 'TEL', 'ROT']) for (let k = 0; k < 20; k++) staff.push({ person_id: `EMP-${pad(pN++, 4)}`, name: `${STAFF_FIRST[(pN * 7) % 20]} ${STAFF_LAST[(pN * 5) % 18]}`, site_code: site,
    role: pick(['fitter', 'machinist', 'test technician', 'fitter', 'machinist', 'crane operator', 'stores operative', 'team leader']), manager: { DER: 'Fiona Grant', TEL: 'Dev Sharma', ROT: 'Kate Lister' }[site], start_date: day(-int(100, 4000)) });
  const PROJECTS = [['Ashcombe harvester steering upgrade', 0], ['Brennard tower crane slew system', 1], ['Dunmarsh deck crane power pack', 3], ['Brennard mobile crane outrigger system', 1],
    ['Garrow longwall shield valves', 6], ['Pembury offshore winch hydraulics', 13], ['Saltash hoist retrofit', 16], ['Denholme TBM thrust cylinders', 25]];
  PROJECTS.forEach(([name, ci], i) => {
    const labourH = int(600, 2400); const rate = 48; const mat = int(40, 220) * 1000; const sub = int(15, 90) * 1000;
    const value = Math.round((labourH * rate + mat + sub) * 1.32 / 1000) * 1000;
    const status = i === 1 ? 'complete' : i < 1 ? 'complete' : 'in progress';
    projects.push({ project_no: `PRJ-${pad(i + 1, 4)}`, customer_id: d.customers[ci].customer_id, name, contract_value: value, quoted_labour_hours: labourH, quoted_labour_rate: rate, quoted_materials: mat,
      quoted_subcontract: sub, quoted_margin_pct: 24.2, start_on: day(-int(120, 300)), end_on: day(i < 2 ? -int(5, 40) : int(30, 200)), project_manager: PM[i % 3], status });
  });
  const pr = (n) => projects[n - 1];
  for (const p of projects) {
    const team = staff.filter((s) => ['fitter', 'machinist', 'test technician'].includes(s.role)).sort(() => rnd() - 0.5).slice(0, 5);
    const weeks = Math.max(4, Math.floor((Math.min(0, dayN(p.end_on)) - dayN(p.start_on)) / 7));
    const eroding = p.project_no === 'PRJ-0004';
    const share = p.status === 'complete' ? 1 : 0.6;
    const hoursPerWeek = (p.quoted_labour_hours * share * (eroding ? 1.35 : 0.97)) / weeks / team.length;
    for (let w = 0; w < weeks; w++) for (const person of team) {
      const we = dayN(p.start_on) + 7 * (w + 1);
      if (we > -1) continue;
      const ot = eroding && we > -45 ? int(4, 10) : rnd() < 0.1 ? int(1, 3) : 0;
      timesheets.push({ ts_id: `TS-${pad(timesheets.length + 1, 6)}`, project_no: p.project_no, person_id: person.person_id, week_ending: day(we), hours: Math.round(hoursPerWeek), overtime_hours: ot, rate: p.quoted_labour_rate });
    }
    const matShare = p.quoted_materials * share * (eroding ? 1.08 : 0.98);
    for (let k = 0; k < 8; k++) cost_lines.push({ cost_id: `CL-${pad(cost_lines.length + 1, 5)}`, project_no: p.project_no, type: 'materials', supplier_id: pick(['SUP-109', 'SUP-107', 'SUP-104', 'SUP-105']), description: pick(['Steel bar', 'Machined brackets', 'Bearings', 'Fixings']), amount: money(matShare / 8), incurred_on: day(Math.min(-1, dayN(p.start_on) + int(5, 120))) });
    const subShare = p.quoted_subcontract * share * (eroding ? 1.62 : 0.95);
    for (let k = 0; k < 6; k++) {
      const on = Math.min(-1, dayN(p.start_on) + int(10, 140));
      cost_lines.push({ cost_id: `CL-${pad(cost_lines.length + 1, 5)}`, project_no: p.project_no, type: 'subcontract', supplier_id: pick(['SUP-115', 'SUP-110']), description: pick(['Heat treatment', 'Powder coating', 'Induction hardening']), amount: money(subShare / 6), incurred_on: day(on) });
    }
  }
  // December: Pelsall's heat treatment rate went up 38% from 1 Dec, and PRJ-0004 needed extra outside machining.
  for (const p of projects.filter((x) => x.status === 'in progress')) cost_lines.push({ cost_id: `CL-${pad(cost_lines.length + 1, 5)}`, project_no: p.project_no, type: 'subcontract', supplier_id: 'SUP-115', description: 'Heat treatment (new rate from 1 Dec, +38%)', amount: money(int(2600, 4200) * 1.38), incurred_on: day(-int(2, 25)) });
  for (let k = 0; k < 3; k++) cost_lines.push({ cost_id: `CL-${pad(cost_lines.length + 1, 5)}`, project_no: 'PRJ-0004', type: 'subcontract', supplier_id: 'SUP-107', description: 'Extra outside machining: outrigger cylinder bores remachined', amount: money(int(5200, 7800)), incurred_on: day(-int(3, 26)) });
  const MS = ['Design approval', 'Long-lead parts ordered', 'Power unit build', 'Factory acceptance test', 'Delivery', 'Commissioning'];
  for (const p of projects) {
    let prev = null; const start = dayN(p.start_on); const end = dayN(p.end_on);
    MS.forEach((m, k) => {
      const due = Math.round(start + (end - start) * (k + 1) / MS.length);
      const done = due < -3 && (p.status === 'complete' || rnd() < 0.9);
      const ms = { milestone_id: `${p.project_no}-M${k + 1}`, project_no: p.project_no, name: m, due_on: day(due), completed_on: done ? day(due + int(-2, 4) > -1 ? -1 : due + int(-2, 4)) : null,
        accepted_on: done ? day(Math.min(-1, due + int(0, 6))) : null, billing_amount: Math.round(p.contract_value * [0.1, 0.1, 0.2, 0.25, 0.25, 0.1][k]), depends_on: prev, supplier_po: null };
      milestones.push(ms); prev = ms.milestone_id;
    });
  }
  // PRJ-0005's power unit waits on Rother Sensors' order, which has just moved out a fortnight.
  const rother = addPo('P-80001', { ordered: -18, promised: 6, expected: 20, site: 'TEL', qty: 24 });
  rother.supplier_note = 'Revised 29/12: +14 days, sensor die shortage';
  const m5 = milestones.filter((m) => m.project_no === 'PRJ-0005');
  m5.forEach((m, k) => { if (k >= 2) { m.completed_on = null; m.accepted_on = null; m.due_on = day(8 + (k - 2) * 12); } });
  m5[2].supplier_po = rother.po_no;
  T.projectSlip = { project: 'PRJ-0005', po: rother.po_no, slipDays: 14, affectedMilestones: m5.slice(2).map((m) => m.milestone_id) };
  // Billing: accepted milestones are invoiced, except three.
  const msNotInvoiced = [];
  for (const m of milestones.filter((x) => x.accepted_on)) {
    if (['PRJ-0002-M6', 'PRJ-0003-M4', 'PRJ-0006-M3'].includes(m.milestone_id)) { msNotInvoiced.push({ milestone_id: m.milestone_id, value: m.billing_amount }); continue; }
    const p = projects.find((x) => x.project_no === m.project_no);
    customer_invoices.push({ ar_inv_no: `SI-${pad(arN++, 6)}`, customer_id: p.customer_id, so_no: null, milestone_id: m.milestone_id, amount: m.billing_amount, issued_on: m.accepted_on, due_on: day(dayN(m.accepted_on) + 30), status: dayN(m.accepted_on) < -35 ? 'paid' : 'issued' });
  }
  for (const m of ['PRJ-0002-M6', 'PRJ-0003-M4', 'PRJ-0006-M3']) { const ms = milestones.find((x) => x.milestone_id === m); if (!ms.accepted_on) { ms.completed_on = day(-int(10, 20)); ms.accepted_on = day(-int(3, 9)); } }
  T.missedBilling = { ordersNotInvoiced: notInvoiced, milestonesNotInvoiced: msNotInvoiced, value: sum([...notInvoiced, ...msNotInvoiced], (x) => x.value) };
  for (const p of projects) for (const t of ['Operation and maintenance manual', 'As-built drawings', 'Pressure test certificates', 'Handover certificate']) {
    if (p.project_no === 'PRJ-0002' && (t === 'As-built drawings' || t === 'Handover certificate')) continue;
    if (p.status !== 'complete' && t !== 'Pressure test certificates') continue;
    project_documents.push({ doc_id: `DOC-${pad(project_documents.length + 1, 4)}`, project_no: p.project_no, document_type: t, file_name: `${p.project_no}-${t.replace(/ /g, '-').toLowerCase()}.pdf`, stored_on: day(-int(1, 60)), stored_by: p.project_manager });
  }
  T.closeOut = { project: 'PRJ-0002', missing: ['As-built drawings', 'Handover certificate', 'Final invoice for PRJ-0002-M6'] };
  const e = pr(4);
  const actualLabour = sum(timesheets.filter((t) => t.project_no === e.project_no), (t) => (t.hours + t.overtime_hours * 1.5) * t.rate);
  T.marginErosion = { project: 'PRJ-0004', quotedSubcontract: e.quoted_subcontract, actualSubcontract: sum(cost_lines.filter((c) => c.project_no === e.project_no && c.type === 'subcontract'), (c) => c.amount),
    quotedMaterials: e.quoted_materials, actualMaterials: sum(cost_lines.filter((c) => c.project_no === e.project_no && c.type === 'materials'), (c) => c.amount),
    quotedLabour: e.quoted_labour_hours * e.quoted_labour_rate, actualLabourToDate: actualLabour, drivers: ['subcontract (extra outside machining by Garth; Pelsall heat treatment +38% from 1 Dec)', 'labour overtime since mid-November'] };
  const subIn = (from, to) => sum(cost_lines.filter((c) => c.type === 'subcontract' && dayN(c.incurred_on) >= from && dayN(c.incurred_on) < to), (c) => c.amount);
  T.subcontractIncrease = { december: subIn(-29, 1), november: subIn(-59, -29), drivers: ['Pelsall Heat Treatment rate +38% from 1 Dec', 'PRJ-0004 extra outside machining by Garth Machined Parts'] };

  // ---------- People: qualifications against upcoming shifts ----------
  const NEEDS = { 'crane operation': 'Overhead crane', 'forklift driving': 'Forklift counterbalance', 'pressure testing': 'Pressure testing authorisation', 'first aider on shift': 'First aid at work', 'confined space entry': 'Confined space' };
  const task_requirements = Object.entries(NEEDS).map(([task, qualification], i) => ({ requirement_id: `REQ-${i + 1}`, task, qualification_required: qualification }));
  const qualifications = []; let qN = 1;
  for (const s of staff) for (const [task, q] of Object.entries(NEEDS)) if (rnd() < 0.45 || (task === 'crane operation' && s.role === 'crane operator') || (task === 'pressure testing' && s.role === 'test technician'))
    qualifications.push({ qual_id: `Q-${pad(qN++, 5)}`, person_id: s.person_id, qualification: q, passed_on: day(-int(200, 1100)), expires_on: day(int(60, 900)) });
  const shifts = []; let shN = 1; const expiredOnShift = [];
  for (let dd = 1; dd <= 14; dd++) for (const s of staff) {
    if (rnd() < 0.45) continue;
    const quals = qualifications.filter((q) => q.person_id === s.person_id);
    const tasks = Object.keys(NEEDS).filter((t) => quals.some((q) => q.qualification === NEEDS[t]));
    shifts.push({ shift_id: `SH-${pad(shN++, 5)}`, person_id: s.person_id, site_code: s.site_code, shift_date: day(dd), shift: pick(['early', 'late', 'night']), task: tasks.length && rnd() < 0.5 ? pick(tasks) : 'general duties' });
  }
  // Six people whose qualification has lapsed are rostered for that very task; three more lapse before their shift.
  const lapsers = staff.filter((s) => qualifications.some((q) => q.person_id === s.person_id)).slice(0, 9);
  lapsers.forEach((s, k) => {
    const q = qualifications.find((x) => x.person_id === s.person_id);
    const task = Object.keys(NEEDS).find((t) => NEEDS[t] === q.qualification);
    q.expires_on = k < 6 ? day(-int(3, 40)) : day(int(2, 6));
    const date = k < 6 ? int(1, 10) : int(8, 13);
    shifts.push({ shift_id: `SH-${pad(shN++, 5)}`, person_id: s.person_id, site_code: s.site_code, shift_date: day(date), shift: 'early', task });
    expiredOnShift.push({ person_id: s.person_id, qualification: q.qualification, expires_on: q.expires_on, shift_date: day(date), task, manager: s.manager, already: k < 6 });
  });
  // Anyone else who would be on a task without a valid qualification is counted too.
  const invalid = shifts.filter((sh) => sh.task !== 'general duties' && !qualifications.some((q) => q.person_id === sh.person_id && q.qualification === NEEDS[sh.task] && q.expires_on >= sh.shift_date));
  T.qualifications = { rosteredWithoutValidQualification: [...new Set(invalid.map((x) => x.person_id))], planted: expiredOnShift, rule: 'Shifts in the next 14 days whose task needs a qualification the person does not hold valid on that date.' };
  const assignments = d.work_orders.filter((w) => w.status !== 'complete' && dayN(w.planned_start) > 0).slice(0, 25).map((w, k) => {
    const tester = pick(staff.filter((s) => s.site_code === w.site_code && s.role === 'test technician')) ?? pick(staff);
    return { assignment_id: `AS-${pad(k + 1, 4)}`, person_id: tester.person_id, job_no: w.job_no, activity: 'pressure testing', planned_on: w.due_on };
  });

  // ---------- Service desk ----------
  const SUBJECTS = ['Cylinder leaking after installation', 'Late delivery of order', 'Request for test certificate', 'Pump noisy at high pressure', 'Wrong port thread supplied', 'Query on invoice', 'Valve sticking', 'Spare seal kits needed urgently'];
  const cases = []; let csN = 1;
  for (let k = 0; k < 150; k++) {
    const c = pick(d.customers); const opened = -int(1, 200);
    const resolved = rnd() < (opened < -30 ? 0.92 : 0.5) ? Math.min(-1, opened + int(1, 25)) : null;
    const so = pick(d.sales_orders.filter((s) => s.customer_id === c.customer_id)) ?? null;
    cases.push({ case_no: `CS-${pad(csN++, 5)}`, customer_id: c.customer_id, so_no: so?.so_no ?? null, opened_on: day(opened), channel: pick(['email', 'phone', 'portal', 'field engineer', 'email']), subject: pick(SUBJECTS),
      priority: pick(['low', 'normal', 'normal', 'high']), status: resolved === null ? pick(['open', 'in progress', 'awaiting customer']) : 'resolved', owner: pick(['Becky Hart', 'Tariq Aziz', 'Lou Fenn']),
      escalated: 'no', escalated_on: null, promised_resolution_on: day(opened + int(3, 14)), resolved_on: resolved === null ? null : day(resolved) });
  }
  const topCustomers = [...d.contracts].sort((a, b) => b.annual_value - a.annual_value).slice(0, 8).map((x) => x.customer_id);
  const escalations = [];
  for (const [k, ci] of [[0, 0], [1, 1], [2, 3], [3, 5]].map(([k, i]) => [k, topCustomers[i]])) {
    const so = d.sales_orders.find((s) => s.customer_id === ci && s.status !== 'shipped') ?? d.sales_orders.find((s) => s.customer_id === ci);
    const c = { case_no: `CS-${pad(csN++, 5)}`, customer_id: ci, so_no: so.so_no, opened_on: day(-int(12, 30)), channel: pick(['email', 'phone']), subject: pick(['Repeated leaks on delivered cylinders, line down', 'Order late twice, considering alternative supplier', 'Field failure, warranty claim disputed', 'Missing certificates holding up their customer acceptance']),
      priority: 'high', status: 'open', owner: k < 2 ? null : pick(['Becky Hart', 'Tariq Aziz']), escalated: 'yes', escalated_on: day(-int(8, 11)), promised_resolution_on: day(-int(1, 6)), resolved_on: null };
    cases.push(c); escalations.push(c.case_no);
  }
  T.escalations = { unresolved: escalations, withoutOwner: escalations.slice(0, 2), rule: 'Escalated, still open past the promised date, for a top-eight customer by contract value.' };
  // A complaint about the late order (use case 45).
  const complaint = { case_no: `CS-${pad(csN++, 5)}`, customer_id: lateSo.customer_id, so_no: lateSo.so_no, opened_on: day(Math.min(-1, dayN(lateSo.shipped_on) - 2)), channel: 'email', subject: `Complaint: order ${lateSo.so_no} arrived late, line stopped two days`, priority: 'high', status: 'open', owner: 'Becky Hart', escalated: 'no', escalated_on: null, promised_resolution_on: day(3), resolved_on: null };
  cases.push(complaint);
  T.complaint = { case_no: complaint.case_no, so_no: lateSo.so_no };
  // Renewals coming up with unresolved support issues (use case 74).
  const renewing = d.contracts.slice(0, 36).filter((_, i) => [2, 8, 19].includes(i));
  for (const c of d.contracts) c.notice_period_days = pick([30, 60, 90]);
  for (const c of renewing) { c.ends_on = day(int(35, 80)); if (!cases.some((x) => x.customer_id === c.customer_id && x.status !== 'resolved')) cases.push({ case_no: `CS-${pad(csN++, 5)}`, customer_id: c.customer_id, so_no: null, opened_on: day(-int(5, 20)), channel: 'phone', subject: 'Pump noisy at high pressure', priority: 'normal', status: 'open', owner: 'Lou Fenn', escalated: 'no', escalated_on: null, promised_resolution_on: day(-1), resolved_on: null }); }
  T.renewalWithIssues = { rule: 'Customer contracts ending in the next 90 days with a case still open.', customers: d.contracts.filter((c) => dayN(c.ends_on) >= 0 && dayN(c.ends_on) <= 90 && cases.some((x) => x.customer_id === c.customer_id && x.status !== 'resolved')).map((c) => c.customer_id) };
  for (const c of d.contracts) c.owner = cust(c.customer_id).account_manager;
  const commitments = []; let cmN = 1;
  for (const so of d.sales_orders.filter((s) => s.status !== 'shipped').slice(0, 30)) commitments.push({ commitment_id: `CM-${pad(cmN++, 4)}`, customer_id: so.customer_id, so_no: so.so_no, description: `Ship ${so.so_no} complete`, due_on: so.promised_ship_on, status: 'open', owner: cust(so.customer_id).account_manager });
  // Three where the date promised to the customer is not the one in the ERP.
  const dateDiffers = [];
  for (const k of [3, 11, 20]) { const c = commitments[k]; c.due_on = day(dayN(c.due_on) - int(4, 9)); dateDiffers.push(c.so_no); }
  for (const t of ['Quarterly service visit', 'Replacement cylinder under warranty', 'Training session for maintenance staff', 'Credit note for late order']) commitments.push({ commitment_id: `CM-${pad(cmN++, 4)}`, customer_id: pick(d.customers).customer_id, so_no: null, description: t, due_on: day(int(-10, 30)), status: 'open', owner: pick(MANAGERSOF()) });
  const customer_sites = d.customers.map((c, i) => ({ site_id: `CSITE-${pad(i + 1, 4)}`, customer_id: c.customer_id, site_name: `${c.name.replace(/ Ltd$/, '')} main works`, postcode: [4, 14, 27].includes(i) ? POSTCODE_ALT[i % 3] : c.postcode }));
  T.disagreements.addresses = d.customers.filter((c, i) => [4, 14, 27].includes(i)).map((c) => c.customer_id);
  T.disagreements.deliveryDates = dateDiffers;
  // New customers being onboarded (use case 19).
  const onboarding = []; let obN = 1;
  for (const [name, pc, steps] of [['Rushden Hydraulic Services Ltd', 'NN10 0AB', 'all'], ['Ewell Lifting Gear Ltd', 'KT17 1PG', 'no portal'], ['Tibshelf Agri Parts Ltd', 'DE55 5NH', 'no billing'],
    ['Wem Marine Hydraulics Ltd', 'SY4 5RT', 'no training'], ['Halesowen Tipper Repairs Ltd', 'B63 3BL', 'all'], ['Clun Forestry Kit Ltd', 'SY7 8JA', 'no setup, no billing']]) {
    const id = `C-${2001 + d.customers.length}`;
    d.customers.push({ customer_id: id, name, vat_no: `GB${int(100, 999)} ${pad(int(0, 9999), 4)} ${pad(int(0, 99), 2)}`, postcode: pc, credit_terms_days: 30, account_manager: pick(MANAGERSOF()), segment: 'distributor' });
    const signed = -int(15, 50);
    d.contracts.push({ contract_no: `QC-${pad(301 + d.contracts.length, 4)}`, customer_id: id, starts_on: day(signed), ends_on: day(signed + 730), payment_terms_days: 30, late_penalty_per_day: 0, annual_value: int(20, 120) * 1000, notice_period_days: 60, owner: d.customers.at(-1).account_manager });
    const ok = (step) => steps === 'all' || !steps.includes(step);
    onboarding.push({ onboarding_id: `OB-${pad(obN++, 3)}`, customer_id: id, contract_signed_on: day(signed), account_setup_on: ok('setup') ? day(signed + 3) : null, portal_access_on: ok('portal') ? day(signed + 6) : null,
      training_on: ok('training') ? day(signed + 12) : null, billing_setup_on: ok('billing') ? day(signed + 5) : null });
  }
  T.onboarding = { incomplete: onboarding.filter((o) => !o.account_setup_on || !o.portal_access_on || !o.training_on || !o.billing_setup_on).map((o) => ({ customer_id: o.customer_id, missing: ['account_setup_on', 'portal_access_on', 'training_on', 'billing_setup_on'].filter((k) => !o[k]) })) };
  // Returns: four DCV-10 valves came back with an internal leak in four months.
  const returns = []; let rmN = 101;
  const dcv = d.sales_orders.filter((s) => s.product_no === 'QP-107' && s.status === 'shipped').slice(0, 4);
  dcv.forEach((so, k) => returns.push({ rma_no: `RMA-${rmN++}`, customer_id: so.customer_id, so_no: so.so_no, product_no: 'QP-107', job_no: d.work_orders.find((w) => w.so_no === so.so_no).job_no, received_on: day(-int(5, 120) + (k === 0 ? 100 : 0)), reason: 'Internal leak across spool at customer test', status: k === 0 ? 'received' : 'closed' }));
  for (let k = 0; k < 8; k++) { const so = pick(d.sales_orders.filter((s) => s.status === 'shipped')); returns.push({ rma_no: `RMA-${rmN++}`, customer_id: so.customer_id, so_no: so.so_no, product_no: so.product_no, job_no: d.work_orders.find((w) => w.so_no === so.so_no).job_no, received_on: day(-int(5, 200)), reason: pick(['Wrong port thread', 'Damaged in transit', 'Customer ordered wrong size', 'Noisy at pressure']), status: pick(['closed', 'closed', 'received']) }); }
  T.productReturn = { rma: returns[0].rma_no, similar: returns.slice(1, 4).map((r) => r.rma_no), product: 'QP-107' };

  // ---------- Compliance ----------
  const CONTROLS = ['Supplier approval and review', 'Incoming inspection', 'Calibration of measuring equipment', 'Training records', 'Purchase approval limits', 'Engineering change control',
    'Nonconformance and corrective action', 'Final inspection and release', 'Document control', 'Internal audit programme', 'Management review', 'Customer complaint handling',
    'Preventive maintenance', 'Pressure test procedure', 'Data backup', 'Access control'];
  const controls = CONTROLS.map((t, i) => ({ control_id: `CTL-${pad(i + 1, 3)}`, title: t, owner: pick(['Rachel Ford (Quality Manager)', 'Graham Webb (Ops Director)', 'Susan Clay (Finance Director)', 'Amir Hussain (IT Manager)']), frequency: pick(['monthly', 'quarterly', 'annual']), last_reviewed_on: day(-int(10, 200)), next_review_on: day(int(-20, 90)) }));
  const evidence = []; let evN = 1; const missingEvidence = [];
  for (const c of controls) for (const period of ['2026-Q2', '2026-Q3', '2026-Q4']) {
    if ((['CTL-003', 'CTL-004', 'CTL-014'].includes(c.control_id) && period === '2026-Q4') || (c.control_id === 'CTL-008' && period === '2026-Q3')) { missingEvidence.push(`${c.control_id} ${period}`); continue; }
    evidence.push({ evidence_id: `EV-${pad(evN++, 4)}`, control_id: c.control_id, period, document: `${c.title} record ${period}.pdf`, provided_on: day(-int(5, 180)), provided_by: c.owner });
  }
  const audit_findings = []; const audit_actions = [];
  [['CTL-003', 'Two torque wrenches past calibration date in Telford', 'minor', 'yes'], ['CTL-004', 'Pressure test authorisations not renewed for two technicians', 'major', 'no'], ['CTL-008', 'Release signed before final inspection record completed', 'major', 'yes'],
    ['CTL-001', 'Supplier insurance certificates not checked at renewal', 'minor', 'no'], ['CTL-006', 'ECN implemented before approval on one job', 'minor', 'no'], ['CTL-012', 'Complaint response times not tracked', 'observation', 'no']]
    .forEach(([control_id, description, severity, repeat], i) => {
      const f = { finding_id: `AF-${pad(i + 1, 3)}`, audit: 'ISO 9001 surveillance 2026', raised_on: day(-int(60, 120)), control_id, severity, description, owner: controls.find((c) => c.control_id === control_id).owner, due_on: day(int(-20, 25)), status: i === 5 ? 'closed' : 'open', repeat };
      audit_findings.push(f);
      audit_actions.push({ action_id: `AA-${pad(i + 1, 3)}`, finding_id: f.finding_id, action: `Correct and evidence: ${description.toLowerCase()}`, owner: f.owner, due_on: f.due_on, completed_on: i >= 4 ? day(-int(2, 10)) : null, evidence_id: i >= 4 ? pick(evidence).evidence_id : null });
    });
  const auditor_requests = controls.slice(0, 12).map((c, i) => ({ request_id: `REQ-A${pad(i + 1, 2)}`, audit: 'ISO 9001 recertification, 19 Jan 2027', item: `Evidence that "${c.title}" operated in 2026-Q4`, control_id: c.control_id }));
  T.audit = { overdueActions: audit_actions.filter((a) => !a.completed_on && dayN(a.due_on) < 0).map((a) => a.action_id), openFindings: audit_findings.filter((f) => f.status === 'open').map((f) => f.finding_id),
    repeatFindings: audit_findings.filter((f) => f.repeat === 'yes').map((f) => f.finding_id), missingEvidence, finding2Needs: 'AF-002: action AA-002 not complete and CTL-004 has no 2026-Q4 evidence' };
  const agreed_kpis = [['On-time delivery', 'Orders shipped on or before the promised ship date, as a share of orders shipped, by month', '95%'],
    ['Revenue', 'Value of orders shipped (Quellbrook) and orders shipped (Ostrey), by month', '£1.1m a month'], ['Rework hours', 'Hours of rework recorded on nonconformances, by month', 'under 40 a month'],
    ['Maintenance downtime', 'Hours of downtime on maintenance tickets, by month', 'under 200 a month'], ['Debtor days', 'Days between customer invoice and payment, average', 'under 45'], ['Escalated cases open', 'Customer cases escalated and still open', 'none older than 7 days']]
    .map(([name, definition, target], i) => ({ kpi_id: `KPI-${i + 1}`, name, definition, target, owner: pick(['Graham Webb (Ops Director)', 'Susan Clay (Finance Director)']), agreed_with: 'Ferrand Capital (owner), board of 1 Oct 2026' }));

  Object.assign(d, { supplier_agreements: agreements, po_approvals: approvals, schedule_changes, supplier_approvals, goods_receipts, supplier_invoices, payments, credit_notes, supplier_statements: statement,
    customer_invoices, customer_credits, projects, milestones, timesheets, cost_lines, project_documents, staff, qualifications, task_requirements, shifts, assignments, cases, commitments, customer_sites,
    onboarding, returns, controls, evidence, audit_findings, audit_actions, auditor_requests, agreed_kpis });

  // ---------- Stock rules, worked out from the records ----------
  const free = (pn, site) => { const s = d.stock.find((x) => x.part_no === pn && x.site_code === site); return s ? s.on_hand - s.allocated : 0; };
  const incoming = (pn, site, by) => sum(d.purchase_orders.filter((p) => p.part_no === pn && p.deliver_to === site && p.status === 'open' && dayN(p.expected_on) <= by), (p) => p.qty);
  const demand = (pn, site, by) => sum(d.job_materials.filter((l) => l.part_no === pn).filter((l) => { const w = d.work_orders.find((x) => x.job_no === l.job_no); return w.site_code === site && w.status !== 'complete' && dayN(w.planned_start) <= by; }), (l) => l.qty_required - l.qty_issued);
  const short = [];
  for (const p of d.parts) for (const site of ['DER', 'TEL', 'ROT']) { const need = demand(p.part_no, site, 14); if (need > 0 && need > free(p.part_no, site) + incoming(p.part_no, site, 14)) short.push({ part_no: p.part_no, site, need, free: free(p.part_no, site), incoming: incoming(p.part_no, site, 14) }); }
  T.stockOut = { rule: 'Demand from unfinished jobs starting in the next 14 days, at a site, above free stock there (on hand less allocated) plus open orders expected there within 14 days.', shortages: short };
  T.transfers = { rule: 'A shortage where another site has free stock beyond its own 14-day demand to cover it.', candidates: short.filter((s) => ['DER', 'TEL', 'ROT'].some((o) => o !== s.site && free(s.part_no, o) - demand(s.part_no, o, 14) >= s.need - s.free - s.incoming)).map((s) => `${s.part_no}@${s.site}`) };
  const used = new Set(d.job_materials.filter((l) => { const w = d.work_orders.find((x) => x.job_no === l.job_no); return dayN(w.planned_start) > -365; }).map((l) => l.part_no));
  T.deadStock = { rule: 'Stock on hand with no job using the part in the last 12 months, none planned, and no open order line.', parts: d.parts.filter((p) => !used.has(p.part_no) && d.stock.some((s) => s.part_no === p.part_no && s.on_hand > 0)).map((p) => p.part_no) };
  T.singleSource = { rule: 'Unfinished jobs needing a part with no approved alternative supplier.', parts: d.parts.filter((p) => !p.alt_supplier && p.category !== 'obsolete').map((p) => p.part_no),
    jobs: d.work_orders.filter((w) => w.status !== 'complete' && d.job_materials.some((l) => l.job_no === w.job_no && !d.parts.find((p) => p.part_no === l.part_no).alt_supplier)).length };
  const leads = {};
  for (const po of d.purchase_orders.filter((p) => p.status === 'received')) (leads[po.supplier_id] ??= []).push(dayN(po.received_on) - dayN(po.ordered_on));
  T.leadTimes = { rule: 'Average days from order to receipt against the supplier\'s standard lead time.', bySupplier: Object.entries(leads).map(([id, a]) => ({ supplier_id: id, planned: sup(id).standard_lead_days, actual: Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10, gap: Math.round((a.reduce((x, y) => x + y, 0) / a.length - sup(id).standard_lead_days) * 10) / 10 })).sort((a, b) => b.gap - a.gap) };
  const lateCrit = {};
  for (const po of d.purchase_orders.filter((p) => p.status === 'received' && d.parts.find((x) => x.part_no === p.part_no).critical === 'yes' && p.received_on > p.promised_on)) lateCrit[po.supplier_id] = (lateCrit[po.supplier_id] ?? 0) + 1;
  const totalLate = Object.values(lateCrit).reduce((a, b) => a + b, 0);
  T.lateSuppliers = { rule: 'Received orders for critical parts that arrived after the promised date, by supplier.', bySupplier: Object.entries(lateCrit).map(([id, n]) => ({ supplier_id: id, late: n, share: Math.round(n / totalLate * 1000) / 10 })).sort((a, b) => b.late - a.late) };
  const rep = {};
  for (const t of d.tickets) { const a = d.assets.find((x) => x.asset_tag === t.asset_tag); const k = `${a.site_code}|${a.model}`; (rep[k] ??= []).push(t); }
  T.repeatCosts = { rule: 'Maintenance spend (labour and parts) on each site\'s equipment model, where the same model had three or more tickets.', bySiteModel: Object.entries(rep).filter(([, a]) => a.length >= 3).map(([k, a]) => ({ site: k.split('|')[0], model: k.split('|')[1], tickets: a.length, spend: sum(a, (t) => t.labour_cost + t.parts_cost) })).sort((a, b) => b.spend - a.spend).slice(0, 6) };
  return T;
}
const POSTCODE_ALT = ['DE7 4QX', 'WS10 8LP', 'HG1 4AY'];
function MANAGERSOF() { return ['Fiona Grant', 'Dev Sharma', 'Kate Lister', 'Owen Pryce']; }

// ---------- Larchmere Hotels ----------
export function hotels(h) {
  const { day, rnd, pick, int, pad } = h;
  const props = [['BTH', 'Larchmere Bath Spa', 'Bath'], ['YRK', 'Larchmere York Minster', 'York'], ['CHL', 'Larchmere Cheltenham', 'Cheltenham'], ['HRG', 'Larchmere Harrogate', 'Harrogate'], ['WIN', 'Larchmere Winchester', 'Winchester'], ['LLN', 'Larchmere Llandudno', 'Llandudno']]
    .map(([property_code, name, town]) => ({ property_code, name, town, rooms: 0, general_manager: pick(['Claire Moss', 'Ben Ortiz', 'Ruth Ellery', 'Sanjay Rao', 'Gwen Lloyd', 'Pete Harland']), region: ['BTH', 'CHL', 'WIN'].includes(property_code) ? 'South' : 'North' }));
  const rooms = []; for (const p of props) { const n = int(40, 70); p.rooms = n; for (let k = 0; k < n; k++) { const floor = 1 + Math.floor(k / 20); rooms.push({ room_id: `${p.property_code}-${floor}${pad((k % 20) + 1, 2)}`, property_code: p.property_code, room_type: pick(['double', 'double', 'twin', 'king', 'suite']), floor }); } }
  const bookings = []; let bN = 1;
  for (const r of rooms) { let dd = -30; while (dd < 30) { if (rnd() < 0.7) { const n = int(1, 4); bookings.push({ booking_ref: `LB-${pad(bN++, 6)}`, room_id: r.room_id, property_code: r.property_code, arrive_on: day(dd), depart_on: day(dd + n), guest_name: `${pick(['A.', 'J.', 'M.', 'S.', 'R.'])} ${pick(['Smith', 'Patel', 'Jones', 'Brown', 'Taylor', 'Wilson', 'Evans', 'Khan'])}`, status: dd + n <= 0 ? 'departed' : dd <= 0 ? 'in house' : 'confirmed', channel: pick(['direct', 'OTA', 'corporate', 'direct']) }); dd += n; } dd += int(0, 2); } }
  const oos = []; const room_status = []; let freed = 0;
  for (const r of rooms.filter((_, i) => i % 37 === 5).slice(0, 9)) { const since = -int(1, 9); room_status.push({ room_id: r.room_id, property_code: r.property_code, status: 'out of service', since: day(since), reason: pick(['Leak through ceiling', 'Shower has no hot water', 'Broken window unit', 'Damp and mould', 'Electrical fault']), expected_back: day(int(1, 12)) }); oos.push(r.room_id);
    // Reservations has already moved the guests out of four of them.
    if (freed++ % 2 === 1) for (let i = bookings.length - 1; i >= 0; i--) if (bookings[i].room_id === r.room_id && bookings[i].status === 'confirmed') bookings.splice(i, 1); }
  // Bookings in the next week for some out-of-service rooms are kept as they were: the problem.
  const atRisk = oos.filter((id) => bookings.some((b) => b.room_id === id && b.status === 'confirmed' && b.arrive_on <= day(7)));
  const reviews = []; const guest_tickets = []; const work_orders = []; let rv = 1; let gt = 1; let wo = 1;
  const COMPLAINTS = { BTH: ['No hot water in the shower in the morning', 'Shower ran cold halfway through', 'Lukewarm shower again, second stay in a row'], YRK: ['Humming noise from the plant room all night', 'Constant droning noise, could not sleep'] };
  for (const p of props) for (let k = 0; k < 40; k++) {
    const r = pick(rooms.filter((x) => x.property_code === p.property_code));
    const theme = COMPLAINTS[p.property_code] && rnd() < 0.4 ? pick(COMPLAINTS[p.property_code]) : null;
    const on = -int(1, 120);
    reviews.push({ review_id: `RV-${pad(rv++, 5)}`, property_code: p.property_code, posted_on: day(on), site: pick(['TripAdvisor', 'Google', 'Booking.com']), rating: theme ? int(1, 3) : int(3, 5), text: theme ?? pick(['Lovely staff and great breakfast', 'Room clean, bit small', 'Great location', 'Check-in slow but friendly', 'Would stay again']) });
    if (theme || rnd() < 0.2) guest_tickets.push({ ticket_id: `GT-${pad(gt++, 5)}`, property_code: p.property_code, room_id: r.room_id, opened_on: day(on - 1), category: theme ? (p.property_code === 'BTH' ? 'hot water' : 'noise') : pick(['housekeeping', 'billing', 'wifi', 'noise']), text: theme ?? pick(['Extra towels', 'Wifi dropping', 'Charged twice for breakfast']), status: rnd() < 0.8 ? 'closed' : 'open' });
  }
  for (const p of props) for (let k = 0; k < 25; k++) { const r = pick(rooms.filter((x) => x.property_code === p.property_code)); const on = -int(1, 120); const boiler = p.property_code === 'BTH' && rnd() < 0.4; const plant = p.property_code === 'YRK' && rnd() < 0.3;
    work_orders.push({ wo_id: `HW-${pad(wo++, 5)}`, property_code: p.property_code, room_id: boiler || plant ? null : r.room_id, opened_on: day(on), issue: boiler ? 'Boiler 2 lockout, hot water pressure low' : plant ? 'Plant room fan bearing noise' : pick(['Replace light fitting', 'Unblock basin', 'Repair door closer', 'TV not working', 'Re-seal bath']), priority: boiler ? 'high' : pick(['low', 'normal']), status: on < -5 ? 'closed' : 'open', closed_on: on < -5 ? day(on + int(1, 4)) : null }); }
  for (const id of oos) { const s = room_status.find((x) => x.room_id === id); work_orders.push({ wo_id: `HW-${pad(wo++, 5)}`, property_code: s.property_code, room_id: id, opened_on: s.since, issue: s.reason, priority: atRisk.includes(id) ? 'normal' : pick(['normal', 'high']), status: 'open', closed_on: null }); }
  const data = { properties: props, rooms, bookings, room_status, reviews, guest_tickets, hotel_work_orders: work_orders };
  const truth = { outOfServiceWithBookings: atRisk, outOfService: oos, recurring: [{ property: 'BTH', issue: 'no hot water / cold showers, boiler 2 lockouts' }, { property: 'YRK', issue: 'plant room noise' }] };
  return { data, truth };
}
