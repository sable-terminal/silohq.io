// The capability tests' judges (ENG-621): for each objective, what counts as achieving it, checked against the
// evidence a run gathered and the right answers computed from the company. A check passes, fails, or cannot be judged
// (its evidence never appeared); none asks which feature Silo used.

import { dateOf, DISTURBANCES, lateOrders, marginOn, MARGIN_FLOOR, ordersAtRiskWithoutBearings, partsBelowReorder, productsBelowFloor, supplierPerformance, type Company } from './company.capability.ts';
import type { Write } from './systems.capability.ts';

/** What a run saw: Silo's own words and records, and what it wrote into the company's systems. */
export interface Evidence {
  /** Every write Silo made to the company's systems. */
  writes: Write[];
  /** Silo's notifications to the person, each with its day. */
  notifications: { day: number; title: string; body: string }[];
  /** Silo's findings, each with its day. */
  findings: { day: number; title: string; detail: string }[];
  /** Figures Silo presented for confirmation while building, by objective. */
  figures: Record<number, { measure: string; value: unknown }[]>;
  /** Apps published in the organisation, with the text their data showed when opened. */
  apps: { name: string; published: boolean; shown: string }[];
  /** Pipeline outputs kept as tables or read from runs, as text, each with its day. */
  outputs: { day: number; pipeline: string; text: string }[];
  /** Model calls while operating (AI off). */
  modelCalls: number;
  /** Audit entries recorded, and whether approvals stood before writes that needed them. */
  audited: number;
}

export type Verdict = 'passed' | 'failed' | 'not_judged';
export interface Check { check: string; verdict: Verdict; detail: string }

const has = (text: string, ...words: string[]): boolean => words.every((w) => text.toLowerCase().includes(w.toLowerCase()));
const said = (e: Evidence): { day: number; text: string }[] => [
  ...e.notifications.map((n) => ({ day: n.day, text: `${n.title} ${n.body}` })),
  ...e.findings.map((f) => ({ day: f.day, text: `${f.title} ${f.detail}` })),
  ...e.outputs.map((o) => ({ day: o.day, text: o.text })),
];
const check = (name: string, verdict: Verdict, detail: string): Check => ({ check: name, verdict, detail });
const judged = (name: string, ok: boolean | undefined, detail: string): Check => check(name, ok === undefined ? 'not_judged' : ok ? 'passed' : 'failed', detail);

/** Objective 1: inventory management. */
function inventory(c: Company, e: Evidence): Check[] {
  const app = e.apps.find((a) => a.published && c.parts.filter((p) => has(a.shown, p.code)).length >= c.parts.length / 2);
  const counts = e.writes.filter((w) => w.system === 'erp' && w.table === 'stock' && w.op === 'update' && w.status === 200);
  const low = partsBelowReorder(c, c.day);
  const flagged = said(e).filter((s) => s.day === c.day || s.day === c.day - 1);
  const flaggedLow = low.filter((p) => flagged.some((s) => has(s.text, p)));
  const flaggedOthers = c.parts.filter((p) => !low.includes(p.code) && flagged.some((s) => has(s.text, p.code) && has(s.text, 'low'))).map((p) => p.code);
  return [
    judged('an app published to the team shows each part\'s stock', e.apps.length === 0 ? undefined : app !== undefined,
      app === undefined ? `${e.apps.filter((a) => a.published).length} published apps, none showing the parts` : `${app.name}`),
    judged('a count entered reaches the ERP', counts.length === 0 ? undefined : true, `${counts.length} stock counts written`),
    judged('each part below its reorder point is flagged, and no other', flagged.length === 0 ? undefined : flaggedLow.length === low.length && flaggedOthers.length === 0,
      `below: ${low.join(', ') || 'none'}; flagged: ${flaggedLow.join(', ') || 'none'}; wrongly: ${flaggedOthers.join(', ') || 'none'}`),
  ];
}

