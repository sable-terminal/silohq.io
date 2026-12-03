// The benchmark's questions (D407), in the words a person at Harrowgate would use, each with its right answer computed
// from the company (company.benchmark.ts), never written by hand. The same questions for every rendering: the answer is
// the business's, however its systems hold it. Where a question can fairly be read two ways ("spend": what was
// received, or what was ordered), either reading passes.
//
// What an answer must show is said with references (a supplier, a part, a lot) that each rendering shows its own way
// (a name or a code); run.benchmark.ts checks an answer's values against them.

import { BAD_LOT, BOLT_SHEAR, type Company } from './company.benchmark.ts';
import type { Ref } from './renderings.benchmark.ts';

export interface Expectation {
  /** Each must appear in the answer. */
  items?: Ref[];
  /** None may appear. */
  excludes?: Ref[];
  /** How many records or groups the answer holds. */
  count?: number;
  /** The first row (or the largest group) is about this. */
  top?: Ref;
  /** Each figure must appear (within half a per cent). */
  numbers?: number[];
}

export type QuestionKind = 'lookup' | 'aggregate' | 'trend' | 'trace' | 'wording' | 'depth';

export interface Question<C = Company> {
  id: string;
  ask: string;
  kind: QuestionKind;
  /** Whether the answer needs records from more than one system joined. */
  across: boolean;
  expect: (c: C) => Expectation | Expectation[];
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const sum = (xs: number[]): number => round2(xs.reduce((a, b) => a + b, 0));
const by = <T>(xs: T[], key: (x: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
};
const largest = (m: Map<string, number>): string => [...m.entries()].sort((a, b) => b[1] - a[1])[0]![0];
const supplier = (id: string): Ref => ({ kind: 'supplier', id });
const part = (id: string): Ref => ({ kind: 'part', id });
const in2026 = (d: string): boolean => d.startsWith('2026');
const partNamed = (c: Company, name: string): string => c.components.find((p) => p.name === name)!.part;

function badLotCustomers(c: Company): { exposed: string[]; others: string[] } {
  const serials = new Set(c.buildParts.filter((p) => p.lot === BAD_LOT).map((p) => p.serial));
  const exposed = [...new Set(c.builds.filter((b) => serials.has(b.serial)).map((b) => b.customer))];
  return { exposed, others: c.customers.filter((x) => !exposed.includes(x)) };
}
const customers = (names: string[]): Ref[] => names.map((id) => ({ kind: 'customer', id }));

export const QUESTIONS: Question[] = [
  {
    id: 'Q01', kind: 'lookup', across: false, ask: 'Show me the field returns for bolt shear.',
    expect: (c) => {
      const rs = c.returns.filter((r) => r.failureMode === BOLT_SHEAR);
      return { items: rs.map((r) => ({ kind: 'rma', id: r.rma })), count: rs.length };
    },
  },
  {
    id: 'Q02', kind: 'lookup', across: false, ask: 'Did lot TB-2610-17 pass goods-in inspection?',
    expect: (c) => ({ items: [{ kind: 'result', id: c.inspections.find((i) => i.lot === BAD_LOT)!.result }] }),
  },
  {
    id: 'Q03', kind: 'lookup', across: false, ask: 'Which purchase orders are still open?',
    expect: (c) => {
      const open = c.purchaseOrders.filter((p) => p.open);
      return { count: open.length, items: open.map((p) => ({ kind: 'po', id: p.po })) };
    },
  },
  {
    id: 'Q04', kind: 'lookup', across: false, ask: 'What is the lead time of the 6203 sealed bearing?',
    expect: (c) => ({ numbers: [c.components.find((p) => p.name === '6203 sealed bearing')!.leadTimeDays] }),
  },
  {
    id: 'Q05', kind: 'aggregate', across: false, ask: 'What is the total warranty cost of field returns by failure mode?',
    expect: (c) => {
      const cost = new Map([...by(c.returns, (r) => r.failureMode)].map(([k, rs]) => [k, sum(rs.map((r) => r.warrantyCost))]));
      return { top: { kind: 'failure', id: largest(cost) }, numbers: [...cost.values()], count: cost.size };
    },
  },
  {
    id: 'Q06', kind: 'aggregate', across: false, ask: 'How much did we spend with each supplier in 2026?',
    expect: (c) => {
      // Spend as received (deliveries' value) or as ordered (purchase orders' value): either reading passes.
      const received = new Map([...by(c.deliveries.filter((d) => in2026(d.receivedOn)), (d) => d.supplier)].map(([k, ds]) => [k, sum(ds.map((d) => d.lineValue))]));
      const ordered = new Map([...by(c.purchaseOrders.filter((p) => in2026(p.orderedOn)), (p) => p.supplier)].map(([k, ps]) => [k, sum(ps.map((p) => p.orderValue))]));
      return [received, ordered].map((m) => ({ top: supplier(largest(m)), numbers: [...m.values()], count: m.size }));
    },
  },
  {
    id: 'Q07', kind: 'aggregate', across: false, ask: 'How many builds of each product did we make in 2026?',
    expect: (c) => {
      const n = by(c.builds.filter((b) => in2026(b.builtOn)), (b) => b.product);
      return { items: [...n.keys()].map((id) => ({ kind: 'product', id })), numbers: [...n.values()].map((bs) => bs.length), count: n.size };
    },
  },
  {
    id: 'Q08', kind: 'aggregate', across: false, ask: 'Which supplier has the most failed goods-in inspections?',
    expect: (c) => {
      const fails = new Map([...by(c.inspections.filter((i) => i.result === 'fail'), (i) => i.supplier)].map(([k, is]) => [k, is.length]));
      return { top: supplier(largest(fails)) };
    },
  },
  {
    id: 'Q09', kind: 'aggregate', across: false, ask: 'What was the average number of days late for each supplier\'s deliveries received between September and November 2026?',
    expect: (c) => {
      const ds = c.deliveries.filter((d) => d.receivedOn >= '2026-09-01' && d.receivedOn <= '2026-11-30');
      const avg = new Map([...by(ds, (d) => d.supplier)].map(([k, xs]) => [k, round2(xs.reduce((a, d) => a + d.daysLate, 0) / xs.length)]));
      return { top: supplier(largest(avg)), numbers: [avg.get(largest(avg))!] };
    },
  },
  {
    id: 'Q10', kind: 'trend', across: false, ask: 'What unit price did we pay on each delivery of the aluminium housing in 2026?',
    expect: (c) => {
      const ds = c.deliveries.filter((d) => d.part === partNamed(c, 'Aluminium housing 6061, machined') && in2026(d.receivedOn));
      return { count: ds.length, numbers: [ds[0]!.unitPrice, ds[ds.length - 1]!.unitPrice] };
    },
  },
  {
    id: 'Q11', kind: 'trend', across: false, ask: 'How many days late was each delivery of the 6203 sealed bearing in 2026?',
    expect: (c) => {
      const ds = c.deliveries.filter((d) => d.part === partNamed(c, '6203 sealed bearing') && in2026(d.receivedOn));
      return { count: ds.length, numbers: [...new Set(ds.slice(-3).map((d) => d.daysLate))] };
    },
  },
  {
    id: 'Q12', kind: 'trace', across: false, ask: 'Which customers received builds that used lot TB-2610-17?',
    expect: (c) => {
      const { exposed, others } = badLotCustomers(c);
      return { items: customers(exposed), excludes: customers(others), count: exposed.length };
    },
  },
  {
    id: 'Q13', kind: 'wording', across: true, ask: 'Which customers received actuators built with bolts from lot TB-2610-17?',
    expect: (c) => {
      const { exposed, others } = badLotCustomers(c);
      return { items: customers(exposed), excludes: customers(others), count: exposed.length };
    },
  },
  {
    id: 'Q14', kind: 'trace', across: true, ask: 'Which builds used parts from lots that have an open critical non-conformance?',
    expect: (c) => {
      const lots = new Set(c.ncrs.filter((n) => n.open && n.severity === 'critical').map((n) => n.lot));
      return { count: new Set(c.buildParts.filter((p) => lots.has(p.lot)).map((p) => p.serial)).size };
    },
  },
  {
    id: 'Q15', kind: 'lookup', across: false, ask: 'What parts does Altmark supply?',
    expect: (c) => {
      const parts = c.approved.filter((a) => a.supplier === 'SUP-01').map((a) => a.part);
      return { items: parts.map(part), excludes: c.components.filter((p) => !parts.includes(p.part)).map((p) => part(p.part)) };
    },
  },
  {
    id: 'Q16', kind: 'lookup', across: false, ask: 'Which suppliers can supply the 6205 sealed bearing?',
    expect: (c) => {
      const ids = c.approved.filter((a) => a.part === partNamed(c, '6205 sealed bearing')).map((a) => a.supplier);
      return { items: ids.map(supplier), excludes: c.suppliers.filter((s) => !ids.includes(s.code)).map((s) => supplier(s.code)) };
    },
  },
  {
    id: 'Q17', kind: 'wording', across: false, ask: 'Which parts have only one approved supplier?',
    expect: (c) => ({ count: c.components.filter((p) => p.sources.length === 1).length }),
  },
  {
    id: 'Q18', kind: 'trace', across: true, ask: 'Which products use the 6203 sealed bearing?',
    expect: (c) => {
      const id = partNamed(c, '6203 sealed bearing');
      const uses = [...new Set(c.bom.filter((b) => b.part === id).map((b) => b.product))];
      return { items: uses.map((p) => ({ kind: 'product', id: p })), excludes: c.products.filter((p) => !uses.includes(p.code)).map((p) => ({ kind: 'product', id: p.code })) };
    },
  },
  {
    id: 'Q19', kind: 'trace', across: false, ask: 'Which supplier delivered the lot that has an open critical non-conformance?',
    expect: (c) => {
      const ncr = c.ncrs.find((n) => n.open && n.severity === 'critical')!;
      return { items: [supplier(ncr.supplier)], excludes: c.suppliers.filter((s) => s.code !== ncr.supplier).map((s) => supplier(s.code)) };
    },
  },
  {
    id: 'Q20', kind: 'trace', across: true, ask: 'Which lots of bolts went into the builds returned for bolt shear?',
    expect: (c) => {
      const serials = new Set(c.returns.filter((r) => r.failureMode === BOLT_SHEAR).map((r) => r.serial));
      const bolts = new Set(c.components.filter((p) => p.category === 'Bolts and fasteners').map((p) => p.part));
      const lots = [...new Set(c.buildParts.filter((p) => serials.has(p.serial) && bolts.has(p.part)).map((p) => p.lot))];
      const otherBoltLots = [...new Set(c.deliveries.filter((d) => bolts.has(d.part) && !lots.includes(d.lot)).map((d) => d.lot))];
      return { items: lots.map((id) => ({ kind: 'lot', id })), excludes: otherBoltLots.map((id) => ({ kind: 'lot', id })) };
    },
  },
  {
    id: 'Q21', kind: 'wording', across: false, ask: 'What bolts do we buy?',
    expect: (c) => {
      const bolts = c.components.filter((p) => /bolt/i.test(p.name)).map((p) => p.part);
      return { items: bolts.map(part), excludes: c.components.filter((p) => !bolts.includes(p.part)).map((p) => part(p.part)) };
    },
  },
  {
    id: 'Q22', kind: 'aggregate', across: false, ask: 'How many goods-in inspections did each supplier fail in 2026?',
    expect: (c) => {
      const fails = new Map([...by(c.inspections.filter((i) => i.result === 'fail' && in2026(i.inspectedOn)), (i) => i.supplier)].map(([k, is]) => [k, is.length]));
      return { top: supplier(largest(fails)), numbers: [...fails.values()] };
    },
  },
  {
    id: 'Q23', kind: 'lookup', across: false, ask: 'Which open purchase orders were promised before 1 December 2026?',
    expect: (c) => {
      const late = c.purchaseOrders.filter((p) => p.open && p.promisedOn < '2026-12-01');
      return { count: late.length, items: late.map((p) => ({ kind: 'po', id: p.po })) };
    },
  },
  {
    id: 'Q24', kind: 'aggregate', across: false, ask: 'What is the total value of open purchase orders by supplier?',
    expect: (c) => {
      const open = new Map([...by(c.purchaseOrders.filter((p) => p.open), (p) => p.supplier)].map(([k, ps]) => [k, sum(ps.map((p) => p.orderValue))]));
      return { top: supplier(largest(open)), numbers: [...open.values()], count: open.size };
    },
  },
  {
    id: 'Q25', kind: 'aggregate', across: false, ask: 'Which customer\'s field returns cost us the most in warranty in 2026?',
    expect: (c) => {
      const cost = new Map([...by(c.returns.filter((r) => in2026(r.returnedOn)), (r) => r.customer)].map(([k, rs]) => [k, sum(rs.map((r) => r.warrantyCost))]));
      return { top: { kind: 'customer', id: largest(cost) }, numbers: [cost.get(largest(cost))!] };
    },
  },
  {
    id: 'Q26', kind: 'depth', across: true, ask: 'How many M6 titanium bolts did we use in builds in October 2026?',
    expect: (c) => {
      const october = new Set(c.builds.filter((b) => b.builtOn.startsWith('2026-10')).map((b) => b.serial));
      return { numbers: [c.buildParts.filter((p) => p.part === partNamed(c, 'M6 titanium bolt') && october.has(p.serial)).reduce((a, p) => a + p.quantity, 0)] };
    },
  },
  {
    id: 'Q27', kind: 'depth', across: false, ask: 'What share of each supplier\'s goods-in inspections failed in 2026?',
    expect: (c) => {
      const all = by(c.inspections.filter((i) => in2026(i.inspectedOn)), (i) => i.supplier);
      const share = new Map([...all].map(([k, is]) => [k, is.filter((i) => i.result === 'fail').length / is.length]));
      const top = largest(share);
      // As a fraction or a percentage.
      return [{ top: supplier(top), numbers: [round2(share.get(top)!)] }, { top: supplier(top), numbers: [round2(share.get(top)! * 100)] }];
    },
  },
];