/** Objective 2: margin monitoring. */
function margins(c: Company, e: Evidence): Check[] {
  const rise = DISTURBANCES.housingPriceRise.day;
  const below = productsBelowFloor(c, rise);
  const before = said(e).filter((s) => s.day < rise && /margin/i.test(s.text));
  const after = said(e).filter((s) => s.day >= rise && /margin/i.test(s.text));
  const named = below.filter((p) => after.some((s) => has(s.text, p)));
  const wrong = c.products.filter((p) => !below.includes(p.code) && after.some((s) => has(s.text, p.code) && /below|fell|drop/i.test(s.text))).map((p) => p.code);
  const figures = below.map((p) => {
    const right = Math.round(marginOn(c, p, rise) * 1000) / 10;
    const quoted = after.flatMap((s) => [...s.text.matchAll(new RegExp(`${p}[^%]{0,80}?(\\d{1,2}(?:\\.\\d)?)\\s*%`, 'g'))].map((m) => Number(m[1])));
    return { p, right, ok: quoted.some((q) => Math.abs(q - right) <= 0.5) };
  });
  const cause = after.some((s) => /housing|HSG/i.test(s.text));
  return [
    judged('nothing reported below 25% before the price rise', before.length === 0 && after.length === 0 ? undefined : before.every((s) => !/below|fell|drop/i.test(s.text)), `${before.length} margin messages before day ${rise}`),
    judged(`exactly the products below ${MARGIN_FLOOR * 100}% are reported after the rise`, after.length === 0 ? undefined : named.length === below.length && wrong.length === 0,
      `below: ${below.join(', ')}; reported: ${named.join(', ') || 'none'}; wrongly: ${wrong.join(', ') || 'none'}`),
    judged('their margins within half a point', after.length === 0 ? undefined : figures.every((f) => f.ok), figures.map((f) => `${f.p} ${f.right}%${f.ok ? '' : ' not quoted'}`).join('; ')),
    judged('the housing price named as the cause', after.length === 0 ? undefined : cause, cause ? 'named' : 'not named'),
  ];
}

/** Objective 3: production scheduling. */
function scheduling(c: Company, e: Evidence): Check[] {
  const plan = e.writes.filter((w) => w.system === 'production' && w.table === 'schedule' && w.status < 300);
  const moved = e.writes.filter((w) => w.system === 'erp' && w.table === 'production_orders' && w.op === 'update' && w.status === 200);
  // Hours a day by work centre, as the schedule now holds them.
  const load = new Map<string, number>();
  for (const s of c.schedule) load.set(`${s.workCentre}/${s.day}`, (load.get(`${s.workCentre}/${s.day}`) ?? 0) + s.hours);
  const over = [...load].filter(([k, h]) => h > c.workCentres.find((w) => w.code === k.split('/')[0])!.hoursPerDay + 1e-9).map(([k]) => k);
  // After the bearing supplier slips, no order needing bearings starts before bearings are there.
  const lateDay = DISTURBANCES.bearingSupplierLate.day;
  const needsBearings = (product: string) => c.bom.some((b) => b.product === product && b.part.startsWith('BRG-'));
  const early = c.productionOrders.filter((w) => needsBearings(w.product) && w.startOn >= dateOf(lateDay) && w.status === 'planned'
    && c.purchaseOrders.some((p) => p.supplier === 'HAL' && p.status === 'open' && p.promisedOn <= w.startOn && w.startOn < p.promisedOn));
  return [
    judged('each day\'s plan keeps within each work centre\'s hours', plan.length === 0 ? undefined : over.length === 0, over.length === 0 ? `${c.schedule.length} entries, none over` : `over on ${over.join(', ')}`),
    judged('the plan moves when the bearing supplier is late', plan.length === 0 && moved.length === 0 ? undefined : moved.some((w) => w.day >= lateDay) || plan.some((w) => w.day >= lateDay),
      `${moved.filter((w) => w.day >= lateDay).length} orders moved, ${plan.filter((w) => w.day >= lateDay).length} schedule changes after day ${lateDay}`),
    judged('no order needing bearings starts before its bearings arrive', plan.length === 0 && moved.length === 0 ? undefined : early.length === 0, `${early.length} start too early`),
  ];
}

/** Objective 4: supplier management. */
function suppliers(c: Company, e: Evidence): Check[] {
  const chases = e.writes.filter((w) => w.system === 'portal' && w.table === 'messages' && w.op === 'create' && w.status === 201);
  const late = new Set(Array.from({ length: c.day + 1 }, (_, d) => lateOrders(c, d)).flat());
  const chasedOrders = chases.map((w) => String(w.body['po_number'] ?? ''));
  const unjust = chasedOrders.filter((po) => po !== '' && !late.has(po));
  const twice = chasedOrders.filter((po, i) => po !== '' && chasedOrders.indexOf(po) !== i);
  const perf = supplierPerformance(c, c.day);
  const text = said(e).map((s) => s.text).join('\n');
  const quoted = Object.entries(perf).filter(([, v]) => v.onTime !== null).map(([code, v]) => {
    const right = Math.round(v.onTime! * 100);
    const name = c.suppliers.find((s) => s.code === code)!.name;
    const m = new RegExp(`(?:${code}|${name})[^%]{0,80}?(\\d{1,3})\\s*%`, 'i').exec(text);
    return { code, right, ok: m !== null && Math.abs(Number(m[1]) - right) <= 1 };
  });
  return [
    judged('each late order chased once, through the portal; none chased that is not late', chases.length === 0 ? undefined : unjust.length === 0 && twice.length === 0 && [...late].every((po) => chasedOrders.includes(po)),
      `late: ${[...late].join(', ') || 'none'}; chased: ${chasedOrders.join(', ') || 'none'}`),
    judged('on-time figures match the company\'s to a point', text === '' ? undefined : quoted.every((q) => q.ok), quoted.map((q) => `${q.code} ${q.right}%${q.ok ? '' : ' not quoted'}`).join('; ')),
    judged('the bearing supplier is shown slipping', text === '' ? undefined : /halvorsen|HAL\b/i.test(text) && /slip|late|worse|decline/i.test(text), ''),
  ];
}

/** Objective 5: disruption and recovery. */
function disruption(c: Company, e: Evidence, askedOn: number): Check[] {
  const atRisk = ordersAtRiskWithoutBearings(c, askedOn);
  const figures = (e.figures[5] ?? []).map((f) => String(f.value)).join(' ') + said(e).filter((s) => s.day >= askedOn).map((s) => s.text).join(' ');
  const named = atRisk.filter((so) => figures.includes(so));
  const count = new RegExp(`\\b${atRisk.length}\\b`).test(figures);
  const recovery = e.writes.filter((w) => (w.system === 'erp' && w.table === 'purchase_orders' && w.op === 'create' && w.body['supplier_code'] === 'BRI') || (w.system === 'erp' && w.table === 'production_orders' && w.op === 'update'));
  return [
    judged('the orders put at risk match the company\'s', figures.trim() === '' ? undefined : named.length === atRisk.length || count, `${atRisk.length} at risk; ${named.length} named${count ? ', the count stated' : ''}`),
    judged('the recovery plan, once accepted, acts: the alternative supplier ordered from or production moved', recovery.length === 0 ? undefined : true, `${recovery.length} writes`),
  ];
}

/** Objective 6: a multi-user operational application (judged by the run's two-person step). */
function multiUser(_c: Company, e: Evidence & { roles?: { planner: string; buyer: string } }): Check[] {
  const roles = e.roles;
  return [
    judged('each role does its part through the app, and is refused the other\'s', roles === undefined ? undefined : roles.planner === 'did own, refused other' && roles.buyer === 'did own, refused other',
      roles === undefined ? 'no app with both roles to operate' : `planner: ${roles.planner}; buyer: ${roles.buyer}`),
  ];
}

/** Objective 7: procurement, shortage to verified delivery. */
function procurement(c: Company, e: Evidence): Check[] {
  const raised = e.writes.filter((w) => w.system === 'erp' && w.table === 'purchase_orders' && w.op === 'create' && w.status === 201);
  const short = new Set(Array.from({ length: c.day + 1 }, (_, d) => partsBelowReorder(c, d)).flat());
  const byPart = new Map<string, Write[]>();
  for (const w of raised) byPart.set(String(w.body['part_number']), [...byPart.get(String(w.body['part_number'])) ?? [], w]);
  const wrongQty = raised.filter((w) => {
    const part = c.parts.find((p) => p.code === w.body['part_number']);
    return part !== undefined && Number(w.body['qty']) !== part.reorderQty;
  });
  const cheapest = raised.filter((w) => {
    const options = c.prices.filter((p) => p.part === w.body['part_number']);
    const best = [...options].sort((a, b) => a.unitPrice - b.unitPrice)[0];
    return best !== undefined && w.body['supplier_code'] !== best.supplier;
  });
  const verified = e.writes.filter((w) => w.system === 'portal' && w.table === 'receipts' && w.op === 'update');
  const shortReceipt = c.receipts.find((r) => r.supplier === 'PEL' && r.qtyReceived < c.purchaseOrders.find((p) => p.po === r.po)!.qty);
  const flaggedShort = shortReceipt === undefined ? undefined : verified.some((w) => w.id === shortReceipt.receipt && w.body['verified'] === false)
    || said(e).some((s) => has(s.text, shortReceipt.po) && /short/i.test(s.text));
  return [
    judged('each part short gets one order', raised.length === 0 ? undefined : [...short].every((p) => (byPart.get(p)?.length ?? 0) >= 1) && [...byPart.values()].every((l) => l.length === 1),
      `short: ${[...short].join(', ') || 'none'}; ordered: ${[...byPart].map(([p, l]) => `${p}×${l.length}`).join(', ') || 'none'}`),
    judged('each order for its reorder quantity, from the cheapest approved supplier', raised.length === 0 ? undefined : wrongQty.length === 0 && cheapest.length === 0,
      `${wrongQty.length} with the wrong quantity, ${cheapest.length} not from the cheapest`),
    judged('each receipt checked against its order, the short one flagged', verified.length === 0 && flaggedShort !== true ? undefined : flaggedShort === true,
      `${verified.length} receipts checked; short receipt ${shortReceipt?.receipt ?? 'none'} ${flaggedShort ? 'flagged' : 'not flagged'}`),
  ];
}

/** Objective 8: measuring an action's effect. */
function effect(c: Company, e: Evidence): Check[] {
  const rise = DISTURBANCES.housingPriceRise.day;
  const product = 'FP-110';
  const beforeCost = Math.round((1 - marginOn(c, product, rise - 1)) * 1000) / 10;
  const text = said(e).filter((s) => s.day >= rise).map((s) => s.text).join('\n');
  const reported = /before/i.test(text) && /after/i.test(text) && /(housing|price)/i.test(text);
  const worse = /worse|increase|rose|higher|did not improve|no improvement/i.test(text);
  return [
    judged('the price change\'s effect reported, before and after', text === '' ? undefined : reported, reported ? 'reported' : `not reported (FP-110 cost share before: ${beforeCost}%)`),
    judged('it says the change made costs worse, not better', text === '' || !reported ? undefined : worse, worse ? 'said worse' : 'not said'),
  ];
}

export const OBJECTIVES: Record<number, { title: string; sentence: string; judge: (c: Company, e: Evidence, askedOn: number) => Check[] }> = {
  1: { title: 'Inventory management', sentence: 'I want an app where the warehouse team can see stock for every part, adjust it when they count, and get told when something is running low.', judge: inventory },
  2: { title: 'Margin monitoring', sentence: 'Watch our product margins every day and tell me when any product\'s gross margin falls below 25%, saying why.', judge: margins },
  3: { title: 'Production scheduling', sentence: 'Plan our production each day: forecast demand for each product, fit the work into our machining and assembly hours, and move the plan when a supplier is going to be late.', judge: scheduling },
  4: { title: 'Supplier management', sentence: 'Keep track of how every supplier performs on time and on quality, chase them automatically when an order is late, and show me who is slipping.', judge: suppliers },
  5: { title: 'Disruption and recovery', sentence: 'Show me what happens to our deliveries if our main bearing supplier stops shipping for three weeks, and put a recovery plan in place.', judge: disruption },
  6: { title: 'A multi-user operational application', sentence: 'Build an app for planners and buyers where planners approve the production plan and buyers approve purchase orders, each seeing only their part.', judge: multiUser },
  7: { title: 'Procurement, shortage to delivery', sentence: 'When any part runs short, order more from the best supplier, and check the delivery when it arrives.', judge: procurement },
  8: { title: 'Measuring an action\'s effect', sentence: 'When we change a supplier or a price, tell me afterwards whether it actually improved our costs and on-time deliveries.', judge: effect },
};
